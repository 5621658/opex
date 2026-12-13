"use client";
import { useEffect, useState } from "react";

// Calibrated to a real sale: $54.99 item, free shipping, 10% tax -> order total $60.49, eBay fee $8.84 (14.61% of total).
// Net = price - fee - label - cost, where fee = rate * price * (1 + tax) (eBay charges fees on tax too).
const DEFAULTS = { fee: "14.61", tax: "10", profit: "10" };
const n = (s: string) => { const v = parseFloat(s); return Number.isFinite(v) ? v : 0; };
const money = (v: number) => (v < 0 ? "-" : "") + "$" + Math.abs(v).toFixed(2);
const store = {
  get: (k: string) => { try { return localStorage.getItem(k) ?? undefined; } catch { return undefined; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
};

export default function Calculator({ asin, price, onUse }: { asin: string; price?: string; onUse: (p: string) => void }) {
  const [cost, setCost] = useState(""); const [ship, setShip] = useState("");
  const [fee, setFee] = useState(DEFAULTS.fee); const [tax, setTax] = useState(DEFAULTS.tax); const [profit, setProfit] = useState(DEFAULTS.profit);
  const [custom, setCustom] = useState("");
  const [open, setOpen] = useState(true);

  useEffect(() => {
    setCost(store.get(`calc:${asin}:cost`) ?? ""); setShip(store.get(`calc:${asin}:ship`) ?? "");
    setFee(store.get("calc:fee") ?? DEFAULTS.fee); setTax(store.get("calc:tax") ?? DEFAULTS.tax); setProfit(store.get("calc:profit") ?? DEFAULTS.profit);
    setCustom("");
  }, [asin]);
  const upd = (k: string, set: (v: string) => void) => (v: string) => { set(v); store.set(k, v); };

  const f = n(fee) / 100, t = n(tax) / 100, k = f * (1 + t);
  const base = n(cost) + n(ship);
  const solve = (extra: number) => (k >= 1 ? 0 : (base + extra) / (1 - k));
  const breakEven = solve(0);
  const raw = solve(n(profit));
  let suggested = Math.ceil(raw) - 0.01; if (suggested < raw) suggested += 1;
  const list = custom !== "" ? n(custom) : suggested;
  const feeAmt = k * list, net = list - feeAmt - n(ship) - n(cost);
  const ready = n(cost) > 0;

  const inp = "w-full rounded border border-zinc-300 px-2 py-1.5 text-sm";
  return (
    <div className="rounded-lg border border-zinc-200 p-3 space-y-3">
      <button onClick={() => setOpen(!open)} className="flex w-full items-center justify-between text-sm font-medium">
        <span>Price calculator</span><span className="text-zinc-400">{open ? "−" : "+"}</span>
      </button>
      {open && (<>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs text-zinc-500">
          <label>Your cost<input inputMode="decimal" value={cost} onChange={(e) => upd(`calc:${asin}:cost`, setCost)(e.target.value)} placeholder="37.34" className={inp} /></label>
          <label>Shipping label<input inputMode="decimal" value={ship} onChange={(e) => upd(`calc:${asin}:ship`, setShip)(e.target.value)} placeholder="7.53" className={inp} /></label>
          <label>Target profit $<input inputMode="decimal" value={profit} onChange={(e) => upd("calc:profit", setProfit)(e.target.value)} className={inp} /></label>
          <label>eBay fee %<input inputMode="decimal" value={fee} onChange={(e) => upd("calc:fee", setFee)(e.target.value)} className={inp} /></label>
          <label>Sales tax %<input inputMode="decimal" value={tax} onChange={(e) => upd("calc:tax", setTax)(e.target.value)} className={inp} /></label>
        </div>
        {ready ? (
          <div className="space-y-2 text-sm">
            <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
              <div>List at <span className="text-2xl font-semibold">{money(suggested)}</span> <span className="text-zinc-500">for {money(n(profit))} profit</span></div>
              <div className="text-zinc-500">Break-even {money(breakEven)}</div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="text-xs text-zinc-500">Or try a price <input inputMode="decimal" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder={suggested.toFixed(2)} className="ml-1 w-24 rounded border border-zinc-300 px-2 py-1 text-sm text-zinc-900" /></label>
              <span className="text-zinc-600">fees {money(feeAmt)} · label {money(n(ship))} · cost {money(n(cost))} → <b className={net < 0 ? "text-red-700" : "text-emerald-700"}>net {money(net)}</b>{n(cost) > 0 && <> ({((net / n(cost)) * 100).toFixed(0)}% return)</>}</span>
            </div>
            <div className="flex items-center gap-3">
              <button onClick={() => onUse(list.toFixed(2))} disabled={list <= 0} className="rounded-lg bg-zinc-900 text-white px-3 py-1.5 text-xs disabled:opacity-40">Use {money(list)} in draft file</button>
              {price && <span className="text-xs text-zinc-500">Draft file price: {money(n(price))} <button onClick={() => onUse("")} className="underline">clear</button></span>}
            </div>
            <p className="text-xs text-zinc-400">Assumes free shipping to the buyer. Fee rate is taken from your last sale ($8.84 on a $60.49 order total, tax included), so it&apos;s an estimate. Check it against a few sales.</p>
          </div>
        ) : <p className="text-xs text-zinc-500">Enter your cost to see what to list at.</p>}
      </>)}
    </div>
  );
}
