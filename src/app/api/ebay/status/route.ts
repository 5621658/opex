import { requireAuth } from "@/lib/session";
import { isConnected } from "@/lib/ebay";
export async function GET() {
  const denied = await requireAuth(); if (denied) return denied;
  return Response.json({ connected: await isConnected() });
}
