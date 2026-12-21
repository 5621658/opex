import { fetchPickup, fetchSales, notShippable, type BbItem } from "./bestbuy";
import { pool, searchListings, soldInfoMany, type Listing, type SoldInfo } from "./ebay";
import { demandFor, normUpc, pickGtinSample, priceStats, soldPriceOf, tokens, type Demand, type Match } from "./discover";
import { confirmDelivery, pickupDelivery, pickupFailed, qualify } from "./delivery";

export type FeedInput = {
  page: number; pages: number; minCost: number; maxCost: number; ship: number; minProfit: number; fee: number; tax: number; extra: number; seen: string[];
  zip: string; maxMiles: number; maxDays: number;
};
const MAX_LOOKUPS = 150;   // eBay searches per run (free, but each one is a call against eBay's daily allowance)
const money = (v: number) => `$${v.toFixed(2)}`;

/** The eBay side of one exact product: the listings that carry its UPC, grouped into the shape the Discover list and score expect. */
function clusterFor(items: Listing[], map: Map<string, SoldInfo>, d: Demand, o: { id: string; label: string; model?: string; brand: string; upc: string; image?: string; path?: string }) {
  const sellers = new Set(items.map((l) => l.seller || l.itemId)).size;
  const first = items[0];
  return {
    id: o.id, label: o.label, tokens: tokens(`${o.label} ${o.model ?? ""}`).slice(0, 30), model: o.model ? [o.model.toLowerCase()] : [], image: first.image || o.image || "",
    catName: first.catName, path: o.path, listings: items.length, sellers, prices: priceStats(items.map((l) => l.price + l.ship), soldPriceOf(items, map)),
    demand: { ...d, gtin: o.upc, brand: o.brand }, amazonQuery: [o.brand, o.model].filter(Boolean).join(" ") || o.label.slice(0, 60),
    examples: items.slice(0, 6).map((l) => ({ title: l.title, price: l.price + l.ship, url: l.url, seller: l.seller, sold: map.get(l.itemId)?.sold })),
  };
}

/**
 * Source-first discovery. Everything here is an EXACT match, never a title guess:
 *   Best Buy products on sale (with their UPC)  ->  eBay's listings for that same UPC  ->  what actually sold  ->  profit  ->  which Best Buy near you has it for pickup.
 * It uses no Bright Data credits. Each step drops what can't work, and says why, so you can see where the opportunities die.
 * Delivery is checked last and only for products that already pass on profit and demand, because it costs one Best Buy call per product.
 */
export async function runFeed(b: FeedInput) {
  const k = (b.fee / 100) * (1 + b.tax / 100);
  const need = (cost: number) => (cost * (1 + b.extra / 100) + b.ship + b.minProfit) / (1 - k);   // eBay price that leaves your minimum profit (extra includes the sales tax you pay)
  const minSave = Math.max(5, Math.floor((b.minProfit + b.ship) * 0.5));
  const dropped: { label: string; why: string }[] = [];
  const drop = (i: BbItem, why: string) => dropped.push({ label: `${i.name.slice(0, 70)} (${money(i.cost)}, was ${money(i.regular)})`, why });
  const reasons = new Map<string, number>(); const tally = (r: string) => reasons.set(r, (reasons.get(r) ?? 0) + 1);
  let ebayCalls = 0;
  const sales = await fetchSales({ page: b.page, pages: b.pages, minCost: b.minCost, maxCost: b.maxCost, minSave });
  const seen = new Set(b.seen);
  const steps: { label: string; n: number }[] = [{ label: `On sale at Best Buy, new, orderable online, with a UPC, $${b.minCost}–$${b.maxCost}, saving at least $${minSave}`, n: sales.items.length }];

  const fresh = sales.items.filter((i) => !seen.has(i.sku));
  const usable = fresh.filter((i) => {
    if (!i.upc) { tally("No 12-digit UPC, so no exact eBay match"); return false; }
    if (!i.available || notShippable(i)) { tally("Digital, a service or not shippable"); return false; }
    if (i.cost > b.maxCost) { tally(`Costs more than your $${b.maxCost} limit`); return false; }
    return true;
  });
  steps.push({ label: "Usable (physical goods, UPC, within your cost limit, not looked at before)", n: usable.length });

  const todo = usable.slice(0, MAX_LOOKUPS);
  const lookups = await pool(todo, 8, 130_000, async (i) => { ebayCalls++; try { return { i, r: await searchListings({ gtin: i.upc, minPrice: 1, maxPrice: 100000 }), err: "" }; } catch (e) { return { i, r: undefined, err: (e as Error).message.slice(0, 100) }; } });
  const done = lookups.filter((x): x is NonNullable<typeof x> => !!x);
  const failed = done.filter((x) => x.err).length;
  const firstErr = done.find((x) => x.err)?.err;
  const onEbay = done.filter((x) => x.r && x.r.items.length > 0);
  steps.push({ label: "Brand-new listings of the same UPC found on eBay (US sellers)", n: onEbay.length });
  for (const x of done) if (x.r && x.r.items.length === 0 && !x.err) { tally("Nobody sells this UPC new on eBay right now, so there's no demand evidence"); drop(x.i, "No new listings of this UPC on eBay right now: nothing to show that anyone buys it there."); }

  // price gap: could eBay's going price leave your minimum profit?
  const gap = onEbay.map((x) => { const items = x.r!.items; const landed = items.map((l) => l.price + l.ship); const ps = priceStats(landed); return { ...x, items, ps, need: need(x.i.cost) }; });
  const pass = gap.filter((g) => {
    if (g.ps.p25 >= g.need) return true;
    tally("eBay's price is too low to leave your minimum profit");
    drop(g.i, `eBay buyers pay about ${money(g.ps.p25)} (cheaper quarter, ${g.items.length} listing${g.items.length === 1 ? "" : "s"}); to net ${money(b.minProfit)} after fees, shipping and ${b.extra}% sales tax you'd need ${money(g.need)}.`);
    return false;
  });
  steps.push({ label: `eBay price high enough to net $${b.minProfit} or more after sales tax`, n: pass.length });

  // demand: eBay's own sold counts on a sample of those exact listings
  const ids = pass.flatMap((g) => pickGtinSample(g.items, 6));
  const infos = ids.length ? await soldInfoMany(ids, 8, 90_000) : []; ebayCalls += ids.length;
  const map = new Map(infos.map((i) => [i.itemId, i]));
  const soldErr = infos.find((i) => !i.ok)?.error ?? null;
  const results: { c: unknown; match: Match }[] = []; let withSales = 0;
  for (const g of pass) {
    const d = demandFor(pickGtinSample(g.items, 6), map);
    if (d.soldTotal < 1) {
      tally(d.withSold === 0 ? "eBay gave no sold counts for its listings" : "No sales visible on any listing checked");
      drop(g.i, d.withSold === 0 ? "eBay didn't return sold counts for this product's listings, so demand can't be shown." : `None of the ${d.withSold} listings checked shows a sale. Listed, but nobody is buying.`);
      continue;
    }
    withSales++;
    const c = clusterFor(g.items, map, d, { id: `bb${g.i.sku}`, label: g.i.name, model: g.i.model, brand: g.i.brand, upc: g.i.upc, image: g.i.image, path: g.i.cat });
    const match: Match = {
      asin: `bb${g.i.sku}`, url: g.i.url, title: g.i.name, brand: g.i.brand, image: g.i.image || null, price: g.i.cost, gtin: g.i.upc, model: g.i.model || undefined,
      available: true, src: "bestbuy", regular: g.i.regular, fetchedAt: Date.now(), how: "upc", overlap: 1,
    };
    results.push({ c, match });
  }
  steps.push({ label: "Sales visible on eBay for that exact product", n: withSales });

  // delivery: which Best Buy stores near you have it in stock for pickup right now. A failed lookup is "not checked", never "not available".
  let pickupCalls = 0; let pickupErr: string | undefined;
  const checks = await pool(results, 2, 40_000, async (x) => {
    pickupCalls++;
    try { return pickupDelivery(await fetchPickup(x.match.asin.slice(2), b.zip), b.zip, b.maxMiles); }
    catch (e) { pickupErr ??= (e as Error).message; return pickupFailed((e as Error).message, b.zip); }
    finally { await new Promise((r) => setTimeout(r, 350)); }   // stay under Best Buy's 5 calls a second
  });
  let inStock = 0;
  results.forEach((x, i) => {
    const d = checks[i] ?? pickupFailed("ran out of time, check it again", b.zip);
    x.match.delivery = d;
    const q = qualify(d, b.maxDays);
    if (q.q === "qualified") inStock++;
    else if (d.status === "blocked") tally(`No Best Buy within ${b.maxMiles} miles of ${b.zip} has it in stock for pickup`);
    else tally("Best Buy store stock couldn't be checked");
  });
  if (results.length) steps.push({ label: `In stock for pickup at a Best Buy within ${b.maxMiles} miles of ${b.zip}`, n: inStock });

  return {
    fetchedAt: Date.now(), results, dropped: dropped.slice(0, 120), checked: done.map((x) => x.i.sku).concat(fresh.filter((i) => !usable.includes(i)).map((i) => i.sku)),
    nextPage: b.page + b.pages, totalPages: sales.totalPages, totalOnSale: sales.total, deferred: Math.max(0, usable.length - todo.length),
    funnel: { steps, reasons: [...reasons.entries()].sort((a, c) => c[1] - a[1]).map(([label, n]) => ({ label, n })), lookupErrors: failed, firstError: firstErr ?? soldErr ?? pickupErr },
    calls: { bestbuy: sales.calls + pickupCalls, ebay: ebayCalls },
  };
}

// ---------- a deal you found yourself (TikTok Shop, Walmart, Target, anything) ----------
export type DealInput = { upc: string; label: string; store: string; price: number; arrival: string };

/**
 * You type what the store shows for YOUR address (price after coupons, and the arrival it promises) and the product's UPC. Opex looks the same UPC up on eBay,
 * reads sold counts, and scores it with the same engine as everything else. The delivery counts as "confirmed by you", never as Opex's own verification.
 */
export async function checkDeal(b: DealInput) {
  const upc = normUpc(b.upc); if (!upc) throw new Error("That isn't a 12-digit UPC (13-digit codes that start with 0 work too). Read it from the box or the store's listing.");
  const delivery = confirmDelivery(b.arrival, b.store);
  if (!delivery) throw new Error("Couldn't read an arrival date from that. Paste the line the store shows (like \"Arrives Tue, Dec 23\") or type a date like Dec 23, or \"today\" for pickup.");
  const r = await searchListings({ gtin: upc, minPrice: 1, maxPrice: 100000 });
  if (!r.items.length) return { found: false as const, delivery, calls: 1 };
  const ids = pickGtinSample(r.items, 6);
  const infos = ids.length ? await soldInfoMany(ids, 6, 60_000) : [];
  const map = new Map(infos.map((i) => [i.itemId, i]));
  const d = demandFor(ids, map);
  const c = clusterFor(r.items, map, d, { id: `m${upc}`, label: b.label, brand: "", upc, image: undefined, path: undefined });
  const match: Match = {
    asin: `m${upc}-${b.store.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 12)}`, url: `https://www.ebay.com/sch/i.html?_nkw=${upc}`, title: b.label, brand: "", image: null, price: b.price, gtin: upc,
    available: undefined, src: "manual", store: b.store, fetchedAt: Date.now(), how: "upc", overlap: 1, delivery,
  };
  return { found: true as const, c, match, calls: 1 + ids.length };
}
