import { z } from "zod";
import { requireAuth } from "@/lib/session";
import { fetchAmazon, ImportError } from "@/lib/amazon";
import { toCands } from "@/lib/amzcand";

export const maxDuration = 300;
const Body = z.object({ asins: z.array(z.string().regex(/^[A-Z0-9]{10}$/)).min(1).max(10) });

/** Read these Amazon pages right now: price, stock and arrival. One credit per page. */
export async function POST(req: Request) {
  const denied = await requireAuth(); if (denied) return denied;
  const p = Body.safeParse(await req.json().catch(() => null));
  if (!p.success) return Response.json({ error: "Invalid request" }, { status: 400 });
  try {
    const raws = await fetchAmazon(p.data.asins.map((a) => `https://www.amazon.com/dp/${a}`), 270_000);
    const items = toCands(raws).map((c) => ({ asin: c.asin, price: c.price, available: c.available, delivery: c.delivery, title: c.title }));
    return Response.json({ items, credits: raws.length, at: Date.now() });
  } catch (e) { return Response.json({ error: e instanceof ImportError ? e.message : `Amazon check failed: ${(e as Error).message.slice(0, 160)}` }, { status: 502 }); }
}
