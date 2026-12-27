import { z } from "zod";
import { requireAuth } from "@/lib/session";
import { checkPasted } from "@/lib/pastecheck";

export const maxDuration = 300;
const Body = z.object({
  items: z.array(z.object({ key: z.string().min(1).max(100), title: z.string().min(5).max(300), price: z.number().positive().max(5000), store: z.literal("aliexpress").optional() })).min(1).max(20),
  money: z.object({ ship: z.number().min(0).max(200), minProfit: z.number().min(0).max(1000), fee: z.number().min(0).max(40), tax: z.number().min(0).max(30), extra: z.number().min(0).max(30), maxCost: z.number().min(1).max(5000) }),
});

export async function POST(req: Request) {
  const denied = await requireAuth(); if (denied) return denied;
  const p = Body.safeParse(await req.json().catch(() => null));
  if (!p.success) return Response.json({ error: "Invalid request: " + p.error.issues.slice(0, 2).map((i) => `${i.path.join(".")} ${i.message}`).join("; ") }, { status: 400 });
  try { return Response.json(await checkPasted(p.data)); }
  catch (e) { return Response.json({ error: (e as Error).message.slice(0, 220) }, { status: 502 }); }
}
