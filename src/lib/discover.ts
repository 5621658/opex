// Pure logic for the Discover tab. No network calls here, so it can be tested on its own.
// Everything that comes from eBay or Amazon is labelled by where it came from; guesses are labelled "estimated".
import type { Listing, SoldInfo } from "./ebay";
import { deliveryFactor, qualify, type Delivery, type Qualification } from "./delivery";

const STOP = new Set(["the", "and", "for", "with", "of", "in", "to", "a", "an", "by", "from", "new", "pack", "set", "pcs", "pc", "piece", "pieces", "free", "shipping", "fast", "sealed", "genuine", "original", "brand", "lot", "qty", "us", "usa", "inch", "in.", "oem"]);
const COLORS = new Set(["black", "white", "red", "blue", "green", "pink", "gray", "grey", "silver", "gold", "purple", "yellow", "orange", "brown", "beige", "navy"]);
// a model number has letters and at least two digits (MK808, NT301). Specs like obd2, 1080p, 32oz, 10000mah, usb-c are not model numbers.
const isModel = (t: string) => /^(?=.*[a-z])(?=(?:.*\d){2})[a-z0-9-]{4,}$/.test(t) && !/^\d+[a-z]{1,5}$/.test(t) && !/^(usb|hdmi|ps|xbox|gen|wifi|bt|ip)\d*[a-z]?$/.test(t);

export function tokens(title: string): string[] {
  return [...new Set(title.toLowerCase().replace(/[^a-z0-9\s-]/g, " ").split(/\s+/).map((t) => t.replace(/^-+|-+$/g, "")).filter((t) => (t.length >= 3 || /\d/.test(t)) && !STOP.has(t) && !COLORS.has(t)))];
}

/** eBay's UPC search wants the 12-digit UPC. A 13-digit code that starts with 0 is the same UPC with a zero in front. Anything else (a real EAN) is skipped, not guessed. */
export function normUpc(u: unknown): string {
  let d = String(u ?? "").replace(/\D/g, "");
  if (d.length === 13 && d.startsWith("0")) d = d.slice(1);
  if (d.length === 14 && d.startsWith("00")) d = d.slice(2);
  return /^\d{12}$/.test(d) ? d : "";
}

export type Cluster = {
  id: string; label: string; tokens: string[]; model: string[]; path?: string;
  items: Listing[]; sellers: number;
  prices: { min: number; p25: number; median: number; max: number; sold?: number };   // landed prices (item + shipping); sold = typical price of listings that have sold
  image: string; catName: string;
};

const quantile = (sorted: number[], q: number) => { if (!sorted.length) return 0; const i = (sorted.length - 1) * q; const lo = Math.floor(i), hi = Math.ceil(i); return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo); };

/** Group listings that are the same product: they share a model number, or most of their title words. Best-match order is kept. */
export function clusterListings(items: Listing[]): Cluster[] {
  type Tmp = { rep: Set<string>; model: Set<string>; items: Listing[] };
  const groups: Tmp[] = [];
  for (const it of items) {
    const t = tokens(it.title); if (t.length < 2) continue;
    const set = new Set(t); const models = t.filter(isModel);
    let hit: Tmp | undefined;
    for (const g of groups) {
      const inter = t.filter((x) => g.rep.has(x)).length;
      const jac = inter / (new Set([...t, ...g.rep]).size || 1);
      if (models.some((m) => g.model.has(m)) && jac >= 0.2) { hit = g; break; }
      const conflict = models.length > 0 && g.model.size > 0 && !models.some((m) => g.model.has(m));   // two different model numbers are two products
      if (!conflict && jac >= 0.55) { hit = g; break; }
    }
    if (hit) { hit.items.push(it); models.forEach((m) => hit!.model.add(m)); }
    else groups.push({ rep: set, model: new Set(models), items: [it] });
  }
  return groups.map((g, i) => {
    const landed = g.items.map((x) => x.price + x.ship).sort((a, b) => a - b);
    const first = g.items[0];
    return {
      id: `c${i}`, label: first.title, tokens: [...g.rep], model: [...g.model], items: g.items,
      sellers: new Set(g.items.map((x) => x.seller || x.itemId)).size,
      prices: { min: landed[0], p25: quantile(landed, 0.25), median: quantile(landed, 0.5), max: landed[landed.length - 1] },
      image: g.items.find((x) => x.image)?.image ?? "", catName: first.catName,
    };
  });
}

/** Which listings to ask eBay for sold counts: bigger clusters first (a product listed by several sellers is a better lead), two per cluster, different sellers, no variation listings. */
export function pickSamples(clusters: Cluster[], budget: number): Map<string, string[]> {
  const out = new Map<string, string[]>(); let used = 0;
  const order = [...clusters].sort((a, b) => b.items.length - a.items.length);
  for (const c of order) {
    if (used >= budget) break;
    const seen = new Set<string>(); const ids: string[] = [];
    for (const it of c.items) {
      if (it.variation || seen.has(it.seller)) continue;
      seen.add(it.seller); ids.push(it.itemId);
      if (ids.length >= (c.items.length > 1 ? 2 : 1) || used + ids.length >= budget) break;
    }
    if (ids.length) { out.set(c.id, ids); used += ids.length; }
  }
  return out;
}

export type Demand = {
  checked: number;          // listings we asked eBay about
  withSold: number;         // of those, how many came back with a sold count
  soldTotal: number;        // units sold across those listings (their whole lifetime)
  perMonth: number;         // units per month across the checked listings (a floor: listings we didn't check add more)
  oldestMonths: number;
  gtin?: string; brand?: string;
};

const MONTH = 30.44 * 86400_000;
export function demandFor(ids: string[], infos: Map<string, SoldInfo>, now = Date.now()): Demand {
  let withSold = 0, soldTotal = 0, perMonth = 0, oldest = 0; let gtin: string | undefined, brand: string | undefined;
  for (const id of ids) {
    const i = infos.get(id); if (!i?.ok) continue;
    gtin ||= i.gtin; brand ||= i.brand;
    if (i.sold === undefined) continue;
    withSold++; soldTotal += i.sold;
    const age = i.created ? Math.max(1, (now - Date.parse(i.created)) / MONTH) : undefined;   // a listing younger than a month counts as one month so a lucky week isn't inflated
    if (age) { perMonth += i.sold / age; oldest = Math.max(oldest, age); }
  }
  return { checked: ids.length, withSold, soldTotal, perMonth, oldestMonths: oldest, gtin, brand };
}

/** Price numbers for a set of listings (landed prices). `sold` is the typical price of the listings that have actually sold. */
export function priceStats(landed: number[], sold?: number) {
  const s = [...landed].sort((a, b) => a - b);
  return { min: s[0] ?? 0, p25: quantile(s, 0.25), median: quantile(s, 0.5), max: s[s.length - 1] ?? 0, ...(sold !== undefined ? { sold } : {}) };
}

/** For an exact product (same UPC): which listings to ask eBay for sold counts. eBay's best-match order puts popular listings first; one per seller, no variation listings. */
export function pickGtinSample(items: Listing[], n = 6): string[] {
  const seen = new Set<string>(); const out: string[] = [];
  for (const it of items) {
    if (it.variation || seen.has(it.seller)) continue;
    seen.add(it.seller); out.push(it.itemId);
    if (out.length >= n) break;
  }
  return out;
}

/** The middle landed price of the listings that have sold at least once: what buyers have actually paid, as opposed to what sellers ask. */
export function soldPriceOf(items: Listing[], infos: Map<string, SoldInfo>): number | undefined {
  const v = items.filter((x) => (infos.get(x.itemId)?.sold ?? 0) > 0).map((x) => x.price + x.ship).sort((a, b) => a - b);
  return v.length ? quantile(v, 0.5) : undefined;
}

/** Which of these Amazon records is the product with this UPC? Exact matches only; anything vaguer is left to the title matcher and marked as a guess. */
export function matchByUpc(c: { gtin: string; tokens: string[]; model: string[]; label?: string; path?: string }, cands: AmzCand[], why?: string[]): Match | undefined {
  const want = digits(c.gtin); let best: Match | undefined;
  const rank = (m: Match) => (m.how === "upc" ? 0 : 1) * 1000 + (m.available === false ? 500 : 0) + (m.price ?? 9999);
  for (const a of cands) {
    if (!a.title) continue;
    const bad = rejectReason({ label: c.label ?? "", path: c.path }, a);
    if (bad) { why?.push(`"${a.title.slice(0, 50)}": ${bad}`); continue; }
    const at = new Set(tokens(a.title + " " + (a.model ?? "")));
    const hit = c.tokens.filter((t) => at.has(t)).length; const overlap = c.tokens.length ? hit / c.tokens.length : 0;
    const listed = a.gtin.split(/\s+/).some((g) => digits(g) === want);
    const searched = !listed && a.qUpc !== undefined && digits(a.qUpc) === want;
    if (!listed && !searched) continue;
    if (searched && overlap < 0.15) { why?.push(`"${a.title.slice(0, 50)}": found by that UPC but shares almost no words with the eBay listing.`); continue; }
    const m: Match = { ...a, how: listed ? "upc" : "upc-search", overlap };
    if (!best || rank(m) < rank(best)) best = m;
  }
  return best;
}

// ---------- money ----------
// extra = what you pay on top of the price when you buy: sales tax (8.25% in Sugar Land) plus anything else, as a percent. maxDays = the latest you can receive it.
export type Money = { ship: number; fee: number; tax: number; extra: number; minProfit: number; maxCost: number; maxDays?: number };
export function netProfit(sell: number, cost: number, m: Money) {
  const fee = sell * (m.fee / 100) * (1 + m.tax / 100);
  const costAll = cost * (1 + m.extra / 100);
  const net = sell - fee - costAll - m.ship;
  return { fee, net, margin: sell > 0 ? net / sell : 0, roi: costAll > 0 ? net / costAll : 0 };
}

// ---------- Amazon match ----------
// A "source" is where you would buy the item: an Amazon page. `asin` is its unique id.
export type AmzCand = {
  asin: string; url: string; title: string; brand: string; image: string | null; price?: number; gtin: string; model?: string; available?: boolean; bought?: string; cats?: string;
  src?: "amazon"; regular?: number; fetchedAt?: number; qUpc?: string;
  delivery?: Delivery;      // how and when it gets to you, and how that is known (see delivery.ts)
};
// upc = the source page itself lists the same UPC; upc-search = found by searching that UPC but the page doesn't print it; model/title = guesses
export type Match = AmzCand & { how: "upc" | "upc-search" | "model" | "title"; overlap: number };
export type Tier = "verified" | "estimated" | "speculative";

// ---------- is the Amazon page even the right kind of thing? ----------
// A shared word or two in a title proves nothing (an Amazon paperback novel was once "matched" to a Nintendo game). These checks reject outright.
const NOT_GOODS = /\b(books?|kindle( store| ebooks?)?|audible|audiobooks?|movies? ?(&|and) ?tv|cds? ?(&|and) ?vinyl|digital music|magazines?|gift cards?|prime video|apps? ?(&|and) ?games)\b/i;
const MEDIA_TITLE = /\b(paperback|hardcover|kindle edition|audiobook|audio cd|mass market|dvd|blu-?ray|vhs|poster|art print|decal|sticker|wall art|coloring book|strategy guide|game guide|walkthrough|unofficial guide|hint book|novel)\b/i;
const GAME_CATS = /video games|electronics|toys|computers|cell phones|software/i;
export function rejectReason(c: { label: string; path?: string }, a: { title: string; cats?: string }): string | undefined {
  const ebay = `${c.label} ${c.path ?? ""}`;
  const cats = a.cats ?? "";
  if (cats && NOT_GOODS.test(cats) && !NOT_GOODS.test(ebay)) return `Amazon files it under "${(cats.match(NOT_GOODS) ?? [""])[0]}", not a physical product like eBay's.`;
  const mt = `${a.title} ${cats}`.match(MEDIA_TITLE);
  if (mt && !MEDIA_TITLE.test(ebay)) return `Amazon's item is a "${mt[0]}", which eBay's listing isn't.`;
  if (/video games/i.test(c.path ?? "") && cats && !GAME_CATS.test(cats)) return `eBay's listing is a video game, but Amazon files this under "${cats.split(">")[0].trim().slice(0, 40)}".`;
  return undefined;
}

/** Number of units in a title ("6 pack", "lot of 4", "set of 2", "x3"). 1 when it doesn't say. */
export function packOf(t: string): number {
  const m = t.toLowerCase().match(/(?:lot|set|pack|bundle|case) of (\d{1,3})\b|\b(\d{1,3}) ?-? ?(?:pack|pcs|pc|pieces?|count|ct|pairs?)\b|\b(\d{1,2}) ?x\b|\bx ?(\d{1,2})\b/);
  const n = m ? Number(m[1] ?? m[2] ?? m[3] ?? m[4]) : 1;
  return Number.isFinite(n) && n >= 1 && n <= 500 ? n : 1;
}

/** How many units a listing sells as a multipack: "5 Pack", "pack of 5", "lot of 3", "2x Foo", "Foo x2". Undefined when the title doesn't say. */
export function multipackOf(t: string): number | undefined {
  const s = t.toLowerCase();
  const m = s.match(/\b(?:lot|set|pack|packs|bundle|case|box|qty|quantity)(?: of|:)? ?\(?(\d{1,3})\b(?! ?(?:oz|ml|lb|g|in|inch|ft|mm|cm|w|v|mah|gb|tb)\b)/) ?? s.match(/\b(\d{1,3})[ -]?(?:pack|packs|pk|pks)\b/) ?? s.match(/^\(?(\d{1,2}) ?x\)? /) ?? s.match(/ x ?(\d{1,2})\)?$/);
  const n = m ? Number(m[1]) : NaN;
  return n >= 1 && n <= 500 ? n : undefined;
}
const countsIn = (t: string) => new Set([...t.toLowerCase().matchAll(/\b(\d{1,3})[ -]?(?:pack|packs|pk|pcs?|pieces?|count|ct|pairs?|rolls?|cans?|bottles?|bars?|units?|sets?|sticks?)\b/g)].map((m) => Number(m[1])));
/**
 * Sellers often put a single item's UPC on a "5 pack", so an exact UPC match can still compare five units with one. Returns how many Amazon units make up
 * one eBay listing: 1 = same size (or eBay's title says nothing), 5 = eBay sells five of what Amazon sells, 0 = different sizes that don't divide evenly.
 */
export function packRatio(ebayTitle: string, amazonTitle: string): number {
  const e = multipackOf(ebayTitle), a = multipackOf(amazonTitle);
  if (e === undefined) return a !== undefined && a > 1 && /\b(single|1 count|1ct|one)\b/i.test(ebayTitle) ? 0 : 1;
  if (e === (a ?? 1) || countsIn(amazonTitle).has(e)) return 1;
  const r = e / (a ?? 1); return Number.isInteger(r) ? r : 0;
}

const digits = (s: string) => s.replace(/\D/g, "").replace(/^0+/, "");
export function bestMatch(c: { tokens: string[]; model: string[]; gtin?: string; label?: string; path?: string }, cands: AmzCand[], why?: string[]): Match | undefined {
  let best: Match | undefined; let bestScore = 0;
  for (const a of cands) {
    if (!a.title) continue;
    const bad = rejectReason({ label: c.label ?? "", path: c.path }, a);
    if (bad) { why?.push(`"${a.title.slice(0, 50)}": ${bad}`); continue; }
    const at = new Set(tokens(a.title + " " + (a.model ?? "")));
    const hit = c.tokens.filter((t) => at.has(t)).length;
    const overlap = c.tokens.length ? hit / c.tokens.length : 0;
    const upc = !!c.gtin && !!a.gtin && digits(c.gtin) === digits(a.gtin.split(" ")[0]);
    const model = c.model.length > 0 && c.model.some((m) => at.has(m));
    const how: Match["how"] = upc ? "upc" : model ? "model" : "title";
    if (how === "title" && (overlap < 0.5 || c.model.length > 0)) continue;   // a listing with a model number must match on that number
    if (how === "title") {   // no UPC or model number to go on: the words that make it THIS product (not "official", "new") must all be on the Amazon page
      const key = keyTokens(c).filter((t) => t.length >= 5); const miss = key.filter((t) => !at.has(t));
      if (key.length >= 2 && miss.length > Math.floor(key.length * 0.2)) { why?.push(`"${a.title.slice(0, 50)}": missing "${miss.slice(0, 3).join(", ")}" from eBay's title.`); continue; }
    }
    if (how === "model" && overlap < 0.25) continue;
    const sc = (upc ? 10 : 0) + (model ? 5 : 0) + overlap;
    if (sc > bestScore) { bestScore = sc; best = { ...a, how, overlap }; }
  }
  return best;
}

// ---------- does the Amazon page really sell the same thing? ----------
const PLATFORMS: [string, RegExp][] = [["PS5", /\bps5\b|playstation ?5/i], ["PS4", /\bps4\b|playstation ?4/i], ["Xbox Series", /xbox series|series x/i], ["Xbox One", /xbox one/i], ["Switch 2", /switch ?2/i], ["Switch", /\bswitch\b(?! ?2)/i], ["PC", /\bpc\b|steam/i]];
const EDITIONS = ["deluxe", "collector", "collectors", "limited", "premium", "ultimate", "gold", "steelbook", "bundle", "pro", "plus", "max", "mini", "xl", "refurbished", "renewed"];
const platformsOf = (t: string) => PLATFORMS.filter(([, re]) => re.test(t)).map(([n]) => n);
export function conflicts(ebayTitle: string, amazonTitle: string): string[] {
  const out: string[] = [];
  const pk = [packOf(ebayTitle), packOf(amazonTitle)];
  if (pk[0] !== pk[1]) out.push(`Pack size differs: eBay sells ${pk[0]}, the Amazon page is ${pk[1]}.`);
  const pe = platformsOf(ebayTitle), pa = platformsOf(amazonTitle);
  if (pe.length && !pe.some((p) => pa.includes(p))) out.push(`eBay's listing is for ${pe.join("/")} but the Amazon title doesn't say ${pe.join("/")}${pa.length ? ` (it says ${pa.join("/")})` : ""}.`);
  const et = new Set(tokens(ebayTitle)), at = new Set(tokens(amazonTitle));
  const missing = EDITIONS.filter((w) => et.has(w) && !at.has(w));
  const extra = EDITIONS.filter((w) => at.has(w) && !et.has(w));
  if (missing.length) out.push(`eBay's title says "${missing.join(", ")}" but the Amazon title doesn't.`);
  if (extra.length) out.push(`Amazon's title says "${extra.join(", ")}" but eBay's doesn't.`);
  return out;
}

// ---------- the score ----------
export type Flag = { level: "warn" | "info"; text: string };
export type Opportunity = {
  sell: number; cost: number; maxBuy: number; firstBuy: number; net: number; fee: number; margin: number; roi: number;
  yourUnits: number;        // units a month you could expect with an equal share of the market (estimated)
  monthlyProfit: number; daysPerSale?: number;
  score: number; verdict: "Strong" | "Maybe" | "Weak" | "Skip";
  risk: "Low" | "Medium" | "High";
  tier: Tier; tierWhy: string;     // verified = exact UPC match + sold evidence + stock confirmed + fresh + delivery qualified; estimated = something is missing; speculative = a guess
  qual: Qualification; delivery?: Delivery;   // qualified = delivery within your limit is verified or confirmed for your address
  reasons: string[]; flags: Flag[];
};
const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));

/**
 * Score from 0 to 100. The idea: what matters is profit per MONTH that you can realistically get, not profit per sale.
 * $20 that sells ten times a month beats $100 that sells once a quarter. Weights: monthly profit 45, competition 15,
 * strength of the sold evidence 15, ROI 10, how sure the Amazon match is 10, profit per sale 5. Then the whole score is scaled down
 * if you would sell fewer than 2 a month, and risks subtract.
 */
const HOUR = 3600_000;
export function evaluate(c: Pick<Cluster, "prices" | "sellers"> & { label?: string; path?: string }, d: Demand, m: Match | undefined, money: Money, now = Date.now()): Opportunity | { skip: string } {
  const where = "Amazon";
  if (!m || m.price === undefined) return { skip: m ? `${where} shows no price for the matching product.` : "No matching product found." };
  // saved results are re-checked with the current rules, so a match found by an older version can't stay on the list
  const bad = rejectReason({ label: c.label ?? "", path: c.path }, m); if (bad) return { skip: bad };
  if (m.available === false) return { skip: `${where} shows it as unavailable or out of stock, so that price isn't one you can actually pay.` };
  if ((m.how === "upc" || m.how === "upc-search") && c.label) {   // the same barcode on a multipack is not the same purchase
    const r = packRatio(c.label, m.title);
    if (r === 0) return { skip: "Pack size differs between eBay and Amazon, so the prices can't be compared." };
    if (r > 1) return { skip: `Pack size trap: eBay sells ${multipackOf(c.label)} together, Amazon's page is ${multipackOf(m.title) ?? 1}. You'd have to buy ${r}, about $${(m.price * r).toFixed(2)}, not $${m.price.toFixed(2)}.` };
  }
  const dl = m.delivery; const dlvCost = dl?.shipCost ?? 0; const buy = m.price + dlvCost;   // what you pay the store: price plus any delivery charge
  if (buy > money.maxCost) return { skip: `Costs $${buy.toFixed(2)} at ${where}${dlvCost ? ` ($${m.price.toFixed(2)} + $${dlvCost.toFixed(2)} delivery)` : ""}, over your $${money.maxCost} limit.` };
  // What you can count on selling for: the cheaper quarter of today's listings, or what listings that have really sold are priced at, whichever is LOWER.
  const sold = c.prices.sold;
  const sell = Math.max(sold !== undefined ? Math.min(c.prices.p25, sold) : c.prices.p25, 0);
  const { fee, net, margin, roi } = netProfit(sell, buy, money);
  // the most you can pay on Amazon (before sales tax) and still clear your minimum, so a changed price is a yes/no at a glance
  const maxBuy = Math.max(0, (sell - fee - money.ship - money.minProfit) / (1 + money.extra / 100));
  const reasons: string[] = []; const flags: Flag[] = [];

  const yourUnits = d.perMonth / (c.sellers + 1);
  const monthlyProfit = Math.max(0, net) * yourUnits;
  const daysPerSale = yourUnits > 0 ? 30 / yourUnits : undefined;

  const sMonthly = clamp(monthlyProfit / 60);                 // $60 a month from one product is full marks
  const sCompete = clamp(1 - (c.sellers - 1) / 24);            // 1 seller = 1, 25+ sellers = 0
  const ev = clamp(d.withSold / 3) * 0.5 + clamp(d.soldTotal / 20) * 0.5;
  const sRoi = clamp(roi / 0.6);
  const sMatch = m.how === "upc" ? 1 : m.how === "upc-search" ? 0.9 : m.how === "model" ? 0.8 : 0.3;
  const sPer = clamp(net / (money.minProfit * 1.5));
  let score = 100 * (0.45 * sMonthly + 0.15 * sCompete + 0.15 * ev + 0.1 * sRoi + 0.1 * sMatch + 0.05 * sPer);
  // a product that rarely sells can't be rescued by a big margin: scale everything by how often it realistically sells for you
  score *= 0.1 + 0.9 * clamp(yourUnits / 2);
  // delivery is the first priority: faster and better-verified arrival ranks higher, unknown arrival ranks lower
  const qual = qualify(dl, money.maxDays ?? 3, now);
  score *= deliveryFactor(dl);

  const taxNote = money.extra > 0 ? ` including ${money.extra}% sales tax and extras` : "";
  reasons.push(`Cost $${buy.toFixed(2)} at ${where}${dlvCost ? ` (with $${dlvCost.toFixed(2)} delivery)` : ""}; with eBay's fee and your label, net $${net.toFixed(2)} per sale${taxNote}.`);
  reasons.push(`Delivery: ${qual.why}`);
  reasons.push(`Expected profit about $${monthlyProfit.toFixed(0)} a month ($${net.toFixed(2)} per sale × ${yourUnits.toFixed(1)} sales a month for your share).`);
  reasons.push(d.withSold ? `eBay shows ${d.soldTotal} sold across ${d.withSold} listing${d.withSold === 1 ? "" : "s"} checked, about ${d.perMonth.toFixed(1)} a month.` : "eBay gave no sold counts for this product.");
  reasons.push(`${c.sellers} seller${c.sellers === 1 ? "" : "s"} in the search results.`);
  reasons.push(sold !== undefined ? `Sell price $${sell.toFixed(2)}: the lower of the cheaper-quarter asking price ($${c.prices.p25.toFixed(2)}) and the price of listings that have sold ($${sold.toFixed(2)}). Asking prices alone can be optimistic.` : `Sell price $${sell.toFixed(2)} is the cheaper-quarter asking price. No listing with a sale was found to confirm buyers pay it.`);

  if (net < money.minProfit) { score = Math.min(score, 30); flags.push({ level: "warn", text: `Net profit $${net.toFixed(2)} is under your $${money.minProfit} minimum.` }); }
  if (d.withSold === 0) { score = Math.min(score, 25); flags.push({ level: "warn", text: "No sold evidence from eBay. Check Product Research before buying." }); }
  else if (d.withSold === 1) flags.push({ level: "info", text: "Sold evidence comes from a single listing." });
  if (c.sellers >= 25) { score -= 10; flags.push({ level: "warn", text: "Crowded: 25 or more sellers." }); }
  if (m.how === "title") { score = Math.min(score, 64); flags.push({ level: "warn", text: "Amazon match is by title only. Open the Amazon page and confirm it's the exact same product and model before buying." }); }
  // an Amazon price far below eBay's is far more often a different product (a case, a code card, another platform) than a bargain
  const ratio = m.price / Math.max(sell, 1);
  if (m.how !== "upc" && m.how !== "upc-search" && ratio < 0.3) { score = Math.min(score, 40); flags.push({ level: "warn", text: `Amazon's price is only ${Math.round(ratio * 100)}% of what eBay buyers pay. That's usually a different product, not a bargain. Compare the two pages.` }); }
  const clash = c.label ? conflicts(`${c.label} ${c.path ?? ""}`, m.title) : [];
  if (clash.length && m.how !== "upc" && m.how !== "upc-search") { score = Math.min(score, 45); for (const x of clash) flags.push({ level: "warn", text: x }); }
  if (m.available === undefined) flags.push({ level: "info", text: `Couldn't confirm ${where} has it in stock.` });
  if (dl && dl.status !== "blocked" && dl.shipCost === undefined) flags.push({ level: "info", text: "The delivery charge wasn't stated, so it's counted as free. If the store charges for delivery, your profit is lower." });
  if (m.how === "upc-search") flags.push({ level: "info", text: "Found by searching the UPC, but the Amazon page doesn't print that UPC. Glance at the page to confirm it's the same product." });
  if (m.how === "model") flags.push({ level: "info", text: "Amazon match is by model number, not UPC." });
  if (/\b(renewed|refurbished|used|open box)\b/i.test(m.title)) { score -= 20; flags.push({ level: "warn", text: "Amazon item looks renewed or used. eBay listing is for new." }); }
  if (c.prices.max > c.prices.min * 3) flags.push({ level: "info", text: "Prices on eBay vary a lot, so the matching may be loose." });
  if (d.oldestMonths > 0 && d.oldestMonths < 2) { score *= 0.85; flags.push({ level: "warn", text: "The listings checked are under 2 months old. New releases and hyped items sell fast, then fade, and are often sold out at Amazon. Check the 90-day sold numbers." }); }
  const onSale = m.regular !== undefined && m.regular > m.price * 1.15;
  if (onSale) { score *= 0.9; flags.push({ level: "info", text: `On sale at ${where} (was $${m.regular!.toFixed(2)}). A sale ends and stock runs out, so this is a one-time buy, not a repeatable supply. The monthly figure is the market's, not a promise you can keep buying.` }); }
  if (!m.fetchedAt) flags.push({ level: "warn", text: `It isn't known when this ${where} price was read: re-check it before you buy.` });
  const ageH = m.fetchedAt ? (now - m.fetchedAt) / HOUR : 999;
  if (m.fetchedAt && ageH > 24) flags.push({ level: "warn", text: `The ${where} price is ${Math.round(ageH)} hours old. Sale prices change fast: re-check it before you buy.` });
  if (m.brand && !/^(generic|unbranded)$/i.test(m.brand)) flags.push({ level: "info", text: `Brand: ${m.brand}. Some brands block resellers or file takedowns on eBay.` });

  score = Math.round(clamp(score / 100) * 100);
  const risk: Opportunity["risk"] = flags.filter((f) => f.level === "warn").length >= 2 ? "High" : flags.some((f) => f.level === "warn") ? "Medium" : "Low";
  const verdict: Opportunity["verdict"] = net < money.minProfit || d.withSold === 0 ? "Weak" : score >= 60 ? "Strong" : score >= 35 ? "Maybe" : "Weak";
  // how much to trust it: verified needs an exact UPC match, sales seen on at least 2 listings, stock confirmed and a fresh price
  let tier: Tier; let tierWhy: string;
  if (m.how === "title" || m.how === "model") { tier = "speculative"; tierWhy = m.how === "title" ? "Matched by title only: could be a different product." : "Matched by model number, not UPC."; }
  else {
    const gaps: string[] = [];
    if (m.how !== "upc") gaps.push("the source page doesn't print the UPC");
    if (d.withSold < 2 || d.soldTotal < 3) gaps.push(`sales were seen on only ${d.withSold} listing${d.withSold === 1 ? "" : "s"} (${d.soldTotal} sold)`);
    if (m.available !== true) gaps.push("stock isn't confirmed");
    if (ageH > 24) gaps.push("the price is more than a day old");
    if (qual.q !== "qualified") gaps.push(qual.q === "unqualified" ? "it can't reach you within your limit" : "delivery to you isn't confirmed");
    tier = gaps.length ? "estimated" : "verified";
    tierWhy = gaps.length ? `Exact UPC match, but ${gaps.join("; ")}.` : "Exact UPC match, sales seen on several listings, in stock, price fresh, delivery to you confirmed.";
  }
  const firstBuy = yourUnits >= 6 && tier === "verified" ? 3 : yourUnits >= 3 ? 2 : 1;   // a test buy: about two weeks of your share, never more than 3
  return { sell, cost: buy, maxBuy, firstBuy, net, fee, margin, roi, yourUnits, monthlyProfit, daysPerSale, score, verdict, risk, tier, tierWhy, qual, delivery: dl, reasons, flags };
}

// ---------- learning from what was dropped, so credits aren't spent on leads that will fail ----------
// A "try" is one lead looked up on Amazon. It counts as a success when a trustworthy product was found at a cost you could pay
// (a match, not out of stock, under your cost cap). Profit comes later and is judged separately.
type Tally = Record<string, [number, number]>;   // key -> [tried, succeeded]
export type Learn = { leaf: Tally; parent: Tally; tok: Tally; ratios: number[] };
export const emptyLearn = (): Learn => ({ leaf: {}, parent: {}, tok: {}, ratios: [] });

const GENERIC = new Set(["edition", "deluxe", "official", "universal", "series", "pro", "plus", "kit", "with", "compatible", "replacement", "ships", "today", "item", "japan"]);
const keyTokens = (c: { tokens: string[] }) => c.tokens.filter((t) => t.length >= 4 && !GENERIC.has(t) && !/^\d+$/.test(t)).slice(0, 14);
const leafKey = (c: { id: string }) => c.id.split("-")[0];
const parentKey = (c: { path?: string; catName?: string }) => ((c.path ?? c.catName ?? "").split(" > ").slice(0, 3).join(" > ")).slice(0, 80);
const bump = (t: Tally, k: string, ok: boolean) => { if (!k) return; const [a, b] = t[k] ?? [0, 0]; t[k] = [a + 1, b + (ok ? 1 : 0)]; };

export function percentile(a: number[], p: number): number | undefined {
  if (!a.length) return undefined; const s = [...a].sort((x, y) => x - y); const i = (s.length - 1) * p; const lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo);
}

/** Record what happened to one lead. `ratio` = Amazon cost / eBay price, only passed for reliable (UPC or model) matches. */
export function learnFrom(l: Learn, c: { id: string; path?: string; catName?: string; tokens: string[] }, ok: boolean, ratio?: number): Learn {
  const n: Learn = { leaf: { ...l.leaf }, parent: { ...l.parent }, tok: { ...l.tok }, ratios: [...l.ratios] };
  bump(n.leaf, leafKey(c), ok); bump(n.parent, parentKey(c), ok);
  for (const t of keyTokens(c)) bump(n.tok, t, ok);
  if (ratio !== undefined && Number.isFinite(ratio) && ratio > 0 && ratio < 3) n.ratios = [...n.ratios, ratio].slice(-80);
  const trim = (t: Tally) => { const e = Object.entries(t); if (e.length > 600) return Object.fromEntries(e.slice(-600)); return t; };
  n.leaf = trim(n.leaf); n.parent = trim(n.parent); n.tok = trim(n.tok);
  return n;
}

/** The lowest believable ratio of Amazon cost to eBay price. Starts at 0.3 (Amazon at 30% of eBay is already a very big gap), then follows what your own matches show. */
export const ratioFloor = (l: Learn) => (l.ratios.length >= 5 ? Math.min(0.8, Math.max(0.25, percentile(l.ratios, 0.1)!)) : 0.3);

const UNSOURCEABLE_TITLE = /\b(custom|handmade|hand made|made to order|one of a kind|from japan|japan import|import only|ebay exclusive|fits? (?:ford|chevy|gm|dodge|toyota|honda)|\d{2}-\d{2} (?:ford|chevy|gmc|dodge|toyota|honda|silverado|sierra|f-?150))\b/i;

export function skipReason(l: Learn, c: { id: string; label: string; tokens: string[]; path?: string; catName?: string; prices: { p25: number } }, maxCost: number): string | undefined {
  if (UNSOURCEABLE_TITLE.test(c.label)) return "Title says custom, import or vehicle-specific: those almost never have an Amazon equivalent.";
  const lf = l.leaf[leafKey(c)]; if (lf && lf[0] >= 3 && lf[1] === 0) return `Learned: ${lf[0]} leads from this eBay category found no usable Amazon product.`;
  const pk = l.parent[parentKey(c)]; if (pk && pk[0] >= 6 && pk[1] === 0) return `Learned: ${pk[0]} leads from "${parentKey(c).split(" > ").slice(-1)[0]}" found no usable Amazon product.`;
  for (const t of keyTokens(c)) { const x = l.tok[t]; if (x && x[0] >= 3 && x[1] === 0) return `Learned: ${x[0]} leads mentioning "${t}" found no usable Amazon product.`; }
  const cheapest = c.prices.p25 * ratioFloor(l);
  if (cheapest > maxCost * 1.15) return `eBay pays about $${c.prices.p25.toFixed(0)}. Amazon prices on matches like this run at least ${Math.round(ratioFloor(l) * 100)}% of eBay's, so it would cost about $${cheapest.toFixed(0)}+, over your $${maxCost} cap.`;
  return undefined;
}
