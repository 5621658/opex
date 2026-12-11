import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { env } from "./env";

const COOKIE = "a2e_session";
const key = () => new TextEncoder().encode(env("SESSION_SECRET"));

export async function createSession() {
  const token = await new SignJWT({ ok: true }).setProtectedHeader({ alg: "HS256" })
    .setExpirationTime("30d").sign(key());
  (await cookies()).set(COOKIE, token, { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 30 });
}
export async function destroySession() { (await cookies()).delete(COOKIE); }
export async function isAuthed(): Promise<boolean> {
  const t = (await cookies()).get(COOKIE)?.value;
  if (!t) return false;
  try { await jwtVerify(t, key()); return true; } catch { return false; }
}
export async function requireAuth(): Promise<Response | null> {
  return (await isAuthed()) ? null : Response.json({ error: "Not signed in" }, { status: 401 });
}
