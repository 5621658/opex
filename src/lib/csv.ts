import type { Product } from "./types";
import { buildDescriptionHtml } from "./mapping";

// Seller Hub "Create new drafts" template (Version 0.0.2, US). Header copied from eBay's own download.
const ACTION = "Action(SiteID=US|Country=US|Currency=USD|Version=1193|CC=UTF-8)";
const BASE = ["Custom label (SKU)", "Category ID", "Title", "UPC", "Price", "Quantity", "Item photo URL", "Condition ID", "Description", "Format"];

const cell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const clean = (v: string) => v.replace(/[=;|]/g, " ").replace(/\s+/g, " ").trim(); // reserved in RelationshipDetails
const sku = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 50);

export function buildDraftCsv(p: Product, axisNames: Record<string, string> = {}): string {
  const hasVars = p.variations.length > 1 && p.variationAxes.length > 0 &&
    p.variations.every((v) => p.variationAxes.every((a) => v.attributes[a]));
  const axis = (a: string) => axisNames[a] ?? a;
  const axisSet = new Set(p.variationAxes.flatMap((a) => [a.toLowerCase(), axis(a).toLowerCase()]));

  const specifics: Record<string, string> = {};
  for (const [k, v] of Object.entries(p.specifics)) {
    if (!v || (hasVars && axisSet.has(k.toLowerCase()))) continue;
    specifics[k] = v;
  }
  if (p.brand && !specifics.Brand) specifics.Brand = p.brand;
  if (p.mpn && !specifics.MPN) specifics.MPN = p.mpn;
  const specCols = Object.keys(specifics);

  const header = [ACTION, ...BASE, ...specCols.map((k) => `C:${k}`), "Relationship", "RelationshipDetails"];
  const gtin = p.gtin.match(/\b\d{12}\b/)?.[0] ?? "";
  const baseSku = sku(p.asin);

  const row = (o: { action?: string; sku: string; upc?: string; photos?: string; common: boolean; rel?: string; relDetails?: string }) => {
    const m: Record<string, string> = {
      [ACTION]: o.action ?? "",
      "Custom label (SKU)": o.sku,
      "Category ID": o.common ? p.ebayCategoryId : "",
      Title: o.common ? p.ebayTitle : "",
      UPC: o.upc ?? "",
      Price: "", // left blank on purpose: you set price in Seller Hub
      Quantity: o.common ? "" : "1",
      "Item photo URL": o.photos ?? "",
      "Condition ID": o.common ? "NEW" : "",
      Description: o.common ? buildDescriptionHtml(p).replace(/\s*\r?\n\s*/g, " ") : "",
      Format: o.common ? "FixedPrice" : "",
      Relationship: o.rel ?? "",
      RelationshipDetails: o.relDetails ?? "",
    };
    if (o.common) for (const k of specCols) m[`C:${k}`] = specifics[k];
    return header.map((h) => cell(m[h] ?? "")).join(",");
  };

  const info = [
    "#INFO,Version=0.0.2,Template= eBay-draft-listings-template_US",
    "#INFO Action and Category ID are required fields. 1) Set Action to Draft 2) Please find the category ID for your listings here: https://pages.ebay.com/sellerinformation/news/categorychanges.html",
    "#INFO",
  ];
  const lines = [...info, header.map(cell).join(",")];
  const mainPhotos = p.images.slice(0, 24).join("|");

  if (hasVars) {
    const details = p.variationAxes
      .map((a) => `${clean(axis(a))}=${[...new Set(p.variations.map((v) => clean(v.attributes[a])))].join(";")}`).join("|");
    lines.push(row({ action: "Draft", sku: baseSku, photos: mainPhotos, common: true, relDetails: details }));
    const used = new Set<string>();
    for (const v of p.variations) {
      let s = sku(`${baseSku}-${v.asin || Object.values(v.attributes).join("-")}`);
      while (used.has(s)) s = sku(s + "x");
      used.add(s);
      const rd = p.variationAxes.map((a) => `${clean(axis(a))}=${clean(v.attributes[a])}`).join("|");
      const vg = v.upc?.match(/\b\d{12}\b/)?.[0];
      lines.push(row({ sku: s, upc: vg, photos: v.images[0] ?? "", common: false, rel: "Variation", relDetails: rd }));
    }
  } else {
    lines.push(row({ action: "Draft", sku: baseSku, upc: gtin, photos: mainPhotos, common: true }));
  }
  return lines.join("\r\n") + "\r\n";
}
