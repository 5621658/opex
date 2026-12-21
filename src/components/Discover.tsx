"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { emptyLearn, evaluate, learnFrom, skipReason, type Demand, type Learn, type Match, type Money, type Opportunity } from "@/lib/discover";

type Example = { title: string; price: number; url: string; seller: string; sold?: number };
type Cluster = {
  id: string; label: string; tokens: string[]; model: string[]; image: string; catName: string; path?: string;
  listings: number; sellers: number; prices: { min: number; p25: number; median: number; max: number };
  demand: Demand; amazonQuery: string; examples: Example[];
};
type Leaf = { id: string; name: string; path: string; total: number };
type Scan = { leaves: Leaf[]; scanned: number; products: number; diag: { asked: number; answered: number; withSold: number; firstError: string | null; rootsFailed: string[]; searchErrors: number }; clusters: Cluster[] };
type Matched = { c: Cluster; match: Match };
type Result = Matched & { opp?: Opportunity; skip?: string };

const get = (k: string) => { try { return localStorage.getItem(k) ?? undefined; } catch { return undefined; } };
const put = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };
const num = (s: string | undefined, d = 0) => { const v = parseFloat(s ?? ""); return Number.isFinite(v) ? v : d; };
const usd = (v: number) => (v < 0 ? "-$" : "$") + Math.abs(v).toFixed(2);
const BATCH = 10;   // eBay leads that get an Amazon lookup at a time (about 3 Bright Data credits each)

const BADGE = { Strong: "bg-emerald-100 text-emerald-800", Maybe: "bg-amber-100 text-amber-800", Weak: "bg-zinc-100 text-zinc-600", Skip: "bg-red-100 text-red-800" } as const;

export default function Discover({ onImport }: { onImport: (url: string) => void }) {
  const [ship, setShip] = useState(""); const [minProfit, setMinProfit] = useState("15"); const [maxCost, setMaxCost] = useState("60");
  const [exclude, setExclude] = useState("");
  const [fProfit, setFProfit] = useState(""); const [fRoi, setFRoi] = useState(""); const [fUnits, setFUnits] = useState(""); const [fSellers, setFSellers] = useState(""); const [fRisk, setFRisk] = useState("any");
  const [busy, setBusy] = useState(""); const [error, setError] = useState("");
  const [seen, setSeen] = useState<string[]>([]);
  const [leaves, setLeaves] = useState<Leaf[]>([]); const [diag, setDiag] = useState<Scan["diag"] | null>(null); const [scanned, setScanned] = useState({ listings: 0, products: 0 });
  const [pool, setPool] = useState<Cluster[]>([]);            // eBay products with sold evidence, waiting for an Amazon price
  const [done, setDone] = useState<Set<string>>(new Set());   // pool ids already looked up on Amazon
  const [results, setResults] = useState<Matched[]>([]); const [open, setOpen] = useState<string>("");
  const [dropped, setDropped] = useState<{ label: string; why: string }[]>([]);
  const [dismissed, setDismissed] = useState<string[]>([]); const [saved, setSaved] = useState<string[]>([]); const [savedOnly, setSavedOnly] = useState(false);
  const [credits, setCredits] = useState(0);
  const [learn, setLearn] = useState<Learn>(emptyLearn()); const learnRef = useRef<Learn>(emptyLearn()); const [saveCr, setSaveCr] = useState(0);
  const monthKey = `discover:credits:${new Date().toISOString().slice(0, 7)}`;
  const addCredits = (n: number) => { const v = num(get(monthKey), 0) + n; put(monthKey, String(v)); setCredits(v); };

  useEffect(() => {
    setShip(get("calc:lastShip") ?? ""); setMinProfit(get("research:profit") ?? "15"); setMaxCost(get("research:maxCost") ?? "60");
    setExclude(get("discover:exclude") ?? "");
    try { setSeen(JSON.parse(get("discover:seen") ?? "[]")); } catch { /* ignore */ }
    try { const p = JSON.parse(get("discover:prefs") ?? "{}"); setDismissed(p.dismissed ?? []); setSaved(p.saved ?? []); } catch { /* ignore */ }
    setCredits(num(get(`discover:credits:${new Date().toISOString().slice(0, 7)}`), 0));
    try { const l = JSON.parse(get("discover:learn") ?? "null"); if (l?.leaf) { learnRef.current = l; setLearn(l); } } catch { /* ignore */ }
    setSaveCr(num(get(`discover:savedcr:${new Date().toISOString().slice(0, 7)}`), 0));
  }, []);

  // keep the list between visits
  const loaded = useRef(false);
  useEffect(() => {
    try { const j = JSON.parse(get("discover:state") ?? "null"); if (j) { setPool(j.pool ?? []); setDone(new Set(j.done ?? [])); setResults(j.results ?? []); setDropped(j.dropped ?? []); } } catch { /* ignore */ }
    loaded.current = true;
  }, []);
  useEffect(() => {
    if (!loaded.current) return;
    put("discover:state", JSON.stringify({ pool: pool.slice(0, 120), done: [...done].slice(-400), results: results.slice(0, 40), dropped: dropped.slice(-60) }));
  }, [pool, done, results, dropped]);

  useEffect(() => { if (loaded.current) put("discover:prefs", JSON.stringify({ dismissed: dismissed.slice(-500), saved: saved.slice(-200) })); }, [dismissed, saved]);

  const money: Money = { ship: num(ship), fee: num(get("calc:fee"), 14.61), tax: num(get("calc:tax"), 10), extra: num(get("calc:extra"), 0), minProfit: num(minProfit, 15), maxCost: num(maxCost, 60) };
  const excluded = exclude.toLowerCase().split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
  const isExcluded = (title: string) => excluded.some((x) => title.toLowerCase().includes(x));
  // the most you could pay on Amazon and still make your minimum profit at the price eBay buyers are paying
  const afford = (c: Cluster) => { const k = (money.fee / 100) * (1 + money.tax / 100); return (c.prices.p25 * (1 - k) - money.ship - money.minProfit) / (1 + money.extra / 100); };
  // Which eBay prices are worth looking at comes from your own numbers. Fees, the label and your minimum profit are mostly fixed costs, so on a cheap
  // item they eat nearly everything: at an eBay price of $40 you'd have to buy for about $10. So the low end is the price where a cost of
  // 55% of it still leaves your minimum profit. The high end is four times your cost cap (far above that is usually a different product).
  const range = (() => { const k = (money.fee / 100) * (1 + money.tax / 100); return { lo: Math.max(20, Math.ceil((money.minProfit + money.ship) / (1 - k - 0.55) / 5) * 5), hi: Math.ceil(money.maxCost * 4) }; })();
  // which leads to look up first: sells often, few sellers, and the eBay price leaves room to buy under your cost cap
  const leadValue = (c: Cluster) => (c.demand.perMonth / (c.sellers + 1)) * Math.min(1, Math.max(0, afford(c)) / (money.maxCost * 0.8)) * (c.demand.gtin || c.model.length ? 1.3 : 1);   // a UPC or model number is an exact match, so those leads are worth more
  const saveKey = `discover:savedcr:${new Date().toISOString().slice(0, 7)}`;
  const waiting = useMemo(() => pool.filter((c) => !done.has(c.id)), [pool, done]);

  async function post(url: string, body: unknown) {
    const r = await fetch(url, { method: "POST", body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
    return j;
  }

  /** Look up the next batch of eBay leads on Amazon, work out the profit, and add the good ones to the list. */
  async function sourceNext(candidates: Cluster[], doneNow: Set<string>): Promise<number> {
    const drop: { label: string; why: string }[] = [];
    const lead: Cluster[] = []; let learnNow = learnRef.current; let skippedFree = 0;
    for (const c of [...candidates].sort((a, b) => leadValue(b) - leadValue(a))) {
      if (doneNow.has(c.id)) continue;
      if (lead.length >= BATCH) break;
      if (c.demand.perMonth < 1 || c.demand.soldTotal < 3) { drop.push({ label: c.label, why: `Only ${c.demand.soldTotal} sold (about ${c.demand.perMonth.toFixed(1)} a month) in the listings checked: too slow.` }); doneNow.add(c.id); continue; }
      if (isExcluded(c.label)) { drop.push({ label: c.label, why: "On your exclude list." }); doneNow.add(c.id); continue; }
      const a = afford(c);
      if (a < 10) { drop.push({ label: c.label, why: `eBay buyers pay about $${c.prices.p25.toFixed(0)}; after fees and shipping you'd need to buy it for under $${Math.max(0, a).toFixed(0)} to make $${money.minProfit}.` }); doneNow.add(c.id); continue; }
      const sk = skipReason(learnNow, c, money.maxCost);   // what earlier dropped leads taught us: don't spend credits on leads that look like them
      if (sk) { drop.push({ label: c.label, why: sk }); doneNow.add(c.id); skippedFree++; continue; }
      lead.push(c);
    }
    let matched: Matched[] = [];
    if (lead.length) {
      setBusy(`Finding the Amazon product for ${lead.length} leads (about ${lead.length * 3} Bright Data credits)…`);
      const src = await post("/api/discover/source", { clusters: lead.map((c) => ({ id: c.id, query: c.amazonQuery, label: c.label, path: c.path, tokens: c.tokens, model: c.model, gtin: c.demand.gtin })) });
      const rs = src.results as { id: string; match: Match | null; why: string | null }[];
      if (typeof src.credits === "number") addCredits(src.credits);
      for (const c of lead) {
        const r = rs.find((x) => x.id === c.id);
        // learn from every lookup: did eBay's product exist on Amazon at all? and how does Amazon's price compare to eBay's for exact (UPC / model) matches?
        const exact = r?.match && r.match.how !== "title" && r.match.price ? r.match.price / Math.max(1, c.prices.p25) : undefined;
        learnNow = learnFrom(learnNow, c, !!r?.match, exact);
        if (r?.match) matched.push({ c, match: r.match });
        else drop.push({ label: c.label, why: r?.why ? `No usable Amazon match. Closest result rejected: ${r.why}` : "No matching product found on Amazon." });
        doneNow.add(c.id);
      }
    }
    // results keep the raw match, and profit is worked out at display time, so changing your label cost or minimum profit updates the list instantly
    const goodNow = matched.filter((x) => { const o = evaluate(x.c, x.c.demand, x.match, money); return !("skip" in o) && o.net >= money.minProfit; }).length;
    learnRef.current = learnNow; setLearn(learnNow); put("discover:learn", JSON.stringify(learnNow));
    if (skippedFree) { const v = num(get(saveKey), 0) + skippedFree * 3; put(saveKey, String(v)); setSaveCr(v); }
    setDone(new Set(doneNow));
    setResults((prev) => [...prev.filter((p) => !matched.some((m) => m.c.id === p.c.id)), ...matched].slice(-60));
    setDropped((prev) => [...prev, ...drop].slice(-80));
    return goodNow;
  }

  async function discover() {
    if (busy) return;
    if (money.ship <= 0) { setError("Enter your shipping label cost first (it's needed to work out profit)."); return; }
    setError(""); setOpen("");
    put("discover:exclude", exclude); put("research:profit", minProfit); put("research:maxCost", maxCost);
    try {
      setBusy("Picking new eBay categories, reading their listings and asking eBay for sold counts. This takes about a minute…");
      const s: Scan = await post("/api/discover/scan", { leaves: 24, seen, minPrice: range.lo, maxPrice: range.hi });
      const nextSeen = [...new Set([...seen, ...s.leaves.map((l) => l.id)])].slice(-1500);
      setSeen(nextSeen); put("discover:seen", JSON.stringify(nextSeen));
      setLeaves(s.leaves); setDiag(s.diag); setScanned((p) => ({ listings: p.listings + s.scanned, products: p.products + s.products }));
      const merged = [...pool, ...s.clusters].sort((a, b) => b.demand.perMonth / (b.sellers + 1) - a.demand.perMonth / (a.sellers + 1));
      setPool(merged);
      // keep looking up leads (up to 2 batches, about 60 credits) until there are at least 5 good results on the list
      const doneNow = new Set(done); let found = good.length;
      for (let i = 0; i < 2 && found < 5; i++) {
        if (!merged.some((c) => !doneNow.has(c.id))) break;
        found += await sourceNext(merged, doneNow);
      }
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(""); }
  }

  async function checkMore() {
    if (busy || !waiting.length) return;
    setError("");
    try { await sourceNext(waiting, new Set(done)); } catch (e) { setError((e as Error).message); } finally { setBusy(""); }
  }

  const moneyKey = JSON.stringify(money);
  const evaluated: Result[] = useMemo(() => {
    const best = new Map<string, Result>();
    for (const x of results) {
      const o = evaluate(x.c, x.c.demand, x.match, money);
      const r: Result = "skip" in o ? { ...x, skip: o.skip } : { ...x, opp: o };
      const k = x.match.asin; const old = best.get(k);
      if (!old || (r.opp?.score ?? -1) > (old.opp?.score ?? -1)) best.set(k, r);   // the same Amazon product found twice: keep the better one
    }
    return [...best.values()];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [results, moneyKey]);
  const keyOf = (r: { match?: Match | null; c: Cluster }) => r.match?.asin ?? r.c.id;
  const good = useMemo(() => evaluated.filter((r) => r.opp && r.opp.net >= money.minProfit).sort((a, b) => b.opp!.score - a.opp!.score),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [evaluated, moneyKey]);
  const belowMin = useMemo(() => evaluated.filter((r) => !good.includes(r)).map((r) => ({ label: r.c.label, why: r.skip ?? `Amazon costs ${usd(r.opp!.cost)} but eBay pays about ${usd(r.opp!.sell)}, so profit would be only ${usd(r.opp!.net)} (you want $${money.minProfit}).` })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [evaluated, good, moneyKey]);
  const shown = useMemo(() => good.filter((r) => {
    const o = r.opp!;
    if (dismissed.includes(keyOf(r))) return false;
    if (savedOnly && !saved.includes(keyOf(r))) return false;
    if (fProfit && o.net < num(fProfit)) return false;
    if (fRoi && o.roi * 100 < num(fRoi)) return false;
    if (fUnits && r.c.demand.perMonth < num(fUnits)) return false;
    if (fSellers && r.c.sellers > num(fSellers)) return false;
    if (fRisk !== "any" && o.risk !== fRisk) return false;
    return true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [good, fProfit, fRoi, fUnits, fSellers, fRisk, dismissed, saved, savedOnly]);

  const inp = "rounded border border-zinc-300 px-2 py-1.5 text-sm bg-white";
  const d = diag;
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-zinc-200 bg-white p-3 space-y-3">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-xs text-zinc-600">
          <label>Shipping label $<input inputMode="decimal" value={ship} onChange={(e) => { setShip(e.target.value); put("calc:lastShip", e.target.value); }} className={`${inp} w-full mt-1`} placeholder="7.53" /></label>
          <label>Min profit $<input inputMode="decimal" value={minProfit} onChange={(e) => setMinProfit(e.target.value)} className={`${inp} w-full mt-1`} /></label>
          <label>Max cost on Amazon $<input inputMode="decimal" value={maxCost} onChange={(e) => setMaxCost(e.target.value)} className={`${inp} w-full mt-1`} /></label>
          <label>Never show (brands or words)<input value={exclude} onChange={(e) => setExclude(e.target.value)} className={`${inp} w-full mt-1`} placeholder="apple, nike" /></label>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button onClick={discover} disabled={!!busy} className="rounded bg-zinc-900 px-4 py-2 text-sm text-white disabled:opacity-50">{busy ? "Working…" : results.length || pool.length ? "Discover more (new categories)" : "Discover opportunities"}</button>
          {waiting.length > 0 && !busy && <button onClick={checkMore} className="rounded border border-zinc-300 px-3 py-2 text-sm">Check the next {Math.min(BATCH, waiting.length)} leads on Amazon <span className="text-zinc-500">({waiting.length} waiting)</span></button>}
          <span className="text-xs text-zinc-500">{busy || `You don't enter anything. Opex picks categories, finds what sells on eBay ($${range.lo}–$${range.hi}, worked out from your numbers), then finds where to buy it. A run uses about 30 to 60 Bright Data credits (Discover has used about ${credits} this month, of 5,000 free).${saveCr ? ` Skipping leads that look like ones that already failed has saved about ${saveCr}.` : ""}`}</span>
        </div>
        {error && <p className="text-sm text-red-700">{error}</p>}
      </div>

      {d && (
        <div className={`rounded-lg border p-3 text-xs ${d.withSold === 0 ? "border-red-200 bg-red-50 text-red-800" : "border-zinc-200 bg-white text-zinc-600"}`}>
          <p>Last run: read {leaves.length} categories ({leaves.slice(0, 12).map((l) => l.name).join(", ")}{leaves.length > 12 ? "…" : ""}). Total so far: {scanned.listings} eBay listings in {scanned.products} products.</p>
          <p className="mt-1">Asked eBay for the sold count of {d.asked} listings: <b>{d.withSold} came back with a number</b>.</p>
          {d.withSold === 0 && <p className="mt-1">eBay isn&apos;t giving sold counts, so I can&apos;t rank by sales{d.firstError ? ` (eBay said: ${d.firstError})` : ""}. Tell me and we&apos;ll switch to a workaround.</p>}
          {d.withSold > 0 && d.withSold < d.asked / 2 && <p className="mt-1">Many listings hide their sold count, so sales figures below are a floor, not the full picture.</p>}
          {d.rootsFailed.length > 0 && <p className="mt-1">Couldn&apos;t read these eBay departments: {d.rootsFailed.join(", ")}.</p>}
        </div>
      )}

      {good.length > 0 && (
        <div className="rounded-lg border border-zinc-200 bg-white p-3 grid grid-cols-2 gap-3 sm:grid-cols-6 text-xs text-zinc-600">
          <label>Net profit at least $<input inputMode="decimal" value={fProfit} onChange={(e) => setFProfit(e.target.value)} className={`${inp} w-full mt-1`} /></label>
          <label>ROI at least %<input inputMode="decimal" value={fRoi} onChange={(e) => setFRoi(e.target.value)} className={`${inp} w-full mt-1`} /></label>
          <label>Sales a month at least<input inputMode="decimal" value={fUnits} onChange={(e) => setFUnits(e.target.value)} className={`${inp} w-full mt-1`} /></label>
          <label>Sellers at most<input inputMode="numeric" value={fSellers} onChange={(e) => setFSellers(e.target.value)} className={`${inp} w-full mt-1`} /></label>
          <label className="flex items-end gap-2 pb-1"><input type="checkbox" checked={savedOnly} onChange={(e) => setSavedOnly(e.target.checked)} />Saved only ({saved.length})</label>
          <label>Risk<select value={fRisk} onChange={(e) => setFRisk(e.target.value)} className={`${inp} w-full mt-1`}><option value="any">Any</option><option>Low</option><option>Medium</option><option>High</option></select></label>
        </div>
      )}

      {shown.map(({ c, match: m, opp: o }) => {
        const op = o!; const key = c.id;
        return (
          <div key={key} className="rounded-lg border border-zinc-200 bg-white p-3 space-y-2">
            <div className="flex gap-3">
              <div className="flex shrink-0 gap-2">
                {c.image && <figure className="text-center text-[10px] text-zinc-400">{/* eslint-disable-next-line @next/next/no-img-element */}<img src={c.image} alt="eBay listing" className="h-20 w-20 rounded object-contain bg-zinc-50" />eBay</figure>}
                {m?.image && <figure className="text-center text-[10px] text-zinc-400">{/* eslint-disable-next-line @next/next/no-img-element */}<img src={m.image} alt="Amazon item" className="h-20 w-20 rounded object-contain bg-zinc-50" />Amazon</figure>}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-sm font-medium text-zinc-900 truncate" title={c.label}>{c.label}</p>
                  <span className={`shrink-0 rounded px-2 py-0.5 text-xs ${BADGE[op.verdict]}`}>{op.verdict} · {op.score}</span>
                </div>
                <p className="text-xs text-zinc-500 truncate">{c.model.length ? `Model ${c.model[0].toUpperCase()} · ` : ""}{(c.path || c.catName).slice(0, 90)}</p>
                {m && <p className="text-xs text-zinc-600 truncate" title={m.title}>Amazon: {m.title}{m.bought ? ` · ${m.bought}` : ""}</p>}
                <div className="mt-1 grid grid-cols-2 gap-x-4 gap-y-0.5 text-xs sm:grid-cols-4">
                  <span>Buy on Amazon <b>{usd(op.cost)}</b> <i className="text-zinc-400">(Amazon)</i></span>
                  <span>Sell for about <b>{usd(op.sell)}</b> <i className="text-zinc-400">(estimated)</i></span>
                  <span>Net profit <b className={op.net >= money.minProfit ? "text-emerald-700" : "text-red-700"}>{usd(op.net)}</b> <i className="text-zinc-400">(estimated)</i></span>
                  <span>Margin {(op.margin * 100).toFixed(0)}% · ROI {(op.roi * 100).toFixed(0)}%</span>
                  <span>Sold on eBay <b>{c.demand.soldTotal}</b> <i className="text-zinc-400">(eBay count, {c.demand.withSold} listing{c.demand.withSold === 1 ? "" : "s"})</i></span>
                  <span>About {c.demand.perMonth.toFixed(1)} a month <i className="text-zinc-400">(at least)</i></span>
                  <span>{c.sellers} seller{c.sellers === 1 ? "" : "s"}, {c.listings} listing{c.listings === 1 ? "" : "s"}</span>
                  <span>≈ ${op.monthlyProfit.toFixed(0)} a month for you{op.daysPerSale ? `, a sale every ~${Math.round(op.daysPerSale)} days` : ""}</span>
                </div>
              </div>
            </div>
            {op.flags.length > 0 && <ul className="text-xs space-y-0.5">{op.flags.map((f, i) => <li key={i} className={f.level === "warn" ? "text-amber-700" : "text-zinc-500"}>{f.level === "warn" ? "⚠ " : "• "}{f.text}</li>)}</ul>}
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <button onClick={() => setOpen(open === key ? "" : key)} className="underline text-zinc-700">{open === key ? "Hide research" : "Why this score / see the research"}</button>
              {m && <a href={m.url} target="_blank" rel="noreferrer" className="underline text-zinc-700">Amazon page</a>}
              <a href={`https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(c.amazonQuery)}&LH_Sold=1&LH_Complete=1&LH_ItemCondition=1000`} target="_blank" rel="noreferrer" className="underline text-zinc-700">Sold on eBay</a>
              <a href={`https://www.ebay.com/sh/research?marketplace=EBAY-US&keywords=${encodeURIComponent(c.amazonQuery)}&dayRange=90&tabName=SOLD`} target="_blank" rel="noreferrer" className="underline text-zinc-700">Product Research (90 days)</a>
              {m && <button onClick={() => onImport(m.url)} className="rounded bg-zinc-900 px-2.5 py-1 text-white">Import this</button>}
              <button onClick={() => setSaved((p) => (p.includes(keyOf({ c, match: m, opp: o } as Result)) ? p.filter((x) => x !== keyOf({ c, match: m, opp: o } as Result)) : [...p, keyOf({ c, match: m, opp: o } as Result)]))} className="underline text-zinc-700">{saved.includes(keyOf({ c, match: m, opp: o } as Result)) ? "★ Saved" : "☆ Save"}</button>
              <button onClick={() => setDismissed((p) => [...p, keyOf({ c, match: m, opp: o } as Result)])} className="underline text-zinc-500">Not interested</button>
              {m?.brand && <button onClick={() => { const b = m.brand.toLowerCase(); if (!excluded.includes(b)) { const next = exclude ? `${exclude}, ${b}` : b; setExclude(next); put("discover:exclude", next); } setDismissed((p) => [...p, keyOf({ c, match: m, opp: o } as Result)]); }} className="underline text-zinc-500">Never show {m.brand}</button>}
            </div>
            {open === key && (
              <div className="rounded bg-zinc-50 p-3 text-xs space-y-2 text-zinc-700">
                <div><p className="font-medium">Why {op.score}</p><ul className="list-disc pl-4">{op.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul></div>
                <p>Amazon match: {m!.title.slice(0, 110)} ({m!.how === "upc" ? "same UPC, verified" : m!.how === "model" ? "same model number" : "title match only"}). eBay prices run {usd(c.prices.min)} to {usd(c.prices.max)}, median {usd(c.prices.median)}; the price above is the lower quarter so you stay competitive. Fees use your calculator numbers.</p>
                <div><p className="font-medium">eBay listings checked</p><ul className="space-y-0.5">{c.examples.map((e, i) => <li key={i}><a href={e.url} target="_blank" rel="noreferrer" className="underline">{e.title.slice(0, 80)}</a> · {usd(e.price)} · {e.seller}{e.sold !== undefined ? ` · ${e.sold} sold` : " · sold count hidden"}</li>)}</ul></div>
                <p className="text-zinc-500">Sold counts are eBay&apos;s lifetime number for each listing; the monthly rate divides by how long the listing has existed. They are a floor because only some listings were checked. Confirm with Product Research before you buy.</p>
              </div>
            )}
          </div>
        );
      })}

      {d && !busy && good.length === 0 && d.withSold > 0 && (
        <p className="text-sm text-zinc-600">Nothing worth showing yet. {waiting.length ? `${waiting.length} more leads are waiting: use "Check the next leads", or discover more categories.` : "Press Discover more to scan new categories."}</p>
      )}
      {good.length > 0 && shown.length === 0 && <p className="text-sm text-zinc-600">Your filters hide all {good.length} results.</p>}

      {dropped.length + belowMin.length > 0 && (
        <details className="text-xs text-zinc-500"><summary className="cursor-pointer">Looked at but dropped ({dropped.length + belowMin.length})</summary>
          <button className="mb-1 mt-1 underline" onClick={() => { const e = emptyLearn(); learnRef.current = e; setLearn(e); put("discover:learn", JSON.stringify(e)); }}>Forget what it has learned ({Object.keys(learn.leaf).length} categories, {Object.keys(learn.tok).length} words)</button>
          <ul className="mt-2 space-y-1">{[...belowMin, ...dropped].map((x, i) => <li key={i}>{x.label.slice(0, 70)}: {x.why}</li>)}</ul></details>
      )}
    </div>
  );
}
