import { z } from "zod";
import { requireAuth } from "@/lib/session";
import { db } from "@/lib/db";
import { enrichVariationImages, fetchAmazon, ImportError, normalize, parseAmazonUrl } from "@/lib/amazon";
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

    // Stage 2: images and variations come with the parent record
    const product: Product = normalize(rawParent, canon, asin);
    // each variation's own photos live on its own Amazon page: fetch one page per photo group
    product.missing.push(...(await enrichVariationImages(product).catch((e: Error) => [`Variation photos couldn't be loaded (${e.message}).`])));
    await db().from("imports").update({ raw: { parent: rawParent } }).eq("id", id);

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
