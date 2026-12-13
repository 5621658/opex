import { z } from "zod";
import { requireAuth } from "@/lib/session";
import { db } from "@/lib/db";
import { categoryAspects } from "@/lib/ebay";
import { buildDraftCsv, csvFileName } from "@/lib/csv";
import type { Product } from "@/lib/types";

const uuid = z.string().uuid();

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAuth(); if (denied) return denied;
  const { id } = await params; if (!uuid.safeParse(id).success) return Response.json({ error: "Bad id" }, { status: 400 });
  const { data } = await db().from("imports").select("asin,product").eq("id", id).maybeSingle();
  const p = data?.product as Product | undefined;
  if (!p) return Response.json({ error: "Import not found" }, { status: 404 });
  if (!p.ebayCategoryId) return Response.json({ error: "Pick an eBay category first." }, { status: 400 });

  // Map Amazon axis names (Size) to eBay's aspect names (US Shoe Size) when the category has a match.
  const axisNames: Record<string, string> = {};
  try {
    const aspects = await categoryAspects(p.ebayCategoryId);
    for (const ax of p.variationAxes) {
      const l = ax.toLowerCase();
      const hit = aspects.find((a) => a.name.toLowerCase() === l) ?? aspects.find((a) => a.name.toLowerCase().includes(l));
      if (hit) axisNames[ax] = hit.name;
    }
  } catch { /* fall back to Amazon names */ }

  const csv = buildDraftCsv(p, axisNames);
  return new Response(csv, { headers: {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="${csvFileName(p)}"`,
    "Cache-Control": "no-store",
  } });
}
