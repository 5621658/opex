import { z } from "zod";
import { requireAuth } from "@/lib/session";
import { db } from "@/lib/db";
import { fetchAmazon, ImportError, normalize, parseAmazonUrl } from "@/lib/amazon";
import { buildEbayTitle } from "@/lib/mapping";
import { suggestCategories } from "@/lib/ebay";
import type { Product } from "@/lib/types";

export const maxDuration = 300;

const Body = z.object({ url: z.string().min(8).max(5000), id: z.string().uuid(), force: z.boolean().optional() });

async function stage(id: string, stage: string, extra: Record<string, unknown> = {}) {
  await db().from("imports").update({ stage, updated_at: new Date().toISOString(), ...extra }).eq("id", id);
}

export async function POST(req: Request) {
  const denied = await requireAuth(); if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });
  const { url, id, force } = parsed.data;

  let asin: string, canon: string;
  try { ({ asin, url: canon } = parseAmazonUrl(url)); }
  catch (e) { return Response.json({ error: (e as Error).message }, { status: 400 }); }

  // duplicate detection
  const { data: dup } = await db().from("imports").select("id,status,draft_status").eq("asin", asin).maybeSingle();
  if (dup && !force) return Response.json({ duplicate: true, existingId: (dup as any).id, error: "You've already imported this product." }, { status: 409 });
  if (dup && force) await db().from("imports").delete().eq("id", (dup as any).id);

  await db().from("imports").insert({ id, asin, source_url: canon, status: "importing", stage: "retrieving" });

  try {
    // Stage 1: retrieve
    const [rawParent] = await fetchAmazon([canon]);
    if (!rawParent || rawParent.error || (!rawParent.title && !rawParent.asin)) {
      throw new ImportError(rawParent?.error ? `Amazon page couldn't be read: ${String(rawParent.error).slice(0, 160)}` : "No product data came back (the listing may be unavailable).", "not_found");
    }
    await stage(id, "extracting", { raw: { parent: rawParent } });

    // Stage 2: variations (child pages give exact attributes + images). Capped to protect credits.
    const product: Product = normalize(rawParent, canon, asin);
    const childAsins = [...new Set(product.variations.map((v) => v.asin).filter((a): a is string => !!a && a !== asin))].slice(0, 12);
    if (childAsins.length > 1) {
      try {
        const kids = await fetchAmazon(childAsins.map((a) => `https://www.amazon.com/dp/${a}`), 120_000);
        const byAsin = new Map(kids.filter((k) => k && k.asin).map((k) => [String(k.asin), k]));
        for (const v of product.variations) {
          const k = v.asin ? byAsin.get(v.asin) : undefined; if (!k) continue;
          const n = normalize(k, canon, v.asin!);
          if (n.images.length) v.images = n.images;
          if (n.gtin) v.upc = n.gtin.match(/\b\d{12,13}\b/)?.[0];
          for (const ax of product.variationAxes) {
            const val = n.specifics[ax] ?? (ax.toLowerCase() === "size" ? n.specifics.Size : undefined);
            if (val && !v.attributes[ax]) v.attributes[ax] = val;
          }
        }
        await db().from("imports").update({ raw: { parent: rawParent, children: kids } }).eq("id", id);
      } catch (e) {
        product.missing.push(`Variation details couldn't be fully fetched (${(e as Error).message}). Parent data was kept.`);
      }
    } else if (product.variations.length > 12) {
      product.missing.push("More than 12 variations; only the first 12 were detailed.");
    }

    // Stage 3: prepare eBay listing
    await stage(id, "preparing");
    product.ebayTitle = buildEbayTitle(product);
    try {
      const q = [product.ebayTitle].join(" ");
      const sugg = await suggestCategories(q);
      if (sugg[0]) { product.ebayCategoryId = sugg[0].id; product.ebayCategoryName = sugg[0].path; }
      else product.missing.push("eBay category (no suggestion found — pick one)");
    } catch (e) {
      product.missing.push(`eBay category couldn't be suggested (${(e as Error).message}). Pick one manually.`);
    }

    await db().from("imports").update({ status: "imported", stage: "ready", product, updated_at: new Date().toISOString() }).eq("id", id);
    return Response.json({ id, product });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Import failed";
    await db().from("imports").update({ status: "failed", error: msg, updated_at: new Date().toISOString() }).eq("id", id);
    const code = e instanceof ImportError && e.code === "rate_limit" ? 429 : 502;
    return Response.json({ error: msg }, { status: code });
  }
}
