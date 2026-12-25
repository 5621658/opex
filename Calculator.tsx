"use client";
import { useEffect, useRef, useState } from "react";
import type { Variation } from "@/lib/types";
import { DEFAULT_BUY_TAX, readBuyTax } from "@/lib/tax";

// Calibrated to a real sale: $54.99 item, free shipping, 10% tax -> order total $60.49, eBay fee $8.84 (14.61% of total).
// Net = price - fee - label - cost, where fee = rate * price * (1 + tax) (eBay charges fees on tax too).
const DEFAULTS = { fee: "14.61", tax: "10", profit: "10", extra: DEFAULT_BUY_TAX };
const n = (s: string) => { const v = parseFloat(s); return Number.isFinite(v) ? v : 0; };
const money = (v: number) => (v < 0 ? "-" : "") + "$" + Math.abs(v).toFixed(2);
const store = {
  get: (k: string) => { try { return localStorage.getItem(k) ?? undefined; } catch { return undefined; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
};

type Props = { asin: string; price?: string; onUse: (p: string) => void; variations: Variation[]; amazonPrice?: number; onApplyVariations: (prices: (string | undefined)[]) => void };

export default function Calculator({ asin, price, onUse, variations, amazonPrice, onApplyVariations }: Props) {
  const [cost, setCost] = useState(""); const [ship, setShip] = useState("");
  const [fee, setFee] = useState(DEFAULTS.fee); const [tax, setTax] = useState(DEFAULTS.tax); const [profit, setProfit] = useState(DEFAULTS.profit); const [extra, setExtra] = useState(DEFAULTS.extra);
  const [custom, setCustom] = useState("");
  const [open, setOpen] = useState(true);

  useEffect(() => {
    setCost(store.get(`calc:${asin}:cost`) ?? ""); setShip(store.get(`calc:${asin}:ship`) ?? store.get("calc:lastShip") ?? "");
    setFee(store.get("calc:fee") ?? DEFAULTS.fee); setTax(store.get("calc:tax") ?? DEFAULTS.tax);
    setProfit(store.get("calc:profit") ?? DEFAULTS.profit); setExtra(readBuyTax());
    setCustom("");
  }, [asin]);
  const upd = (k: string, set: (v: string) => void) => (v: string) => { set(v); store.set(k, v); };

  const f = n(fee) / 100, t = n(tax) / 100, k = f * (1 + t);
  const extraF = 1 + n(extra) / 100;
  const solve = (c: number, profitWanted: number) => (k >= 1 ? 0 : (c + n(ship) + profitWanted) / (1 - k));
  const round99 = (raw: number) => { let s = Math.ceil(raw) - 0.01; if (s < raw) s += 1; return s; };

  // cost you typed, else Amazon's price (plus your extra %)
  const effCost = n(cost) > 0 ? n(cost) : amazonPrice ? amazonPrice * extraF : 0;
  const breakEven = solve(effCost, 0);
  const suggested = round99(solve(effCost, n(profit)));
  const list = custom !== "" ? n(custom) : suggested;
  const feeAmt = k * list, net = list - feeAmt - n(ship) - effCost;
  const ready = effCost > 0;

  // Variation mode: Amazon prices differ between variations, so each one gets its own list price.
  const known = variations.map((v) => v.price).filter((x): x is number => typeof x === "number");
  const varMode = variations.length > 1 && new Set(known).size > 1;
  const varPrices = variations.map((v) => {
    const c = typeof v.price === "number" ? v.price * extraF : effCost;
    return c > 0 ? round99(solve(c, n(profit))) : undefined;
  });
  const priced = varPrices.filter((x): x is number => x !== undefined);
  const noAmazonPrice = variations.filter((v) => typeof v.price !== "number").length;
  const unpriced = varPrices.filter((x) => x === undefined).length;

  // Fill prices automatically the first time a product opens with no prices set (needs a shipping label cost).
  const auto = useRef("");
  useEffect(() => {
    if (auto.current === asin || n(ship) <= 0) return;
    if (varMode) {
      if (variations.some((v) => v.listPrice)) { auto.current = asin; return; }
      if (priced.length) { auto.current = asin; onApplyVariations(varPrices.map((x) => x?.toFixed(2))); }
    } else if (effCost > 0) {
      auto.current = asin; if (!price) onUse(suggested.toFixed(2));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asin, ship, effCost, varMode, priced.length]);

  const inp = "w-full rounded border border-zinc-300 px-2 py-1.5 text-sm";
  return (
    <div className="rounded-lg border border-zinc-200 p-3 space-y-3">
      <button onClick={() => setOpen(!open)} className="flex w-full items-center justify-between text-sm font-medium">
        <span>Price calculator</span><span className="text-zinc-400">{open ? "−" : "+"}</span>
      </button>
      {open && (<>
        <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-xs text-zinc-500">
          <label>{varMode ? "Your cost (if no Amazon price)" : "Your cost"}<input inputMode="decimal" value={cost} onChange={(e) => upd(`calc:${asin}:cost`, setCost)(e.target.value)} placeholder={effCost ? effCost.toFixed(2) : "37.34"} className={inp} /></label>
          <label>Shipping label<input inputMode="decimal" value={ship} onChange={(e) => { upd(`calc:${asin}:ship`, setShip)(e.target.value); store.set("calc:lastShip", e.target.value); }} placeholder="7.53" className={inp} /></label>
          <label>Target profit $<input inputMode="decimal" value={profit} onChange={(e) => upd("calc:profit", setProfit)(e.target.value)} className={inp} /></label>
          <label>eBay fee %<input inputMode="decimal" value={fee} onChange={(e) => upd("calc:fee", setFee)(e.target.value)} className={inp} /></label>
          <label>Sales tax %<input inputMode="decimal" value={tax} onChange={(e) => upd("calc:tax", setTax)(e.target.value)} className={inp} /></label>
          <label title="What you pay on top of the store's price. Texas sales tax in Sugar Land is 8.25%. Set 0 if you buy tax-exempt.">Sales tax + extras on cost %<input inputMode="decimal" value={extra} onChange={(e) => upd("calc:extra", setExtra)(e.target.value)} className={inp} /></label>
        </div>

        {varMode ? (
          <div className="space-y-2 text-sm">
            <p>Amazon prices differ across variations. Each one is priced from its own Amazon price{n(extra) ? ` (+${n(extra)}%)` : ""}.</p>
            {priced.length > 0 && (
              <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
                <div>List at <span className="text-2xl font-semibold">{money(Math.min(...priced))}{Math.max(...priced) !== Math.min(...priced) ? ` – ${money(Math.max(...priced))}` : ""}</span> <span className="text-zinc-500">for {money(n(profit))} profit each</span></div>
              </div>
            )}
            {noAmazonPrice > 0 && (
              <p className="text-xs text-amber-700">
                Amazon showed no price for {noAmazonPrice} of {variations.length} variations{unpriced ? `, and ${unpriced} of those have no cost to use. Enter your cost above` : effCost > 0 ? `. They use ${n(cost) > 0 ? "your cost" : "the Amazon price"} of ${money(effCost)}` : ""}. Check those rows in the table.
              </p>
            )}
            <div className="flex items-center gap-3">
              <button onClick={() => onApplyVariations(varPrices.map((x) => x?.toFixed(2)))} disabled={!priced.length} className="rounded-lg bg-zinc-900 text-white px-3 py-1.5 text-xs disabled:opacity-40">Apply to all {variations.length} variations</button>
              <span className="text-xs text-zinc-500">You can still change any price in the table.</span>
            </div>
          </div>
        ) : ready ? (
          <div className="space-y-2 text-sm">
            <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
              <div>List at <span className="text-2xl font-semibold">{money(suggested)}</span> <span className="text-zinc-500">for {money(n(profit))} profit</span></div>
              <div className="text-zinc-500">Break-even {money(breakEven)}</div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="text-xs text-zinc-500">Or try a price <input inputMode="decimal" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder={suggested.toFixed(2)} className="ml-1 w-24 rounded border border-zinc-300 px-2 py-1 text-sm text-zinc-900" /></label>
              <span className="text-zinc-600">fees {money(feeAmt)} · label {money(n(ship))} · cost {money(effCost)} → <b className={net < 0 ? "text-red-700" : "text-emerald-700"}>net {money(net)}</b>{effCost > 0 && <> ({((net / effCost) * 100).toFixed(0)}% return)</>}</span>
            </div>
            <div className="flex items-center gap-3">
              <button onClick={() => onUse(list.toFixed(2))} disabled={list <= 0} className="rounded-lg bg-zinc-900 text-white px-3 py-1.5 text-xs disabled:opacity-40">Use {money(list)} in draft file</button>
              {price && <span className="text-xs text-zinc-500">Draft file price: {money(n(price))} <button onClick={() => onUse("")} className="underline">clear</button></span>}
            </div>
          </div>
        ) : (
          <p className="text-xs text-zinc-500">
            Enter your cost to see what to list at.
            {amazonPrice ? <> Amazon price is {money(amazonPrice)}. <button className="underline" onClick={() => upd(`calc:${asin}:cost`, setCost)((amazonPrice * extraF).toFixed(2))}>Use it as my cost</button></> : null}
          </p>
        )}
        <p className="text-xs text-zinc-400">Assumes free shipping to the buyer. Fee rate is taken from your last sale ($8.84 on a $60.49 order total, tax included), so it&apos;s an estimate. Check it against a few sales.</p>
      </>)}
    </div>
  );
}
