import { normUpc } from "./discover";

/** One Amazon product from a Bright Data "Amazon products" dataset export (CSV, JSON or JSON lines), reduced to what Opex needs. */
export type AzRow = { asin: string; upc: string; title: string; brand: string; price: number; image: string; url: string; bought: number; at: number; cat: string; dept?: string };

/** A small CSV reader that copes with quoted fields, doubled quotes and line breaks inside quotes (product descriptions have all three). */
export function parseCsv(text: string): string[][] {
  const out: string[][] = []; let row: string[] = []; let cur = ""; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cur); cur = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cur); cur = ""; if (row.length > 1 || row[0] !== "") out.push(row); row = []; }
    else cur += ch;
  }
  if (cur !== "" || row.length) { row.push(cur); out.push(row); }
  return out;
}

const first = (o: Record<string, unknown>, keys: string[]) => { for (const k of keys) { const v = typeof o[k] === "string" ? (o[k] as string).trim() : o[k]; if (v !== undefined && v !== null && v !== "" && v !== "null") return v; } return undefined; };
const money = (v: unknown): number => { if (typeof v === "number") return v; const m = String(v ?? "").replace(/,/g, "").match(/\d+(\.\d+)?/); return m ? parseFloat(m[0]) : NaN; };

/** "5K+ bought in past month" -> 5000; a plain number stays as it is. */
export function boughtCount(v: unknown): number {
  if (typeof v === "number") return v;
  const m = String(v ?? "").replace(/,/g, "").match(/(\d+(?:\.\d+)?)\s*([kK])?/);
  if (!m) return 0;
  return Math.round(parseFloat(m[1]) * (m[2] ? 1000 : 1));
}

function catText(v: unknown): string {
  if (Array.isArray(v)) return v.join(" ");
  const s = String(v ?? ""); if (!s.startsWith("[")) return s;
  try { const a = JSON.parse(s); return Array.isArray(a) ? a.join(" ") : s; } catch { return s; }
}

function toRow(o: Record<string, unknown>): { row?: AzRow; why?: string } {
  const asin = String(first(o, ["asin", "input_asin", "parent_asin"]) ?? "").trim();
  const title = String(first(o, ["title", "title_clean", "name"]) ?? "").trim();
  if (!asin || !title) return { why: "no ASIN or title" };
  const upcs = String(first(o, ["upc", "gtin", "ean"]) ?? "").split(/[\s,;|]+/).map(normUpc).filter(Boolean);
  if (!upcs.length) return { why: "no UPC" };
  const price = money(first(o, ["final_price", "price", "initial_price"]));
  if (!Number.isFinite(price) || price <= 0) return { why: "no price" };
  const avail = String(first(o, ["is_available"]) ?? "true").toLowerCase() !== "false" && !/out of stock|unavailable|not available/i.test(String(first(o, ["availability"]) ?? ""));
  if (!avail) return { why: "not in stock" };
  const at = Date.parse(String(first(o, ["timestamp"]) ?? ""));
  // text is cut to the lengths the server accepts, so one very long title can't get a whole batch refused
  return { row: {
    asin, upc: upcs[0], title: title.slice(0, 300), brand: String(first(o, ["brand", "manufacturer"]) ?? "").slice(0, 100), price,
    image: String(first(o, ["image_url", "image"]) ?? "").slice(0, 500), url: `https://www.amazon.com/dp/${asin}`,
    bought: boughtCount(first(o, ["bought_past_month", "bought_past_month_text"])), at: Number.isFinite(at) ? at : 0, cat: catText(first(o, ["categories", "root_bs_category"])).slice(0, 300), dept: String(first(o, ["department", "root_bs_category"]) ?? "").slice(0, 60),
  } };
}

/** Read a downloaded dataset file. Returns the usable products (best-selling first, one per UPC) and how many records were left out and why. */
export const readAmazonFile = (text: string) => reduceRecords(text);
export function reduceRecords(text: string): { rows: AzRow[]; total: number; skipped: Record<string, number> } {
  const t = text.replace(/^\uFEFF/, "").trim();
  let recs: Record<string, unknown>[] = [];
  if (t.startsWith("[")) recs = JSON.parse(t);
  else if (t.startsWith("{")) recs = t.split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  else {
    const grid = parseCsv(t); const head = (grid[0] ?? []).map((h) => h.trim().toLowerCase());
    recs = grid.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
  }
  const skipped: Record<string, number> = {}; const seen = new Set<string>(); const rows: AzRow[] = [];
  for (const raw of recs) {
    const o = Object.fromEntries(Object.entries(raw ?? {}).map(([k, v]) => [k.trim().toLowerCase(), v]));
    const { row, why } = toRow(o);
    if (!row) { skipped[why!] = (skipped[why!] ?? 0) + 1; continue; }
    if (seen.has(row.upc)) { skipped["same UPC listed twice"] = (skipped["same UPC listed twice"] ?? 0) + 1; continue; }
    seen.add(row.upc); rows.push(row);
  }
  rows.sort((a, b) => b.bought - a.bought || a.price - b.price);
  return { rows, total: recs.length, skipped };
}
