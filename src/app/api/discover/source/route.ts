import { z } from "zod";
import { requireAuth } from "@/lib/session";
import { discoverAmazon, ImportError, normalize } from "@/lib/amazon";
import { bestMatch, type AmzCand, type Match } from "@/lib/discover";

export const maxDuration = 300;
// Lenient on purpose: titles contain long part numbers and odd text, so values are trimmed to size instead of rejecting the whole request.
const cut = (n: number) => z.string().transform((x) => x.slice(0, n));
const Body = z.object({
  clusters: z.array(z.object({
    id: cut(60), query: cut(160), label: cut(240).optional(), path: cut(300).optional(),
    tokens: z.array(cut(60)).transform((a) => a.slice(0, 40)), model: z.array(cut(60)).transform((a) => a.slice(0, 10)),
    gtin: cut(30).optional().nullable().transform((x) => x ?? undefined),
  })).min(1).max(12),
});

const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const txt = (v: unknown): string => (typeof v === "string" ? v : v && typeof v === "object" ? String((v as any).name ?? (v as any).title ?? "") : "");

function toCands(raws: Record<string, any>[]): AmzCand[] {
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
      out.push({ asin, url: `https://www.amazon.com/dp/${asin}`, title: p.title, brand: p.brand, image: p.images[0] ?? null, price: topPrice ?? (vp.length ? Math.min(...vp) : undefined), gtin: (p.gtin.match(/\b\d{12,14}\b/) ?? [""])[0], model: p.mpn, available, cats,
        bought: typeof r.bought_past_month_text === "string" ? r.bought_past_month_text : typeof r.bought_past_month === "string" ? r.bought_past_month : undefined });
    } catch { /* skip an unreadable record */ }
  }
  return out;
}

/**
 * Step 2: find the Amazon product for each shortlisted eBay product. Nothing is saved.
 * First by UPC (an exact product match, 2 credits per product), then by words for anything still unmatched (3 credits per product).
 */
export async function POST(req: Request) {
  const denied = await requireAuth(); if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid request: " + parsed.error.issues.slice(0, 2).map((i) => `${i.path.join(".")} ${i.message}`).join("; ") }, { status: 400 });
  const cl = parsed.data.clusters.filter((c) => c.query.trim().length >= 2);
  if (!cl.length) return Response.json({ results: [], candidates: 0, credits: 0 });
  const why = new Map<string, string[]>();
  const results = new Map<string, Match | null>();
  let cands: AmzCand[] = []; let credits = 0;
  const run = async (keywords: string[], limit: number) => {
    const raws = await discoverAmazon(keywords, limit); credits += raws.length;
    cands = [...cands, ...toCands(raws)];
  };
  const pick = (c: (typeof cl)[number]) => bestMatch({ tokens: c.tokens, model: c.model, gtin: c.gtin, label: c.label, path: c.path }, cands, (why.get(c.id) ?? (why.set(c.id, []), why.get(c.id)!)));
  try {
    const withUpc = cl.filter((c) => c.gtin && /^\d{12,14}$/.test(c.gtin));
    if (withUpc.length) {
      await run(withUpc.map((c) => c.gtin!), 2);
      for (const c of withUpc) { const m = pick(c); if (m?.how === "upc") results.set(c.id, m); }
    }
    const rest = cl.filter((c) => !results.has(c.id));
    if (rest.length) await run(rest.map((c) => c.query), 3);
    for (const c of rest) results.set(c.id, pick(c) ?? null);
  } catch (e) { return Response.json({ error: e instanceof ImportError ? e.message : `Amazon lookup failed: ${(e as Error).message?.slice(0, 160) ?? "unknown error"}` }, { status: e instanceof ImportError && e.code === "rate_limit" ? 429 : 502 }); }
  return Response.json({ results: cl.map((c) => ({ id: c.id, match: results.get(c.id) ?? null, why: (why.get(c.id) ?? [])[0] ?? null })), candidates: cands.length, credits });
}
