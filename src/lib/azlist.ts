import { pool, searchListings, soldInfoMany, type Listing, type SoldInfo } from "./ebay";
import { demandFor, packRatio, pickGtinSample, priceStats, rejectReason, soldPriceOf, tokens, type Demand, type Match } from "./discover";
import type { AzRow } from "./azparse";

export type AzInput = { rows: AzRow[]; ship: number; minProfit: number; fee: number; tax: number; extra: number; maxCost: number };
const money = (v: number) => `$${v.toFixed(2)}`;

/** The eBay side of one exact product (same UPC), in the shape the Discover list and score expect. */
function clusterFor(items: Listing[], map: Map<string, SoldInfo>, d: Demand, r: AzRow) {
  const sellers = new Set(items.map((l) => l.seller || l.itemId)).size; const first = items[0];
  return {
    id: `az${r.asin}`, label: r.title, tokens: tokens(r.title).slice(0, 30), model: [] as string[], image: first.image || r.image, catName: first.catName, path: r.cat,
    listings: items.length, sellers, prices: priceStats(items.map((l) => l.price + l.ship), soldPriceOf(items, map)),
    demand: { ...d, gtin: r.upc, brand: r.brand }, amazonQuery: r.title.slice(0, 60),
    examples: items.slice(0, 6).map((l) => ({ title: l.title, price: l.price + l.ship, url: l.url, seller: l.seller, sold: map.get(l.itemId)?.sold })),
  };
}

/**
 * Amazon-first discovery. The products come from a dataset file you downloaded (Amazon page data with the UPC already in it), so finding them costs no eBay calls and no Bright Data credits.
 *   product + UPC  ->  eBay listings of that exact UPC (free)  ->  can the price leave your profit?  ->  what sold  ->  profit.
 * The Amazon price in the file is a snapshot (see "Amazon price read ..." on each card), so a hit still needs the live price and your delivery date checked on Amazon before you buy.
 */
export async function checkAmazonRows(b: AzInput) {
  const k = (b.fee / 100) * (1 + b.tax / 100);
  const need = (cost: number) => (cost * (1 + b.extra / 100) + b.ship + b.minProfit) / (1 - k);   // the eBay price that leaves your minimum profit
  const dropped: { label: string; why: string }[] = []; const reasons = new Map<string, number>();
  const drop = (r: AzRow, why: string, tag: string) => { reasons.set(tag, (reasons.get(tag) ?? 0) + 1); dropped.push({ label: `${r.title.slice(0, 70)} (${money(r.price)} on Amazon)`, why }); };
  let ebayCalls = 0;

  const usable = b.rows.filter((r) => {
    if (r.price > b.maxCost) { drop(r, `Costs ${money(r.price)} at Amazon, over your $${b.maxCost} limit.`, `Costs more than your $${b.maxCost} limit`); return false; }
    const bad = rejectReason({ label: r.title, path: r.cat }, { title: r.title, cats: r.cat });
    if (bad) { drop(r, bad, "Not the kind of goods you can resell (books, media...)"); return false; }
    return true;
  });
  const steps: { label: string; n: number }[] = [{ label: "Amazon products checked (barcode, in stock, new to you)", n: b.rows.length }, { label: `Within your $${b.maxCost} limit and resellable goods`, n: usable.length }];

  const lookups = await pool(usable, 8, 130_000, async (r) => { ebayCalls++; try { return { r, res: await searchListings({ gtin: r.upc, minPrice: 1, maxPrice: 100000 }), err: "" }; } catch (e) { return { r, res: undefined, err: (e as Error).message.slice(0, 160) }; } });
  const done = lookups.filter((x): x is NonNullable<typeof x> => !!x);
  const failed = done.filter((x) => x.err).length; const firstErr = done.find((x) => x.err)?.err;
  const onEbay = done.filter((x) => x.res && x.res.items.length > 0);
  steps.push({ label: "Brand-new listings of the same UPC found on eBay (US sellers)", n: onEbay.length });
  for (const x of done) if (x.res && x.res.items.length === 0 && !x.err) drop(x.r, "Nobody sells this UPC new on eBay right now, so there's no demand to show.", "Nobody sells this UPC new on eBay right now");

  // a "5 pack" listed under the single item's barcode would make the eBay price look 5 times too good: compare only listings of the same pack size
  const samePack = onEbay.map((x) => ({ r: x.r, items: x.res!.items.filter((l) => packRatio(l.title, x.r.title) === 1) })).filter((x) => {
    if (x.items.length) return true;
    drop(x.r, "Every eBay listing under this UPC is a different pack size, so there's no fair price to compare.", "Only different pack sizes on eBay"); return false;
  });
  const gap = samePack.map((x) => ({ r: x.r, items: x.items, ps: priceStats(x.items.map((l) => l.price + l.ship)), need: need(x.r.price) }));
  const pass = gap.filter((g) => {
    if (g.ps.p25 >= g.need) return true;
    drop(g.r, `eBay buyers pay about ${money(g.ps.p25)} (cheaper quarter, ${g.items.length} listing${g.items.length === 1 ? "" : "s"}); to net ${money(b.minProfit)} after fees, shipping and ${b.extra}% sales tax you'd need ${money(g.need)}.`, "eBay's price is too low to leave your minimum profit");
    return false;
  });
  steps.push({ label: `eBay price high enough to net $${b.minProfit} or more after sales tax`, n: pass.length });

  const ids = pass.flatMap((g) => pickGtinSample(g.items, 6));
  const infos = ids.length ? await soldInfoMany(ids, 8, 90_000) : []; ebayCalls += ids.length;
  const map = new Map(infos.map((i) => [i.itemId, i]));
  const soldErr = infos.find((i) => !i.ok)?.error ?? null;
  // eBay refusing every sold-count call is an outage, not 'no sales': leave those products unchecked so they come back next time
  const soldDown = ids.length >= 5 && infos.every((i) => !i.ok);
  const results: { c: unknown; match: Match }[] = []; let withSales = 0;
  for (const g of soldDown ? [] : pass) {
    const d = demandFor(pickGtinSample(g.items, 6), map);
    if (d.soldTotal < 1) { drop(g.r, d.withSold === 0 ? "eBay didn't return sold counts for this product's listings, so demand can't be shown." : `None of the ${d.withSold} listings checked shows a sale. Listed, but nobody is buying.`, "No sales visible on eBay"); continue; }
    if (d.soldTotal < 3 || d.perMonth < 1) { drop(g.r, `Only ${d.soldTotal} sold (about ${d.perMonth.toFixed(1)} a month) in the listings checked: too slow.`, "Sells too slowly on eBay"); continue; }
    withSales++;
    results.push({
      c: clusterFor(g.items, map, d, g.r),
      match: { asin: g.r.asin, url: g.r.url, title: g.r.title, brand: g.r.brand, image: g.r.image || null, price: g.r.price, gtin: g.r.upc, available: true, src: "amazon", fetchedAt: g.r.at || undefined, bought: g.r.bought ? `${g.r.bought}+ bought on Amazon last month` : undefined, how: "upc", overlap: 1, cats: g.r.cat },
    });
  }
  steps.push({ label: "Really selling on eBay (3+ sold, at least 1 a month)", n: withSales });
  return {
    results, dropped: dropped.slice(0, 150), checked: b.rows.filter((r) => !done.some((x) => x.err && x.r.upc === r.upc) && !(soldDown && pass.some((g) => g.r.upc === r.upc))).map((r) => r.upc),   // a lookup that failed is left for next time, never counted as checked
    funnel: { steps, reasons: [...reasons.entries()].sort((a, c) => c[1] - a[1]).map(([label, n]) => ({ label, n })), lookupErrors: failed + (soldDown ? pass.length : 0), firstError: firstErr ?? soldErr ?? null },
    calls: { ebay: ebayCalls },
  };
}
