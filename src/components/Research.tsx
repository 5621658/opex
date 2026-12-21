"use client";
import { useEffect, useState } from "react";
import { competitionVerdict, finalVerdict, median, priceFor, searchWords, type Settings } from "@/lib/research";
import { readBuyTax } from "@/lib/tax";

type Amz = { input: string; asin?: string; url?: string; title?: string; brand?: string; image?: string | null; gtin?: string; price?: number; maxPrice?: number; variations?: number; error?: string };
type Ebay = { query: string; byGtin: boolean; total: number; matched: number; prices: number[]; cheapest: { title: string; price: number; url: string; seller: string }[] };
type Row = { key: string; amz?: Amz; q: string; ebay?: Ebay; ebayErr?: string; loading: boolean; sold: string; open: boolean };

const get = (k: string) => { try { return localStorage.getItem(k) ?? undefined; } catch { return undefined; } };
const put = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };
const n = (s: string | undefined, d = 0) => { const v = parseFloat(s ?? ""); return Number.isFinite(v) ? v : d; };
const money = (v: number | undefined) => (v === undefined ? "–" : "$" + v.toFixed(2));
const links = (s: string) => [...new Set(s.split(/\s+/).filter((x) => /^https?:\/\//i.test(x) || /^B0[A-Z0-9]{8}$/i.test(x)))];
const LEVEL = { good: "bg-emerald-100 text-emerald-800", maybe: "bg-amber-100 text-amber-800", skip: "bg-red-100 text-red-800", unknown: "bg-zinc-100 text-zinc-600" } as const;
const LABEL = { good: "Worth a look", maybe: "Maybe", skip: "Skip", unknown: "…" } as const;

export default function Research({ onImport }: { onImport: (url: string) => void }) {
  const [text, setText] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ship, setShip] = useState(""); const [profit, setProfit] = useState("15"); const [maxCost, setMaxCost] = useState("60");

  useEffect(() => { setShip(get("calc:lastShip") ?? ""); setProfit(get("research:profit") ?? "15"); setMaxCost(get("research:maxCost") ?? "60"); }, []);
  const settings: Settings = {
    ship: n(ship), profit: n(profit, 15), maxCost: n(maxCost, 60),
    fee: n(get("calc:fee"), 14.61), tax: n(get("calc:tax"), 10), extra: n(readBuyTax(), 8.25),
  };
  const patch = (key: string, p: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)));

  async function checkEbay(key: string, q: string, gtin?: string) {
    patch(key, { loading: true, ebayErr: undefined });
    try {
      const r = await fetch("/api/research/ebay", { method: "POST", body: JSON.stringify({ q, ...(gtin ? { gtin } : {}) }) });
      const j = await r.json();
      if (!r.ok) patch(key, { loading: false, ebayErr: j.error || "eBay search failed" });
      else patch(key, { loading: false, ebay: j });
    } catch { patch(key, { loading: false, ebayErr: "Network error" }); }
  }

  async function run() {
    const urls = links(text).slice(0, 10);
    if (!urls.length || busy) return;
    if (settings.ship <= 0) { setError("Enter your shipping label cost first (it's needed to work out your price)."); return; }
    setError(""); setBusy(true); setRows([]);
    try {
      const r = await fetch("/api/research/amazon", { method: "POST", body: JSON.stringify({ urls }) });
      const j = await r.json();
      if (!r.ok) { setError(j.error || "Couldn't read Amazon."); return; }
      const next: Row[] = (j.results as Amz[]).map((a, i) => ({ key: `${i}-${a.asin ?? a.input}`, amz: a, q: a.title ? searchWords(a.title, a.brand ?? "") : "", loading: !a.error, sold: "", open: false }));
      setRows(next);
      await Promise.all(next.filter((x) => !x.amz?.error).map((x) => checkEbay(x.key, x.q, x.amz?.gtin || undefined)));
    } catch { setError("Network error."); }
    finally { setBusy(false); }
  }

  const inp = "rounded border border-zinc-300 px-2 py-1.5 text-sm bg-white";
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-zinc-200 bg-white p-3 grid grid-cols-3 gap-3 text-xs text-zinc-600">
        <label>Shipping label $<input inputMode="decimal" value={ship} onChange={(e) => { setShip(e.target.value); put("calc:lastShip", e.target.value); }} className={`${inp} w-full mt-1`} placeholder="7.53" /></label>
        <label>Minimum profit $<input inputMode="decimal" value={profit} onChange={(e) => { setProfit(e.target.value); put("research:profit", e.target.value); }} className={`${inp} w-full mt-1`} /></label>
        <label>Max cost per item $<input inputMode="decimal" value={maxCost} onChange={(e) => { setMaxCost(e.target.value); put("research:maxCost", e.target.value); }} className={`${inp} w-full mt-1`} /></label>
      </div>

      <form onSubmit={(e) => { e.preventDefault(); run(); }} className="flex gap-2 items-start">
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} placeholder="Paste up to 10 amazon.com product links, one per line"
          className="flex-1 rounded-lg border border-zinc-300 bg-white px-4 py-3 resize-y" />
        <button disabled={busy || !links(text).length} className="rounded-lg bg-zinc-900 text-white px-5 py-3 disabled:opacity-40">{busy ? "Checking…" : `Check ${Math.min(links(text).length, 10) || ""}`}</button>
      </form>
      <p className="text-xs text-zinc-400">Each product uses 1 Bright Data credit. Nothing is saved or imported. Your price assumes free shipping, like your listings.</p>
      {error && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>}

      <ul className="space-y-3">
        {rows.map((r) => {
          const a = r.amz;
          if (!a || a.error) return <li key={r.key} className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{a?.input.slice(0, 80)}: {a?.error}</li>;
          const our = a.price !== undefined ? priceFor(a.price, settings) : undefined;
          const comp = competitionVerdict(a.price, our, r.ebay?.prices, settings.maxCost);
          const soldNum = r.sold.trim() === "" ? undefined : Math.max(0, Math.floor(n(r.sold)));
          const v = finalVerdict(comp, soldNum);
          const prices = r.ebay?.prices ?? [];
          const q = encodeURIComponent(r.q);
          return (
            <li key={r.key} className="rounded-lg border border-zinc-200 bg-white p-3 space-y-3">
              <div className="flex gap-3">
                {a.image ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={a.image} alt="" className="h-16 w-16 rounded object-cover bg-zinc-100 shrink-0" /> : <div className="h-16 w-16 rounded bg-zinc-100 shrink-0" />}
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium line-clamp-2">{a.title}</p>
                  <p className="text-xs text-zinc-500 mt-0.5">
                    Amazon {money(a.price)}{a.variations && a.variations > 1 && a.maxPrice !== a.price ? ` to ${money(a.maxPrice)} (${a.variations} variations, using the cheapest)` : ""} · your price at ${settings.profit} profit: <b>{money(our)}</b>
                  </p>
                </div>
                <span className={`h-fit shrink-0 rounded-full px-3 py-1 text-xs font-medium ${LEVEL[v.level]}`}>{r.loading ? "…" : LABEL[v.level]}</span>
              </div>

              <p className="text-sm">{r.loading ? "Checking eBay…" : r.ebayErr ? <span className="text-red-600">{r.ebayErr}</span> : v.text}</p>
              {r.ebay && !r.loading && (
                <p className="text-xs text-zinc-500">
                  {r.ebay.byGtin ? "Matched by UPC. " : ""}{r.ebay.total.toLocaleString()} new Buy It Now listings found, {r.ebay.matched} match the search words
                  {prices.length ? ` · lowest ${money(prices[0])} · middle ${money(median(prices))}` : ""}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <input value={r.q} onChange={(e) => patch(r.key, { q: e.target.value })} className={`${inp} flex-1 min-w-48`} aria-label="eBay search words" />
                <button onClick={() => checkEbay(r.key, r.q, undefined)} disabled={r.loading || r.q.trim().length < 2} className="rounded border border-zinc-300 px-2 py-1.5 hover:bg-zinc-50 disabled:opacity-40">Recheck</button>
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
                <a className="underline text-blue-700" target="_blank" rel="noreferrer" href={`https://www.ebay.com/sh/research?marketplace=EBAY-US&keywords=${q}&dayRange=90&tabName=SOLD`}>Product Research (sold, 90 days)</a>
                <a className="underline text-blue-700" target="_blank" rel="noreferrer" href={`https://www.ebay.com/sch/i.html?_nkw=${q}&LH_Sold=1&LH_Complete=1&LH_ItemCondition=1000`}>Sold on eBay</a>
                <a className="underline text-zinc-600" target="_blank" rel="noreferrer" href={a.url}>Amazon page</a>
                <label className="flex items-center gap-1 text-zinc-600">Sold in 90 days:
                  <input inputMode="numeric" value={r.sold} onChange={(e) => patch(r.key, { sold: e.target.value })} className={`${inp} w-16`} placeholder="#" />
                </label>
                {r.ebay && r.ebay.cheapest.length > 0 && <button className="underline text-zinc-600" onClick={() => patch(r.key, { open: !r.open })}>{r.open ? "Hide" : "Show"} cheapest listings</button>}
                {v.level !== "skip" && a.url && <button className="ml-auto rounded bg-zinc-900 text-white px-3 py-1.5" onClick={() => onImport(a.url!)}>Import this</button>}
              </div>

              {r.open && r.ebay && (
                <ul className="text-xs space-y-1 border-t border-zinc-100 pt-2">
                  {r.ebay.cheapest.map((c) => (
                    <li key={c.url} className="flex gap-2"><span className="w-14 shrink-0 font-medium">{money(c.price)}</span><a href={c.url} target="_blank" rel="noreferrer" className="truncate underline text-zinc-600">{c.title}</a><span className="text-zinc-400 shrink-0">{c.seller}</span></li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
