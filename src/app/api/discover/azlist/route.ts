import { z } from "zod";
import { requireAuth } from "@/lib/session";
import { checkAmazonRows } from "@/lib/azlist";
import { EBAY_LIMIT_MSG } from "@/lib/ebay";

export const maxDuration = 300;
const Row = z.object({ asin: z.string().max(20), upc: z.string().regex(/^\d{12}$/), title: z.string().max(400), brand: z.string().max(120), price: z.number().positive().max(100000), image: z.string().max(600), url: z.string().max(600), bought: z.number(), at: z.number(), cat: z.string().max(400), dept: z.string().max(80).optional() });
const Body = z.object({ rows: z.array(Row).min(1).max(150), ship: z.number().min(0).max(200), minProfit: z.number().min(0).max(1000), fee: z.number().min(0).max(40), tax: z.number().min(0).max(30), extra: z.number().min(0).max(30), maxCost: z.number().min(1).max(5000) });

/** Check a batch of Amazon products (from the dataset file) against eBay by UPC. Uses eBay calls only, no Bright Data credits. */
export async function POST(req: Request) {
  const denied = await requireAuth(); if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid request: " + parsed.error.issues.slice(0, 2).map((i) => `${i.path.join(".")} ${i.message}`).join("; ") }, { status: 400 });
  try {
    const out = await checkAmazonRows(parsed.data);
    if (out.funnel.lookupErrors > 0 && out.funnel.lookupErrors >= parsed.data.rows.length * 0.5 && /call limit|too many requests|\(code (2001|10001)\)/i.test(out.funnel.firstError ?? ""))
      return Response.json({ error: `${EBAY_LIMIT_MSG} Products that couldn't be checked stay on the list for next time.`, code: "ebay_limit" }, { status: 429 });
    return Response.json(out);
  } catch (e) { return Response.json({ error: (e as Error).message.slice(0, 220) }, { status: 502 }); }
}
