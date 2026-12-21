"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { emptyLearn, evaluate, learnFrom, normUpc, skipReason, type Demand, type Learn, type Match, type Money, type Opportunity } from "@/lib/discover";
import { confirmDelivery } from "@/lib/delivery";
import { readBuyTax } from "@/lib/tax";

type Example = { title: string; price: number; url: string; seller: string; sold?: number };
type Cluster = {
  id: string; label: string; tokens: string[]; model: string[]; image: string; catName: string; path?: string;
  listings: number; sellers: number; prices: { min: number; p25: number; median: number; max: number; sold?: number };
  demand: Demand; amazonQuery: string; examples: Example[];
};
type Leaf = { id: string; name: string; path: string; total: number };
type Scan = { leaves: Leaf[]; scanned: number; products: number; diag: { asked: number; answered: number; withSold: number; firstError: string | null; rootsFailed: string[]; searchErrors: number }; clusters: Cluster[] };
type Matched = { c: Cluster; match: Match };
type Result = Matched & { opp?: Opportunity; skip?: string };
type Funnel = { at: number; source: string; steps: { label: string; n: number }[]; reasons: { label: string; n: number }[]; firstError?: string | null; lookupErrors?: number; deferred?: number; totalOnSale?: number };
type Status = { bestbuy: boolean; brightdata: boolean; ebay: boolean };

const get = (k: string) => { try { return localStorage.getItem(k) ?? undefined; } catch { return undefined; } };
const put = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };
const num = (s: string | undefined, d = 0) => { const v = parseFloat(s ?? ""); return Number.isFinite(v) ? v : d; };
const usd = (v: number) => (v < 0 ? "-$" : "$") + Math.abs(v).toFixed(2);
const BATCH = 10;                 // eBay leads that get an Amazon UPC lookup at a time (about 1 to 2 Bright Data credits each)
const DAY = 24 * 3600_000;
const today = () => new Date().toISOString().slice(0, 10);
const ago = (t: number) => { const m = Math.max(0, Math.round((Date.now() - t) / 60000)); return m < 2 ? "just now" : m < 90 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };

const BADGE = { Strong: "bg-emerald-100 text-emerald-800", Maybe: "bg-amber-100 text-amber-800", Weak: "bg-zinc-100 text-zinc-600", Skip: "bg-red-100 text-red-800" } as const;
const TIER = {
  verified: { label: "Verified", cls: "bg-emerald-600 text-white" },
  estimated: { label: "Estimated", cls: "bg-amber-500 text-white" },
  speculative: { label: "Speculative", cls: "bg-zinc-400 text-white" },
} as const;
const TIER_RANK = { verified: 0, estimated: 1, speculative: 2 } as const;

export default function Discover({ onImport }: { onImport: (url: string) => void }) {
  const [ship, setShip] = useState(""); const [minProfit, setMinProfit] = useState("15"); const [maxCost, setMaxCost] = useState("60");
  const [exclude, setExclude] = useState("");
  const [fProfit, setFProfit] = useState(""); const [fRoi, setFRoi] = useState(""); const [fUnits, setFUnits] = useState(""); const [fSellers, setFSellers] = useState(""); const [fRisk, setFRisk] = useState("any");
  const [fTier, setFTier] = useState<"verified" | "estimated" | "all">("estimated");
  const [busy, setBusy] = useState(""); const [error, setError] = useState("");
  const [status, setStatus] = useState<Status | null>(null);
  const [seen, setSeen] = useState<string[]>([]);
  const [leaves, setLeaves] = useState<Leaf[]>([]); const [diag, setDiag] = useState<Scan["diag"] | null>(null);
  const [pool, setPool] = useState<Cluster[]>([]);            // eBay products with sold evidence, waiting for an Amazon lookup
  const [done, setDone] = useState<Set<string>>(new Set());   // pool ids already looked up on Amazon
  const [results, setResults] = useState<Matched[]>([]); const [open, setOpen] = useState<string>("");
  const [dropped, setDropped] = useState<{ label: string; why: string }[]>([]);
  const [funnels, setFunnels] = useState<Funnel[]>([]);
  const [bbSeen, setBbSeen] = useState<Record<string, number>>({});   // Best Buy items already checked today
  const [cursor, setCursor] = useState<{ page: number; at: number }>({ page: 1, at: 0 });
  const [dismissed, setDismissed] = useState<string[]>([]); const [saved, setSaved] = useState<string[]>([]); const [savedOnly, setSavedOnly] = useState(false);
  const [credits, setCredits] = useState(0); const [ebayCalls, setEbayCalls] = useState(0);
  const [learn, setLearn] = useState<Learn>(emptyLearn()); const learnRef = useRef<Learn>(emptyLearn()); const [saveCr, setSaveCr] = useState(0);
  const [rechecking, setRechecking] = useState("");
  // delivery rule: where you are, how fast it must arrive, how far you'd drive for pickup, and the sales tax you pay (shared with the Calculator)
  const [zip, setZip] = useState("77498"); const [maxDays, setMaxDays] = useState("3"); const [miles, setMiles] = useState("20"); const [taxPct, setTaxPct] = useState("8.25");
  const [clock, setClock] = useState(() => Date.now());   // ticks every few minutes so "checked 7 hours ago" becomes "check again" without a click
  const [amzNote, setAmzNote] = useState("");
  const [typed, setTyped] = useState<Record<string, string>>({}); const [confirmMsg, setConfirmMsg] = useState<Record<string, string>>({});
  const [deal, setDeal] = useState({ store: "", label: "", upc: "", price: "", ship: "", arrival: "" }); const [dealMsg, setDealMsg] = useState("");
  const monthKey = `discover:credits:${new Date().toISOString().slice(0, 7)}`;
  const saveKey = `discover:savedcr:${new Date().toISOString().slice(0, 7)}`;
  const callKey = `discover:ebaycalls:${today()}`;
  const addCredits = (n: number) => { const v = num(get(monthKey), 0) + n; put(monthKey, String(v)); setCredits(v); };
  const addCalls = (n: number) => { const v = num(get(callKey), 0) + n; put(callKey, String(v)); setEbayCalls(v); };

  useEffect(() => {
    setShip(get("calc:lastShip") ?? ""); setMinProfit(get("research:profit") ?? "15"); setMaxCost(get("research:maxCost") ?? "60");
    setExclude(get("discover:exclude") ?? "");
    setZip(get("discover:zip") ?? "77498"); setMaxDays(get("discover:maxDays") ?? "3"); setMiles(get("discover:miles") ?? "20"); setTaxPct(readBuyTax());
    try { setSeen(JSON.parse(get("discover:seen") ?? "[]")); } catch { /* ignore */ }
    try { const p = JSON.parse(get("discover:prefs") ?? "{}"); setDismissed(p.dismissed ?? []); setSaved(p.saved ?? []); } catch { /* ignore */ }
    setCredits(num(get(monthKey), 0)); setEbayCalls(num(get(callKey), 0)); setSaveCr(num(get(saveKey), 0));
    try { const l = JSON.parse(get("discover:learn") ?? "null"); if (l?.leaf) { learnRef.current = l; setLearn(l); } } catch { /* ignore */ }
    fetch("/api/discover/status").then((r) => (r.ok ? r.json() : null)).then((j) => j && setStatus(j)).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { const t = setInterval(() => setClock(Date.now()), 5 * 60_000); return () => clearInterval(t); }, []);

  // keep the list between visits. Best Buy's terms don't allow keeping their data, so Best Buy items are dropped after a day and a half.
  const loaded = useRef(false);
  useEffect(() => {
    try {
      const j = JSON.parse(get("discover:state") ?? "null");
      if (j) {
        const old = Date.now() - 1.5 * DAY;
        setPool(j.pool ?? []); setDone(new Set(j.done ?? [])); setDropped(j.dropped ?? []); setFunnels((j.funnels ?? []).filter((f: Funnel) => f.at > old));
        setResults((j.results ?? []).filter((x: Matched) => !(x.match?.src === "bestbuy" && (x.match.fetchedAt ?? 0) < old) && !(x.match?.src === "manual" && (x.match.fetchedAt ?? 0) < Date.now() - 3 * DAY)));
        const bs: Record<string, number> = {}; for (const [k, t] of Object.entries(j.bbSeen ?? {})) if ((t as number) > Date.now() - DAY) bs[k] = t as number; setBbSeen(bs);
        if (j.cursor && j.cursor.at > Date.now() - DAY) setCursor(j.cursor);
      }
    } catch { /* ignore */ }
    loaded.current = true;
  }, []);
  useEffect(() => {
    if (!loaded.current) return;
    put("discover:state", JSON.stringify({ pool: pool.slice(0, 120), done: [...done].slice(-400), results: results.slice(0, 50), dropped: dropped.slice(-80), funnels: funnels.slice(0, 4), bbSeen, cursor }));
  }, [pool, done, results, dropped, funnels, bbSeen, cursor]);
  useEffect(() => { if (loaded.current) put("discover:prefs", JSON.stringify({ dismissed: dismissed.slice(-500), saved: saved.slice(-200) })); }, [dismissed, saved]);

  const days = Math.max(0, Math.min(14, Math.round(num(maxDays, 3)))); const radius = Math.max(1, Math.min(100, num(miles, 20)));
  const money: Money = { ship: num(ship), fee: num(get("calc:fee"), 14.61), tax: num(get("calc:tax"), 10), extra: num(taxPct, 8.25), minProfit: num(minProfit, 15), maxCost: num(maxCost, 60), maxDays: days };
  const excluded = exclude.toLowerCase().split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
  const isExcluded = (title: string) => excluded.some((x) => title.toLowerCase().includes(x));
  // the most you could pay and still make your minimum profit at the price eBay buyers are paying
  const afford = (c: Cluster) => { const k = (money.fee / 100) * (1 + money.tax / 100); return (c.prices.p25 * (1 - k) - money.ship - money.minProfit) / (1 + money.extra / 100); };
  // Fees, the label and your minimum profit are mostly fixed costs, so on a cheap item they eat nearly everything. The low end of the eBay price range
  // is the price where a cost of 55% of it still leaves your minimum profit; the high end is four times your cost cap.
  const range = (() => { const k = (money.fee / 100) * (1 + money.tax / 100); return { lo: Math.max(20, Math.ceil((money.minProfit + money.ship) / (1 - k - 0.55) / 5) * 5), hi: Math.ceil(money.maxCost * 4) }; })();
  const leadValue = (c: Cluster) => (c.demand.perMonth / (c.sellers + 1)) * Math.min(1, Math.max(0, afford(c)) / (money.maxCost * 0.8)) * 1.3;
  const waiting = useMemo(() => pool.filter((c) => !done.has(c.id)), [pool, done]);

  async function post(url: string, body: unknown) {
    const r = await fetch(url, { method: "POST", body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
    return j;
  }
  const needShip = () => { if (money.ship <= 0) { setError("Enter your shipping label cost first (it's needed to work out profit)."); return true; } return false; };
  const saveInputs = () => { put("discover:exclude", exclude); put("research:profit", minProfit); put("research:maxCost", maxCost); put("discover:zip", zip); put("discover:maxDays", maxDays); put("discover:miles", miles); };
  const zipOk = () => { if (!/^\d{5}$/.test(zip.trim())) { setError("Enter your 5-digit ZIP code: delivery is checked for where you are."); return false; } return true; };

  // ---------- Source 1: Best Buy sale items -> eBay by UPC (free, exact) ----------
  async function scanBestBuy() {
    if (busy || needShip() || !zipOk()) return;
    setError(""); setOpen(""); saveInputs();
    try {
      setBusy(`Reading Best Buy sale items, checking each on eBay by UPC, then checking which Best Buy stores near ${zip} have it for pickup. About a minute…`);
      const page = cursor.at > Date.now() - DAY ? cursor.page : 1;
      const j = await post("/api/discover/feed", { page, pages: 3, minCost: 8, maxCost: money.maxCost, ship: money.ship, minProfit: money.minProfit, fee: money.fee, tax: money.tax, extra: money.extra, seen: Object.keys(bbSeen), zip: zip.trim(), maxMiles: radius, maxDays: days });
      const found = j.results as Matched[];
      setResults((prev) => [...prev.filter((p) => !found.some((m) => m.c.id === p.c.id)), ...found].slice(-60));
      setDropped((prev) => [...prev, ...(j.dropped as { label: string; why: string }[])].slice(-120));
      const now = Date.now(); setBbSeen((p) => { const n = { ...p }; for (const s of j.checked as string[]) n[s] = now; return n; });
      setCursor({ page: j.nextPage > (j.totalPages || 1) ? 1 : j.nextPage, at: now });
      setFunnels((p) => [{ at: now, source: "Best Buy sales", steps: j.funnel.steps, reasons: j.funnel.reasons, firstError: j.funnel.firstError, lookupErrors: j.funnel.lookupErrors, deferred: j.deferred, totalOnSale: j.totalOnSale }, ...p].slice(0, 4));
      addCalls((j.calls?.ebay ?? 0));
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(""); }
  }

  // ---------- Source 2: eBay best sellers -> Amazon by UPC (uses Bright Data credits) ----------
  /** Look up the next batch of eBay leads on Amazon BY UPC, work out the profit, and add the good ones to the list. */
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
      if (!normUpc(c.demand.gtin)) { drop.push({ label: c.label, why: "The eBay listings don't show a UPC, so there's no exact way to find it on Amazon. Skipped instead of guessing from the title." }); doneNow.add(c.id); continue; }
      const sk = skipReason(learnNow, c, money.maxCost);   // what earlier dropped leads taught us: don't spend credits on leads that look like them
      if (sk) { drop.push({ label: c.label, why: sk }); doneNow.add(c.id); skippedFree++; continue; }
      lead.push(c);
    }
    let matched: Matched[] = [];
    if (lead.length) {
      setBusy(`Looking up ${lead.length} UPCs on Amazon (about ${lead.length} to ${lead.length * 2} Bright Data credits)…`);
      const src = await post("/api/discover/source", { clusters: lead.map((c) => ({ id: c.id, label: c.label, path: c.path, tokens: c.tokens, model: c.model, gtin: c.demand.gtin })) });
      const rs = src.results as { id: string; match: Match | null; why: string | null }[];
      if (typeof src.credits === "number") addCredits(src.credits);
      const dl = src.delivery as { read: number; of: number; fields: Record<string, string>[] } | undefined;
      if (dl && dl.of > 0) {
        const names = [...new Set(dl.fields.flatMap((f) => Object.keys(f)))];
        setAmzNote(dl.read > 0
          ? `Amazon: ${dl.read} of ${dl.of} product pages gave an arrival date. It is for the scraper's location, not your ZIP, so those items still need you to confirm the date Amazon shows for ${zip}.`
          : `Amazon: none of the ${dl.of} product pages gave a readable arrival date${names.length ? ` (delivery-related fields in the data: ${names.join(", ")})` : " (the data had no delivery-related fields)"}. Amazon items stay "not qualified yet" until you confirm the date Amazon shows for ${zip}.`);
      }
      for (const c of lead) {
        const r = rs.find((x) => x.id === c.id);
        // learn from every lookup: did eBay's product exist on Amazon at all? and how does Amazon's price compare to eBay's for exact matches?
        const exact = r?.match && (r.match.how === "upc" || r.match.how === "upc-search") && r.match.price ? r.match.price / Math.max(1, c.prices.p25) : undefined;
        learnNow = learnFrom(learnNow, c, !!r?.match, exact);
        if (r?.match) matched.push({ c, match: r.match });
        else drop.push({ label: c.label, why: r?.why ? `Not found on Amazon by UPC. Closest result rejected: ${r.why}` : "Amazon has no product with this UPC." });
        doneNow.add(c.id);
      }
    }
    const goodNow = matched.filter((x) => { const o = evaluate(x.c, x.c.demand, x.match, money); return !("skip" in o) && o.net >= money.minProfit; }).length;
    learnRef.current = learnNow; setLearn(learnNow); put("discover:learn", JSON.stringify(learnNow));
    if (skippedFree) { const v = num(get(saveKey), 0) + skippedFree * 2; put(saveKey, String(v)); setSaveCr(v); }
    setDone(new Set(doneNow));
    setResults((prev) => [...prev.filter((p) => !matched.some((m) => m.c.id === p.c.id)), ...matched].slice(-60));
    setDropped((prev) => [...prev, ...drop].slice(-120));
    return goodNow;
  }

  async function scanEbay() {
    if (busy || needShip()) return;
    setError(""); setOpen(""); saveInputs();
    try {
      setBusy("Picking new eBay categories, reading their listings and asking eBay for sold counts. About a minute…");
      const s: Scan = await post("/api/discover/scan", { leaves: 24, seen, minPrice: range.lo, maxPrice: range.hi });
      const nextSeen = [...new Set([...seen, ...s.leaves.map((l) => l.id)])].slice(-1500);
      setSeen(nextSeen); put("discover:seen", JSON.stringify(nextSeen));
      setLeaves(s.leaves); setDiag(s.diag);
      const merged = [...pool, ...s.clusters].sort((a, b) => b.demand.perMonth / (b.sellers + 1) - a.demand.perMonth / (a.sellers + 1));
      setPool(merged);
      const withUpc = s.clusters.filter((c) => normUpc(c.demand.gtin)).length;
      const doneNow = new Set(done); let found = good.length;
      for (let i = 0; i < 2 && found < 3; i++) {
        if (!merged.some((c) => !doneNow.has(c.id))) break;
        found += await sourceNext(merged, doneNow);
      }
      setFunnels((p) => [{ at: Date.now(), source: "eBay best sellers", steps: [
        { label: `eBay listings read in ${s.leaves.length} categories`, n: s.scanned }, { label: "Products (listings grouped)", n: s.products },
        { label: "With a sold count from eBay", n: s.clusters.length }, { label: "…and a UPC on the eBay listing (needed for an exact Amazon match)", n: withUpc },
      ], reasons: [] }, ...p].slice(0, 4));
      addCalls(s.diag.asked + s.leaves.length + 4);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(""); }
  }

  async function checkMore() {
    if (busy || !waiting.length) return;
    setError("");
    try { await sourceNext(waiting, new Set(done)); } catch (e) { setError((e as Error).message); } finally { setBusy(""); }
  }

  /** Fresh Best Buy price and stock, and eBay's current prices for the same UPC. */
  async function recheck(r: Result, quiet = false) {
    const sku = r.match.asin.replace(/^bb/, ""); const upc = r.c.demand.gtin;
    if (!upc || !zipOk()) return;
    setRechecking(r.match.asin); if (!quiet) setError("");
    try {
      const j = await post("/api/discover/recheck", { sku, gtin: upc, zip: zip.trim(), maxMiles: radius });
      addCalls(1);
      setResults((prev) => prev.map((p) => {
        if (p.match.asin !== r.match.asin) return p;
        const m = { ...p.match, fetchedAt: j.fetchedAt };
        if (j.item) { m.price = j.item.cost; m.regular = j.item.regular; m.available = j.item.available; } else m.available = false;
        if (j.delivery) m.delivery = j.delivery;   // which Best Buy stores near your ZIP have it for pickup right now
        const c = { ...p.c };
        if (j.ebay?.prices) { c.prices = { ...c.prices, min: j.ebay.prices.min, p25: j.ebay.prices.p25, median: j.ebay.prices.median, max: j.ebay.prices.max }; c.listings = j.ebay.listings; c.sellers = j.ebay.sellers; }
        return { c, match: m };
      }));
    } catch (e) { setError((e as Error).message); } finally { setRechecking(""); }
  }

  /** Re-check every Best Buy product on the list (up to 15, one at a time): prices move and sale items sell out, so this is how an item that has become profitable shows up. */
  async function recheckAll() {
    if (busy) return;
    const list = evaluated.filter((r) => r.match.src === "bestbuy").sort((a, b) => (a.match.fetchedAt ?? 0) - (b.match.fetchedAt ?? 0)).slice(0, 15);
    setBusy(`Re-checking ${list.length} Best Buy prices and pickup stock…`); setError("");
    try { for (const r of list) { await recheck(r, true); await new Promise((x) => setTimeout(x, 350)); } } finally { setBusy(""); }
  }

  const moneyKey = JSON.stringify(money);
  const evaluated: Result[] = useMemo(() => {
    const best = new Map<string, Result>();
    for (const x of results) {
      const o = evaluate(x.c, x.c.demand, x.match, money, clock);
      const r: Result = "skip" in o ? { ...x, skip: o.skip } : { ...x, opp: o };
      const k = x.match.asin; const old = best.get(k);
      if (!old || (r.opp?.score ?? -1) > (old.opp?.score ?? -1)) best.set(k, r);   // the same product found twice: keep the better one
    }
    return [...best.values()];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [results, moneyKey, clock]);
  const keyOf = (r: { match?: Match | null; c: Cluster }) => r.match?.asin ?? r.c.id;
  const good = useMemo(() => evaluated.filter((r) => r.opp && r.opp.net >= money.minProfit).sort((a, b) => TIER_RANK[a.opp!.tier] - TIER_RANK[b.opp!.tier] || b.opp!.score - a.opp!.score),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [evaluated, moneyKey]);
  // products that passed everything except your minimum profit: shows how close the market gets
  const near = useMemo(() => evaluated.filter((r) => r.opp && r.opp.net < money.minProfit && r.opp.net > 0 && r.opp.tier !== "speculative").sort((a, b) => b.opp!.monthlyProfit - a.opp!.monthlyProfit).slice(0, 12),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [evaluated, moneyKey]);
  const rejected = useMemo(() => evaluated.filter((r) => r.skip).map((r) => ({ label: r.c.label, why: r.skip! })),
    [evaluated]);
  const shown = useMemo(() => good.filter((r) => {
    const o = r.opp!;
    if (fTier === "verified" && o.tier !== "verified") return false;
    if (fTier === "estimated" && o.tier === "speculative") return false;
    if (dismissed.includes(keyOf(r))) return false;
    if (isExcluded(r.c.label) || isExcluded(r.match.brand ?? "")) return false;
    if (savedOnly && !saved.includes(keyOf(r))) return false;
    if (fProfit && o.net < num(fProfit)) return false;
    if (fRoi && o.roi * 100 < num(fRoi)) return false;
    if (fUnits && r.c.demand.perMonth < num(fUnits)) return false;
    if (fSellers && r.c.sellers > num(fSellers)) return false;
    if (fRisk !== "any" && o.risk !== fRisk) return false;
    return true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [good, fProfit, fRoi, fUnits, fSellers, fRisk, fTier, dismissed, saved, savedOnly, exclude]);
  // the delivery rule splits the list: ready to buy, needs your confirmation, or can't reach you in time
  const ready = shown.filter((r) => r.opp!.qual.q === "qualified");
  const pending = shown.filter((r) => r.opp!.qual.q === "needs_check");
  const cant = shown.filter((r) => r.opp!.qual.q === "unqualified");
  const hiddenByTier = good.length - good.filter((r) => fTier === "verified" ? r.opp!.tier === "verified" : fTier === "estimated" ? r.opp!.tier !== "speculative" : true).length;

  const inp = "rounded border border-zinc-300 px-2 py-1.5 text-sm bg-white";
  const d = diag;
  const last = funnels[0];

  /** You read the arrival line off the store's page for your address and entered it: that is what turns "not qualified yet" into qualified. */
  function confirmArrival(r: Result) {
    const k = keyOf(r); const store = r.match.store ?? (r.match.src === "bestbuy" ? "Best Buy" : "Amazon");
    const dv = confirmDelivery((typed[k] ?? "").trim(), store);
    if (!dv) { setConfirmMsg((p) => ({ ...p, [k]: "Couldn't read an arrival date from that. Paste the line the store shows (like \"Arrives Tue, Dec 23\") or type a date like Dec 23. For pickup, \"ready in 2 hours\" works." })); return; }
    setConfirmMsg((p) => ({ ...p, [k]: "" })); setTyped((p) => ({ ...p, [k]: "" }));
    setResults((prev) => prev.map((p) => (p.match.asin === r.match.asin ? { ...p, match: { ...p.match, delivery: dv } } : p)));
  }

  /** A deal you found by hand: your price and arrival, checked against eBay by UPC with the same engine. Costs eBay calls only. */
  async function checkDeal() {
    if (busy || needShip()) return;
    setError(""); setDealMsg("");
    const price = num(deal.price);
    if (!deal.store.trim() || !deal.label.trim() || !deal.upc.trim() || price <= 0 || !deal.arrival.trim()) { setDealMsg("Fill in the store, product name, UPC, price and arrival."); return; }
    try {
      setBusy("Checking this UPC on eBay…");
      const j = await post("/api/discover/deal", { upc: deal.upc, label: deal.label.trim(), store: deal.store.trim(), price, arrival: deal.arrival });
      addCalls(j.calls ?? 7);
      if (!j.found) { setDealMsg("Nobody sells this UPC brand new on eBay right now, so there's no demand to sell into."); return; }
      const found = j as { c: Cluster; match: Match };
      if (deal.ship.trim() !== "" && found.match.delivery) found.match.delivery = { ...found.match.delivery, shipCost: Math.max(0, num(deal.ship)) };
      setResults((prev) => [...prev.filter((p) => p.match.asin !== found.match.asin), { c: found.c, match: found.match }].slice(-60));
      const o = evaluate(found.c, found.c.demand, found.match, money, Date.now());
      setDealMsg("skip" in o ? `Not an opportunity: ${o.skip}` : `Net profit about ${usd(o.net)} per sale after eBay's fee, your label and ${money.extra}% tax. Delivery ${o.qual.q === "qualified" ? "qualifies" : o.qual.q === "unqualified" ? "doesn't qualify" : "isn't confirmed"}: ${o.qual.why} ${o.net >= money.minProfit ? "It's in the list below." : `That's under your $${money.minProfit} minimum, so it's under closest misses.`}`);
    } catch (e) { setDealMsg((e as Error).message); }
    finally { setBusy(""); }
  }

  const confirmBox = (r: Result) => {
    const k = keyOf(r); const store = r.match.store ?? (r.match.src === "bestbuy" ? "Best Buy" : "Amazon");
    return (
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <input value={typed[k] ?? ""} onChange={(e) => setTyped((p) => ({ ...p, [k]: e.target.value }))} onKeyDown={(e) => { if (e.key === "Enter") confirmArrival(r); }}
            placeholder={`Paste what ${store} shows for ${zip || "your ZIP"}, e.g. FREE delivery Tue, Dec 23`} className={`${inp} min-w-0 flex-1 text-xs`} />
          <button onClick={() => confirmArrival(r)} className="rounded border border-zinc-300 px-2.5 py-1 text-xs">Confirm arrival</button>
        </div>
        {confirmMsg[k] && <p className="text-xs text-red-700">{confirmMsg[k]}</p>}
      </div>
    );
  };

  // one opportunity. The first box says whether delivery qualifies and how that is known; the rest is the profit and demand evidence.
  const card = (r: Result) => {
        const { c, match: m, opp: op } = r; const o = op!; const key = keyOf(r); const bb = m.src === "bestbuy"; const manual = m.src === "manual"; const store = m.store ?? (bb ? "Best Buy" : "Amazon");
        const upc = c.demand.gtin; const q = o.qual; const dv = o.delivery;
        const tone = q.q === "qualified" ? "border-emerald-200 bg-emerald-50 text-emerald-900" : q.q === "needs_check" ? "border-amber-200 bg-amber-50 text-amber-900" : "border-red-200 bg-red-50 text-red-900";
        const head = q.q === "qualified" ? "✔ Ready to buy: delivery qualifies" : q.q === "needs_check" ? "◐ Not qualified yet" : "✖ Can't qualify";
        return (
          <div key={key} className="rounded-lg border border-zinc-200 bg-white p-3 space-y-2">
            <div className={`rounded border px-2 py-1.5 text-xs ${tone}`}>
              <p><b>{head}.</b> {q.why}</p>
              {dv && <p className="mt-0.5 opacity-70">Source: {dv.source}. Checked {ago(dv.at)}.</p>}
            </div>
            <div className="flex gap-3">
              <div className="flex shrink-0 gap-2">
                {c.image && <figure className="text-center text-[10px] text-zinc-400">{/* eslint-disable-next-line @next/next/no-img-element */}<img src={c.image} alt="eBay listing" className="h-20 w-20 rounded object-contain bg-zinc-50" />eBay</figure>}
                {m.image && <figure className="text-center text-[10px] text-zinc-400">{/* eslint-disable-next-line @next/next/no-img-element */}<img src={m.image} alt={`${store} item`} className="h-20 w-20 rounded object-contain bg-zinc-50" />{store}</figure>}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-sm font-medium text-zinc-900 truncate" title={c.label}>{c.label}</p>
                  <span className="flex shrink-0 gap-1.5">
                    <span className={`rounded px-2 py-0.5 text-xs ${TIER[o.tier].cls}`} title={o.tierWhy}>{TIER[o.tier].label}</span>
                    <span className={`rounded px-2 py-0.5 text-xs ${BADGE[o.verdict]}`}>{o.verdict} · {o.score}</span>
                  </span>
                </div>
                <p className="text-xs text-zinc-500 truncate">{upc ? `UPC ${upc} · ` : ""}{m.brand ? `${m.brand} · ` : ""}{(c.path || c.catName).slice(0, 80)}</p>
                {!bb && !manual && <p className="text-xs text-zinc-600 truncate" title={m.title}>Amazon: {m.title}{m.bought ? ` · ${m.bought}` : ""}</p>}
                <div className="mt-1 grid grid-cols-2 gap-x-4 gap-y-0.5 text-xs sm:grid-cols-4">
                  <span>Buy at {store} <b>{usd(o.cost)}</b>{(dv?.shipCost ?? 0) > 0 ? <i className="text-zinc-400"> (incl. {usd(dv!.shipCost!)} delivery)</i> : null}{money.extra > 0 ? <i className="text-zinc-400"> + {money.extra}% tax = {usd(o.cost * (1 + money.extra / 100))}</i> : null}{bb && m.regular && m.price !== undefined && m.regular > m.price ? <i className="text-zinc-400"> (was {usd(m.regular)})</i> : null}</span>
                  <span>Sell for about <b>{usd(o.sell)}</b> <i className="text-zinc-400">(eBay, {c.prices.sold !== undefined ? "sold-price based" : "asking price"})</i></span>
                  <span>Net profit <b className="text-emerald-700">{usd(o.net)}</b> <i className="text-zinc-400">(estimated)</i></span>
                  <span>Margin {(o.margin * 100).toFixed(0)}% · ROI {(o.roi * 100).toFixed(0)}%</span>
                  <span>Sold on eBay <b>{c.demand.soldTotal}</b> <i className="text-zinc-400">(eBay count, {c.demand.withSold} listing{c.demand.withSold === 1 ? "" : "s"})</i></span>
                  <span>About {c.demand.perMonth.toFixed(1)} a month <i className="text-zinc-400">(at least)</i></span>
                  <span>{c.sellers} seller{c.sellers === 1 ? "" : "s"}, {c.listings} listing{c.listings === 1 ? "" : "s"}</span>
                  <span>≈ ${o.monthlyProfit.toFixed(0)} a month for you{o.daysPerSale ? `, a sale every ~${Math.round(o.daysPerSale)} days` : ""}</span>
                </div>
                {m.fetchedAt && <p className="mt-1 text-[11px] text-zinc-400">{manual ? "You entered this price" : `${store} price read`} {ago(m.fetchedAt)}.</p>}
              </div>
            </div>
            {o.flags.length > 0 && <ul className="text-xs space-y-0.5">{o.flags.map((f, i) => <li key={i} className={f.level === "warn" ? "text-amber-700" : "text-zinc-500"}>{f.level === "warn" ? "⚠ " : "• "}{f.text}</li>)}</ul>}
            {(q.q !== "qualified" || dv?.status !== "verified") && confirmBox(r)}
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <button onClick={() => setOpen(open === key ? "" : key)} className="underline text-zinc-700">{open === key ? "Hide research" : "Why this score / see the research"}</button>
              {!manual && <a href={m.url} target="_blank" rel="noreferrer" className="underline text-zinc-700">{store} page</a>}
              <a href={`https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(upc || c.amazonQuery)}&LH_Sold=1&LH_Complete=1&LH_ItemCondition=1000`} target="_blank" rel="noreferrer" className="underline text-zinc-700">Sold on eBay</a>
              <a href={`https://www.ebay.com/sh/research?marketplace=EBAY-US&keywords=${encodeURIComponent(c.amazonQuery || upc || "")}&dayRange=90&tabName=SOLD`} target="_blank" rel="noreferrer" className="underline text-zinc-700">Product Research (90 days)</a>
              {bb && upc && <a href={`https://www.amazon.com/s?k=${upc}`} target="_blank" rel="noreferrer" className="underline text-zinc-700">Find on Amazon (to import)</a>}
              {!bb && !manual && <button onClick={() => onImport(m.url)} className="rounded bg-zinc-900 px-2.5 py-1 text-white">Import this</button>}
              {bb && <button onClick={() => recheck(r)} disabled={rechecking === m.asin} className="rounded border border-zinc-300 px-2.5 py-1 disabled:opacity-50">{rechecking === m.asin ? "Checking…" : "Re-check price + pickup (free)"}</button>}
              <button onClick={() => setSaved((p) => (p.includes(key) ? p.filter((x) => x !== key) : [...p, key]))} className="underline text-zinc-700">{saved.includes(key) ? "★ Saved" : "☆ Save"}</button>
              <button onClick={() => setDismissed((p) => [...p, key])} className="underline text-zinc-500">Not interested</button>
              {m.brand && <button onClick={() => { const b = m.brand.toLowerCase(); if (!excluded.includes(b)) { const next = exclude ? `${exclude}, ${b}` : b; setExclude(next); put("discover:exclude", next); } setDismissed((p) => [...p, key]); }} className="underline text-zinc-500">Never show {m.brand}</button>}
            </div>
            {open === key && (
              <div className="rounded bg-zinc-50 p-3 text-xs space-y-2 text-zinc-700">
                <p><b>{TIER[o.tier].label}:</b> {o.tierWhy}</p>
                <div><p className="font-medium">Why {o.score}</p><ul className="list-disc pl-4">{o.reasons.map((x, i) => <li key={i}>{x}</li>)}</ul></div>
                <p>eBay prices for this UPC run {usd(c.prices.min)} to {usd(c.prices.max)}, median {usd(c.prices.median)}, cheaper quarter {usd(c.prices.p25)}{c.prices.sold !== undefined ? `, listings that sold are priced around ${usd(c.prices.sold)}` : ""}. Fees use your calculator numbers.</p>
                <div><p className="font-medium">eBay listings of this product</p><ul className="space-y-0.5">{c.examples.map((e, i) => <li key={i}><a href={e.url} target="_blank" rel="noreferrer" className="underline">{e.title.slice(0, 80)}</a> · {usd(e.price)} · {e.seller}{e.sold !== undefined ? ` · ${e.sold} sold` : " · sold count hidden"}</li>)}</ul></div>
                <p className="text-zinc-500">Sold counts are eBay&apos;s lifetime number for each listing; the monthly rate divides by how long the listing has existed. They are a floor because only some listings were checked. eBay doesn&apos;t give 30/60/90-day sales to apps, so confirm with Product Research before you buy.</p>
              </div>
            )}
          </div>
        );
  };

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-zinc-200 bg-white p-3 space-y-3">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-xs text-zinc-600">
          <label>Shipping label $<input inputMode="decimal" value={ship} onChange={(e) => { setShip(e.target.value); put("calc:lastShip", e.target.value); }} className={`${inp} w-full mt-1`} placeholder="7.53" /></label>
          <label>Min profit $<input inputMode="decimal" value={minProfit} onChange={(e) => setMinProfit(e.target.value)} className={`${inp} w-full mt-1`} /></label>
          <label>Max cost to buy $<input inputMode="decimal" value={maxCost} onChange={(e) => setMaxCost(e.target.value)} className={`${inp} w-full mt-1`} /></label>
          <label>Never show (brands or words)<input value={exclude} onChange={(e) => setExclude(e.target.value)} className={`${inp} w-full mt-1`} placeholder="apple, nike" /></label>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-xs text-zinc-600">
          <label>Your ZIP<input inputMode="numeric" maxLength={5} value={zip} onChange={(e) => { setZip(e.target.value); put("discover:zip", e.target.value); }} className={`${inp} w-full mt-1`} placeholder="77498" /></label>
          <label title="The latest you can have it in hand. Anything that can't be shown to arrive in time is marked not qualified.">Must arrive within (days)<input inputMode="numeric" value={maxDays} onChange={(e) => { setMaxDays(e.target.value); put("discover:maxDays", e.target.value); }} className={`${inp} w-full mt-1`} /></label>
          <label title="How far you'd drive to pick something up. Best Buy stock is checked for stores inside this distance.">Pickup radius (miles)<input inputMode="decimal" value={miles} onChange={(e) => { setMiles(e.target.value); put("discover:miles", e.target.value); }} className={`${inp} w-full mt-1`} /></label>
          <label title="Texas sales tax in Sugar Land is 8.25%. Set 0 if you buy tax-exempt. Shared with the Calculator.">Sales tax + extras on cost %<input inputMode="decimal" value={taxPct} onChange={(e) => { setTaxPct(e.target.value); put("calc:extra", e.target.value); }} className={`${inp} w-full mt-1`} /></label>
        </div>
        <p className="text-xs text-zinc-500">Delivery rule: a product is only &quot;ready to buy&quot; when it can reach you within {days} day{days === 1 ? "" : "s"} <i>and that was checked, not assumed</i>. Best Buy is checked automatically (which stores near {zip || "you"} have it for pickup). For Amazon and any other store, enter the arrival date the store shows for your address.</p>
        <div className="flex flex-wrap items-center gap-3">
          <button onClick={scanBestBuy} disabled={!!busy || status?.bestbuy === false} className="rounded bg-zinc-900 px-4 py-2 text-sm text-white disabled:opacity-50">{busy ? "Working…" : "Scan Best Buy sales"} <span className="text-zinc-300 text-xs">free</span></button>
          <button onClick={scanEbay} disabled={!!busy} className="rounded border border-zinc-300 px-3 py-2 text-sm disabled:opacity-50">Scan eBay best sellers, then check Amazon by UPC</button>
          {evaluated.some((r) => r.match.src === "bestbuy") && !busy && <button onClick={recheckAll} className="rounded border border-zinc-300 px-3 py-2 text-sm">Re-check Best Buy price + pickup <span className="text-zinc-500">(free)</span></button>}
          {waiting.length > 0 && !busy && <button onClick={checkMore} className="rounded border border-zinc-300 px-3 py-2 text-sm">Check the next {Math.min(BATCH, waiting.length)} on Amazon <span className="text-zinc-500">({waiting.length} waiting)</span></button>}
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-500">
          <span>Best Buy: {status === null ? "…" : status.bestbuy ? <b className="text-emerald-700">connected</b> : <b className="text-red-700">not connected</b>}</span>
          <span>Amazon (Bright Data): {status === null ? "…" : status.brightdata ? <b className="text-emerald-700">connected</b> : <b className="text-red-700">not connected</b>}, about {credits} of 5,000 free credits used this month{saveCr ? `, ${saveCr} saved by skipping doomed leads` : ""}</span>
          <span>eBay lookups today: about {ebayCalls} of 5,000</span>
        </div>
        <p className="text-xs text-zinc-500">{busy || "Both scans match products by UPC only, so a result is never a title guess. Best Buy sales is free; the eBay scan uses about one Bright Data credit per product it checks."}</p>
        {status?.bestbuy === false && <p className="text-xs text-amber-700">Best Buy isn&apos;t connected: get a free key at developer.bestbuy.com (register, then activate it from the email), add it in Vercel as BESTBUY_API_KEY, and redeploy.</p>}
        {error && <p className="text-sm text-red-700">{error}</p>}
      </div>

      <details className="rounded-lg border border-zinc-200 bg-white p-3 text-xs text-zinc-600">
        <summary className="cursor-pointer font-medium text-zinc-800">Check a deal from any store (TikTok Shop, Walmart, Target…)</summary>
        <p className="mt-2">Found a price yourself? Enter what the store shows for your address. Opex finds the same product on eBay by UPC, reads what sold, and runs the same profit and delivery rule. The price, UPC and arrival come from you, so nothing here is guessed or scraped.</p>
        <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3">
          <label>Store<input value={deal.store} onChange={(e) => setDeal({ ...deal, store: e.target.value })} className={`${inp} w-full mt-1`} placeholder="TikTok Shop" /></label>
          <label className="sm:col-span-2">Product name<input value={deal.label} onChange={(e) => setDeal({ ...deal, label: e.target.value })} className={`${inp} w-full mt-1`} /></label>
          <label>UPC (12 digits, on the box or listing)<input inputMode="numeric" value={deal.upc} onChange={(e) => setDeal({ ...deal, upc: e.target.value })} className={`${inp} w-full mt-1`} /></label>
          <label>Item price you pay $ (after coupons)<input inputMode="decimal" value={deal.price} onChange={(e) => setDeal({ ...deal, price: e.target.value })} className={`${inp} w-full mt-1`} /></label>
          <label>Delivery charge $ (blank = as in the arrival line)<input inputMode="decimal" value={deal.ship} onChange={(e) => setDeal({ ...deal, ship: e.target.value })} className={`${inp} w-full mt-1`} /></label>
          <label className="col-span-2 sm:col-span-3">Arrival, as the store shows it for your address (paste the line, or type a date like Dec 23)<input value={deal.arrival} onChange={(e) => setDeal({ ...deal, arrival: e.target.value })} className={`${inp} w-full mt-1`} placeholder="Estimated delivery Dec 23 - 24" /></label>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-3"><button onClick={checkDeal} disabled={!!busy} className="rounded bg-zinc-900 px-3 py-1.5 text-white disabled:opacity-50">Check this deal</button>{dealMsg && <span className="text-zinc-700">{dealMsg}</span>}</div>
      </details>

      {last && (
        <div className="rounded-lg border border-zinc-200 bg-white p-3 text-xs text-zinc-600 space-y-2">
          <p className="font-medium text-zinc-800">Last scan: {last.source} <span className="font-normal text-zinc-500">({ago(last.at)}{last.totalOnSale ? `, ${last.totalOnSale.toLocaleString()} items match on sale in total` : ""})</span></p>
          <ol className="space-y-0.5">{last.steps.map((s, i) => <li key={i} className="flex gap-2"><b className="w-12 shrink-0 text-right tabular-nums text-zinc-900">{s.n}</b><span>{s.label}</span></li>)}</ol>
          {last.reasons.length > 0 && <p>Why leads dropped: {last.reasons.slice(0, 4).map((r) => `${r.n} × ${r.label.toLowerCase()}`).join("; ")}.</p>}
          {!!last.deferred && <p>{last.deferred} more are waiting for the next scan.</p>}
          {!!last.lookupErrors && <p className="text-red-700">{last.lookupErrors} eBay lookups failed{last.firstError ? ` (eBay said: ${last.firstError})` : ""}. Those weren&apos;t counted as misses.</p>}
          {!last.lookupErrors && last.firstError && <p className="text-amber-700">eBay couldn&apos;t give a sold count for some listings: {last.firstError}</p>}
        </div>
      )}
      {amzNote && <p className="rounded-lg border border-zinc-200 bg-white p-3 text-xs text-zinc-600">{amzNote}</p>}
      {d && (
        <div className={`rounded-lg border p-3 text-xs ${d.withSold === 0 ? "border-red-200 bg-red-50 text-red-800" : "border-zinc-200 bg-white text-zinc-600"}`}>
          <p>eBay scan: read {leaves.length} categories ({leaves.slice(0, 10).map((l) => l.name).join(", ")}{leaves.length > 10 ? "…" : ""}). Asked eBay for the sold count of {d.asked} listings: <b>{d.withSold} came back with a number</b>.</p>
          {d.withSold === 0 && <p className="mt-1">eBay isn&apos;t giving sold counts{d.firstError ? ` (eBay said: ${d.firstError})` : ""}.</p>}
          {d.rootsFailed.length > 0 && <p className="mt-1">Couldn&apos;t read these eBay departments: {d.rootsFailed.join(", ")}.</p>}
        </div>
      )}

      {good.length > 0 && (
        <div className="rounded-lg border border-zinc-200 bg-white p-3 grid grid-cols-2 gap-3 sm:grid-cols-7 text-xs text-zinc-600">
          <label>Show<select value={fTier} onChange={(e) => setFTier(e.target.value as typeof fTier)} className={`${inp} w-full mt-1`}><option value="verified">Verified only</option><option value="estimated">Verified + estimated</option><option value="all">Everything (incl. guesses)</option></select></label>
          <label>Net profit at least $<input inputMode="decimal" value={fProfit} onChange={(e) => setFProfit(e.target.value)} className={`${inp} w-full mt-1`} /></label>
          <label>ROI at least %<input inputMode="decimal" value={fRoi} onChange={(e) => setFRoi(e.target.value)} className={`${inp} w-full mt-1`} /></label>
          <label>Sales a month at least<input inputMode="decimal" value={fUnits} onChange={(e) => setFUnits(e.target.value)} className={`${inp} w-full mt-1`} /></label>
          <label>Sellers at most<input inputMode="numeric" value={fSellers} onChange={(e) => setFSellers(e.target.value)} className={`${inp} w-full mt-1`} /></label>
          <label>Risk<select value={fRisk} onChange={(e) => setFRisk(e.target.value)} className={`${inp} w-full mt-1`}><option value="any">Any</option><option>Low</option><option>Medium</option><option>High</option></select></label>
          <label className="flex items-end gap-2 pb-1"><input type="checkbox" checked={savedOnly} onChange={(e) => setSavedOnly(e.target.checked)} />Saved only ({saved.length})</label>
        </div>
      )}

      {ready.length > 0 && <p className="text-sm font-semibold text-zinc-900">Ready to buy ({ready.length}) <span className="font-normal text-zinc-500">delivery checked and within {days} day{days === 1 ? "" : "s"}</span></p>}
      {ready.map(card)}
      {pending.length > 0 && <p className="text-sm font-semibold text-zinc-900">Not qualified yet ({pending.length}) <span className="font-normal text-zinc-500">profitable and selling, but delivery to you isn&apos;t confirmed. Confirm the arrival date to qualify them.</span></p>}
      {pending.map(card)}
      {cant.length > 0 && (
        <details className="rounded-lg border border-zinc-200 bg-white p-3 text-xs text-zinc-600"><summary className="cursor-pointer">Can&apos;t qualify: profitable on paper, but can&apos;t reach you in {days} day{days === 1 ? "" : "s"} ({cant.length})</summary>
          <ul className="mt-2 space-y-3">{cant.map((r) => {
            const o = r.opp!; const store = r.match.store ?? (r.match.src === "bestbuy" ? "Best Buy" : "Amazon");
            return (
              <li key={keyOf(r)} className="space-y-1">
                <p><b className="text-zinc-800">{r.c.label.slice(0, 70)}</b>: buy {usd(o.cost)} at {store}, net {usd(o.net)} if it could reach you in time. <span className="text-red-800">{o.qual.why}</span> {r.match.src !== "manual" && <a href={r.match.url} target="_blank" rel="noreferrer" className="underline">{store} page</a>}</p>
                {confirmBox(r)}
              </li>
            );
          })}</ul>
          <p className="mt-2 text-zinc-500">These are not recommendations. If the store&apos;s page for your address shows it arriving in time, confirm the date and the item moves up.</p></details>
      )}

      {!busy && last && good.length === 0 && (
        <p className="text-sm text-zinc-600">No product cleared your ${money.minProfit} minimum this time. The steps above show where each one dropped out{near.length ? `, and the closest misses are listed below` : ""}. Scan again for the next batch.</p>
      )}
      {!busy && shown.length > 0 && ready.length === 0 && <p className="text-sm text-zinc-600">Nothing is ready to buy yet.{pending.length ? ` ${pending.length} need their arrival confirmed for ${zip}.` : ""}{cant.length ? ` ${cant.length} can't reach you within ${days} day${days === 1 ? "" : "s"}.` : ""}</p>}
      {good.length > 0 && shown.length === 0 && <p className="text-sm text-zinc-600">Your filters hide all {good.length} results{hiddenByTier > 0 ? ` (${hiddenByTier} are guesses; choose "Everything" to see them)` : ""}.</p>}
      {shown.length > 0 && hiddenByTier > 0 && <p className="text-xs text-zinc-500">{hiddenByTier} more are guesses (title or model match only) and are hidden. Choose &quot;Everything&quot; to see them.</p>}

      {near.length > 0 && (
        <details className="text-xs text-zinc-600"><summary className="cursor-pointer">Closest misses: real products under your ${money.minProfit} minimum ({near.length})</summary>
          <ul className="mt-2 space-y-1">{near.map((r) => <li key={keyOf(r)}>{r.c.label.slice(0, 70)}: buy {usd(r.opp!.cost)}, sell about {usd(r.opp!.sell)}, <b>net {usd(r.opp!.net)}</b>, about {r.c.demand.perMonth.toFixed(1)} sales a month, ≈ ${r.opp!.monthlyProfit.toFixed(0)}/month for you. {r.match.src !== "manual" && <a href={r.match.url} target="_blank" rel="noreferrer" className="underline">{r.match.store ?? (r.match.src === "bestbuy" ? "Best Buy" : "Amazon")}</a>}</li>)}</ul>
          <p className="mt-1 text-zinc-500">If several of these sell often, a lower minimum profit may earn you more per month. Your call.</p></details>
      )}

      {dropped.length + rejected.length > 0 && (
        <details className="text-xs text-zinc-500"><summary className="cursor-pointer">Looked at but dropped ({dropped.length + rejected.length})</summary>
          <button className="mb-1 mt-1 underline" onClick={() => { const e = emptyLearn(); learnRef.current = e; setLearn(e); put("discover:learn", JSON.stringify(e)); }}>Forget what the eBay scan has learned ({Object.keys(learn.leaf).length} categories, {Object.keys(learn.tok).length} words)</button>
          <ul className="mt-2 space-y-1">{[...rejected, ...dropped].map((x, i) => <li key={i}>{x.label.slice(0, 80)}: {x.why}</li>)}</ul></details>
      )}
    </div>
  );
}
