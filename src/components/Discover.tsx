"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { emptyLearn, evaluate, learnFrom, normUpc, skipReason, type Demand, type Learn, type Match, type Money, type Opportunity } from "@/lib/discover";
import { confirmDelivery } from "@/lib/delivery";
import { readBuyTax } from "@/lib/tax";
import { readAmazonFile, type AzRow } from "@/lib/azparse";
import PasteScout from "./PasteScout";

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
type Funnel = { at: number; source: string; steps: { label: string; n: number }[] };
type Status = { brightdata: boolean; ebay: boolean };

const get = (k: string) => { try { return localStorage.getItem(k) ?? undefined; } catch { return undefined; } };
const put = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };
const num = (s: string | undefined, d = 0) => { const v = parseFloat(s ?? ""); return Number.isFinite(v) ? v : d; };
const usd = (v: number) => (v < 0 ? "-$" : "$") + Math.abs(v).toFixed(2);
const ROUNDS = 3;                 // most rounds one click will run
const WANT = 3;                   // ...and it stops early once this many profitable products are found
const BATCH = 10;                 // eBay leads that get an Amazon UPC lookup at a time (about 1 to 2 Bright Data credits each)
const DAY = 24 * 3600_000;
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });   // eBay counts its day in Pacific time
const ago = (t: number) => { const m = Math.max(0, Math.round((Date.now() - t) / 60000)); return m < 2 ? "just now" : m < 90 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };

const BADGE = { Strong: "bg-emerald-100 text-emerald-800", Maybe: "bg-amber-100 text-amber-800", Weak: "bg-zinc-100 text-zinc-600", Skip: "bg-red-100 text-red-800" } as const;
const TIER = {
  verified: { label: "Verified", cls: "bg-emerald-600 text-white" },
  estimated: { label: "Estimated", cls: "bg-amber-500 text-white" },
  speculative: { label: "Speculative", cls: "bg-zinc-400 text-white" },
} as const;
const TIER_RANK = { verified: 0, estimated: 1, speculative: 2 } as const;

// ---- the automatic Amazon-first finder ----
const SIZES = [60, 120, 120];     // Amazon products bought per round (5 credits per 3 products): a small first slice, then bigger ones
const CREDIT_CAP = 4700;          // stop here: Bright Data starts charging real money after 5,000 and doesn't stop by itself
type HuntName = "sale" | "hot" | "steady";
const HUNTS: HuntName[] = ["sale", "hot", "steady"];
const HUNT_TEXT: Record<HuntName, string> = { sale: "marked down and selling", hot: "selling fastest", steady: "well reviewed" };
const BEST = ["toys-and-games", "videogames", "hi", "electronics", "automotive", "beauty", "musical-instruments", "office-products", "sporting-goods", "pet-supplies", "kitchen", "hpc", "arts-crafts", "photo", "pc", "baby-products", "lawn-garden"];
type Rate = Record<string, [number, number]>;   // name -> [products checked, profitable]
const readJson = <T,>(k: string, d: T): T => { try { return JSON.parse(get(k) ?? "") as T; } catch { return d; } };
/** Try every hunt on at least 60 products, then keep using whichever finds the most profit. */
export const POLL = { ms: 5000 };   // how often to ask whether a search is ready
export function pickHunt(r: Rate, tiredOf: Set<string>): HuntName {
  const open = HUNTS.filter((h) => !tiredOf.has(h)); const list = open.length ? open : HUNTS;
  const fresh = list.find((h) => (r[h]?.[0] ?? 0) < 60); if (fresh) return fresh;
  return [...list].sort((a, b) => (r[b][1] + 0.5) / r[b][0] - (r[a][1] + 0.5) / r[a][0])[0];
}

export default function Discover({ onImport }: { onImport: (url: string, listAt?: number) => void }) {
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
  const [dismissed, setDismissed] = useState<string[]>([]); const [saved, setSaved] = useState<string[]>([]); const [savedOnly, setSavedOnly] = useState(false);
  const [credits, setCredits] = useState(0); const [ebayCalls, setEbayCalls] = useState(0);
  const [learn, setLearn] = useState<Learn>(emptyLearn()); const learnRef = useRef<Learn>(emptyLearn()); const [saveCr, setSaveCr] = useState(0);
  // delivery rule: where you are, how fast it must arrive, and the sales tax you pay (shared with the Calculator)
  const [zip, setZip] = useState("77498"); const [maxDays, setMaxDays] = useState("6"); const [taxPct, setTaxPct] = useState("8.25");
  const [clock, setClock] = useState(() => Date.now());   // ticks every few minutes so "checked 7 hours ago" becomes "check again" without a click
  const [amzNote, setAmzNote] = useState("");
  const [azRows, setAzRows] = useState<AzRow[]>([]); const [azSeen, setAzSeen] = useState<Set<string>>(new Set()); const [azNote, setAzNote] = useState("");
  const stopRef = useRef(false); const tagRef = useRef("");   // Stop button, and the "Round 2 of 3" text that sourceNext puts in front of its own status
  const [typed, setTyped] = useState<Record<string, string>>({}); const [confirmMsg, setConfirmMsg] = useState<Record<string, string>>({});
  const monthKey = `discover:credits:${new Date().toISOString().slice(0, 7)}`;
  const saveKey = `discover:savedcr:${new Date().toISOString().slice(0, 7)}`;
  const callKey = `discover:ebaycalls:${today()}`;
  const addCredits = (n: number) => { const v = num(get(monthKey), 0) + n; put(monthKey, String(v)); setCredits(v); };
  const addCalls = (n: number) => { const v = num(get(callKey), 0) + n; put(callKey, String(v)); setEbayCalls(v); };

  useEffect(() => {
    setShip(get("calc:lastShip") ?? ""); setMinProfit(get("research:profit") ?? "15"); setMaxCost(get("research:maxCost") ?? "60");
    setExclude(get("discover:exclude") ?? "");
    setAzSeen(new Set(readJson<string[]>("discover:azseen", []))); setAzRows(readJson<AzRow[]>("discover:azrows", []));
    setZip(get("discover:zip") ?? "77498"); setMaxDays(get("discover:handling") ?? "6"); setTaxPct(readBuyTax());
    try { setSeen(JSON.parse(get("discover:seen") ?? "[]")); } catch { /* ignore */ }
    try { const p = JSON.parse(get("discover:prefs") ?? "{}"); setDismissed(p.dismissed ?? []); setSaved(p.saved ?? []); } catch { /* ignore */ }
    setCredits(num(get(monthKey), 0)); setEbayCalls(num(get(callKey), 0)); setSaveCr(num(get(saveKey), 0));
    try { const l = JSON.parse(get("discover:learn") ?? "null"); if (l?.leaf) { learnRef.current = l; setLearn(l); } } catch { /* ignore */ }
    fetch("/api/discover/status").then((r) => (r.ok ? r.json() : null)).then((j) => j && setStatus(j)).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { const t = setInterval(() => setClock(Date.now()), 5 * 60_000); return () => clearInterval(t); }, []);

  // keep the list between visits (Amazon results only: anything saved by an older version from another store is dropped).
  const loaded = useRef(false);
  useEffect(() => {
    try {
      const j = JSON.parse(get("discover:state") ?? "null");
      if (j) {
        setPool(j.pool ?? []); setDone(new Set(j.done ?? [])); setDropped(j.dropped ?? []); setFunnels((j.funnels ?? []).filter((f: { source?: string }) => f.source === "eBay best sellers" || f.source === "Amazon list"));
        setResults((j.results ?? []).filter((x: Matched) => !x.match?.src || x.match.src === "amazon"));
      }
    } catch { /* ignore */ }
    loaded.current = true;
  }, []);
  useEffect(() => {
    if (!loaded.current) return;
    put("discover:state", JSON.stringify({ pool: pool.slice(0, 120), done: [...done].slice(-400), results: results.slice(0, 50), dropped: dropped.slice(-80), funnels: funnels.slice(0, 4) }));
  }, [pool, done, results, dropped, funnels]);
  useEffect(() => { if (loaded.current) put("discover:prefs", JSON.stringify({ dismissed: dismissed.slice(-500), saved: saved.slice(-200) })); }, [dismissed, saved]);

  const days = Math.max(0, Math.min(14, Math.round(num(maxDays, 6))));
  const money: Money = { ship: num(ship), fee: num(get("calc:fee"), 14.61), tax: num(get("calc:tax"), 10), extra: num(taxPct, 8.25), minProfit: num(minProfit, 15), maxCost: num(maxCost, 60), maxDays: days };
  const excluded = exclude.toLowerCase().split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
  const isExcluded = (title: string) => excluded.some((x) => title.toLowerCase().includes(x));
  // the most you could pay and still make your minimum profit at the price eBay buyers are paying
  const afford = (c: Cluster) => { const k = (money.fee / 100) * (1 + money.tax / 100); return (c.prices.p25 * (1 - k) - money.ship - money.minProfit) / (1 + money.extra / 100); };
  // Fees, the label and your minimum profit are mostly fixed costs, so on a cheap item they eat nearly everything. The low end of the eBay price range
  // is the price where a cost of 55% of it still leaves your minimum profit; the high end is four times your cost cap.
  const range = (() => { const k = (money.fee / 100) * (1 + money.tax / 100); return { lo: Math.max(20, Math.ceil((money.minProfit + money.ship) / (1 - k - 0.55) / 5) * 5), hi: Math.ceil(money.maxCost * 2.5) }; })();
  const leadValue = (c: Cluster) => (c.demand.perMonth / (c.sellers + 1)) * Math.min(1, Math.max(0, afford(c)) / (money.maxCost * 0.8)) * 1.3;
  const waiting = useMemo(() => pool.filter((c) => !done.has(c.id)), [pool, done]);

  async function post(url: string, body: unknown) {
    const r = await fetch(url, { method: "POST", body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || `Request failed (${r.status})`), { code: j.code as string | undefined });
    return j;
  }
  const needShip = () => { if (money.ship <= 0) { setError("Enter your shipping label cost first (it's needed to work out profit)."); return true; } return false; };
  const saveInputs = () => { put("discover:exclude", exclude); put("research:profit", minProfit); put("research:maxCost", maxCost); put("discover:zip", zip); put("discover:handling", maxDays); };

  // ---------- eBay best sellers -> Amazon by UPC (uses Bright Data credits) ----------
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
      setBusy(`${tagRef.current ? `${tagRef.current}looking` : "Looking"} up ${lead.length} UPCs on Amazon (about ${lead.length} to ${lead.length * 3} Bright Data credits)…`);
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

  /**
   * One click keeps going until it has found WANT profitable products or has done ROUNDS rounds (each round = new eBay categories, then their UPCs on Amazon).
   * That is what saves you from pressing the button again and again. The cap keeps one click from spending more than about 3 scans' worth of Bright Data credits.
   */
  async function scanEbay() {
    if (busy || needShip()) return;
    setError(""); setOpen(""); saveInputs(); stopRef.current = false;
    let seenNow = seen; let poolNow = pool; const doneNow = new Set(done); let found = 0; let rounds = 0;
    const tot = { cats: 0, listings: 0, products: 0, sold: 0, upc: 0 };
    try {
      for (let r = 1; r <= ROUNDS && found < WANT && !stopRef.current; r++) {
        rounds = r; tagRef.current = `Round ${r} of ${ROUNDS} (${found} found so far): `;
        setBusy(`${tagRef.current}picking new eBay categories, reading their listings and asking eBay for sold counts. About a minute…`);
        let s: Scan;
        try { s = await post("/api/discover/scan", { leaves: 24, seen: seenNow, minPrice: range.lo, maxPrice: range.hi, budget: 200 }); }
        catch (e) {
          // eBay's daily call limit is used up: keep working with the products already found (that only uses Bright Data, not eBay)
          if ((e as { code?: string }).code === "ebay_limit") {
            setError((e as Error).message);
            for (let i = 0; i < 2 && found < WANT && !stopRef.current && poolNow.some((c) => !doneNow.has(c.id)); i++) found += await sourceNext(poolNow, doneNow);
            break;
          }
          throw e;
        }
        seenNow = [...new Set([...seenNow, ...s.leaves.map((l) => l.id)])].slice(-1500);
        setSeen(seenNow); put("discover:seen", JSON.stringify(seenNow));
        setLeaves(s.leaves); setDiag(s.diag);
        poolNow = [...poolNow, ...s.clusters].sort((a, b) => b.demand.perMonth / (b.sellers + 1) - a.demand.perMonth / (a.sellers + 1));
        setPool(poolNow);
        tot.cats += s.leaves.length; tot.listings += s.scanned; tot.products += s.products; tot.sold += s.clusters.length; tot.upc += s.clusters.filter((c) => normUpc(c.demand.gtin)).length;
        addCalls(s.diag.asked + s.leaves.length + 4);
        for (let i = 0; i < 2 && found < WANT && !stopRef.current; i++) {
          if (!poolNow.some((c) => !doneNow.has(c.id))) break;
          found += await sourceNext(poolNow, doneNow);
        }
      }
    } catch (e) { setError((e as Error).message); }
    finally {
      if (rounds > 0) setFunnels((p) => [{ at: Date.now(), source: "eBay best sellers", steps: [
        { label: `eBay listings read in ${tot.cats} categories${rounds > 1 ? ` (${rounds} rounds)` : ""}`, n: tot.listings }, { label: "Products (listings grouped)", n: tot.products },
        { label: "With a sold count from eBay", n: tot.sold }, { label: "…and a UPC on the eBay listing (needed for an exact Amazon match)", n: tot.upc },
      ] }, ...p].slice(0, 4));
      tagRef.current = ""; setBusy("");
    }
  }

  // ---------- Amazon list (a file from Bright Data's Amazon products dataset) -> eBay by UPC (uses eBay calls only) ----------
  async function loadAz(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]; e.target.value = ""; if (!f) return;
    setError("");
    try {
      const r = readAmazonFile(await f.text());
      const fresh = r.rows.filter((x) => !azSeen.has(x.upc));
      setAzRows(r.rows);
      const why = Object.entries(r.skipped).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, n]) => `${n} ${k}`).join(", ");
      setAzNote(`Loaded ${r.rows.length} products with a UPC from ${r.total} records${why ? ` (left out: ${why})` : ""}. ${fresh.length} not checked yet, best sellers first. Prices come from the file, not live: confirm the price and your delivery date on Amazon before buying.`);
    } catch (err) { setError(`Couldn't read that file: ${(err as Error).message.slice(0, 120)}. Use the CSV or JSON download from the dataset page.`); }
  }
  /** Check a batch of Amazon products on eBay by UPC, then read the winners' Amazon pages live. Returns how many are still profitable. */
  async function checkRows(todo: AzRow[], seenNow: Set<string>): Promise<{ found: number; hits: string[] }> {
    const j = await post("/api/discover/azlist", { rows: todo, ship: money.ship, minProfit: money.minProfit, fee: money.fee, tax: money.tax, extra: money.extra, maxCost: money.maxCost });
    addCalls(j.calls?.ebay ?? todo.length);
    (j.checked as string[]).forEach((u) => seenNow.add(u)); setAzSeen(new Set(seenNow)); put("discover:azseen", JSON.stringify([...seenNow].slice(-8000)));
    setDropped((prev) => [...prev, ...(j.dropped as { label: string; why: string }[])].slice(-120));
    setFunnels((p) => [{ at: Date.now(), source: "Amazon list", steps: j.funnel.steps }, ...p].slice(0, 4));
    let matched = j.results as Matched[];
    const pays = (x: Matched) => { const o = evaluate(x.c, x.c.demand, x.match, money); return !("skip" in o) && o.net >= money.minProfit; };
    const win = matched.filter(pays).filter((x) => !isExcluded(x.c.label));
    if (win.length) {
      setBusy(`${win.length} look${win.length === 1 ? "s" : ""} profitable: reading ${win.length === 1 ? "its" : "their"} Amazon page${win.length === 1 ? "" : "s"} live for today's price and stock…`);
      try { const fresh = await liveRead(win.slice(0, 10)); matched = matched.map((x) => fresh.find((y) => y.match.asin === x.match.asin) ?? x); }
      catch (e) { setError(`Couldn't re-check the winners on Amazon (${(e as Error).message}). Their price is from the search data, so open the page before buying.`); }
    }
    setResults((prev) => [...prev.filter((p) => !matched.some((m) => m.match.asin === p.match.asin)), ...matched].slice(-60));
    const hits = matched.filter(pays).map((x) => x.match.asin);
    return { found: hits.length, hits };
  }
  /** Today's price, stock and arrival for these products, straight from their Amazon pages (1 credit each). */
  async function liveRead(list: Matched[]): Promise<Matched[]> {
    const j = await post("/api/discover/live", { asins: [...new Set(list.map((x) => x.match.asin))] }); addCredits(j.credits ?? 0);
    const items = j.items as { asin: string; price?: number; available?: boolean; delivery?: Match["delivery"]; title: string }[];
    return list.flatMap((x) => { const l = items.find((i) => i.asin === x.match.asin); if (!l) return []; 
      return [{ ...x, match: { ...x.match, title: l.title || x.match.title, price: l.price, available: l.price === undefined ? false : l.available, delivery: x.match.delivery?.status === "confirmed" ? x.match.delivery : l.delivery, fetchedAt: j.at as number } }]; });
  }
  async function recheck(r: Result) {
    if (busy) return; setError(""); setBusy("Reading the Amazon page live (1 credit)…");
    try { const [n] = await liveRead([{ c: r.c, match: r.match }]); if (!n) throw new Error("Amazon's page couldn't be read just now"); setResults((prev) => prev.map((p) => (p.match.asin === n.match.asin ? n : p))); }
    catch (e) { setError((e as Error).message); } finally { setBusy(""); }
  }

  /**
   * The main button. Buys a small slice of Amazon products that already pass the basics (UPC, in stock, your price range, selling), checks each on eBay for free,
   * and re-reads only the winners live. It learns which kind of search and which departments pay, and never pays for the same product twice.
   */
  async function findDeals() {
    if (busy || needShip()) return;
    setError(""); setOpen(""); saveInputs(); stopRef.current = false; setAzNote("");
    const seenNow = new Set(azSeen); let rowsNow = azRows.filter((r) => !seenNow.has(r.upc)); let found = 0; let checked = 0; let spent = 0;
    const hunts = readJson<Rate>("discover:hunts", {}); const depts = readJson<Rate>("discover:depts", {}); const tired = new Set<string>(); let best = false; let empties = 0;
    const bump = (t: Rate, k: string, ok: boolean) => { if (!k) return; const [a, b] = t[k] ?? [0, 0]; t[k] = [a + 1, b + (ok ? 1 : 0)]; };
    const keepRows = () => { setAzRows(rowsNow); put("discover:azrows", JSON.stringify(rowsNow.slice(0, 600))); };
    const paid = (n: number) => { addCredits(n); spent += n; };
    try {
      for (let round = 1; round <= SIZES.length && found < WANT && !stopRef.current; round++) {
        const tag = `Round ${round} of ${SIZES.length} (${found} found so far): `; let hunt: HuntName | "" = "";
        if (rowsNow.length < 20) {   // products already paid for are used up first
          const size = SIZES[round - 1]; const cost = best ? 50 : Math.ceil((size * 5) / 3); const used = num(get(monthKey), 0); const open = get("discover:azjob");
          if (!open && used + cost > CREDIT_CAP) { setError(`Stopped at about ${used} of 5,000 credits, because Bright Data charges real money after that. Credits reset on the 1st.${rowsNow.length ? "" : " If Bright Data shows more left, correct the number in Settings."}`); if (!rowsNow.length) break; }
          else if (best) {
            const idx = num(get("discover:bestidx"), 0); const slug = BEST[idx % BEST.length]; put("discover:bestidx", String(idx + 1));
            setBusy(`${tag}reading Amazon's best sellers in ${slug.replace(/-/g, " ")} (up to 50 credits, can take a few minutes)…`);
            const j = await post("/api/discover/azfind", { limit: 50, minCost: 20, maxCost: money.maxCost, hunt: "hot", best: slug }); paid(j.records ?? 0);
            rowsNow = [...rowsNow, ...(j.rows as AzRow[]).filter((r) => !seenNow.has(r.upc))]; keepRows();
          } else {
            try {
              hunt = pickHunt(hunts, tired); let id = open;
              if (id) hunt = "";   // a search paid for earlier that never finished loading: pick it up instead of paying again
              else {
                const dead = Object.entries(depts).filter(([, [n, ok]]) => n >= 60 && ok === 0).map(([k]) => k).slice(0, 8);
                setBusy(`${tag}searching Amazon for products ${HUNT_TEXT[hunt]} (about ${cost} credits)…`);
                const j = await post("/api/discover/azfind", { limit: size, minCost: Math.min(20, money.maxCost / 2), maxCost: money.maxCost, hunt, skipAsins: readJson<string[]>("discover:azasins", []).slice(-5000), skipDepts: dead });
                id = j.id as string; put("discover:azjob", id);
              }
              setBusy(`${tag}waiting for Bright Data to deliver the products (up to 5 minutes)…`);
              const until = Date.now() + 6 * 60_000; let got: { rows: AzRow[]; records: number } | null = null;
              while (!got && Date.now() < until && !stopRef.current) {
                const r = await fetch(`/api/discover/azfind?id=${encodeURIComponent(id!)}`); const j = await r.json().catch(() => ({}));
                if (!r.ok) { if (j.code !== "rate") put("discover:azjob", ""); throw Object.assign(new Error(j.error || `Request failed (${r.status})`), { code: j.code }); }
                if (j.status === "ready") got = j; else await new Promise((x) => setTimeout(x, POLL.ms));
              }
              if (!got) { setAzNote("The Amazon search is still being prepared. Press the button again in a minute: it picks up where it left off and isn't paid for twice."); break; }
              put("discover:azjob", ""); paid(Math.ceil((got.records * 5) / 3));
              put("discover:azasins", JSON.stringify([...readJson<string[]>("discover:azasins", []), ...got.rows.map((r) => r.asin)].filter((x) => /^[A-Z0-9]{10}$/.test(x)).slice(-6000)));
              rowsNow = [...rowsNow, ...got.rows.filter((r) => !seenNow.has(r.upc))]; keepRows();
            } catch (e) {
              const code = (e as { code?: string }).code;
              if (code === "none" && hunt && empties < 3) { empties++; tired.add(hunt); round--; continue; }   // nothing matched: free, so try the next kind of search
              if (code === "funds" || code === "denied") { best = true; setAzNote(`${(e as Error).message} Using Amazon's best-seller pages instead (1 credit per product).`); round--; continue; }
              throw e;
            }
          }
        }
        const todo = rowsNow.slice(0, 150); if (!todo.length) continue;
        setBusy(`${tag}checking ${todo.length} Amazon products on eBay by barcode (free)…`);
        const r = await checkRows(todo, seenNow);
        found += r.found; checked += todo.filter((x) => seenNow.has(x.upc)).length;
        for (const x of todo) if (seenNow.has(x.upc)) { if (hunt) bump(hunts, hunt, r.hits.includes(x.asin)); bump(depts, x.dept ?? "", r.hits.includes(x.asin)); }
        put("discover:hunts", JSON.stringify(hunts)); put("discover:depts", JSON.stringify(depts));
        rowsNow = rowsNow.filter((x) => !seenNow.has(x.upc)); keepRows();
      }
      if (checked) setAzNote(`Checked ${checked} Amazon products on eBay: ${found} profitable. About ${spent} credits used.`);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(""); }
  }
  async function checkAz() {
    if (busy || needShip()) return;
    setError(""); setOpen(""); saveInputs(); stopRef.current = false;
    const seenNow = new Set(azSeen); let found = 0; const before = seenNow.size;
    try {
      for (let b = 1; b <= 3 && found < WANT && !stopRef.current; b++) {
        const todo = azRows.filter((r) => !seenNow.has(r.upc)).slice(0, 150); if (!todo.length) break;
        setBusy(`Batch ${b} of 3 (${found} found so far): checking ${todo.length} Amazon products on eBay by barcode (free). About a minute…`);
        found += (await checkRows(todo, seenNow)).found;
      }
      setAzNote(`Checked ${seenNow.size - before} products on eBay: ${found} profitable. ${azRows.filter((r) => !seenNow.has(r.upc)).length} left in the file.`);
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(""); }
  }
  const azWaiting = azRows.filter((r) => !azSeen.has(r.upc)).length;

  async function checkMore() {
    if (busy || !waiting.length) return;
    setError("");
    try { await sourceNext(waiting, new Set(done)); } catch (e) { setError((e as Error).message); } finally { setBusy(""); }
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
  /** The first filter that hides a result (or null). Used both to hide and to tell you which filter did it, so nothing disappears without a reason. */
  const hideReason = (r: Result): string | null => {
    const o = r.opp!;
    if (fTier === "verified" && o.tier !== "verified") return "Filters: only verified matches";
    if (fTier === "estimated" && o.tier === "speculative") return "Filters: guesses hidden";
    if (dismissed.includes(keyOf(r))) return "You dismissed it earlier";
    const ex = excluded.find((x) => r.c.label.toLowerCase().includes(x) || (r.match.brand ?? "").toLowerCase().includes(x));
    if (ex) return `On your never-show list ("${ex}")`;
    if (savedOnly && !saved.includes(keyOf(r))) return "Filters: saved only";
    if (fProfit && o.net < num(fProfit)) return `Filters: profit under $${fProfit}`;
    if (fRoi && o.roi * 100 < num(fRoi)) return `Filters: ROI under ${fRoi}%`;
    if (fUnits && r.c.demand.perMonth < num(fUnits)) return `Filters: under ${fUnits} sold a month`;
    if (fSellers && r.c.sellers > num(fSellers)) return `Filters: more than ${fSellers} sellers`;
    if (fRisk !== "any" && o.risk !== fRisk) return `Filters: risk is not ${fRisk}`;
    return null;
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const shown = useMemo(() => good.filter((r) => hideReason(r) === null), [good, fProfit, fRoi, fUnits, fSellers, fRisk, fTier, dismissed, saved, savedOnly, exclude]);
  const hiddenList = good.filter((r) => hideReason(r) !== null).map((r) => ({ label: r.c.label, net: r.opp!.net, why: hideReason(r)!, key: keyOf(r), word: excluded.find((x) => r.c.label.toLowerCase().includes(x) || (r.match.brand ?? "").toLowerCase().includes(x)) }));
  /** One click to undo whatever hides it: un-dismiss it, or take the word off the never-show list. Profit/ROI/other filters are cleared too. */
  const showAgain = (h: { key: string; why: string; word?: string }) => {
    if (h.why.startsWith("You dismissed")) setDismissed((p) => p.filter((k) => k !== h.key));
    else if (h.word) { const next = exclude.split(/[,\n]/).map((x) => x.trim()).filter((x) => x && x.toLowerCase() !== h.word).join(", "); setExclude(next); put("discover:exclude", next); }
    else { setFProfit(""); setFRoi(""); setFUnits(""); setFSellers(""); setFRisk("any"); setFTier("all"); setSavedOnly(false); }
  };
  // the delivery rule splits the list: ready to buy, needs your confirmation, or can't reach you in time
  const ready = shown.filter((r) => r.opp!.qual.q === "qualified");
  const pending = shown.filter((r) => r.opp!.qual.q === "needs_check");
  const cant = shown.filter((r) => r.opp!.qual.q === "unqualified");

  const inp = "rounded border border-zinc-300 px-2 py-1.5 text-sm bg-white";
  const d = diag;
  const last = funnels[0];

  /** You read the arrival line off Amazon's page for your address and entered it: that is what turns "not qualified yet" into qualified. */
  function confirmArrival(r: Result) {
    const k = keyOf(r);
    const dv = confirmDelivery((typed[k] ?? "").trim(), "Amazon");
    if (!dv) { setConfirmMsg((p) => ({ ...p, [k]: "Couldn't read an arrival date from that. Paste the line Amazon shows (like \"Arrives Tue, Dec 23\") or type a date like Dec 23." })); return; }
    setConfirmMsg((p) => ({ ...p, [k]: "" })); setTyped((p) => ({ ...p, [k]: "" }));
    setResults((prev) => prev.map((p) => (p.match.asin === r.match.asin ? { ...p, match: { ...p.match, delivery: dv } } : p)));
  }

  const confirmBox = (r: Result) => {
    const k = keyOf(r);
    return (
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <input value={typed[k] ?? ""} onChange={(e) => setTyped((p) => ({ ...p, [k]: e.target.value }))} onKeyDown={(e) => { if (e.key === "Enter") confirmArrival(r); }}
            placeholder={`Paste what Amazon shows for ${zip || "your ZIP"}, e.g. FREE delivery Tue, Dec 23`} className={`${inp} min-w-0 flex-1 text-xs`} />
          <button onClick={() => confirmArrival(r)} className="rounded border border-zinc-300 px-2.5 py-1 text-xs">Confirm arrival</button>
        </div>
        {confirmMsg[k] && <p className="text-xs text-red-700">{confirmMsg[k]}</p>}
      </div>
    );
  };

  // one opportunity. The first box says whether delivery qualifies and how that is known; the rest is the profit and demand evidence.
  const card = (r: Result) => {
        const { c, match: m, opp: op } = r; const o = op!; const key = keyOf(r);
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
                {m.image && <figure className="text-center text-[10px] text-zinc-400">{/* eslint-disable-next-line @next/next/no-img-element */}<img src={m.image} alt="Amazon item" className="h-20 w-20 rounded object-contain bg-zinc-50" />Amazon</figure>}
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
                <p className="text-xs text-zinc-600 truncate" title={m.title}>Amazon: {m.title}{m.bought ? ` · ${m.bought}` : ""}</p>
                <div className="mt-1 grid grid-cols-2 gap-x-4 gap-y-0.5 text-xs sm:grid-cols-4">
                  <span>Buy at Amazon <b>{usd(o.cost)}</b>{(dv?.shipCost ?? 0) > 0 ? <i className="text-zinc-400"> (incl. {usd(dv!.shipCost!)} delivery)</i> : null}{money.extra > 0 ? <i className="text-zinc-400"> + {money.extra}% tax = {usd(o.cost * (1 + money.extra / 100))}</i> : null}</span>
                  <span>Sell for about <b>{usd(o.sell)}</b> <i className="text-zinc-400">(eBay, {c.prices.sold !== undefined ? "sold-price based" : "asking price"})</i></span>
                  <span>Net profit <b className="text-emerald-700">{usd(o.net)}</b> <i className="text-zinc-400">(estimated)</i></span>
                  <span title="If Amazon's price is above this today, skip it">Don&apos;t pay over <b>{usd(o.maxBuy)}</b></span>
                  <span title="Prove it sells before you put more money in">First buy <b>{o.firstBuy} unit{o.firstBuy === 1 ? "" : "s"}</b></span>
                  <span>Margin {(o.margin * 100).toFixed(0)}% · ROI {(o.roi * 100).toFixed(0)}%</span>
                  <span>Sold on eBay <b>{c.demand.soldTotal}</b> <i className="text-zinc-400">(eBay count, {c.demand.withSold} listing{c.demand.withSold === 1 ? "" : "s"})</i></span>
                  <span>About {c.demand.perMonth.toFixed(1)} a month <i className="text-zinc-400">(at least)</i></span>
                  <span>{c.sellers} seller{c.sellers === 1 ? "" : "s"}, {c.listings} listing{c.listings === 1 ? "" : "s"}</span>
                  <span>≈ ${o.monthlyProfit.toFixed(0)} a month for you{o.daysPerSale ? `, a sale every ~${Math.round(o.daysPerSale)} days` : ""}</span>
                </div>
                {m.fetchedAt && <p className="mt-1 text-[11px] text-zinc-400">Amazon price read {ago(m.fetchedAt)}.</p>}
              </div>
            </div>
            {o.flags.length > 0 && <ul className="text-xs space-y-0.5">{o.flags.map((f, i) => <li key={i} className={f.level === "warn" ? "text-amber-700" : "text-zinc-500"}>{f.level === "warn" ? "⚠ " : "• "}{f.text}</li>)}</ul>}
            {(q.q !== "qualified" || dv?.status !== "verified") && confirmBox(r)}
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <button onClick={() => setOpen(open === key ? "" : key)} className="underline text-zinc-700">{open === key ? "Hide research" : "Why this score / see the research"}</button>
              <a href={m.url} target="_blank" rel="noreferrer" className="underline text-zinc-700">Amazon page</a>
              <a href={`https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(upc || c.amazonQuery)}&LH_Sold=1&LH_Complete=1&LH_ItemCondition=1000`} target="_blank" rel="noreferrer" className="underline text-zinc-700">Sold on eBay</a>
              <a href={`https://www.ebay.com/sh/research?marketplace=EBAY-US&keywords=${encodeURIComponent(c.amazonQuery || upc || "")}&dayRange=90&tabName=SOLD`} target="_blank" rel="noreferrer" className="underline text-zinc-700">Product Research (90 days)</a>
              <button onClick={() => onImport(m.url, o.sell)} className="rounded bg-zinc-900 px-2.5 py-1 text-white">Import and list at {usd(o.sell)}</button>
              <button onClick={() => recheck(r)} disabled={!!busy} className="underline text-zinc-700 disabled:opacity-50">Re-check Amazon now</button>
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

  const nDropped = dropped.length + rejected.length;
  return (
    <div className="space-y-4">
      <PasteScout money={money} maxDays={days} excluded={excluded} onImport={onImport} />

      {/* 1. everything you need to start: three numbers and one button */}
      <div className="rounded-lg border border-zinc-200 bg-white p-3 space-y-3">
        <div className="grid grid-cols-3 gap-3 text-xs text-zinc-600">
          <label>Shipping label $<input inputMode="decimal" value={ship} onChange={(e) => { setShip(e.target.value); put("calc:lastShip", e.target.value); }} className={`${inp} w-full mt-1`} placeholder="7.53" /></label>
          <label>Min profit $<input inputMode="decimal" value={minProfit} onChange={(e) => setMinProfit(e.target.value)} className={`${inp} w-full mt-1`} /></label>
          <label>Max cost to buy $<input inputMode="decimal" value={maxCost} onChange={(e) => setMaxCost(e.target.value)} className={`${inp} w-full mt-1`} /></label>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button onClick={findDeals} disabled={!!busy} className="rounded bg-zinc-900 px-4 py-2 text-sm text-white disabled:opacity-50">{busy ? "Working…" : "Find deals"}</button>
          {busy && <button onClick={() => { stopRef.current = true; }} className="rounded border border-zinc-300 px-3 py-2 text-sm">Stop after this step</button>}
        </div>
        <p className="text-xs text-zinc-500">{busy || `Searches Amazon for in-stock products from about $20 to $${money.maxCost} that are selling, checks each one on eBay by barcode, then re-reads the winners live. Stops at ${WANT} profitable products or ${SIZES.length} rounds (up to about ${Math.ceil(SIZES.reduce((a, b) => a + b, 0) * 5 / 3)} credits).`}</p>
        {azNote && <p className="text-xs text-zinc-700">{azNote}</p>}
        {error && <p className="text-sm text-red-700">{error}</p>}
        <details className="text-xs text-zinc-600">
          <summary className="cursor-pointer text-zinc-500">Other ways to search{waiting.length + azWaiting > 0 ? ` (${waiting.length + azWaiting} products waiting)` : ""}</summary>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <button onClick={scanEbay} disabled={!!busy} className="rounded border border-zinc-300 px-3 py-1.5 disabled:opacity-50">Scan eBay categories first</button>
            {waiting.length > 0 && !busy && <button onClick={checkMore} className="rounded border border-zinc-300 px-3 py-1.5">Check {Math.min(BATCH, waiting.length)} more on Amazon ({waiting.length} waiting)</button>}
            <label className={`rounded border border-zinc-300 px-3 py-1.5 ${busy ? "opacity-50" : "cursor-pointer"}`}>Load Amazon file<input type="file" accept=".csv,.json,.jsonl,.ndjson,.txt" className="hidden" disabled={!!busy} onChange={loadAz} /></label>
            {azWaiting > 0 && !busy && <button onClick={checkAz} className="rounded border border-zinc-300 px-3 py-1.5">Check {Math.min(150, azWaiting)} on eBay ({azWaiting} waiting)</button>}
          </div>
          <p className="mt-1 text-zinc-500">The eBay scan uses far more eBay calls and finds less. Don&apos;t buy a dataset file for this: the marketplace download has a $250 minimum, and Find deals does the same search on your free credits.</p>
        </details>
        <details className="text-xs text-zinc-600">
          <summary className="cursor-pointer text-zinc-500">Settings</summary>
          <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <label>Never show (brands or words)<input value={exclude} onChange={(e) => setExclude(e.target.value)} className={`${inp} w-full mt-1`} placeholder="apple, nike" /></label>
            <label>Your ZIP<input inputMode="numeric" maxLength={5} value={zip} onChange={(e) => { setZip(e.target.value); put("discover:zip", e.target.value); }} className={`${inp} w-full mt-1`} placeholder="77498" /></label>
            <label title="The latest you can have it in hand. Anything that can't be shown to arrive in time is marked not qualified.">Handling time: must reach you within (days)<input inputMode="numeric" value={maxDays} onChange={(e) => { setMaxDays(e.target.value); put("discover:handling", e.target.value); }} className={`${inp} w-full mt-1`} /></label>
            <label title="Texas sales tax in Sugar Land is 8.25%. Set 0 if you buy tax-exempt. Shared with the Calculator.">Sales tax + extras on cost %<input inputMode="decimal" value={taxPct} onChange={(e) => { setTaxPct(e.target.value); put("calc:extra", e.target.value); }} className={`${inp} w-full mt-1`} /></label>
          </div>
          <p className="mt-2 text-zinc-500">Delivery rule: an item is only &quot;ready to buy&quot; when it can reach you within {days} day{days === 1 ? "" : "s"} <i>and you confirmed it</i>. Amazon&apos;s data shows the arrival date for the scraper&apos;s location, not yours, so open the Amazon page, read the date for {zip || "your ZIP"} and paste it into the box on the card.</p>
          <p className="mt-1 text-zinc-500">Amazon (Bright Data): {status === null ? "…" : status.brightdata ? <b className="text-emerald-700">connected</b> : <b className="text-red-700">not connected</b>}, about <input aria-label="Credits used this month" inputMode="numeric" value={credits} onChange={(e) => { const v = Math.max(0, Math.round(num(e.target.value, 0))); setCredits(v); put(monthKey, String(v)); }} className="w-16 rounded border border-zinc-300 px-1 text-center" /> of 5,000 free credits used this month (match it to Bright Data&apos;s own page; Opex stops at {CREDIT_CAP}){saveCr ? `, ${saveCr} saved by skipping doomed leads` : ""}. eBay lookups today: about {ebayCalls} of 5,000.</p>
        </details>
      </div>

      {/* 2. what the last scan did, in one line, with the detail folded away */}
      {last && (
        <details className="rounded-lg border border-zinc-200 bg-white p-3 text-xs text-zinc-600">
          <summary className="cursor-pointer">Last scan ({ago(last.at)}): {last.source === "Amazon list" ? <>{last.steps[0]?.n.toLocaleString()} Amazon products → {last.steps[2]?.n ?? 0} also on eBay → {last.steps[last.steps.length - 1]?.n} with a big enough price gap and real sales</> : <>{last.steps[0]?.n.toLocaleString()} eBay listings → {last.steps[last.steps.length - 1]?.n} with a UPC</>}. <b>{good.length}</b> profitable on your list</summary>
          <ol className="mt-2 space-y-0.5">{last.steps.map((s, i) => <li key={i} className="flex gap-2"><b className="w-12 shrink-0 text-right tabular-nums text-zinc-900">{s.n}</b><span>{s.label}</span></li>)}</ol>
          {amzNote && <p className="mt-2">{amzNote}</p>}
          {d && (
            <p className={`mt-2 ${d.withSold === 0 ? "text-red-800" : ""}`}>eBay scan: read {leaves.length} categories ({leaves.slice(0, 10).map((l) => l.name).join(", ")}{leaves.length > 10 ? "…" : ""}). Asked eBay for the sold count of {d.asked} listings: <b>{d.withSold} came back with a number</b>.
              {d.withSold === 0 ? ` eBay isn't giving sold counts${d.firstError ? ` (eBay said: ${d.firstError})` : ""}.` : ""}{d.rootsFailed.length > 0 ? ` Couldn't read these eBay departments: ${d.rootsFailed.join(", ")}.` : ""}</p>
          )}
        </details>
      )}

      {/* 3. results first; filters are folded away */}
      {good.length > 0 && (
        <details className="rounded-lg border border-zinc-200 bg-white p-3 text-xs text-zinc-600">
          <summary className="cursor-pointer">Filters{fProfit || fRoi || fUnits || fSellers || fRisk !== "any" || savedOnly || fTier !== "estimated" ? " (on)" : ""}</summary>
          <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-7">
            <label>Show<select value={fTier} onChange={(e) => setFTier(e.target.value as typeof fTier)} className={`${inp} w-full mt-1`}><option value="verified">Verified only</option><option value="estimated">Verified + estimated</option><option value="all">Everything (incl. guesses)</option></select></label>
            <label>Net profit at least $<input inputMode="decimal" value={fProfit} onChange={(e) => setFProfit(e.target.value)} className={`${inp} w-full mt-1`} /></label>
            <label>ROI at least %<input inputMode="decimal" value={fRoi} onChange={(e) => setFRoi(e.target.value)} className={`${inp} w-full mt-1`} /></label>
            <label>Sales a month at least<input inputMode="decimal" value={fUnits} onChange={(e) => setFUnits(e.target.value)} className={`${inp} w-full mt-1`} /></label>
            <label>Sellers at most<input inputMode="numeric" value={fSellers} onChange={(e) => setFSellers(e.target.value)} className={`${inp} w-full mt-1`} /></label>
            <label>Risk<select value={fRisk} onChange={(e) => setFRisk(e.target.value)} className={`${inp} w-full mt-1`}><option value="any">Any</option><option>Low</option><option>Medium</option><option>High</option></select></label>
            <label className="flex items-end gap-2 pb-1"><input type="checkbox" checked={savedOnly} onChange={(e) => setSavedOnly(e.target.checked)} />Saved only ({saved.length})</label>
          </div>
        </details>
      )}

      {ready.length > 0 && <p className="text-sm font-semibold text-zinc-900">Ready to buy ({ready.length}) <span className="font-normal text-zinc-500">arrival confirmed within {days} day{days === 1 ? "" : "s"}</span></p>}
      {ready.map(card)}
      {pending.length > 0 && <p className="text-sm font-semibold text-zinc-900">Profitable, confirm delivery ({pending.length}) <span className="font-normal text-zinc-500">open the Amazon page, read the arrival date for {zip || "your ZIP"} and paste it in the box</span></p>}
      {pending.map(card)}
      {cant.length > 0 && (
        <details className="rounded-lg border border-zinc-200 bg-white p-3 text-xs text-zinc-600"><summary className="cursor-pointer">Too slow: profitable on paper, but won&apos;t reach you in {days} day{days === 1 ? "" : "s"} ({cant.length})</summary>
          <ul className="mt-2 space-y-3">{cant.map((r) => {
            const o = r.opp!;
            return (
              <li key={keyOf(r)} className="space-y-1">
                <p><b className="text-zinc-800">{r.c.label.slice(0, 70)}</b>: buy {usd(o.cost)} at Amazon, net {usd(o.net)} if it could reach you in time. <span className="text-red-800">{o.qual.why}</span> <a href={r.match.url} target="_blank" rel="noreferrer" className="underline">Amazon page</a></p>
                {confirmBox(r)}
              </li>
            );
          })}</ul></details>
      )}

      {!busy && last && good.length === 0 && (
        <p className="text-sm text-zinc-600">Nothing cleared your ${money.minProfit} minimum this time{near.length ? ", but the closest misses are below" : ""}. Press Find deals again: it never checks the same product twice.</p>
      )}
      {hiddenList.length > 0 && (
        <div className="rounded border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 space-y-1">
          <p className="font-medium">{shown.length === 0 ? `${hiddenList.length} profitable ${hiddenList.length === 1 ? "product is" : "products are"} hidden by your settings, not missing:` : `${hiddenList.length} more profitable ${hiddenList.length === 1 ? "product is" : "products are"} hidden by your settings:`}</p>
          {hiddenList.map((h, i) => <p key={i}>• {h.label.slice(0, 70)} (about ${h.net.toFixed(0)} profit): <b>{h.why}</b> <button onClick={() => showAgain(h)} className="underline ml-1">Show it again</button></p>)}
        </div>
      )}

      {near.length > 0 && (
        <details className="text-xs text-zinc-600"><summary className="cursor-pointer">Closest misses: real products under your ${money.minProfit} minimum ({near.length})</summary>
          <ul className="mt-2 space-y-1">{near.map((r) => <li key={keyOf(r)}>{r.c.label.slice(0, 70)}: buy {usd(r.opp!.cost)}, sell about {usd(r.opp!.sell)}, <b>net {usd(r.opp!.net)}</b>, about {r.c.demand.perMonth.toFixed(1)} sales a month, ≈ ${r.opp!.monthlyProfit.toFixed(0)}/month for you. <a href={r.match.url} target="_blank" rel="noreferrer" className="underline">Amazon</a></li>)}</ul>
          <p className="mt-1 text-zinc-500">If several of these sell often, a lower minimum profit may earn you more per month. Your call.</p></details>
      )}

      {nDropped > 0 && (
        <details className="text-xs text-zinc-500"><summary className="cursor-pointer">Looked at but dropped ({nDropped})</summary>
          <button className="mb-1 mt-1 underline" onClick={() => { const e = emptyLearn(); learnRef.current = e; setLearn(e); put("discover:learn", JSON.stringify(e)); }}>Forget what the scan has learned ({Object.keys(learn.leaf).length} categories, {Object.keys(learn.tok).length} words)</button>
          <ul className="mt-2 space-y-1">{[...rejected, ...dropped].map((x, i) => <li key={i}>{x.label.slice(0, 80)}: {x.why}</li>)}</ul></details>
      )}
    </div>
  );
}
