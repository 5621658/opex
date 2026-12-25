import type { Product, Variation } from "./types";
import { buildDescriptionHtml } from "./mapping";
import { groupListings, SIZE_LIKE } from "./groups";
import { SELLER } from "./sellerDefaults";
import { ACTION, cell, sku, variantTitle } from "./csv";
import { splitWidths, expandSizeRanges } from "./shoeSize";
import { snapToAllowed } from "./specifics";

export type AspectInfo = { name: string; required: boolean; values?: string[]; freeText?: boolean; selectionOnly?: boolean };

/** eBay allows scheduling up to 3 weeks ahead; we use the far end so nothing goes live before you've reviewed it. */
export function scheduleTime(now = new Date()): string {
  const d = new Date(now.getTime() + SELLER.scheduleDaysAhead * 86_400_000);
  return `${d.toISOString().slice(0, 10)} 12:00:00`;
}

const COLS = ["Custom label (SKU)", "Category ID", "Title", "Relationship", "Relationship details", "Schedule Time", "P:UPC", "Start price", "Quantity",
  "Item photo URL", "Condition ID", "Description", "Format", "Duration", "Location", "Shipping profile name", "Return profile name", "Payment profile name"];
const trait = (v: string) => v.replace(/[=;|]/g, " ").replace(/\s+/g, " ").trim();
// Amazon colors often carry a style code ("Purple-0199"); buyers should see "Purple".
const niceColor = (v: string) => v.replace(/[\s-]*\d{3,}$/, "").trim() || v;
const num = (v: string) => parseFloat(v.replace(/[^0-9.]/g, ""));
const bySize = (a: string, b: string) => (num(a) - num(b)) || a.localeCompare(b);
const NA_OK = /^(upc|ean|isbn|mpn|gtin)$/i;

/**
 * Seller Hub "Create or Schedule new listings" file. One listing per color; sizes are the variations inside it.
 * Rows are Scheduled (not live) until their start date, so they show up under Listings > Scheduled for review.
 */
export function buildScheduleCsv(p0: Product, axisNames0: Record<string, string> = {}, aspects?: AspectInfo[]) {
  const { p, axisNames } = splitWidths(expandSizeRanges(p0, aspects), axisNames0, aspects);
  const axis = (a: string) => axisNames[a] ?? a;
  const canon = aspects ? new Map(aspects.map((a) => [a.name.toLowerCase(), a.name])) : null;
  const aspByName = new Map((aspects ?? []).map((a) => [a.name, a]));
  const warnings: string[] = [];
  const problems: string[] = [];
  const when = scheduleTime();
  const listings = groupListings(p);
  const priceOf = (v?: Variation) => { const x = v?.listPrice || p.price; return x && Number(x) > 0 ? Number(x).toFixed(2) : ""; };
  const axisKeys = new Set(p.variationAxes.flatMap((a) => [a.toLowerCase(), axis(a).toLowerCase()]));
  const hasVars = listings.some((l) => l.variations.length > 0);

  type Row = Record<string, string>;
  const rows: Row[] = []; const specCols: string[] = [];
  const usedSku = new Set<string>(); const missingReq = new Set<string>();
  const uniqSku = (s: string) => { let k = sku(s); while (usedSku.has(k)) k = sku(k + "x"); usedSku.add(k); return k; };
  let noPrice = 0;

  for (const l of listings) {
    const children = l.variations.length > 1 ? l.variations : [];
    const single = l.variations.length === 1 ? l.variations[0] : undefined;

    // item specifics shared by the whole listing
    const raw: Record<string, string> = {};
    for (const [k, v] of Object.entries(p.specifics)) { if (v && !(hasVars && axisKeys.has(k.toLowerCase()))) raw[k] = v; }
    if (p.brand && !raw.Brand) raw.Brand = p.brand;
    if (p.mpn && !raw.MPN) raw.MPN = p.mpn;
    for (const [a, v] of Object.entries(l.look)) raw[axis(a)] = niceColor(v);
    if (single) for (const a of p.variationAxes) raw[axis(a)] = single.attributes[a];
    const specifics: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) {
      const name = canon ? canon.get(k.toLowerCase()) : k;
      if (!name || !v) continue;
      // pick-from-the-list fields must use eBay's exact wording; a value that doesn't fit is left out (and reported) instead of failing the listing
      const asp = aspByName.get(name);
      if (asp?.selectionOnly && !asp.freeText && asp.values?.length && asp.values.length < 400) {
        const snapped = snapToAllowed(asp.values, v);
        if (!snapped) { if (!warnings.includes(`${name}: ${v}`)) warnings.push(`${name}: ${v}`); continue; }
        specifics[name] = snapped.slice(0, 65);
      } else specifics[name] = v.slice(0, 65);
    }
    const traitNames = new Set(children.length ? l.sizeAxes.map((a) => axis(a).toLowerCase()) : []);
    for (const a of aspects ?? []) {
      if (!a.required || specifics[a.name] || traitNames.has(a.name.toLowerCase())) continue;
      if (NA_OK.test(a.name)) specifics[a.name] = "Does not apply"; else missingReq.add(a.name);
    }
    for (const k of Object.keys(specifics)) if (!specCols.includes(k)) specCols.push(k);

    const title = variantTitle(p.ebayTitle, Object.values(l.look).map(niceColor));
    const parentSku = uniqSku(p.asin + (Object.values(l.look).length ? "-" + Object.values(l.look).join("-") : "") + (single ? "-" + (single.asin || "") : ""));
    const gallery = l.variations.find((v) => v.images.length > 1)?.images;
    const photos = [...new Set(gallery ?? [...l.variations.flatMap((v) => v.images), ...p.images])].slice(0, 24).join("|");
    const upcOf = (v?: Variation) => v?.upc?.match(/\b\d{12}\b/)?.[0] ?? p.gtin.match(/\b\d{12}\b/)?.[0] ?? "Does not apply";

    const base: Row = {
      [ACTION]: "Add", "Custom label (SKU)": parentSku, "Category ID": p.ebayCategoryId, Title: title, "Schedule Time": when,
      "Item photo URL": photos, "Condition ID": SELLER.conditionId,
      Description: buildDescriptionHtml({ ...p, ebayTitle: title, specifics }).replace(/\s*\r?\n\s*/g, " "),
      Format: "FixedPrice", Duration: "GTC", Location: SELLER.location,
      "Shipping profile name": SELLER.shippingProfile, "Return profile name": SELLER.returnProfile, "Payment profile name": SELLER.paymentProfile,
    };
    for (const [k, v] of Object.entries(specifics)) base[`C:${k}`] = v;

    if (children.length) {
      const seen = new Set<string>(); const kids: { v: Variation; d: string }[] = [];
      for (const v of children) {
        const d = l.sizeAxes.map((a) => `${axis(a)}=${trait(v.attributes[a])}`).join("|");
        if (!seen.has(d)) { seen.add(d); kids.push({ v, d }); }
      }
      if (kids.every((k) => l.sizeAxes.every((a) => Number.isFinite(num(k.v.attributes[a]))))) kids.sort((x, y) => bySize(x.v.attributes[l.sizeAxes[0]], y.v.attributes[l.sizeAxes[0]]));
      const parentDetails = l.sizeAxes.map((a) => `${axis(a)}=${[...new Set(kids.map((k) => trait(k.v.attributes[a])))].join(";")}`).join("|");
      rows.push({ ...base, "Relationship details": parentDetails });
      for (const { v, d } of kids) {
        const price = priceOf(v); if (!price) noPrice++;
        rows.push({ "Custom label (SKU)": uniqSku(`${p.asin}-${v.asin || d}`), Relationship: "Variation", "Relationship details": d,
          "P:UPC": upcOf(v), "Start price": price, Quantity: String(SELLER.quantity) });
      }
    } else {
      const price = priceOf(single); if (!price) noPrice++;
      rows.push({ ...base, "P:UPC": upcOf(single), "Start price": price, Quantity: String(SELLER.quantity) });
    }
  }

  // eBay rejects a variation value that isn't on its list for that field (e.g. "7 Wide" for US Shoe Size): say so before upload
  for (const a of p.variationAxes.filter((x) => SIZE_LIKE.test(x))) {
    const asp = aspects?.find((x) => x.name === axis(a));
    if (!asp?.values?.length || asp.freeText || asp.values.length >= 400) continue;
    const ok = new Set(asp.values.map((v) => v.toLowerCase()));
    const bad = [...new Set(p.variations.map((v) => v.attributes[a]).filter((v) => v && !ok.has(trait(v).toLowerCase())))];
    if (bad.length) problems.push(`eBay doesn't accept these ${axis(a)} values: ${bad.slice(0, 6).join(", ")}${bad.length > 6 ? "…" : ""}. Fix them in Variations.`);
  }
  if (!p.ebayCategoryId) problems.push("Pick an eBay category first.");
  if (noPrice) problems.push(`Set a list price for ${noPrice} item${noPrice === 1 ? "" : "s"} (use the calculator, then Apply to all).`);
  if (missingReq.size) problems.push(`eBay requires these item specifics: ${[...missingReq].join(", ")}.`);

  const header = [ACTION, ...COLS, ...specCols.map((k) => `C:${k}`)];
  const csv = [header.map(cell).join(","), ...rows.map((r) => header.map((h) => cell(r[h] ?? "")).join(","))].join("\r\n") + "\r\n";
  return { csv, warnings, problems, listings: listings.length, scheduledFor: when };
}
