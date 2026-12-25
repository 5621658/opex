import { z } from "zod";
import { requireAuth } from "@/lib/session";
import { db } from "@/lib/db";

type Ctx = { params: Promise<{ id: string }> };
const uuid = z.string().uuid();

export async function GET(_: Request, { params }: Ctx) {
  const denied = await requireAuth(); if (denied) return denied;
  const { id } = await params; if (!uuid.safeParse(id).success) return Response.json({ error: "Bad id" }, { status: 400 });
  const { data } = await db().from("imports").select("id,asin,status,stage,error,product,draft_status,draft_progress,ebay_sku,ebay_offer_ids,ebay_group_key").eq("id", id).maybeSingle();
  if (!data) return Response.json({ stage: "retrieving", status: "importing" }); // row not created yet
  return Response.json(data);
}

const Product = z.object({
  title: z.string().max(500), ebayTitle: z.string().max(80), brand: z.string().max(200), manufacturer: z.string().max(200), model: z.string().max(200),
  mpn: z.string().max(200), gtin: z.string().max(100), description: z.string().max(20000), features: z.array(z.string().max(1000)).max(30),
  images: z.array(z.string().url()).max(24), specifics: z.record(z.string().max(100), z.string().max(500)), ebayCategoryId: z.string().max(20), ebayCategoryName: z.string().max(500),
  variationAxes: z.array(z.string()).max(5),
  variations: z.array(z.object({ asin: z.string().optional(), attributes: z.record(z.string(), z.string()), images: z.array(z.string().url()), upc: z.string().optional(), price: z.number().optional(), listPrice: z.string().optional() })).max(250),
}).passthrough();

export async function PATCH(req: Request, { params }: Ctx) {
  const denied = await requireAuth(); if (denied) return denied;
  const { id } = await params; if (!uuid.safeParse(id).success) return Response.json({ error: "Bad id" }, { status: 400 });
  const parsed = Product.safeParse((await req.json().catch(() => ({}))).product);
  if (!parsed.success) return Response.json({ error: "Invalid product data", issues: parsed.error.issues.slice(0, 3) }, { status: 400 });
  await db().from("imports").update({ product: parsed.data, updated_at: new Date().toISOString() }).eq("id", id);
  return Response.json({ ok: true });
}

export async function DELETE(_: Request, { params }: Ctx) {
  const denied = await requireAuth(); if (denied) return denied;
  const { id } = await params; if (!uuid.safeParse(id).success) return Response.json({ error: "Bad id" }, { status: 400 });
  await db().from("imports").delete().eq("id", id);
  return Response.json({ ok: true });
}
