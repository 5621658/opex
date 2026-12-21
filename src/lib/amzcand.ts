import { normalize } from "./amazon";
import { amazonDelivery } from "./delivery";
import type { AmzCand } from "./discover";

const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const txt = (v: unknown): string => (typeof v === "string" ? v : v && typeof v === "object" ? String((v as any).name ?? (v as any).title ?? "") : "");

export function toCands(raws: Record<string, any>[]): AmzCand[] {
  const out: AmzCand[] = [];
  for (const r of raws) {
    const asin = String(r.asin ?? r.url?.match(/\/dp\/([A-Z0-9]{10})/i)?.[1] ?? "").toUpperCase();
    if (!asin || r.error || !r.title) continue;
    try {
      const p = normalize(r, `https://www.amazon.com/dp/${asin}`, asin);
      const vp = p.variations.map((v) => v.price).filter((x): x is number => typeof x === "number");
      const topPrice = p.amazonPrice;
      const text = String(r.availability ?? "");
      // an out-of-stock page can still show an old price. A variation parent can read "unavailable" while its variations are fine, so only trust it when the page has its own price.
      const available = topPrice !== undefined ? (r.is_available === false || /currently unavailable|out of stock|unavailable/i.test(text) ? false : r.is_available === true || /in stock/i.test(text) ? true : undefined) : undefined;
      const cats = [txt(r.root_bs_category), txt(r.bs_category), txt(r.department), ...arr(r.categories).map(txt), ...arr(r.category_tree).map(txt), txt(r.selected_format)].filter(Boolean).join(" > ");
      const q = (r.discovery_input?.upc ?? r.input?.upc ?? r.discovery_input?.UPC) as unknown;
      out.push({ asin, url: `https://www.amazon.com/dp/${asin}`, title: p.title, brand: p.brand, image: p.images[0] ?? null, price: topPrice ?? (vp.length ? Math.min(...vp) : undefined), gtin: (p.gtin.match(/\b\d{12,14}\b/g) ?? []).join(" "), model: p.mpn, available, cats, src: "amazon", fetchedAt: Date.now(),
        qUpc: q === undefined ? undefined : String(q), delivery: amazonDelivery(r),
        bought: typeof r.bought_past_month_text === "string" ? r.bought_past_month_text : typeof r.bought_past_month === "string" ? r.bought_past_month : undefined });
    } catch { /* skip an unreadable record */ }
  }
  return out;
}

