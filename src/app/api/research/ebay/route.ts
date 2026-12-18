import { z } from "zod";
import { requireAuth } from "@/lib/session";
import { searchActive } from "@/lib/ebay";

const Body = z.object({ q: z.string().min(2).max(200), gtin: z.string().regex(/^\d{12,14}$/).optional() });

export async function POST(req: Request) {
  const denied = await requireAuth(); if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });
  try { return Response.json(await searchActive(parsed.data.q, parsed.data.gtin)); }
  catch (e) { return Response.json({ error: (e as Error).message }, { status: 502 }); }
}
