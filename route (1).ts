import { requireAuth } from "@/lib/session";
import { categoryAspects } from "@/lib/ebay";
export async function GET(req: Request) {
  const denied = await requireAuth(); if (denied) return denied;
  const id = new URL(req.url).searchParams.get("categoryId") ?? "";
  if (!/^\d{1,10}$/.test(id)) return Response.json({ error: "Bad categoryId" }, { status: 400 });
  try { return Response.json({ aspects: await categoryAspects(id) }); }
  catch (e) { return Response.json({ error: (e as Error).message }, { status: 502 }); }
}
