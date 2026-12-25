import { leavesUnder, listingCount, type Leaf } from "./ebay";

// Top-level eBay categories that hold physical goods you could buy elsewhere and resell. (Business & Industrial is left out on purpose: it is mostly parts, B2B surplus and
// items nobody sells on Amazon, and it filled one scan with Hobart mixer parts, plotters and cubicles that all died at the UPC step.) These are just places to look,
// not products: Opex picks bottom-level categories under them at random and checks what actually sells there.
export const ROOTS: [string, string][] = [
  ["293", "Consumer Electronics"], ["15032", "Cell Phones & Accessories"], ["58058", "Computers, Tablets & Networking"], ["625", "Cameras & Photo"],
  ["1249", "Video Games & Consoles"], ["11700", "Home & Garden"], ["26395", "Health & Beauty"], ["1281", "Pet Supplies"], ["888", "Sporting Goods"],
  ["220", "Toys & Hobbies"], ["2984", "Baby"], ["619", "Musical Instruments & Gear"], ["14339", "Crafts"],
];

// bottom-level categories that can't be bought somewhere else and resold: mixed lots, "other", wholesale, services, used-only and the like
const UNSOURCEABLE = /\b(lots?|wholesale|bulk|mixed|other|misc|miscellaneous|collections?|manuals?|publications?|software|gift cards?|tickets?|vouchers?|services?|used|for parts|vintage|antique)\b/i;

const shuffle = <T,>(a: T[]) => { const x = [...a]; for (let i = x.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [x[i], x[j]] = [x[j], x[i]]; } return x; };

async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } }));
  return out;
}

export type Picked = Leaf & { total: number };

/** Pick `want` bottom-level categories you haven't scanned yet, spread across the top-level ones, that have enough listings in your price range to be worth a look. */
export async function pickLeaves(want: number, seen: Set<string>, minPrice: number, maxPrice: number, minListings = 150): Promise<{ picked: Picked[]; rootsOk: number; rootsFailed: string[]; countErrors: number; firstCountError: string | null }> {
  const failed: string[] = [];
  const trees = await Promise.all(ROOTS.map(async ([id, name]) => { try { return { name, leaves: await leavesUnder(id) }; } catch { failed.push(name); return { name, leaves: [] as Leaf[] }; } }));
  const queues = trees.map((t) => shuffle(t.leaves.filter((l) => !seen.has(l.id) && !UNSOURCEABLE.test(l.name) && !UNSOURCEABLE.test(l.path.split(" > ").slice(-2).join(" ")))));
  // round-robin across top-level categories so one big department doesn't dominate
  const order: Leaf[] = [];
  for (let i = 0; order.length < want * 4 && queues.some((q) => q.length > i); i++) for (const q of queues) if (q[i]) order.push(q[i]);
  // Busy categories first: a category with only a few dozen listings in your price range is usually a dead end (nothing sells), so require 150
  // and only fall back to 40 if there aren't enough busy ones. Counts are remembered, so the fallback costs no extra eBay calls.
  const counted: Picked[] = []; let countErrors = 0; let firstCountError: string | null = null; let limited = false;
  const strong = () => counted.filter((c) => c.total >= minListings).length;
  for (let i = 0; i < order.length && strong() < want && !limited; i += 8) {
    const batch = order.slice(i, i + 8);
    const totals = await pool(batch, 8, (l) => listingCount(l.id, minPrice, maxPrice).catch((e: Error) => { countErrors++; firstCountError ??= e.message; if (e.message.startsWith("eBay's call limit")) limited = true; return -1; }));
    batch.forEach((l, k) => { const t = totals[k]; if (typeof t === "number" && t >= 40) counted.push({ ...l, total: t }); });
  }
  const strongList = counted.filter((c) => c.total >= minListings);
  const picked = (strongList.length >= want ? strongList : [...strongList, ...counted.filter((c) => c.total < minListings).sort((a, b) => b.total - a.total)]).slice(0, want);
  return { picked, rootsOk: trees.filter((t) => t.leaves.length).length, rootsFailed: failed, countErrors, firstCountError };
}
