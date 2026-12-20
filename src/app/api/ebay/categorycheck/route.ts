import { z } from "zod";
import { requireAuth } from "@/lib/session";
import { searchActive } from "@/lib/ebay";

const Body = z.object({ q: z.string().min(2).max(200), gtin: z.string().regex(/^\d{12,14}$/).optional() });

/** Where do eBay listings for this same product sit? Counts the categories of the matching active listings. */
export async function POST(req: Request) {
  const denied = await requireAuth(); if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });
  try { const r = await searchActive(parsed.data.q, parsed.data.gtin); return Response.json({ matched: r.matched, categories: r.categories }); }
  catch (e) { return Response.json({ error: (e as Error).message }, { status: 502 }); }
}
