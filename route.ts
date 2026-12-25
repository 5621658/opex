import { requireAuth } from "@/lib/session";
import { suggestCategories } from "@/lib/ebay";
export async function GET(req: Request) {
  const denied = await requireAuth(); if (denied) return denied;
  const q = new URL(req.url).searchParams.get("q")?.slice(0, 350);
  if (!q) return Response.json({ error: "q required" }, { status: 400 });
  try { return Response.json({ suggestions: await suggestCategories(q) }); }
  catch (e) { return Response.json({ error: (e as Error).message }, { status: 502 }); }
}
