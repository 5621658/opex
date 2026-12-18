import { z } from "zod";
import { requireAuth } from "@/lib/session";
import { fetchAmazon, ImportError, normalize, parseAmazonUrl } from "@/lib/amazon";

export const maxDuration = 300;
const Body = z.object({ urls: z.array(z.string().min(8).max(5000)).min(1).max(10) });

/** Reads Amazon pages for research only. Nothing is saved. Costs one Bright Data credit per product. */
export async function POST(req: Request) {
  const denied = await requireAuth(); if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });

  const items = parsed.data.urls.map((u) => { try { return { input: u, ...parseAmazonUrl(u) }; } catch (e) { return { input: u, error: (e as Error).message }; } });
  const good = items.filter((i): i is { input: string; asin: string; url: string } => "asin" in i && !!i.asin);
  let raws: Record<string, any>[] = [];
  if (good.length) {
    try { raws = await fetchAmazon([...new Set(good.map((g) => g.url))]); }
    catch (e) { return Response.json({ error: e instanceof ImportError ? e.message : "Couldn't reach the Amazon data provider." }, { status: e instanceof ImportError && e.code === "rate_limit" ? 429 : 502 }); }
  }
  const byAsin = new Map(raws.map((r) => [String(r.asin ?? r.url?.match(/\/dp\/([A-Z0-9]{10})/i)?.[1] ?? "").toUpperCase(), r]));

  const results = items.map((i) => {
    if (!("asin" in i) || !i.asin) return { input: i.input, error: (i as { error: string }).error };
    const raw = byAsin.get(i.asin);
    if (!raw || raw.error || !raw.title) return { input: i.input, asin: i.asin, error: raw?.error ? `Amazon page couldn't be read: ${String(raw.error).slice(0, 120)}` : "No product data came back." };
    const p = normalize(raw, i.url, i.asin);
    const vp = p.variations.map((v) => v.price).filter((x): x is number => typeof x === "number");
    const price = p.amazonPrice ?? (vp.length ? Math.min(...vp) : undefined);
    return { input: i.input, asin: i.asin, url: i.url, title: p.title, brand: p.brand, image: p.images[0] ?? null, gtin: (p.gtin.match(/\b\d{12}\b/) ?? [""])[0],
      price, maxPrice: vp.length ? Math.max(...vp) : price, variations: p.variations.length };
  });
  return Response.json({ results });
}
