import { requireAuth } from "@/lib/session";
import { db } from "@/lib/db";

export async function GET() {
  const denied = await requireAuth(); if (denied) return denied;
  const { data } = await db().from("imports").select("id,asin,status,stage,error,draft_status,created_at,source_url,product,ebay_offer_ids").order("created_at", { ascending: false }).limit(100);
  const rows = (data ?? []).map((r: any) => ({
    id: r.id, asin: r.asin, status: r.status, error: r.error, draftStatus: r.draft_status, createdAt: r.created_at, sourceUrl: r.source_url,
    title: r.product?.ebayTitle || r.product?.title || r.asin, thumb: r.product?.images?.[0] ?? null, offerIds: r.ebay_offer_ids ?? [],
    cost: typeof r.product?.amazonPrice === "number" ? r.product.amazonPrice : null, listAt: Number(r.product?.price) > 0 ? Number(r.product.price) : null,
  }));
  return Response.json({ rows });
}

/** Clears every failed import (never touches successful imports or drafts). */
export async function DELETE() {
  const denied = await requireAuth(); if (denied) return denied;
  await db().from("imports").delete().eq("status", "failed");
  return Response.json({ ok: true });
}
