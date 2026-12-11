import { requireAuth } from "@/lib/session";
import { isConnected } from "@/lib/ebay";
export async function GET() {
  const denied = await requireAuth(); if (denied) return denied;
  try { return Response.json({ connected: await isConnected() }); }
  catch (e) { return Response.json({ connected: false, error: (e as Error).message }); }
}
