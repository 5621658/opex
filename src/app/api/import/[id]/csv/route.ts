import { z } from "zod";
import { requireAuth } from "@/lib/session";
import { db } from "@/lib/db";
import { categoryAspects } from "@/lib/ebay";
import { buildDraftCsv, csvFileName } from "@/lib/csv";
import { buildScheduleCsv } from "@/lib/csvSchedule";
import type { Product } from "@/lib/types";

const uuid = z.string().uuid();

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAuth(); if (denied) return denied;
  const { id } = await params; if (!uuid.safeParse(id).success) return Response.json({ error: "Bad id" }, { status: 400 });
  const { data } = await db().from("imports").select("asin,product").eq("id", id).maybeSingle();
  const p = data?.product as Product | undefined;
  if (!p) return Response.json({ error: "Import not found" }, { status: 404 });
  if (!p.ebayCategoryId) return Response.json({ error: "Pick an eBay category first." }, { status: 400 });
  const format = new URL(req.url).searchParams.get("format") === "draft" ? "draft" : "schedule";

  // Map Amazon axis names (Size) to eBay's aspect names (US Shoe Size) and learn which item specifics are valid/required.
  const axisNames: Record<string, string> = {};
  let aspects: { name: string; required: boolean }[] | undefined;
  try {
    aspects = await categoryAspects(p.ebayCategoryId);
    for (const ax of p.variationAxes) {
      const l = ax.toLowerCase();
      const hit = aspects.find((a) => a.name.toLowerCase() === l) ?? aspects.find((a) => a.name.toLowerCase().includes(l));
      if (hit) axisNames[ax] = hit.name;
    }
  } catch { /* fall back to Amazon names, no specifics filtering */ }

  const headers = { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${csvFileName(p)}"`, "Cache-Control": "no-store" };
  if (format === "draft") return new Response(buildDraftCsv(p, axisNames), { headers });

  const out = buildScheduleCsv(p, axisNames, aspects);
  if (out.problems.length) return Response.json({ error: out.problems.join(" ") }, { status: 400 });
  return new Response(out.csv, { headers: { ...headers, "X-Listings": String(out.listings), "X-Scheduled-For": out.scheduledFor, "X-Warnings": encodeURIComponent(JSON.stringify(out.warnings)) } });
}
