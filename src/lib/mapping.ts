import type { Product } from "./types";

export { buildEbayTitle } from "./title";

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
