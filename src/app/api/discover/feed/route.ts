import { z } from "zod";
import { requireAuth } from "@/lib/session";
import { BestBuyError } from "@/lib/bestbuy";
import { runFeed } from "@/lib/feed";

export const maxDuration = 300;
const Body = z.object({
  page: z.number().int().min(1).max(500).default(1),
  pages: z.number().int().min(1).max(5).default(3),
  minCost: z.number().min(1).max(500).default(8), maxCost: z.number().min(5).max(1000),
  ship: z.number().min(0).max(100), minProfit: z.number().min(0).max(1000),
  fee: z.number().min(0).max(40).default(14.61), tax: z.number().min(0).max(30).default(10), extra: z.number().min(0).max(100).default(8.25),
  seen: z.array(z.string().max(24)).max(4000).default([]),
  zip: z.string().regex(/^\d{5}$/).default("77498"), maxMiles: z.number().min(1).max(100).default(20), maxDays: z.number().min(0).max(14).default(3),
});

export async function POST(req: Request) {
  const denied = await requireAuth(); if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid request: " + parsed.error.issues.slice(0, 2).map((i) => `${i.path.join(".")} ${i.message}`).join("; ") }, { status: 400 });
  try { return Response.json(await runFeed(parsed.data)); }
  catch (e) {
    if (e instanceof BestBuyError) return Response.json({ error: e.message, code: e.code }, { status: e.code === "no_key" ? 400 : 502 });
    return Response.json({ error: `Discovery failed: ${(e as Error).message.slice(0, 200)}` }, { status: 502 });
  }
}
