import { z } from "zod";
import { requireAuth } from "@/lib/session";
import { db } from "@/lib/db";
import { createDraft, EbayError, MissingPrereq } from "@/lib/ebay";
import type { Product } from "@/lib/types";

export const maxDuration = 300;
const Body = z.object({ id: z.string().uuid(), location: z.object({ postalCode: z.string().min(3).max(12), country: z.string().length(2) }).optional() });

export async function POST(req: Request) {
  const denied = await requireAuth(); if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });
  const { id, location } = parsed.data;

  const { data } = await db().from("imports").select("product,draft_progress").eq("id", id).maybeSingle();
  const row = data as { product: Product | null; draft_progress: any } | null;
  if (!row?.product) return Response.json({ error: "Import not found" }, { status: 404 });

  try {
    const res = await createDraft(row.product, row.draft_progress ?? {}, async (pr) => {
      await db().from("imports").update({ draft_progress: pr, updated_at: new Date().toISOString() }).eq("id", id);
    }, location);
    await db().from("imports").update({
      draft_status: "created", status: "drafted", ebay_sku: res.sku, ebay_group_key: res.groupKey ?? null, ebay_offer_ids: res.offerIds, error: null, updated_at: new Date().toISOString(),
    }).eq("id", id);
    return Response.json({ ok: true, ...res });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Draft creation failed";
    await db().from("imports").update({ draft_status: "failed", error: msg, updated_at: new Date().toISOString() }).eq("id", id);
    const extra = e instanceof MissingPrereq ? { needs: e.kind } : e instanceof EbayError ? { details: e.details } : {};
    return Response.json({ error: msg, ...extra }, { status: e instanceof EbayError && e.status === 401 ? 401 : 422 });
  }
}
