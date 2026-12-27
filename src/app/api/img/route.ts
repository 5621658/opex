import { requireAuth } from "@/lib/session";

const HOSTS = new Set(["m.media-amazon.com", "images-na.ssl-images-amazon.com", "i.ebayimg.com"]);

/** Hands a product photo to the browser from our own address, so two photos can be compared. Only Amazon, AliExpress and eBay image servers. */
export async function GET(req: Request) {
  const denied = await requireAuth(); if (denied) return denied;
  let u: URL;
  try { u = new URL(new URL(req.url).searchParams.get("u") ?? ""); } catch { return new Response("Bad address", { status: 400 }); }
  if (u.protocol !== "https:" || !(HOSTS.has(u.hostname) || /\.(alicdn\.com|aliexpress-media\.com)$/.test(u.hostname))) return new Response("Not allowed", { status: 400 });
  try {
    const r = await fetch(u, { redirect: "error", signal: AbortSignal.timeout(8000) });
    const type = r.headers.get("content-type") ?? "";
    if (!r.ok || !/^image\/(jpeg|png|webp|gif)/.test(type)) return new Response("No image", { status: 502 });
    const body = await r.arrayBuffer();
    if (body.byteLength > 3_000_000) return new Response("Too large", { status: 502 });
    return new Response(body, { headers: { "Content-Type": type, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" } });
  } catch { return new Response("No image", { status: 502 }); }
}
