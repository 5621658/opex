import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/session";
import { exchangeCode } from "@/lib/ebay";
import { env } from "@/lib/env";

export async function GET(req: Request) {
  const home = (q: string) => NextResponse.redirect(new URL(`/?${q}`, env("APP_URL")));
  if (!(await isAuthed())) return home("ebay=signin");
  const u = new URL(req.url);
  const state = u.searchParams.get("state"), code = u.searchParams.get("code");
  const jar = await cookies();
  const expected = jar.get("ebay_state")?.value; jar.delete("ebay_state");
  if (!code || !state || !expected || state !== expected) return home("ebay=denied");
  try { await exchangeCode(code); return home("ebay=connected"); } catch (e) { return home("ebay=error&msg=" + encodeURIComponent((e instanceof Error ? e.message : "unknown").slice(0, 300))); }
}
