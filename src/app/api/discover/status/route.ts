import { requireAuth } from "@/lib/session";

/** Which data sources are connected (never the keys themselves). */
export async function GET() {
  const denied = await requireAuth(); if (denied) return denied;
  return Response.json({ brightdata: !!process.env.BRIGHTDATA_API_KEY, ebay: !!process.env.EBAY_CLIENT_ID });
}
