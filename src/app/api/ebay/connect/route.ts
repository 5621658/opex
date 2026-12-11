import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/session";
import { authUrl } from "@/lib/ebay";
import { env } from "@/lib/env";

export async function GET() {
  if (!(await isAuthed())) return NextResponse.redirect(new URL("/", env("APP_URL")));
  const state = randomBytes(16).toString("hex");
  (await cookies()).set("ebay_state", state, { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 600 });
  return NextResponse.redirect(authUrl(state));
}
