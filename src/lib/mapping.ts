import type { Product } from "./types";

const FLUFF = /\b(amazon'?s? choice|best seller|#1|new arrival|limited time|free shipping|hot sale)\b/gi;

/** Deterministic eBay title (<= 80 chars): brand first, trimmed at a word boundary. No invented words. */
export function buildEbayTitle(p: Pick<Product, "title" | "brand">): string {
  let t = p.title.replace(FLUFF, "").replace(/\s+/g, " ").replace(/[()\[\]{}]/g, "").trim();
  if (p.brand && !t.toLowerCase().startsWith(p.brand.toLowerCase())) t = `${p.brand} ${t}`;
  if (t.length <= 80) return t;
  const cut = t.slice(0, 80);
  const i = cut.lastIndexOf(" ");
  return (i > 40 ? cut.slice(0, i) : cut).replace(/[,\-–|:;/]+$/, "").trim();
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Clean, Amazon-free HTML description for eBay. */
export function buildDescriptionHtml(p: Product): string {
  const parts: string[] = [`<h2>${esc(p.ebayTitle || p.title)}</h2>`];
  if (p.features.length) parts.push("<ul>" + p.features.map((f) => `<li>${esc(f)}</li>`).join("") + "</ul>");
  if (p.description) parts.push(p.description.split(/\n{2,}/).map((x) => `<p>${esc(x)}</p>`).join(""));
  const specs = Object.entries(p.specifics).filter(([, v]) => v);
  if (specs.length) parts.push("<h3>Specifications</h3><ul>" + specs.map(([k, v]) => `<li><b>${esc(k)}:</b> ${esc(v)}</li>`).join("") + "</ul>");
  return parts.join("\n");
}
