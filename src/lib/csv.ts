import type { Product } from "./types";
import { buildDescriptionHtml } from "./mapping";
import { SELLER } from "./sellerDefaults";

// Seller Hub "Create new drafts" template (Version 0.0.2, US). Header copied from eBay's own download.
export const ACTION = "Action(SiteID=US|Country=US|Currency=USD|Version=1193|CC=UTF-8)";
const BASE = ["Custom label (SKU)", "Category ID", "Title", "UPC", "Price", "Quantity", "Item photo URL", "Condition ID", "Description", "Format"];

export const cell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
export const sku = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 50);

/** Add the variation's own values (e.g. "Black 7") to the title when they fit in 80 chars and aren't already there. */
export function variantTitle(base: string, values: string[]): string {
  const extra = values.filter((v) => v && !base.toLowerCase().includes(v.toLowerCase())).join(" ");
  if (!extra || extra.length > 40) return base;
  const room = 80 - extra.length - 1;
  let b = base;
  if (b.length > room) { const cut = b.slice(0, room); const i = cut.lastIndexOf(" "); b = (i > 20 ? cut.slice(0, i) : cut).replace(/[,\-–|:;/]+$/, "").trim(); }
  return `${b} ${extra}`;
}

/**
 * Seller Hub "Create new drafts" has no variation support: every row becomes its own draft.
 * So each variation is written as a complete, standalone draft row (title, category, specifics,
 * photos, description, price), with its own Color/Size etc. filled in.
 */
export function buildDraftCsv(p: Product, axisNames: Record<string, string> = {}): string {
  const hasVars = p.variations.length > 1 && p.variationAxes.length > 0 &&
    p.variations.every((v) => p.variationAxes.every((a) => v.attributes[a]));
  const axis = (a: string) => axisNames[a] ?? a;
  const axisKeys = new Set(p.variationAxes.flatMap((a) => [a.toLowerCase(), axis(a).toLowerCase()]));

  const baseSpecifics: Record<string, string> = {};
  for (const [k, v] of Object.entries(p.specifics)) {
    if (!v || (hasVars && axisKeys.has(k.toLowerCase()))) continue;
    baseSpecifics[k] = v;
  }
  if (p.brand && !baseSpecifics.Brand) baseSpecifics.Brand = p.brand;
  if (p.mpn && !baseSpecifics.MPN) baseSpecifics.MPN = p.mpn;

  type Item = { sku: string; title: string; upc: string; photos: string[]; specifics: Record<string, string>; price?: string };
  const items: Item[] = [];
  const baseSku = sku(p.asin);
  if (hasVars) {
    const used = new Set<string>();
    for (const v of p.variations) {
      let k = sku(`${baseSku}-${v.asin || Object.values(v.attributes).join("-")}`);
      while (used.has(k)) k = sku(k + "x");
      used.add(k);
      const specifics = { ...baseSpecifics };
      for (const a of p.variationAxes) specifics[axis(a)] = v.attributes[a];
      // a full variation gallery is used alone; a lone thumbnail gets the main photos behind it
      const photos = [...new Set(v.images.length > 1 ? v.images : [...v.images, ...p.images])].slice(0, 24);
      items.push({ sku: k, title: variantTitle(p.ebayTitle, p.variationAxes.map((a) => v.attributes[a])), upc: v.upc?.match(/\b\d{12}\b/)?.[0] ?? "", photos, specifics, price: v.listPrice });
    }
  } else {
    items.push({ sku: baseSku, title: p.ebayTitle, upc: p.gtin.match(/\b\d{12}\b/)?.[0] ?? "", photos: p.images.slice(0, 24), specifics: baseSpecifics });
  }

  const specCols = [...new Set(items.flatMap((i) => Object.keys(i.specifics)))];
  const header = [ACTION, ...BASE, ...specCols.map((k) => `C:${k}`)];
  const price = p.price && Number(p.price) > 0 ? Number(p.price).toFixed(2) : "";

  const lines = [
    "#INFO,Version=0.0.2,Template= eBay-draft-listings-template_US",
    "#INFO Action and Category ID are required fields. 1) Set Action to Draft 2) Please find the category ID for your listings here: https://pages.ebay.com/sellerinformation/news/categorychanges.html",
    "#INFO",
    header.map(cell).join(","),
  ];
  for (const it of items) {
    const m: Record<string, string> = {
      [ACTION]: "Draft", "Custom label (SKU)": it.sku, "Category ID": p.ebayCategoryId, Title: it.title, UPC: it.upc, Price: it.price && Number(it.price) > 0 ? Number(it.price).toFixed(2) : price,
      Quantity: String(SELLER.quantity), "Item photo URL": it.photos.join("|"), "Condition ID": "NEW",
      Description: buildDescriptionHtml({ ...p, ebayTitle: it.title, specifics: it.specifics }).replace(/\s*\r?\n\s*/g, " "),
      Format: "FixedPrice",
    };
    for (const k of specCols) m[`C:${k}`] = it.specifics[k] ?? "";
    lines.push(header.map((h) => cell(m[h] ?? "")).join(","));
  }
  return lines.join("\r\n") + "\r\n";
}

/** File name = the listing title (letters, digits, spaces, . _ - only), so the right CSV is easy to find. */
export function csvFileName(p: Pick<Product, "ebayTitle" | "title" | "asin">): string {
  const base = (p.ebayTitle || p.title || p.asin).normalize("NFKD").replace(/[^\p{L}\p{N} ._-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 80).trim();
  return `${base || p.asin}.csv`;
}
