import { z } from "zod";
import { requireAuth } from "@/lib/session";
import { searchListings, soldInfoMany, EBAY_LIMIT_MSG } from "@/lib/ebay";
import { clusterListings, demandFor, pickSamples, soldPriceOf } from "@/lib/discover";
import { pickLeaves } from "@/lib/sweep";
import { searchWords } from "@/lib/research";

export const maxDuration = 300;
const Body = z.object({
  leaves: z.number().int().min(2).max(30).default(24),
  seen: z.array(z.string().regex(/^\d{1,9}$/)).max(1500).default([]),
  minPrice: z.number().min(1).max(2000), maxPrice: z.number().min(2).max(5000),
  budget: z.number().int().min(20).max(500).default(320),     // how many listings to ask eBay for a sold count
});

/**
 * Step 1: no input needed. Opex picks categories you haven't scanned, reads the listings in each, groups them into products and
 * asks eBay for the sold count of a sample. Nothing here uses Amazon credits.
 */
export async function POST(req: Request) {
  const denied = await requireAuth(); if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid request: " + parsed.error.issues.slice(0, 2).map((i) => `${i.path.join(".")} ${i.message}`).join("; ") }, { status: 400 });
  const b = parsed.data;
  try {
    const { picked, rootsOk, rootsFailed, countErrors, firstCountError } = await pickLeaves(b.leaves, new Set(b.seen), Math.floor(b.minPrice), Math.ceil(b.maxPrice));
    if (!picked.length) {
      // say what really happened: eBay refusing calls is not the same as "no categories in your price range"
      if (firstCountError?.startsWith("eBay's call limit")) return Response.json({ error: `${EBAY_LIMIT_MSG} Use "Check more on Amazon" for the products already found (it doesn't use eBay), or try again after the reset.`, code: "ebay_limit" }, { status: 429 });
      if (countErrors > 0) return Response.json({ error: `eBay refused ${countErrors} category lookups: ${firstCountError}. Try again in a minute.`, code: "ebay_error" }, { status: 502 });
      return Response.json({ error: rootsOk === 0 ? "Couldn't read eBay's category list. Check the eBay keys, then try again." : "No new categories with enough listings in that price range. Widen the price range.", code: "none" }, { status: 404 });
    }

    const perLeaf = await Promise.all(picked.map(async (leaf) => {
      try { const r = await searchListings({ categoryId: leaf.id, minPrice: b.minPrice, maxPrice: b.maxPrice }); return { leaf, items: r.items, err: "" }; }
      catch (e) { return { leaf, items: [], err: (e as Error).message }; }
    }));
    if (perLeaf.every((x) => x.err) && /call limit|too many requests|\(code (2001|10001)\)/i.test(perLeaf[0].err)) return Response.json({ error: `${EBAY_LIMIT_MSG} Use "Check more on Amazon" for the products already found, or try again after the reset.`, code: "ebay_limit" }, { status: 429 });
    const all = perLeaf.flatMap(({ leaf, items }) => clusterListings(items).map((c) => ({ ...c, id: `${leaf.id}-${c.id}`, catName: c.catName || leaf.name })));
    const leafPath = new Map(picked.map((p) => [p.id, p.path]));
    const picks = pickSamples(all, b.budget);
    const ids = [...new Set([...picks.values()].flat())];
    const infos = await soldInfoMany(ids, 10);
    const map = new Map(infos.map((i) => [i.itemId, i]));
    const firstError = infos.find((i) => !i.ok)?.error ?? null;
    if (infos.length >= 10 && infos.every((i) => !i.ok) && /call limit|too many requests|\(code (2001|10001)\)/i.test(firstError ?? "")) return Response.json({ error: `${EBAY_LIMIT_MSG} Use "Check more on Amazon" for the products already found, or try again after the reset.`, code: "ebay_limit" }, { status: 429 });

    const clusters = all.map((c) => {
      const sampleInfo = (picks.get(c.id) ?? []).map((id) => map.get(id)!);
      const d = demandFor(picks.get(c.id) ?? [], map);
      const base = searchWords(c.label, d.brand ?? "", 7).toLowerCase();
      // the platform (Nintendo Switch, PS5...) lives in eBay's item data, not always in the title: carry it into the Amazon search
      const plat = (sampleInfo.find((i) => i?.platform)?.platform ?? "");
      const q = [searchWords(c.label, d.brand ?? "", 7), ...c.model.slice(0, 2).filter((m) => !base.includes(m)), plat && !base.includes(plat.toLowerCase()) ? plat : ""].join(" ").replace(/\s+/g, " ").trim();
      return {
        id: c.id, label: c.label, tokens: c.tokens.slice(0, 30), model: c.model.slice(0, 6), image: c.image, catName: c.catName,
        path: `${leafPath.get(c.id.split("-")[0]) ?? ""} ${sampleInfo.find((i) => i?.platform)?.platform ?? ""}`.trim(),
        listings: c.items.length, sellers: c.sellers, prices: { ...c.prices, ...(soldPriceOf(c.items, map) !== undefined ? { sold: soldPriceOf(c.items, map) } : {}) }, demand: d, amazonQuery: q,
        examples: c.items.slice(0, 5).map((x) => ({ title: x.title, price: x.price + x.ship, url: x.url, seller: x.seller, sold: map.get(x.itemId)?.sold })),
      };
    }).filter((c) => c.demand.withSold > 0)
      .sort((a, b2) => b2.demand.perMonth / (b2.sellers + 1) - a.demand.perMonth / (a.sellers + 1))
      .slice(0, 80);

    return Response.json({
      leaves: picked.map((p) => ({ id: p.id, name: p.name, path: p.path, total: p.total })),
      scanned: perLeaf.reduce((a, x) => a + x.items.length, 0), products: all.length,
      diag: { asked: ids.length, answered: infos.filter((i) => i.ok).length, withSold: infos.filter((i) => i.ok && i.sold !== undefined).length, firstError, rootsFailed, searchErrors: perLeaf.filter((x) => x.err).length },
      clusters,
    });
  } catch (e) { return Response.json({ error: (e as Error).message }, { status: 502 }); }
}
