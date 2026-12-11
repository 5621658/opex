import { timingSafeEqual } from "node:crypto";
import { createSession, destroySession } from "@/lib/session";
import { env } from "@/lib/env";

export async function POST(req: Request) {
  const { password } = (await req.json().catch(() => ({}))) as { password?: string };
  const a = Buffer.from(String(password ?? "")), b = Buffer.from(env("APP_PASSWORD"));
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    await new Promise((r) => setTimeout(r, 800));
    return Response.json({ error: "Wrong password" }, { status: 401 });
  }
  await createSession();
  return Response.json({ ok: true });
}
export async function DELETE() { await destroySession(); return Response.json({ ok: true }); }
