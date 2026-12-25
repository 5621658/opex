import { z } from "zod";
import { requireAuth } from "@/lib/session";
import { discoverBestSellers, ImportError } from "@/lib/amazon";
import { FindError, readFind, startFind } from "@/lib/azfind";
import { reduceRecords } from "@/lib/azparse";

export const maxDuration = 300;
const asin = z.string().regex(/^[A-Z0-9]{10}$/);
const Body = z.object({
  limit: z.number().int().min(10).max(200), minCost: z.number().min(1).max(5000), maxCost: z.number().min(2).max(5000),
  hunt: z.enum(["sale", "hot", "steady"]), skipAsins: z.array(asin).max(6000).default([]), skipDepts: z.array(z.string().max(60)).max(30).default([]),
  best: z.string().regex(/^[a-z-]{2,30}$/).optional(),   // fallback: read this Amazon best-seller page instead of the dataset
});
const fail = (e: unknown) => {
  if (e instanceof FindError) return Response.json({ error: e.message, code: e.code }, { status: e.code === "rate" ? 429 : e.code === "none" ? 404 : 502 });
  if (e instanceof ImportError) return Response.json({ error: e.message, code: e.code === "rate_limit" ? "funds" : "provider" }, { status: 502 });
  return Response.json({ error: (e as Error).message.slice(0, 200), code: "provider" }, { status: 502 });
};

/** Start a filtered Amazon search (or, as a fallback, read one best-seller page). */
export async function POST(req: Request) {
  const denied = await requireAuth(); if (denied) return denied;
  const p = Body.safeParse(await req.json().catch(() => null));
  if (!p.success) return Response.json({ error: "Invalid request: " + p.error.issues.slice(0, 2).map((i) => `${i.path.join(".")} ${i.message}`).join("; ") }, { status: 400 });
  try {
    if (!p.data.best) return Response.json(await startFind(p.data));
    const raws = await discoverBestSellers([`https://www.amazon.com/Best-Sellers/zgbs/${p.data.best}`], Math.min(50, p.data.limit));
    const r = reduceRecords(JSON.stringify(raws)); const skip = new Set(p.data.skipAsins);
    return Response.json({ rows: r.rows.filter((x) => x.price <= p.data.maxCost && !skip.has(x.asin)), records: r.total, skipped: r.skipped });
  } catch (e) { return fail(e); }
}

/** Is the search finished? Returns the products once it is. */
export async function GET(req: Request) {
  const denied = await requireAuth(); if (denied) return denied;
  const id = new URL(req.url).searchParams.get("id") ?? "";
  if (!/^[A-Za-z0-9_-]{3,60}$/.test(id)) return Response.json({ error: "Bad search id" }, { status: 400 });
  try { return Response.json(await readFind(id)); } catch (e) { return fail(e); }
}
