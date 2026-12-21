import { z } from "zod";
import { requireAuth } from "@/lib/session";
import { discoverAmazonByUpc, ImportError } from "@/lib/amazon";
import { toCands } from "@/lib/amzcand";
import { deliveryFields } from "@/lib/delivery";
import { normUpc } from "@/lib/bestbuy";
import { bestMatch, matchByUpc, type AmzCand, type Match } from "@/lib/discover";

export const maxDuration = 300;
// Lenient on purpose: titles contain long part numbers and odd text, so values are trimmed to size instead of rejecting the whole request.
const cut = (n: number) => z.string().transform((x) => x.slice(0, n));
const Body = z.object({
  clusters: z.array(z.object({
    id: cut(60), label: cut(240).optional(), path: cut(300).optional(),
    tokens: z.array(cut(60)).transform((a) => a.slice(0, 40)), model: z.array(cut(60)).transform((a) => a.slice(0, 10)),
    gtin: cut(30),
  })).min(1).max(15),
});

/**
 * Find the Amazon product for each eBay product by its UPC (Bright Data's exact "discover by UPC"). One credit per record returned.
 * No keyword guessing: a product with no UPC is never sent here. Nothing is saved.
 */
export async function POST(req: Request) {
  const denied = await requireAuth(); if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid request: " + parsed.error.issues.slice(0, 2).map((i) => `${i.path.join(".")} ${i.message}`).join("; ") }, { status: 400 });
  const cl = parsed.data.clusters.map((c) => ({ ...c, gtin: normUpc(c.gtin) })).filter((c) => c.gtin);
  if (!cl.length) return Response.json({ results: [], candidates: 0, credits: 0 });
  const why = new Map<string, string[]>();
  let cands: AmzCand[] = []; let credits = 0; let seen: Record<string, string>[] = [];
  try {
    const raws = await discoverAmazonByUpc([...new Set(cl.map((c) => c.gtin))]);
    credits = raws.length; cands = toCands(raws); seen = raws.slice(0, 3).map((r) => deliveryFields(r));
  } catch (e) { return Response.json({ error: e instanceof ImportError ? e.message : `Amazon lookup failed: ${(e as Error).message?.slice(0, 160) ?? "unknown error"}` }, { status: e instanceof ImportError && e.code === "rate_limit" ? 429 : 502 }); }
  const noMapping = cands.length > 0 && cands.every((a) => a.qUpc === undefined);
  const results = cl.map((c) => {
    const w: string[] = []; why.set(c.id, w);
    let m: Match | undefined = matchByUpc(c, cands, w);
    // if the provider doesn't say which UPC each record came from AND the page doesn't print one, all we have is a title guess: keep it, marked as a guess
    if (!m && noMapping) m = bestMatch({ tokens: c.tokens, model: c.model, gtin: c.gtin, label: c.label, path: c.path }, cands, w);
    return { id: c.id, match: m ?? null, why: w[0] ?? null };
  });
  // delivery: how many Amazon pages said when they would arrive (for the scraper's location), and which delivery-related fields came back at all
  return Response.json({ results, candidates: cands.length, credits, delivery: { read: cands.filter((a) => a.delivery).length, of: cands.length, fields: seen } });
}
