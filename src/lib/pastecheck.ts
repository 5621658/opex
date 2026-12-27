/** The eBay side of a pasted page: find listings of the same item and what they've sold. Uses only eBay's free calls. */
import { EBAY_LIMIT_MSG, pool, searchListings, soldInfo, type Listing } from "./ebay";
import { brandOf, judge, knownBrand, queries } from "./match";
import { netProfit, type Money } from "./discover";

export type PasteInput = { items: { key: string; title: string; price: number; store?: "aliexpress" }[]; money: Money };
export type Hit = { itemId: string; title: string; price: number; url: string; image: string; seller: string; strong: boolean; unsure: string[]; sold?: number; created?: string };
export type Checked = { key: string; hits: Hit[]; rejected: { title: string; why: string }[]; error?: string };

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const isLimit = (s: string) => /call limit|too many requests|exceeded the number/i.test(s);

export async function checkPasted({ items, money }: PasteInput): Promise<{ items: Checked[]; calls: number }> {
  let calls = 0; let limited = false;
  const out = await pool(items, 5, 200_000, async (it): Promise<Checked> => {
    const rejected: { title: string; why: string }[] = []; const loose = it.store === "aliexpress";
    try {
      if (limited) return { key: it.key, hits: [], rejected, error: EBAY_LIMIT_MSG };
      let passed: { l: Listing; strong: boolean; unsure: string[]; score: number }[] = [];
      for (const q of queries(it.title, loose)) {
        calls++;
        const res = await searchListings({ q, minPrice: Math.max(1, it.price * 0.8), maxPrice: Math.max(20, it.price * 6), usOnly: true });
        for (const l of res.items) {
          const v = judge(it.title, l.title, loose);
          if (v.ok) passed.push({ l, strong: v.strong, unsure: v.unsure, score: v.score });
          else if (rejected.length < 4) rejected.push({ title: l.title.slice(0, 90), why: v.why });
        }
        if (passed.length) break;
      }
      passed = passed.sort((a, b) => Number(b.strong) - Number(a.strong) || b.score - a.score).slice(0, 12);
      let hits: Hit[] = passed.map(({ l, strong, unsure }) => ({ itemId: l.itemId, title: l.title, price: l.price + l.ship, url: l.url, image: l.image, seller: l.seller, strong, unsure }));
      // sales are only worth asking about when at least one of these prices could leave your profit
      if (hits.some((h) => netProfit(h.price, it.price, money).net >= money.minProfit)) {
        const ask = passed.filter((p) => !p.l.variation).slice(0, 5);
        const infos = await Promise.all(ask.map((p) => { calls++; return soldInfo(p.l.itemId); }));
        const brand = loose ? knownBrand(it.title) : brandOf(it.title);
        for (const i of infos) {
          if (!i.ok) { if (isLimit(i.error ?? "")) limited = true; continue; }
          const at = hits.findIndex((h) => h.itemId === i.itemId); if (at < 0) continue;
          // the listing's own "Brand" field settles what a title can fake
          if (brand && i.brand && !squash(i.brand).includes(squash(brand)) && !squash(brand).includes(squash(i.brand))) {
            if (rejected.length < 6) rejected.push({ title: hits[at].title.slice(0, 90), why: `Its Brand field says "${i.brand}"` });
            hits.splice(at, 1); continue;
          }
          hits[at] = { ...hits[at], sold: i.sold, created: i.created };
        }
        hits = hits.slice(0, 10);
      }
      return { key: it.key, hits, rejected };
    } catch (e) {
      const msg = (e as Error).message.slice(0, 160); if (isLimit(msg)) limited = true;
      return { key: it.key, hits: [], rejected, error: isLimit(msg) ? EBAY_LIMIT_MSG : msg };
    }
  });
  return { items: out.map((x, i) => x ?? { key: items[i].key, hits: [], rejected: [], error: "Ran out of time" }), calls };
}
