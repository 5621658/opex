import { randomUUID } from "node:crypto";
import { db } from "./db";
import { decrypt, encrypt } from "./crypto";
import { env } from "./env";
import { buildDescriptionHtml } from "./mapping";
import type { Product } from "./types";

const API = "https://api.ebay.com";
const MEDIA = "https://apim.ebay.com";
export const SCOPES = [
  "https://api.ebay.com/oauth/api_scope",
  "https://api.ebay.com/oauth/api_scope/sell.inventory",
  "https://api.ebay.com/oauth/api_scope/sell.account.readonly",
];
const marketplace = () => env("EBAY_MARKETPLACE", false) || "EBAY_US";
const basic = () => "Basic " + Buffer.from(`${env("EBAY_CLIENT_ID")}:${env("EBAY_CLIENT_SECRET")}`).toString("base64");

export class EbayError extends Error {
  constructor(message: string, public details?: unknown, public status?: number) { super(message); }
}

// ---------------- OAuth ----------------
export function authUrl(state: string) {
  const q = new URLSearchParams({ client_id: env("EBAY_CLIENT_ID"), response_type: "code", redirect_uri: env("EBAY_RUNAME"), scope: SCOPES.join(" "), state });
  return `https://auth.ebay.com/oauth2/authorize?${q}`;
}

async function tokenRequest(body: URLSearchParams) {
  const r = await fetch(`${API}/identity/v1/oauth2/token`, { method: "POST", headers: { Authorization: basic(), "Content-Type": "application/x-www-form-urlencoded" }, body });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new EbayError(`eBay token error: ${j.error_description ?? j.error ?? r.status}`, j, r.status);
  return j as { access_token: string; expires_in: number; refresh_token?: string };
}

export async function exchangeCode(code: string) {
  const t = await tokenRequest(new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: env("EBAY_RUNAME") }));
  if (!t.refresh_token) throw new EbayError("eBay did not return a refresh token.");
  const { error } = await db().from("ebay_auth").upsert({
    id: 1, refresh_token_enc: encrypt(t.refresh_token), access_token_enc: encrypt(t.access_token),
    access_expires_at: new Date(Date.now() + (t.expires_in - 60) * 1000).toISOString(), scopes: SCOPES.join(" "), updated_at: new Date().toISOString(),
  });
  if (error) throw new EbayError(`Saving the eBay connection to the database failed: ${error.message}`);
}

export async function isConnected(): Promise<boolean> {
  const { data, error } = await db().from("ebay_auth").select("id").eq("id", 1).maybeSingle();
  if (error) throw new EbayError(`Reading the eBay connection failed: ${error.message}`);
  return !!data;
}

export async function userToken(): Promise<string> {
  const { data } = await db().from("ebay_auth").select("*").eq("id", 1).maybeSingle();
  const row = data as { refresh_token_enc: string; access_token_enc: string; access_expires_at: string } | null;
  if (!row) throw new EbayError("eBay account not connected.", undefined, 401);
  if (new Date(row.access_expires_at).getTime() > Date.now()) return decrypt(row.access_token_enc);
  const t = await tokenRequest(new URLSearchParams({ grant_type: "refresh_token", refresh_token: decrypt(row.refresh_token_enc), scope: SCOPES.join(" ") }));
  await db().from("ebay_auth").update({ access_token_enc: encrypt(t.access_token), access_expires_at: new Date(Date.now() + (t.expires_in - 60) * 1000).toISOString(), updated_at: new Date().toISOString() }).eq("id", 1);
  return t.access_token;
}

let appTok: { v: string; exp: number } | null = null;
async function appToken() {
  if (appTok && appTok.exp > Date.now()) return appTok.v;
  const t = await tokenRequest(new URLSearchParams({ grant_type: "client_credentials", scope: "https://api.ebay.com/oauth/api_scope" }));
  appTok = { v: t.access_token, exp: Date.now() + (t.expires_in - 120) * 1000 };
  return appTok.v;
}

// ---------------- HTTP helper with retry ----------------
async function call(path: string, opts: { method?: string; body?: unknown; token: string; base?: string; lang?: boolean }, attempt = 0): Promise<{ status: number; json: any; headers: Headers }> {
  const r = await fetch(`${opts.base ?? API}${path}`, {
    method: opts.method ?? "GET",
    headers: {
      Authorization: `Bearer ${opts.token}`, "Content-Type": "application/json", Accept: "application/json", "Accept-Language": "en-US",
      ...(opts.lang === false ? {} : { "Content-Language": "en-US" }), "X-EBAY-C-MARKETPLACE-ID": marketplace(),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if ((r.status === 429 || r.status === 503 || r.status === 500) && attempt < 3) {
    await new Promise((res) => setTimeout(res, 1000 * 2 ** attempt));
    return call(path, opts, attempt + 1);
  }
  const text = await r.text();
  let json: any = {};
  try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
  return { status: r.status, json, headers: r.headers };
}
function ebayMessage(j: any): string {
  const e = j?.errors?.[0];
  return e ? `${e.message ?? e.longMessage ?? "eBay error"}${e.errorId ? ` (code ${e.errorId})` : ""}` : "Unknown eBay error";
}
function assertOk(res: { status: number; json: any }, what: string) {
  if (res.status >= 400) throw new EbayError(`${what}: ${ebayMessage(res.json)}`, res.json, res.status);
}

// ---------------- Competition research (active listings only; eBay's sold-items API is restricted) ----------------
export type ActiveStats = {
  query: string; byGtin: boolean; total: number; matched: number;
  prices: number[];  // landed prices (item + shipping) of the matching listings, sorted low to high
  cheapest: { title: string; price: number; url: string; seller: string }[];
  categories: { id: string; name: string; count: number }[];   // where the matching listings are filed, most common first
};
const STOP = new Set(["the", "and", "for", "with", "of", "in", "to", "a", "an", "pack", "set", "new", "by", "from", "inch", "pcs", "piece", "pieces"]);

export async function searchActive(q: string, gtin?: string): Promise<ActiveStats> {
  const token = await appToken();
  const run = async (params: Record<string, string>) => {
    const qs = new URLSearchParams({ limit: "200", filter: "conditions:{NEW},buyingOptions:{FIXED_PRICE},deliveryCountry:US", ...params });
    const res = await call(`/buy/browse/v1/item_summary/search?${qs}`, { token, lang: false });
    assertOk(res, "eBay search");
    return { total: Number(res.json.total ?? 0), items: (res.json.itemSummaries ?? []) as any[] };
  };
  let r = gtin ? await run({ gtin }) : null;
  const byGtin = !!r && r.items.length > 0;
  if (!byGtin) r = await run({ q: q.slice(0, 100) });
  const tokens = q.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2 && !STOP.has(t));
  const rows = r!.items.map((i) => {
    const ship = Number(i.shippingOptions?.[0]?.shippingCost?.value ?? 0);
    const catId = String(i.leafCategoryIds?.[0] ?? i.categories?.[0]?.categoryId ?? "");
    const catName = String((i.categories ?? []).find((c: any) => String(c.categoryId) === catId)?.categoryName ?? "");
    return { title: String(i.title ?? ""), price: Number(i.price?.value ?? 0) + (Number.isFinite(ship) ? ship : 0), url: String(i.itemWebUrl ?? ""), seller: String(i.seller?.username ?? ""), catId, catName };
  }).filter((x) => x.price > 0);
  // keywords are fuzzy: keep listings whose title contains most of the search words (GTIN matches are exact)
  const keep = byGtin ? rows : rows.filter((x) => { const t = x.title.toLowerCase(); return tokens.length === 0 || tokens.filter((w) => t.includes(w)).length / tokens.length >= 0.6; });
  keep.sort((a, b) => a.price - b.price);
  const votes = new Map<string, { id: string; name: string; count: number }>();
  for (const x of keep) if (x.catId) { const v = votes.get(x.catId) ?? { id: x.catId, name: x.catName, count: 0 }; v.count++; if (!v.name) v.name = x.catName; votes.set(x.catId, v); }
  const categories = [...votes.values()].sort((a, b) => b.count - a.count).slice(0, 4);
  return { query: byGtin ? `UPC ${gtin}` : q, byGtin, total: r!.total, matched: keep.length, prices: keep.map((x) => x.price), cheapest: keep.slice(0, 5).map(({ title, price, url, seller }) => ({ title, price, url, seller })), categories };
}

// ---------------- Taxonomy ----------------
export type CategorySuggestion = { id: string; name: string; path: string };
export async function suggestCategories(query: string): Promise<CategorySuggestion[]> {
  const res = await call(`/commerce/taxonomy/v1/category_tree/0/get_category_suggestions?q=${encodeURIComponent(query.slice(0, 350))}`, { token: await appToken(), lang: false });
  assertOk(res, "Category lookup");
  return (res.json.categorySuggestions ?? []).slice(0, 6).map((s: any) => ({
    id: s.category.categoryId, name: s.category.categoryName,
    path: [...(s.categoryTreeNodeAncestors ?? []).map((a: any) => a.categoryName).reverse(), s.category.categoryName].join(" > "),
  }));
}

export type Aspect = { name: string; required: boolean; recommended: boolean; selectionOnly: boolean; values: string[]; freeText: boolean; multi: boolean };
export async function categoryAspects(categoryId: string): Promise<Aspect[]> {
  const res = await call(`/commerce/taxonomy/v1/category_tree/0/get_item_aspects_for_category?category_id=${encodeURIComponent(categoryId)}`, { token: await appToken(), lang: false });
  assertOk(res, "Item specifics lookup");
  return (res.json.aspects ?? []).map((a: any) => ({
    name: a.localizedAspectName, required: !!a.aspectConstraint?.aspectRequired,
    recommended: a.aspectConstraint?.aspectUsage === "RECOMMENDED", selectionOnly: a.aspectConstraint?.aspectMode === "SELECTION_ONLY",
    values: (a.aspectValues ?? []).slice(0, 400).map((v: any) => v.localizedValue),
    freeText: a.aspectConstraint?.aspectMode === "FREE_TEXT", multi: a.aspectConstraint?.itemToAspectCardinality === "MULTI",
  }));
}

// ---------------- Account prerequisites ----------------
export type Prereqs = { fulfillmentPolicyId: string; paymentPolicyId: string; returnPolicyId: string; locationKey: string };
export class MissingPrereq extends Error { constructor(public kind: "policies" | "location", message: string) { super(message); } }

export async function loadPrereqs(token: string): Promise<Prereqs> {
  const m = marketplace();
  const [f, p, r, l] = await Promise.all([
    call(`/sell/account/v1/fulfillment_policy?marketplace_id=${m}`, { token }),
    call(`/sell/account/v1/payment_policy?marketplace_id=${m}`, { token }),
    call(`/sell/account/v1/return_policy?marketplace_id=${m}`, { token }),
    call(`/sell/inventory/v1/location?limit=20`, { token }),
  ]);
  assertOk(f, "Reading shipping policies"); assertOk(p, "Reading payment policies"); assertOk(r, "Reading return policies");
  const fid = f.json.fulfillmentPolicies?.[0]?.fulfillmentPolicyId, pid = p.json.paymentPolicies?.[0]?.paymentPolicyId, rid = r.json.returnPolicies?.[0]?.returnPolicyId;
  if (!fid || !pid || !rid) throw new MissingPrereq("policies", "Your eBay account has no shipping, payment and return business policies yet. Create one of each in Seller Hub (Account → Business policies), then retry.");
  const key = l.status < 400 ? l.json.locations?.[0]?.merchantLocationKey : undefined;
  if (!key) throw new MissingPrereq("location", "No inventory location on your eBay account. Provide a postal code and country to create one.");
  return { fulfillmentPolicyId: fid, paymentPolicyId: pid, returnPolicyId: rid, locationKey: key };
}

export async function createLocation(token: string, postalCode: string, country: string) {
  const key = "default-" + randomUUID().slice(0, 8);
  const res = await call(`/sell/inventory/v1/location/${key}`, { method: "POST", token, body: { location: { address: { postalCode, country } }, locationTypes: ["WAREHOUSE"], name: "Default", merchantLocationStatus: "ENABLED" } });
  assertOk(res, "Creating inventory location");
  return key;
}

// ---------------- Images ----------------
/** Re-host on eBay's picture service. Falls back to the original URL if the Media API refuses. */
export async function hostImage(token: string, url: string): Promise<{ url: string; hosted: boolean }> {
  try {
    const res = await call(`/commerce/media/v1_beta/image/create_image_from_url`, { method: "POST", token, base: MEDIA, body: { imageUrl: url } });
    if (res.status >= 400) return { url, hosted: false };
    const loc = res.headers.get("location");
    if (loc) {
      const g = await call(loc.replace(MEDIA, ""), { token, base: MEDIA });
      if (g.status < 400 && g.json.imageUrl) return { url: g.json.imageUrl, hosted: true };
    }
    if (res.json.imageUrl) return { url: res.json.imageUrl, hosted: true };
  } catch { /* fall through */ }
  return { url, hosted: false };
}

async function mapLimit<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = []; let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}

// ---------------- Draft creation ----------------
export const PLACEHOLDER_PRICE = "9999.00"; // eBay requires a price on an offer; you replace it. Deliberately conspicuous.

export type DraftProgress = { images?: Record<string, string>; items?: string[]; group?: boolean; offers?: Record<string, string> };
export type DraftResult = { sku: string; groupKey?: string; offerIds: string[]; warnings: string[]; progress: DraftProgress };

const slug = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);

function aspectsFor(specs: Record<string, string>, allowed: Aspect[] | null): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const byLower = new Map((allowed ?? []).map((a) => [a.name.toLowerCase(), a.name]));
  for (const [k, v] of Object.entries(specs)) {
    if (!v) continue;
    const name = allowed ? byLower.get(k.toLowerCase()) : k;
    if (name) out[name] = [v];
  }
  return out;
}

export async function createDraft(p: Product, prior: DraftProgress = {}, onProgress?: (pr: DraftProgress) => Promise<void>, locationInput?: { postalCode: string; country: string }): Promise<DraftResult> {
  const warnings: string[] = [];
  if (!p.ebayCategoryId) throw new EbayError("Pick an eBay category first.");
  if (!p.ebayTitle || p.ebayTitle.length > 80) throw new EbayError("eBay title must be 1–80 characters.");
  if (!p.images.length) throw new EbayError("At least one image is required.");

  const token = await userToken();
  const allowed = await categoryAspects(p.ebayCategoryId);
  const axesLower = p.variationAxes.map((x) => x.toLowerCase());
  const lower = new Set(Object.keys(p.specifics).filter((k) => p.specifics[k]).map((k) => k.toLowerCase()));
  const missingReq = allowed.filter((a) => a.required && !lower.has(a.name.toLowerCase()) && !axesLower.some((x) => a.name.toLowerCase().includes(x)));
  if (missingReq.length) throw new EbayError(`Required item specifics for this category are missing: ${missingReq.map((a) => a.name).join(", ")}.`, { missingAspects: missingReq.map((a) => a.name) });

  let pre: Prereqs;
  try { pre = await loadPrereqs(token); }
  catch (e) {
    if (e instanceof MissingPrereq && e.kind === "location" && locationInput) {
      await createLocation(token, locationInput.postalCode, locationInput.country);
      pre = await loadPrereqs(token);
    } else throw e;
  }

  const progress: DraftProgress = { images: { ...(prior.images ?? {}) }, items: [...(prior.items ?? [])], offers: { ...(prior.offers ?? {}) }, group: prior.group };
  const save = async () => { if (onProgress) await onProgress(progress); };

  // 1) images (reused on retry)
  const need = [...new Set([...p.images, ...p.variations.flatMap((v) => v.images)])].filter((u) => !progress.images![u]);
  await mapLimit(need, 4, async (u) => { const h = await hostImage(token, u); progress.images![u] = h.url; if (!h.hosted) warnings.push("Some images couldn't be re-hosted on eBay and use the original URLs."); });
  await save();
  const img = (u: string) => progress.images![u] ?? u;

  const axisMap: Record<string, string> = {};
  for (const ax of p.variationAxes) {
    const l = ax.toLowerCase();
    axisMap[ax] = (allowed.find((a) => a.name.toLowerCase() === l) ?? allowed.find((a) => a.name.toLowerCase().includes(l)))?.name ?? ax;
  }
  const hasVars = p.variations.length > 1 && p.variationAxes.length > 0 && p.variations.every((v) => p.variationAxes.every((a) => v.attributes[a]));
  const baseSku = slug(p.asin);
  const axisNames = new Set([...p.variationAxes, ...Object.values(axisMap)].map((x) => x.toLowerCase()));
  const commonSrc = Object.fromEntries(Object.entries(p.specifics).filter(([k]) => !(hasVars && axisNames.has(k.toLowerCase()))));
  const common = aspectsFor(commonSrc, allowed);
  const desc = buildDescriptionHtml(p);
  const gtin = p.gtin.match(/\b\d{12,14}\b/)?.[0];

  const itemBody = (aspects: Record<string, string[]>, imgs: string[], upc?: string) => ({
    availability: { shipToLocationAvailability: { quantity: 1 } }, condition: "NEW",
    product: { title: p.ebayTitle, description: desc, aspects, imageUrls: imgs.slice(0, 24).map(img),
      ...(p.brand ? { brand: p.brand } : {}), ...(p.mpn ? { mpn: p.mpn } : {}),
      ...((upc ?? gtin) ? { [(upc ?? gtin)!.length === 12 ? "upc" : "ean"]: [(upc ?? gtin)!] } : {}) },
  });

  const skus: { sku: string; attrs?: Record<string, string> }[] = [];
  if (hasVars) {
    const usedImgs = new Set<string>();
    for (const v of p.variations) {
      const sku = `${baseSku}-${slug(v.asin || Object.values(v.attributes).join("-"))}`;
      skus.push({ sku, attrs: v.attributes });
      if (progress.items!.includes(sku)) continue;
      const aspects = { ...common, ...Object.fromEntries(Object.entries(v.attributes).map(([k, val]) => [axisMap[k] ?? k, [val]])) };
      const vimgs = v.images.length ? v.images : p.images.slice(0, 1);
      vimgs.forEach((x) => usedImgs.add(x));
      const r = await call(`/sell/inventory/v1/inventory_item/${encodeURIComponent(sku)}`, { method: "PUT", token, body: itemBody(aspects, vimgs, v.upc) });
      assertOk(r, `Saving variant ${sku}`);
      progress.items!.push(sku); await save();
    }
    if (!progress.group) {
      const specs = p.variationAxes.map((name) => ({ name: axisMap[name] ?? name, values: [...new Set(p.variations.map((v) => v.attributes[name]))] }));
      const imageAxisRaw = p.variationAxes.find((a) => a.toLowerCase() === "color");
      const imageAxis = imageAxisRaw ? (axisMap[imageAxisRaw] ?? imageAxisRaw) : undefined;
      const r = await call(`/sell/inventory/v1/inventory_item_group/${encodeURIComponent(baseSku)}`, { method: "PUT", token, body: {
        title: p.ebayTitle, description: desc, imageUrls: p.images.slice(0, 24).map(img), aspects: common, variantSkus: skus.map((s) => s.sku),
        variesBy: { ...(imageAxis ? { aspectsImageVariesBy: [imageAxis] } : {}), specifications: specs },
      } });
      assertOk(r, "Creating variation group");
      progress.group = true; await save();
    }
  } else {
    if (p.variations.length > 1) warnings.push("Variations couldn't be mapped cleanly, so this was saved as a single listing.");
    skus.push({ sku: baseSku });
    if (!progress.items!.includes(baseSku)) {
      const r = await call(`/sell/inventory/v1/inventory_item/${encodeURIComponent(baseSku)}`, { method: "PUT", token, body: itemBody(common, p.images) });
      assertOk(r, "Saving inventory item");
      progress.items!.push(baseSku); await save();
    }
  }

  // 2) unpublished offers (never published here)
  for (const { sku } of skus) {
    if (progress.offers![sku]) continue;
    const body = {
      sku, marketplaceId: marketplace(), format: "FIXED_PRICE", availableQuantity: 1, categoryId: p.ebayCategoryId, listingDescription: desc,
      listingPolicies: { fulfillmentPolicyId: pre.fulfillmentPolicyId, paymentPolicyId: pre.paymentPolicyId, returnPolicyId: pre.returnPolicyId },
      pricingSummary: { price: { value: PLACEHOLDER_PRICE, currency: "USD" } }, merchantLocationKey: pre.locationKey, includeCatalogProductDetails: true,
    };
    const existing = await call(`/sell/inventory/v1/offer?sku=${encodeURIComponent(sku)}&marketplace_id=${marketplace()}`, { token });
    const found = existing.status < 400 ? existing.json.offers?.find((o: any) => o.status === "UNPUBLISHED") : undefined;
    if (found) {
      const r = await call(`/sell/inventory/v1/offer/${found.offerId}`, { method: "PUT", token, body });
      assertOk(r, `Updating offer for ${sku}`); progress.offers![sku] = found.offerId;
    } else {
      const r = await call(`/sell/inventory/v1/offer`, { method: "POST", token, body });
      assertOk(r, `Creating offer for ${sku}`); progress.offers![sku] = r.json.offerId;
    }
    await save();
  }

  return { sku: baseSku, groupKey: hasVars ? baseSku : undefined, offerIds: Object.values(progress.offers!), warnings: [...new Set(warnings)], progress };
}

// ---------------- Discovery: listings that actually sell (Browse API) ----------------
export type Listing = {
  itemId: string; title: string; price: number; ship: number; url: string; image: string;
  seller: string; feedback: number; catId: string; catName: string; variation: boolean;
};
export type ListingSearch = { q?: string; categoryId?: string; gtin?: string; minPrice: number; maxPrice: number; usOnly?: boolean };

const mapListing = (i: any): Listing => {
  const catId = String(i.leafCategoryIds?.[0] ?? i.categories?.[0]?.categoryId ?? "");
  const ship = Number(i.shippingOptions?.[0]?.shippingCost?.value ?? 0);
  return {
    itemId: String(i.itemId ?? ""), title: String(i.title ?? ""), price: Number(i.price?.value ?? 0), ship: Number.isFinite(ship) ? ship : 0,
    url: String(i.itemWebUrl ?? ""), image: String(i.image?.imageUrl ?? i.thumbnailImages?.[0]?.imageUrl ?? ""),
    seller: String(i.seller?.username ?? ""), feedback: Number(i.seller?.feedbackScore ?? 0), catId,
    catName: String((i.categories ?? []).find((c: any) => String(c.categoryId) === catId)?.categoryName ?? ""),
    variation: !!i.itemGroupType || /^v1\|\d+\|(?!0$)\d+$/.test(String(i.itemId ?? "")),
  };
};

/**
 * One Browse search. By category or words: best match order, up to 200 new, fixed-price US-deliverable listings in a price range.
 * By UPC: every brand-new, fixed-price listing of that exact product located in the US (no price range), which is the market you would join.
 */
export async function searchListings(s: ListingSearch): Promise<{ total: number; items: Listing[] }> {
  if (!s.q && !s.categoryId && !s.gtin) throw new EbayError("Give a search word, a UPC or pick a category.", {}, 400);
  const params: Record<string, string> = s.gtin
    ? { limit: "200", gtin: s.gtin, filter: "conditionIds:{1000},buyingOptions:{FIXED_PRICE},itemLocationCountry:US,deliveryCountry:US" }
    : { limit: "200", filter: `conditions:{NEW},buyingOptions:{FIXED_PRICE},deliveryCountry:US,price:[${Math.max(1, s.minPrice)}..${Math.max(s.minPrice + 1, s.maxPrice)}],priceCurrency:USD` };
  if (s.q && !s.gtin) params.q = s.q.slice(0, 100);
  if (s.usOnly && !s.gtin) params.filter += ",itemLocationCountry:US";
  if (s.categoryId && !s.gtin) params.category_ids = s.categoryId;
  const res = await call(`/buy/browse/v1/item_summary/search?${new URLSearchParams(params)}`, { token: await appToken(), lang: false });
  assertOk(res, "eBay search");
  const items: Listing[] = (res.json.itemSummaries ?? []).map(mapListing).filter((x: Listing) => x.itemId && x.price > 0);
  return { total: Number(res.json.total ?? 0), items };
}

/** Run many async jobs a few at a time, and stop starting new ones once the deadline passes (the rest come back undefined). */
export async function pool<T, R>(list: T[], concurrency: number, deadlineMs: number, fn: (x: T) => Promise<R>): Promise<(R | undefined)[]> {
  const out: (R | undefined)[] = new Array(list.length); let next = 0; const stop = Date.now() + deadlineMs;
  await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, async () => {
    while (next < list.length) { const i = next++; if (Date.now() > stop) continue; out[i] = await fn(list[i]); }
  }));
  return out;
}

export type SoldInfo = { itemId: string; ok: boolean; sold?: number; available?: number; created?: string; gtin?: string; mpn?: string; brand?: string; path?: string; platform?: string; error?: string };

/** eBay's own "X sold" number for one listing (lifetime of that listing, not per month) and when the listing was created. Missing fields stay missing. */
export async function soldInfo(itemId: string): Promise<SoldInfo> {
  try {
    const res = await call(`/buy/browse/v1/item/${encodeURIComponent(itemId)}`, { token: await appToken(), lang: false });
    if (res.status >= 400) return { itemId, ok: false, error: `${limitHit(res) ? "call limit exceeded: " : ""}${ebayMessage(res.json)}`.slice(0, 140) };
    const j = res.json;
    const est = (j.estimatedAvailabilities ?? [])[0] ?? {};
    // many sellers type the UPC into the item specifics ("UPC: 0123...") and never fill eBay's own GTIN field: read it from there too, only when it is a real 12 or 13 digit code
    const aspectUpc = (Array.isArray(j.localizedAspects) ? j.localizedAspects : []).filter((a: any) => /^(upc|ean|gtin)$/i.test(String(a?.name ?? "").trim())).map((a: any) => String(a?.value ?? "").replace(/[\s-]/g, "")).find((v: string) => /^\d{12,13}$/.test(v) && !/^0+$/.test(v));
    const sold = Number(est.estimatedSoldQuantity);
    const avail = Number(est.estimatedAvailableQuantity);
    return {
      itemId, ok: true, sold: Number.isFinite(sold) ? sold : undefined, available: Number.isFinite(avail) ? avail : undefined,
      created: typeof j.itemCreationDate === "string" ? j.itemCreationDate : undefined,
      gtin: typeof j.gtin === "string" && j.gtin ? j.gtin : aspectUpc, mpn: typeof j.mpn === "string" ? j.mpn : undefined, brand: typeof j.brand === "string" ? j.brand : undefined,
      path: typeof j.categoryPath === "string" ? j.categoryPath.replace(/\|/g, " > ") : undefined,
      platform: (Array.isArray(j.localizedAspects) ? j.localizedAspects : []).filter((a: any) => /^(platform|format)$/i.test(String(a?.name))).map((a: any) => String(a.value)).join(" ").slice(0, 80) || undefined,
    };
  } catch (e) { return { itemId, ok: false, error: (e as Error).message.slice(0, 120) }; }
}

export async function soldInfoMany(ids: string[], concurrency = 6, deadlineMs = 150_000): Promise<SoldInfo[]> {
  const out: SoldInfo[] = new Array(ids.length); let next = 0; const stop = Date.now() + deadlineMs;
  await Promise.all(Array.from({ length: Math.min(concurrency, ids.length) }, async () => {
    while (next < ids.length) {
      const i = next++;
      out[i] = Date.now() > stop ? { itemId: ids[i], ok: false, error: "skipped: out of time" } : await soldInfo(ids[i]);
    }
  }));
  return out;
}

// ---------------- Discovery: category sweep (no search words needed) ----------------
export type Leaf = { id: string; name: string; path: string };
const subtreeCache = new Map<string, Leaf[]>();

/** Every bottom-level category under one top-level eBay category. Cached while the server stays warm. */
export async function leavesUnder(rootId: string): Promise<Leaf[]> {
  const hit = subtreeCache.get(rootId); if (hit) return hit;
  const res = await call(`/commerce/taxonomy/v1/category_tree/0/get_category_subtree?category_id=${encodeURIComponent(rootId)}`, { token: await appToken(), lang: false });
  assertOk(res, "Category tree");
  const out: Leaf[] = [];
  const walk = (n: any, path: string[]) => {
    const name = String(n?.category?.categoryName ?? ""); const id = String(n?.category?.categoryId ?? "");
    const here = [...path, name];
    const kids = n?.childCategoryTreeNodes;
    if (n?.leafCategoryTreeNode || !Array.isArray(kids) || !kids.length) { if (id) out.push({ id, name, path: here.join(" > ") }); return; }
    for (const k of kids) walk(k, here);
  };
  walk(res.json.categorySubtreeNode, []);
  subtreeCache.set(rootId, out);
  return out;
}

/** How many new, fixed-price listings in a price range a category has (one cheap call). */
export async function listingCount(categoryId: string, minPrice: number, maxPrice: number): Promise<number> {
  const qs = new URLSearchParams({ limit: "1", category_ids: categoryId, filter: `conditions:{NEW},buyingOptions:{FIXED_PRICE},deliveryCountry:US,price:[${minPrice}..${maxPrice}],priceCurrency:USD` });
  const res = await call(`/buy/browse/v1/item_summary/search?${qs}`, { token: await appToken(), lang: false });
  if (res.status >= 400) throw new EbayError(limitHit(res) ? EBAY_LIMIT_MSG : `eBay category count: ${ebayMessage(res.json)}`, res.json, res.status);
  return Number(res.json.total ?? 0);
}

/** eBay answers 429 (or its own code 2001/10001) when the daily quota (about 5,000 calls, resets at midnight Pacific) or the per-second limit is used up. */
export const EBAY_LIMIT_MSG = "eBay's call limit is used up (it allows about 5,000 calls a day and resets at midnight Pacific time).";
export function limitHit(res: { status: number; json: any }): boolean {
  if (res.status === 429) return true;
  const e = res.json?.errors?.[0];
  return e?.errorId === 2001 || e?.errorId === 10001 || /too many requests|call limit|exceeded the number of times/i.test(String(e?.message ?? e?.longMessage ?? ""));
}
