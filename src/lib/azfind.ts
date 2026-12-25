import { env } from "./env";
import { reduceRecords, type AzRow } from "./azparse";

/**
 * Buys small, tightly filtered slices of Bright Data's Amazon products dataset through its Filter API (no $250 marketplace minimum).
 * The 5,000 free monthly credits cover it at 5 credits per 3 records. Bright Data does NOT stop by itself when the credits run out, so the caller keeps a cap.
 */
const API = "https://api.brightdata.com/datasets";
export type Hunt = "sale" | "hot" | "steady";
export type FindInput = { limit: number; minCost: number; maxCost: number; hunt: Hunt; skipAsins: string[]; skipDepts: string[] };
export type FindCode = "funds" | "denied" | "rate" | "none" | "filter" | "provider";
export class FindError extends Error { constructor(message: string, public code: FindCode) { super(message); } }

const dataset = () => env("BRIGHTDATA_AMAZON_DATASET_ID", false) || "gd_l7q7dkf244hwjntr0";
const call = (path: string, init?: RequestInit) => fetch(`${API}${path}`, { ...init, headers: { Authorization: `Bearer ${env("BRIGHTDATA_API_KEY")}`, "Content-Type": "application/json" } });

// sizes, expiry dates, media and made-to-order goods: poor resale leads whatever the price says
export const SKIP_DEPTS = ["Books", "Kindle Store", "Audible Books & Originals", "Clothing, Shoes & Jewelry", "CDs & Vinyl", "Movies & TV", "Digital Music", "Grocery & Gourmet Food", "Magazine Subscriptions", "Gift Cards", "Apps & Games", "Handmade Products", "Appliances", "Collectibles & Fine Art", "Software", "Prime Video"];

type Leaf = { name: string; operator: string; value?: unknown };
export function buildFilter(o: FindInput, now = Date.now()): Leaf[] {
  const since = new Date(now - 14 * 86400_000).toISOString().slice(0, 10);
  const f: Leaf[] = [
    { name: "upc", operator: "is_not_null" },
    { name: "final_price", operator: ">=", value: o.minCost },
    { name: "final_price", operator: "<=", value: o.maxCost },
    { name: "is_available", operator: "=", value: true },
    { name: "timestamp", operator: ">=", value: since },          // only prices read in the last two weeks
    { name: "department", operator: "not_in", value: [...new Set([...SKIP_DEPTS, ...o.skipDepts])] },
  ];
  if (o.hunt === "sale") f.push({ name: "discount", operator: "is_not_null" }, { name: "bought_past_month", operator: ">=", value: 50 });
  if (o.hunt === "hot") f.push({ name: "bought_past_month", operator: ">=", value: 300 });
  if (o.hunt === "steady") f.push({ name: "reviews_count", operator: ">=", value: 100 });
  if (o.skipAsins.length) f.push({ name: "asin", operator: "not_in", value: o.skipAsins });   // never pay twice for the same product
  return f;
}
const REQUIRED = new Set(["upc", "final_price"]);

type Node = Leaf | { operator: "and"; filters: Node[] };
/** Bright Data takes at most 4 rules in any one group (and 3 levels of groups), so the rules are bundled in fours. */
export function groupFilter(rules: Node[]): Node {
  if (rules.length <= 4) return { operator: "and", filters: rules };
  const groups: Node[] = [];
  for (let i = 0; i < rules.length; i += 4) { const part = rules.slice(i, i + 4); groups.push(part.length === 1 ? part[0] : { operator: "and", filters: part }); }
  return groupFilter(groups);
}

/** Starts the job. If the provider rejects one of the optional filters, that filter is dropped and the request is sent again (a rejected request costs nothing). */
export async function startFind(o: FindInput): Promise<{ id: string; left: string[] }> {
  // The filtered search is billed in real money even with free credits unused (seen on the live account: $0.75, 4,391 free credits untouched). Keep it off.
  throw new FindError("The filtered search costs real money, so it is switched off.", "funds");
  let filters = buildFilter(o); const left: string[] = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await call("/filter", { method: "POST", body: JSON.stringify({ dataset_id: dataset(), records_limit: o.limit, filter: groupFilter(filters) }) });
    const text = await res.text();
    if (res.ok) {
      let id = ""; try { id = String(JSON.parse(text).snapshot_id ?? ""); } catch { /* handled below */ }
      if (!id) throw new FindError("Bright Data accepted the search but gave no job number.", "provider");
      return { id, left };
    }
    if (res.status === 402) throw new FindError("Bright Data says the account has no funds for a filtered dataset search.", "funds");
    if (res.status === 401 || res.status === 403 || res.status === 404) throw new FindError(`Bright Data won't let this API key search the dataset (${res.status}).`, "denied");
    if (res.status === 429) throw new FindError("Bright Data allows 5 searches a minute. Wait a minute and press the button again.", "rate");
    if (res.status === 422) throw new FindError("No Amazon products matched this search.", "none");
    if (res.status !== 400) throw new FindError(`Bright Data error (${res.status}): ${text.slice(0, 160)}`, "provider");
    const bad = [...new Set(filters.map((f) => f.name))].filter((n) => !REQUIRED.has(n) && new RegExp(`\\b${n}\\b`).test(text));
    if (!bad.length) throw new FindError(`Bright Data rejected the search: ${text.slice(0, 200)}`, "filter");
    left.push(...bad); filters = filters.filter((f) => !bad.includes(f.name));
  }
  throw new FindError(`Bright Data rejected the search filters (${left.join(", ")}).`, "filter");
}

/** Is the job done? When it is, download it and keep only what Opex needs. */
export async function readFind(id: string): Promise<{ status: "working" } | { status: "ready"; rows: AzRow[]; records: number; skipped: Record<string, number> }> {
  const m = await call(`/snapshots/${encodeURIComponent(id)}`);
  if (m.status === 404) throw new FindError("That search has expired at Bright Data.", "none");
  if (!m.ok) throw new FindError(`Bright Data error (${m.status}) while waiting for the search.`, m.status === 429 ? "rate" : "provider");
  const meta = await m.json();
  if (meta.status === "failed") {
    const why = String(meta.error ?? meta.error_code ?? "no reason given").slice(0, 160);
    throw new FindError(`The search failed at Bright Data: ${why}`, /fund|balance|credit|payment/i.test(why) ? "funds" : /no records|0 records|empty|not match/i.test(why) ? "none" : "provider");
  }
  if (meta.status !== "ready") return { status: "working" };
  if (meta.dataset_size === 0) throw new FindError("No Amazon products matched this search.", "none");
  const d = await call(`/snapshots/${encodeURIComponent(id)}/download?format=json`);
  if (d.status === 202) return { status: "working" };
  const text = await d.text();
  if (!d.ok) { if (/not ready/i.test(text)) return { status: "working" }; throw new FindError(`Couldn't download the search result (${d.status}).`, "provider"); }
  const r = reduceRecords(text);
  return { status: "ready", rows: r.rows, records: r.total, skipped: r.skipped };
}
