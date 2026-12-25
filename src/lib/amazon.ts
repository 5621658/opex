import { env } from "./env";
import type { Product, Variation } from "./types";

const BD = "https://api.brightdata.com/datasets/v3";

export class ImportError extends Error {
  constructor(message: string, public code: "bad_url" | "unsupported" | "provider" | "rate_limit" | "not_found" | "timeout") { super(message); }
}

const DOMAINS = ["amazon.com"]; // v1: US marketplace only (matches EBAY_US); extend deliberately.

/** Accepts any Amazon product URL (incl. a.co short links are NOT resolved) and returns the canonical /dp/ASIN URL. */
export function parseAmazonUrl(input: string): { asin: string; url: string } {
  let raw = input.trim();
  if (/^[A-Za-z0-9]{10}$/.test(raw) && /^B0/i.test(raw)) raw = `https://www.amazon.com/dp/${raw.toUpperCase()}`;
  else if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
  let u: URL;
  try { u = new URL(raw); } catch { throw new ImportError("That doesn't look like a URL.", "bad_url"); }
  const host = u.hostname.replace(/^www\./, "").replace(/^smile\./, "");
  if (host === "a.co" || host === "amzn.to" || host === "amzn.com") {
    throw new ImportError("Short links aren't supported. Open the link in your browser and paste the full amazon.com address.", "unsupported");
  }
  if (!DOMAINS.includes(host)) throw new ImportError(`Only amazon.com product links are supported right now (got ${host}).`, "unsupported");
  const m = u.pathname.match(/\/(?:dp|gp\/product|gp\/aw\/d|product)\/([A-Z0-9]{10})(?:[/?]|$)/i);
  const asin = m?.[1]?.toUpperCase() ?? u.searchParams.get("asin")?.toUpperCase();
  if (!asin || !/^[A-Z0-9]{10}$/.test(asin)) throw new ImportError("Couldn't find a product ASIN in that link. Use a product page URL (…/dp/XXXXXXXXXX).", "bad_url");
  return { asin, url: `https://www.amazon.com/dp/${asin}` };
}

type Raw = Record<string, any>;

async function bd(path: string, init?: RequestInit, attempt = 0): Promise<Response> {
  const res = await fetch(`${BD}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${env("BRIGHTDATA_API_KEY")}`, "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  if ((res.status === 429 || res.status >= 500) && attempt < 2) {
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    return bd(path, init, attempt + 1);
  }
  return res;
}

function providerError(res: Response, body: string): ImportError {
  if (res.status === 401 || res.status === 403) return new ImportError("The Amazon data provider rejected the API key. Check BRIGHTDATA_API_KEY.", "provider");
  if (res.status === 402) return new ImportError("The Amazon data provider has no credits left this month (free tier resets on the 1st).", "rate_limit");
  if (res.status === 429) return new ImportError("The Amazon data provider is rate-limiting requests. Try again in a minute.", "rate_limit");
  return new ImportError(`Amazon data provider error (${res.status}): ${body.slice(0, 200)}`, "provider");
}

async function pollSnapshot(id: string, deadlineMs: number): Promise<Raw[]> {
  const start = Date.now();
  while (Date.now() - start < deadlineMs) {
    await new Promise((r) => setTimeout(r, 2500));
    const p = await bd(`/progress/${id}`);
    if (!p.ok) throw providerError(p, await p.text());
    const j = await p.json();
    if (j.status === "ready") {
      const s = await bd(`/snapshot/${id}?format=json`);
      if (!s.ok) throw providerError(s, await s.text());
      return (await s.json()) as Raw[];
    }
    if (j.status === "failed") throw new ImportError("The data provider failed to collect this product.", "provider");
  }
  throw new ImportError("The data provider took too long. Your import can be retried; no credits are charged for undelivered records.", "timeout");
}

/** Fetch one or more Amazon product pages. Single URL uses the sync endpoint; several use async trigger+poll. */
export async function fetchAmazon(urls: string[], deadlineMs = 90_000): Promise<Raw[]> {
  const dataset = env("BRIGHTDATA_AMAZON_DATASET_ID", false) || "gd_l7q7dkf244hwjntr0";
  const body = JSON.stringify(urls.map((url) => ({ url })));
  if (urls.length === 1) {
    const res = await bd(`/scrape?dataset_id=${dataset}&format=json&include_errors=true`, { method: "POST", body });
    if (res.status === 202) {
      const j = await res.json();
      return pollSnapshot(j.snapshot_id, deadlineMs);
    }
    if (!res.ok) throw providerError(res, await res.text());
    const j = await res.json();
    return Array.isArray(j) ? j : [j];
  }
  const res = await bd(`/trigger?dataset_id=${dataset}&include_errors=true`, { method: "POST", body });
  if (!res.ok) throw providerError(res, await res.text());
  const { snapshot_id } = await res.json();
  return pollSnapshot(snapshot_id, deadlineMs);
}

// ---------- normalisation (tolerant: provider field names vary; nothing is invented) ----------

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const uniq = <T,>(a: T[]) => [...new Set(a)];
const num = (x: unknown): number | undefined => { const m = String(x ?? "").replace(/,/g, "").match(/\d+(\.\d+)?/); const v = m ? parseFloat(m[0]) : NaN; return v > 0 ? v : undefined; };

/** Upgrade Amazon thumbnail URLs (…._AC_SX38_.jpg) to the full-size original. */
export function fullSizeImage(u: string): string {
  return u.replace(/\._[A-Z0-9,_\-]+_\.(jpg|jpeg|png|webp)$/i, ".$1");
}
function images(list: unknown): string[] {
  return uniq(arr(list).map((x) => (typeof x === "string" ? x : str(x?.url ?? x?.link ?? x?.hi_res ?? x?.large))).filter((u) => /^https?:\/\//.test(u)).map(fullSizeImage));
}

function detailsMap(raw: Raw): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of arr(raw.product_details)) {
    const k = str(d?.type ?? d?.name ?? d?.key), v = str(d?.value);
    if (k && v) out[k.toLowerCase()] = v;
  }
  const po = raw.product_overview ?? raw.product_information;
  if (po && typeof po === "object" && !Array.isArray(po)) for (const [k, v] of Object.entries(po)) if (str(v)) out[k.toLowerCase()] = str(v);
  for (const d of arr(po)) { const k = str(d?.type ?? d?.name), v = str(d?.value); if (k && v) out[k.toLowerCase()] = v; }
  return out;
}
const pick = (m: Record<string, string>, ...keys: string[]) => { for (const k of keys) if (m[k]) return m[k]; return ""; };

function parseVariationAttrs(v: Raw, axes: string[]): Record<string, string> {
  const attrs: Record<string, string> = {};
  // Shape A: explicit fields
  for (const ax of axes) { const val = str(v[ax] ?? v[ax.toLowerCase()]); if (val) attrs[ax] = val; }
  if (Object.keys(attrs).length) return attrs;
  // Shape B: name like "Color: Red, Size: M" or "Red | M"
  const name = str(v.name ?? v.title ?? v.value);
  const pairs = name.split(/[,|]/).map((s) => s.trim()).filter(Boolean);
  if (pairs.every((p) => p.includes(":"))) {
    for (const p of pairs) { const [k, ...r] = p.split(":"); attrs[k.trim()] = r.join(":").trim(); }
  } else if (axes.length === 1 && name) attrs[axes[0]] = name;
  else if (axes.length === pairs.length) axes.forEach((a, i) => (attrs[a] = pairs[i]));
  return attrs;
}

export function normalize(raw: Raw, sourceUrl: string, asin: string): Product {
  const d = detailsMap(raw);
  const missing: string[] = [];
  const title = str(raw.title);
  const brand = str(raw.brand).replace(/^(Brand:|Visit the|Store)\s*/i, "").replace(/\s*Store$/i, "").trim();
  const features = arr(raw.features ?? raw.feature_bullets).map(str).filter(Boolean);
  const descParts = [str(raw.description), ...arr(raw.product_description).map((x) => str(x?.text ?? x))].filter(Boolean);
  const description = uniq(descParts).join("\n\n");

  const imgs = images([...arr(raw.images), raw.image_url ?? raw.image].filter(Boolean));
  const gtin = pick(d, "upc", "ean", "gtin", "isbn-13", "isbn-10") || str(raw.upc ?? raw.ean ?? raw.gtin);
  const model = str(raw.model_number) || pick(d, "item model number", "model number", "model name");
  const mpn = pick(d, "manufacturer part number", "part number", "mpn") || model;
  const manufacturer = str(raw.manufacturer) || pick(d, "manufacturer");
  const dimensions = str(raw.product_dimensions) || pick(d, "product dimensions", "item dimensions lxwxh", "package dimensions");
  const weight = str(raw.item_weight) || pick(d, "item weight", "weight");
  const color = str(raw.color) || pick(d, "color", "colour");
  const size = str(raw.size) || pick(d, "size");
  const material = pick(d, "material", "material type", "fabric type");
  const cats = arr(raw.categories).map(str).filter(Boolean);

  const NOISE = /^(asin|best sellers rank|customer reviews|date first available|item weight|package dimensions|product dimensions|manufacturer part number|upc|global trade identification number)$/i;
  const details: Record<string, string> = {};
  for (const x of arr(raw.product_details)) {
    const k = str(x?.type), v = str(x?.value);
    if (k && v && v.length < 200 && !NOISE.test(k)) details[k] = v;
  }
  const specifics: Record<string, string> = {};
  const put = (k: string, v: string) => { if (v) specifics[k] = v; };
  put("Brand", brand); put("MPN", mpn); put("Model", model); put("Manufacturer", manufacturer);
  put("Color", color); put("Size", size); put("Material", material);
  put("Item Weight", weight); put("Item Dimensions", dimensions);
  put("Country/Region of Manufacture", str(raw.country_of_origin) || pick(d, "country of origin"));
  put("UPC", /^\d{12}$/.test(gtin.split(" ")[0]) ? gtin.split(" ")[0] : "");

  // variations
  const rawVars = arr(raw.variations);
  let axes: string[] = [];
  const vv = raw.variations_values;
  if (vv && typeof vv === "object" && !Array.isArray(vv)) axes = Object.keys(vv);
  else if (Array.isArray(vv)) axes = uniq(vv.map((x) => str(x?.variant_name ?? x?.name ?? x?.type)).filter(Boolean));
  if (!axes.length && rawVars.length) {
    const first = str(rawVars[0]?.name);
    if (first.includes(":")) axes = first.split(/[,|]/).map((s) => s.split(":")[0].trim()).filter(Boolean);
  }
  const variations: Variation[] = rawVars.map((v: Raw) => ({
    asin: str(v.asin), attributes: parseVariationAttrs(v, axes), images: images(v.images ?? (v.image ? [v.image] : [])), upc: str(v.upc), price: num(v.price),
  })).filter((v) => v.asin || Object.keys(v.attributes).length);
  if (variations.length > 250) {
    missing.push(`Amazon lists ${variations.length} variations; eBay allows 250 per listing, so only the first 250 were kept.`);
    variations.length = 250;
  }

  if (rawVars.length && (!axes.length || variations.some((v) => !Object.keys(v.attributes).length)))
    missing.push("Variations were found but their Color/Size options couldn't be read reliably. Review them below or list as a single item.");

  if (!title) missing.push("Title");
  if (!brand) missing.push("Brand");
  if (!imgs.length) missing.push("Images");
  if (!description && !features.length) missing.push("Description");
  if (!gtin) missing.push("UPC/EAN/GTIN (eBay will use 'Does not apply' if left blank)");
  if (!mpn) missing.push("MPN");

  return {
    asin, sourceUrl, title, ebayTitle: "", brand, manufacturer, model, mpn, gtin, description, features,
    images: imgs.slice(0, 24), specifics, details, dimensions, weight, amazonCategory: cats.join(" > "),
    ebayCategoryId: "", ebayCategoryName: "", variationAxes: axes, variations, missing, amazonPrice: num(raw.final_price ?? raw.price),
  };
}

/**
 * The parent record only carries ONE thumbnail per variation. A variation's full photo set lives on its own
 * Amazon page (/dp/CHILD_ASIN). Sizes of the same color share a thumbnail, so we group variations by
 * thumbnail and fetch one page per group (e.g. 5 colors x 7 sizes = 5 fetches, not 35).
 * Returns notes for anything that couldn't be loaded. Never throws for a partial failure.
 */
export async function enrichVariationImages(
  p: Product,
  fetcher: (urls: string[], deadlineMs?: number) => Promise<Raw[]> = fetchAmazon,
  maxGroups = 30,
): Promise<string[]> {
  if (p.variations.length < 2) return [];
  // Photos follow the "look" axes (Color, Style...), not size/count axes. With only size-like axes, fall back to the thumbnail.
  const sizeLike = /size|count|pack|ounce|oz|capacity|length|width|height|quantity|volume|weight/i;
  const lookAxes = p.variationAxes.filter((a) => !sizeLike.test(a));
  const key = (v: Variation) =>
    lookAxes.length ? lookAxes.map((a) => v.attributes[a] ?? "").join("|")
    : v.images[0] ? v.images[0].replace(/\?.*$/, "") : `asin:${v.asin}`;
  const groups = new Map<string, Variation[]>();
  for (const v of p.variations) { const k = key(v); (groups.get(k) ?? groups.set(k, []).get(k)!).push(v); }

  const notes: string[] = [];
  let entries = [...groups.values()];
  // the page the user pasted is already loaded: its gallery belongs to its own group
  const own = entries.find((g) => g.some((v) => v.asin === p.asin));
  if (own && p.images.length > 1) own.forEach((v) => (v.images = p.images.slice(0, 24)));
  entries = entries.filter((g) => g !== own);

  if (entries.length > maxGroups) {
    notes.push(`Photos were loaded for ${maxGroups} of ${entries.length} photo groups (to save data credits). The rest use their thumbnail plus the main photos.`);
    entries = entries.slice(0, maxGroups);
  }
  const reps = entries.map((g) => g.find((v) => v.asin)).filter((v): v is Variation => !!v);
  if (!reps.length) return notes;

  let records: Raw[] = [];
  try { records = await fetcher(reps.map((v) => `https://www.amazon.com/dp/${v.asin}`), 150_000); }
  catch (e) { return [...notes, `Variation photos couldn't be loaded (${(e as Error).message}). Thumbnails are used instead.`]; }

  const byAsin = new Map<string, string[]>();
  for (const r of records) {
    const pa = str(r?.asin), pr = num(r?.final_price);
    if (pa && pr) { const v = p.variations.find((x) => x.asin === pa); if (v && v.price === undefined) v.price = pr; } // free price data from the page we already loaded
    if (!r || r.error) continue;
    const a = str(r.asin) || (str(r.url).match(/\/dp\/([A-Z0-9]{10})/i)?.[1]?.toUpperCase() ?? "");
    const imgs = images([...arr(r.images), r.image_url ?? r.image].filter(Boolean)).slice(0, 24);
    if (a && imgs.length) byAsin.set(a, imgs);
  }
  let failed = 0;
  for (const g of entries) {
    const rep = g.find((v) => v.asin);
    const imgs = rep && byAsin.get(rep.asin!);
    if (imgs) g.forEach((v) => (v.images = imgs)); else failed++;
  }
  if (failed) notes.push(`Couldn't load full photos for ${failed} of ${entries.length} variation photo groups. They use the thumbnail plus the main photos.`);
  return notes;
}

/** Bright Data's discovery calls. `by` is "upc" (exact barcode lookup) or "keyword". Costs one credit per record returned. */
async function discoverRaw(by: "upc" | "keyword" | "best_sellers_url", input: Record<string, string>[], limit: number | undefined, deadlineMs: number): Promise<Raw[]> {
  const dataset = env("BRIGHTDATA_AMAZON_DATASET_ID", false) || "gd_l7q7dkf244hwjntr0";
  const body = JSON.stringify(limit ? { input, limit_per_input: limit } : { input });
  const q = `dataset_id=${dataset}&notify=false&include_errors=true&format=json&type=discover_new&discover_by=${by}`;
  // the reply can be a JSON array, one JSON object, newline-delimited JSON, or empty when nothing matched: read it as text and accept all of those
  const parse = (text: string): Raw[] => {
    const t = text.trim(); if (!t) return [];
    try { const j = JSON.parse(t); return Array.isArray(j) ? j : j && typeof j === "object" ? [j] : []; } catch { /* maybe NDJSON */ }
    const rows: Raw[] = [];
    for (const line of t.split(/\r?\n/)) { const l = line.trim(); if (!l) continue; try { const j = JSON.parse(l); if (j && typeof j === "object") rows.push(j); } catch { /* skip */ } }
    return rows;
  };
  // Bright Data says discovery usually runs past the one-minute limit of the sync call, so a 202 with a snapshot id is the normal case
  const res = await bd(`/scrape?${q}`, { method: "POST", body });
  if (res.status === 202) { const j = await res.json().catch(() => ({})); if (j.snapshot_id) return pollSnapshot(j.snapshot_id, deadlineMs); }
  if (res.ok) {
    const rows = parse(await res.text());
    const snap = rows.length === 1 && (rows[0] as Raw).snapshot_id && !(rows[0] as Raw).asin ? String((rows[0] as Raw).snapshot_id) : "";
    return snap ? pollSnapshot(snap, deadlineMs) : rows;
  }
  // some accounts only allow the async route for discovery
  const t = await bd(`/trigger?${q}`, { method: "POST", body });
  if (!t.ok) throw providerError(res, await res.text());
  const { snapshot_id } = await t.json();
  return pollSnapshot(snapshot_id, deadlineMs);
}

/** Find Amazon products for search phrases (fuzzy: only for the manual tools). */
export const discoverAmazon = (keywords: string[], limit = 3, deadlineMs = 90_000) => discoverRaw("keyword", keywords.map((keyword) => ({ keyword })), limit, deadlineMs);
/** Find the Amazon product(s) that carry these UPC barcodes. Exact, so no guessing from titles. */
export const discoverAmazonByUpc = (upcs: string[], deadlineMs = 240_000) => discoverRaw("upc", upcs.map((upc) => ({ upc })), undefined, deadlineMs);
/** Products on Amazon best-seller pages. One credit per record. */
export const discoverBestSellers = (urls: string[], limit: number, deadlineMs = 270_000) => discoverRaw("best_sellers_url", urls.map((category_url) => ({ category_url })), limit, deadlineMs);
