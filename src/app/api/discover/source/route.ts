import { z } from "zod";
import { requireAuth } from "@/lib/session";
import { discoverAmazon, ImportError, normalize } from "@/lib/amazon";
import { bestMatch, type AmzCand } from "@/lib/discover";

export const maxDuration = 300;
// Lenient on purpose: titles contain long part numbers and odd text, so values are trimmed to size instead of rejecting the whole request.
const cut = (n: number) => z.string().transform((x) => x.slice(0, n));
const Body = z.object({
  clusters: z.array(z.object({
    id: cut(60), query: cut(140), tokens: z.array(cut(60)).transform((a) => a.slice(0, 40)), model: z.array(cut(60)).transform((a) => a.slice(0, 10)),
    gtin: cut(30).optional().nullable().transform((x) => x ?? undefined),
  })).min(1).max(12),
});

/** Step 2: find the matching Amazon product for each shortlisted eBay product. Costs about 3 Bright Data credits per product. Nothing is saved. */
export async function POST(req: Request) {
  const denied = await requireAuth(); if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid request: " + parsed.error.issues.slice(0, 2).map((i) => `${i.path.join(".")} ${i.message}`).join("; ") }, { status: 400 });
  const cl = parsed.data.clusters.filter((c) => c.query.trim().length >= 2);
  if (!cl.length) return Response.json({ results: [], candidates: 0 });
  let raws: Record<string, any>[] = [];
  try { raws = await discoverAmazon(cl.map((c) => c.query), 3); }
  catch (e) { return Response.json({ error: e instanceof ImportError ? e.message : "Couldn't reach the Amazon data provider." }, { status: e instanceof ImportError && e.code === "rate_limit" ? 429 : 502 }); }
  const cands: AmzCand[] = [];
  for (const r of raws) {
    const asin = String(r.asin ?? r.url?.match(/\/dp\/([A-Z0-9]{10})/i)?.[1] ?? "").toUpperCase();
    if (!asin || r.error || !r.title) continue;
    try {
      const p = normalize(r, `https://www.amazon.com/dp/${asin}`, asin);
      const vp = p.variations.map((v) => v.price).filter((x): x is number => typeof x === "number");
      cands.push({ asin, url: `https://www.amazon.com/dp/${asin}`, title: p.title, brand: p.brand, image: p.images[0] ?? null, price: p.amazonPrice ?? (vp.length ? Math.min(...vp) : undefined), gtin: (p.gtin.match(/\b\d{12,14}\b/) ?? [""])[0], model: p.mpn });
    } catch { /* skip an unreadable record */ }
  }
  const results = cl.map((c) => ({ id: c.id, match: bestMatch(c, cands) ?? null }));
  return Response.json({ results, candidates: cands.length });
}
