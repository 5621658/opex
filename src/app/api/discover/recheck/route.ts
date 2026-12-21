import { z } from "zod";
import { requireAuth } from "@/lib/session";
import { BestBuyError, fetchPickup, fetchSku } from "@/lib/bestbuy";
import { pickupDelivery, pickupFailed } from "@/lib/delivery";
import { priceStats } from "@/lib/discover";
import { searchListings } from "@/lib/ebay";

export const maxDuration = 60;
const Body = z.object({ sku: z.string().regex(/^\d{3,12}$/), gtin: z.string().regex(/^\d{12}$/), zip: z.string().regex(/^\d{5}$/).default("77498"), maxMiles: z.number().min(1).max(100).default(20) });

/** Fresh Best Buy price and stock, which stores near your ZIP have it for pickup right now, and eBay's current prices for the same UPC. Free (no Bright Data credits). */
export async function POST(req: Request) {
  const denied = await requireAuth(); if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid request." }, { status: 400 });
  try {
    const { sku, gtin, zip, maxMiles } = parsed.data;
    const [item, ebay, delivery] = await Promise.all([
      fetchSku(sku), searchListings({ gtin, minPrice: 1, maxPrice: 100000 }),
      fetchPickup(sku, zip).then((r) => pickupDelivery(r, zip, maxMiles)).catch((e: Error) => pickupFailed(e.message, zip)),   // a failed store lookup is "not checked", not "not available"
    ]);
    return Response.json({
      fetchedAt: Date.now(), delivery,
      item: item ? { cost: item.cost, price: item.price, regular: item.regular, available: item.available } : null,
      ebay: { listings: ebay.items.length, sellers: new Set(ebay.items.map((l) => l.seller || l.itemId)).size, prices: ebay.items.length ? priceStats(ebay.items.map((l) => l.price + l.ship)) : null },
    });
  } catch (e) {
    if (e instanceof BestBuyError) return Response.json({ error: e.message }, { status: e.code === "no_key" ? 400 : 502 });
    return Response.json({ error: `Re-check failed: ${(e as Error).message.slice(0, 160)}` }, { status: 502 });
  }
}
