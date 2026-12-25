import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/session";
import { exchangeCode } from "@/lib/ebay";
import { env } from "@/lib/env";

export async function GET(req: Request) {
  const home = (q: string) => NextResponse.redirect(new URL(`/?${q}`, env("APP_URL")));
  const fail = (kind: string, msg: string) => home(`ebay=${kind}&msg=${encodeURIComponent(msg.slice(0, 300))}`);
  const u = new URL(req.url);
  const state = u.searchParams.get("state"), code = u.searchParams.get("code");
  const ebayError = u.searchParams.get("error"), ebayDesc = u.searchParams.get("error_description");

  if (!(await isAuthed())) return fail("signin", "You were signed out of Opex during the eBay step. Sign in and try again.");
  const jar = await cookies();
  const expected = jar.get("ebay_state")?.value; jar.delete("ebay_state");

  if (ebayError || ebayDesc) return fail("denied", `eBay returned: ${ebayError ?? ""} ${ebayDesc ?? ""}`.trim());
  if (!code) return fail("denied", `eBay did not return an authorization code (params received: ${[...u.searchParams.keys()].join(", ") || "none"}). This usually means the sign-in was declined or cancelled.`);
  if (!state || !expected || state !== expected) return fail("denied", "Security check failed (state mismatch). Start again from the Connect eBay button.");
  try { await exchangeCode(code); return home("ebay=connected"); }
  catch (e) { return fail("error", e instanceof Error ? e.message : "unknown error"); }
}
