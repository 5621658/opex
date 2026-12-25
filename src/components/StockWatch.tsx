"use client";
import { useState } from "react";
import { netProfit } from "@/lib/discover";

export type WatchRow = { id: string; asin: string; status: string; cost?: number | null; listAt?: number | null };
type Check = { at: number; price?: number; available?: boolean; read: boolean };
const KEY = "watch:checks"; const OFF = "watch:off";
const get = <T,>(k: string, d: T): T => { try { return JSON.parse(localStorage.getItem(k) ?? "") as T; } catch { return d; } };
const put = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } };
const n = (k: string, d: number) => { try { const v = parseFloat(localStorage.getItem(k) ?? ""); return Number.isFinite(v) ? v : d; } catch { return d; } };

export function verdict(row: WatchRow, c: Check | undefined, m: { ship: number; fee: number; tax: number; extra: number }): { tone: "red" | "amber" | "green" | "gray"; text: string } | null {
  if (!c) return null;
  if (!c.read) return { tone: "gray", text: "Amazon's page couldn't be read last time. Check it by hand." };
  if (c.available === false || c.price === undefined) return { tone: "red", text: "OUT OF STOCK on Amazon. If you don't have one in hand, set your eBay quantity to 0 now." };
  const was = row.cost ? `, was $${row.cost.toFixed(2)}` : "";
  if (row.listAt) {
    const net = netProfit(row.listAt, c.price, { ...m, minProfit: 0, maxCost: 0 }).net;
    if (net <= 0) return { tone: "red", text: `Amazon is $${c.price.toFixed(2)}${was}. Selling at $${row.listAt.toFixed(2)} would now LOSE $${Math.abs(net).toFixed(2)}. Raise your price or end it.` };
    if (row.cost && c.price > row.cost * 1.03) return { tone: "amber", text: `Amazon went up to $${c.price.toFixed(2)}${was}. You'd net about $${net.toFixed(2)}.` };
    return { tone: "green", text: `In stock at $${c.price.toFixed(2)}. You'd net about $${net.toFixed(2)}.` };
  }
  if (row.cost && c.price > row.cost * 1.03) return { tone: "amber", text: `Amazon went up to $${c.price.toFixed(2)}${was}.` };
  return { tone: "green", text: `In stock at $${c.price.toFixed(2)}.` };
}
const TONE = { red: "text-red-700 font-medium", amber: "text-amber-700", green: "text-emerald-700", gray: "text-zinc-500" } as const;

export function StockLine({ row }: { row: WatchRow }) {
  const [off, setOff] = useState(() => get<string[]>(OFF, []).includes(row.asin));
  const c = get<Record<string, Check>>(KEY, {})[row.asin];
  const v = off ? null : verdict(row, c, { ship: n("calc:lastShip", 7.5), fee: n("calc:fee", 14.61), tax: n("calc:tax", 10), extra: n("calc:extra", 8.25) });
  const toggle = () => { const cur = get<string[]>(OFF, []); put(OFF, off ? cur.filter((x) => x !== row.asin) : [...cur, row.asin]); setOff(!off); };
  return <p className={`text-xs ${v ? TONE[v.tone] : "text-zinc-400"}`}>{v ? `${v.text} ` : off ? "Not watched. " : ""}<button onClick={toggle} className="text-zinc-400 underline">{off ? "Watch" : "Stop watching"}</button></p>;
}

/** Reads the Amazon page of every watched product, so you hear about a sold-out item from Opex and not from a buyer. */
export default function StockWatch({ rows, onDone }: { rows: WatchRow[]; onDone: () => void }) {
  const [busy, setBusy] = useState(""); const [msg, setMsg] = useState("");
  const list = () => { const off = get<string[]>(OFF, []); return [...new Set(rows.filter((r) => r.status !== "failed" && /^[A-Z0-9]{10}$/.test(r.asin) && !off.includes(r.asin)).map((r) => r.asin))]; };
  if (!rows.length) return null;
  async function go() {
    const asins = list(); if (!asins.length || busy) { if (!busy) setMsg("Nothing is being watched."); return; }
    setMsg(""); let bad = 0; const ck = `discover:credits:${new Date().toISOString().slice(0, 7)}`;
    try {
      for (let i = 0; i < asins.length; i += 10) {
        const part = asins.slice(i, i + 10);
        if (n(ck, 0) + part.length > 4900) throw new Error("Stopped: your free Bright Data credits for this month are nearly used up");
        setBusy(`Checking ${i + 1} to ${i + part.length} of ${asins.length}…`);
        const r = await fetch("/api/discover/live", { method: "POST", body: JSON.stringify({ asins: part }) }); const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
        put(ck, n(ck, 0) + (j.credits ?? 0));
        const all = get<Record<string, Check>>(KEY, {});
        for (const a of part) { const it = (j.items as { asin: string; price?: number; available?: boolean }[]).find((x) => x.asin === a); all[a] = { at: j.at, price: it?.price, available: it?.available, read: !!it }; if (it && (it.available === false || it.price === undefined)) bad++; }
        put(KEY, all); onDone();
      }
      setMsg(bad ? `${bad} out of stock. Set ${bad === 1 ? "its" : "their"} eBay quantity to 0 unless you have it in hand.` : `All ${asins.length} checked, none out of stock.`);
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(""); }
  }
  const count = typeof window === "undefined" ? 0 : list().length;
  const lastAt = Math.max(0, ...Object.values(typeof window === "undefined" ? {} : get<Record<string, Check>>(KEY, {})).map((c) => c.at));
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-zinc-200 bg-white p-3 text-xs text-zinc-600">
      <button onClick={go} disabled={!!busy} className="rounded bg-zinc-900 px-3 py-1.5 text-white disabled:opacity-50">{busy || `Check stock and prices (${count} credit${count === 1 ? "" : "s"})`}</button>
      <span>{msg || `Do this once a day. ${lastAt ? `Last check ${new Date(lastAt).toLocaleString()}.` : "Click Stop watching on anything you don't have listed."}`}</span>
    </div>
  );
}
