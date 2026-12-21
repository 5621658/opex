import { z } from "zod";
import { requireAuth } from "@/lib/session";
import { checkDeal } from "@/lib/feed";

export const maxDuration = 60;
const Body = z.object({
  upc: z.string().min(11).max(20), label: z.string().min(2).max(160), store: z.string().min(1).max(40),
  price: z.number().positive().max(100000), arrival: z.string().min(1).max(300),
});

/** A deal you found by hand: your price and the arrival the store shows for your address, checked against eBay by the product's UPC. Nothing is saved. */
export async function POST(req: Request) {
  const denied = await requireAuth(); if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Fill in the product name, store, UPC, price and arrival." }, { status: 400 });
  try { return Response.json(await checkDeal(parsed.data)); }
  catch (e) { return Response.json({ error: (e as Error).message.slice(0, 220) }, { status: 400 }); }
}
