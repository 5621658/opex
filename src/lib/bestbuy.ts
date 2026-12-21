// Best Buy's public product API (free key from developer.bestbuy.com). It gives every on-sale product with its UPC, which is what lets Opex
// match it to eBay EXACTLY (eBay can be searched by UPC) instead of guessing from titles.
// Best Buy's terms don't allow keeping their data around, so nothing from here is saved on the server; the app keeps results in the browser for one day at most.

export class BestBuyError extends Error {
  constructor(message: string, public code: "no_key" | "key" | "limit" | "query" | "network" = "network") { super(message); }
}

export type BbItem = {
  sku: string; upc: string; name: string; brand: string; model: string;
  price: number; regular: number; savings: number; pct: number;
  freeShipping: boolean; shipCost: number; cost: number;   // cost = what you pay for in-store pickup: the price, no shipping (shipping can't be verified, so it isn't used)
  url: string; image: string; available: boolean; digital: boolean; cat: string;
};

const API = "https://api.bestbuy.com/v1/products";
const SHOW = "sku,upc,name,manufacturer,modelNumber,salePrice,regularPrice,dollarSavings,percentSavings,onSale,condition,onlineAvailability,freeShipping,shippingCost,url,image,digital,categoryPath.name";

export const bestBuyConfigured = () => !!process.env.BESTBUY_API_KEY;

import { normUpc } from "./discover";
import type { PickupLookup } from "./delivery";
export { normUpc };

const n = (v: unknown): number => { const x = typeof v === "number" ? v : parseFloat(String(v ?? "")); return Number.isFinite(x) ? x : 0; };

export function toItem(p: any): BbItem | undefined {
  const sku = String(p?.sku ?? "").trim(); const price = n(p?.salePrice);
  if (!sku || price <= 0) return undefined;
  const regular = n(p.regularPrice) || price; const freeShipping = p.freeShipping === true; const shipCost = freeShipping ? 0 : n(p.shippingCost);
  const cat = (Array.isArray(p.categoryPath) ? p.categoryPath : []).map((c: any) => String(c?.name ?? "")).filter(Boolean).join(" > ");
  return {
    sku, upc: normUpc(p.upc), name: String(p.name ?? "").replace(/\s+/g, " ").trim(), brand: String(p.manufacturer ?? "").trim(), model: String(p.modelNumber ?? "").trim(),
    price, regular, savings: n(p.dollarSavings) || Math.max(0, regular - price), pct: n(p.percentSavings) || (regular > price ? Math.round((1 - price / regular) * 100) : 0),
    freeShipping, shipCost, cost: Math.round(price * 100) / 100,
    url: String(p.url ?? `https://www.bestbuy.com/site/${sku}.p?skuId=${sku}`), image: String(p.image ?? ""), available: p.onlineAvailability !== false, digital: p.digital === true, cat,
  };
}

async function get(url: string, attempt = 0): Promise<any> {
  let res: Response;
  try { res = await fetch(url, { headers: { Accept: "application/json" } }); }
  catch (e) { throw new BestBuyError(`Couldn't reach Best Buy: ${(e as Error).message.slice(0, 100)}`); }
  if (res.status === 429 && attempt < 2) { await new Promise((r) => setTimeout(r, 1200 * (attempt + 1))); return get(url, attempt + 1); }
  const text = await res.text();
  if (res.status === 403 || res.status === 401) throw new BestBuyError("Best Buy rejected the key, or its daily call limit is used up. Check BESTBUY_API_KEY (the key must be activated from the email Best Buy sends).", "key");
  if (res.status === 429) throw new BestBuyError("Best Buy says you're calling too fast. Try again in a minute.", "limit");
  if (!res.ok) throw new BestBuyError(`Best Buy error (${res.status}): ${text.replace(/\s+/g, " ").slice(0, 160)}`, "query");
  try { return JSON.parse(text); } catch { throw new BestBuyError("Best Buy sent a reply that isn't JSON.", "query"); }
}

export type SaleQuery = { page: number; pages: number; minCost: number; maxCost: number; minSave: number };
export type SaleResult = { items: BbItem[]; raw: number; total: number; totalPages: number; calls: number };

/** Products on sale right now, new condition, orderable online, with a UPC, in your price range, biggest discount first. */
export async function fetchSales(q: SaleQuery): Promise<SaleResult> {
  const key = process.env.BESTBUY_API_KEY;
  if (!key) throw new BestBuyError("Best Buy isn't connected. Add BESTBUY_API_KEY in Vercel (a free key from developer.bestbuy.com).", "no_key");
  const cond = `onSale=true&upc=*&condition=new&onlineAvailability=true&salePrice>=${Math.max(1, Math.floor(q.minCost))}&salePrice<=${Math.ceil(q.maxCost)}&dollarSavings>=${Math.max(1, Math.floor(q.minSave))}`;
  const items: BbItem[] = []; let raw = 0, total = 0, totalPages = 0, calls = 0;
  for (let p = q.page; p < q.page + q.pages; p++) {
    if (totalPages && p > totalPages) break;
    const qs = new URLSearchParams({ apiKey: key, format: "json", show: SHOW, pageSize: "100", page: String(p), sort: "percentSavings.dsc" });
    const j = await get(`${API}(${cond})?${qs}`); calls++;
    total = n(j.total) || total; totalPages = n(j.totalPages) || totalPages;
    const list: any[] = Array.isArray(j.products) ? j.products : [];
    raw += list.length;
    for (const x of list) { const it = toItem(x); if (it) items.push(it); }
    if (list.length < 100) break;
    await new Promise((r) => setTimeout(r, 250));   // the free key allows only a few calls a second
  }
  return { items, raw, total, totalPages, calls };
}

/** One product's current price and stock (for re-checking something you saved). */
export async function fetchSku(sku: string): Promise<BbItem | undefined> {
  const key = process.env.BESTBUY_API_KEY;
  if (!key) throw new BestBuyError("Best Buy isn't connected.", "no_key");
  const j = await get(`${API}/${encodeURIComponent(sku)}.json?${new URLSearchParams({ apiKey: key, show: SHOW })}`);
  return toItem(j);
}

const NOT_GOODS = /\b(gift ?card|e-?gift|digital (code|download)|download code|subscription|membership|game pass|geek squad|protection plan|installation|activation)\b/i;
/** Things a reseller can't ship from a box: skip them before spending any eBay calls. */
export const notShippable = (i: BbItem) => i.digital || NOT_GOODS.test(`${i.name} ${i.cat}`);

/**
 * Which Best Buy stores near this ZIP have this SKU in stock for pickup, right now (Best Buy: "near real time"). Stores that aren't listed don't have it.
 * This is the only fulfilment fact Best Buy's free API can prove; it has no delivery dates for shipping.
 */
export async function fetchPickup(sku: string, zip: string): Promise<PickupLookup> {
  const key = process.env.BESTBUY_API_KEY;
  if (!key) throw new BestBuyError("Best Buy isn't connected.", "no_key");
  const url = `https://api.bestbuy.com/v1/products/${encodeURIComponent(sku)}/stores.json?${new URLSearchParams({ postalCode: zip, apiKey: key })}`;
  let j: any;
  // the free key allows about 5 calls a second and Best Buy answers 403 when you go over, so one retry after a second tells a speed limit from a bad key
  try { j = await get(url); }
  catch (e) { if (e instanceof BestBuyError && e.code === "key") { await new Promise((r) => setTimeout(r, 1100)); j = await get(url); } else throw e; }
  const list: any[] = Array.isArray(j?.stores) ? j.stores : [];
  const stores = list.map((s) => ({
    id: String(s.storeID ?? s.storeId ?? ""), name: String(s.name ?? s.city ?? "store"), city: String(s.city ?? ""),
    distance: n(s.distance), lowStock: s.lowStock === true,
    minPickupHours: s.minPickupHours === undefined || s.minPickupHours === null || s.minPickupHours === "" ? undefined : n(s.minPickupHours),
  })).filter((s) => s.id);
  return { ispu: j?.ispuEligible !== false, stores };   // only an explicit "false" means Best Buy says pickup isn't offered for this item
}
