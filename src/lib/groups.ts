import type { Product, Variation } from "./types";

// Axes whose values change the SIZE/quantity of the item, not how it looks. Photos and listings follow the other axes.
export const SIZE_LIKE = /size|count|pack|ounce|\boz\b|capacity|length|width|height|quantity|volume|weight/i;

export type Listing = {
  key: string;
  look: Record<string, string>;     // e.g. { Color: "Black" }, shared by every variation in this listing
  sizeAxes: string[];               // axes that become eBay variations inside this listing, e.g. ["Size"]
  variations: Variation[];          // the children; length 1 means a plain single-item listing
};

/** One eBay listing per color (look-axes combination); sizes inside it are the variations. */
export function groupListings(p: Product): Listing[] {
  const vars = p.variations.filter((v) => p.variationAxes.every((a) => v.attributes[a]));
  if (vars.length < 2 || !p.variationAxes.length) return [{ key: "main", look: {}, sizeAxes: [], variations: [] }];
  const lookAxes = p.variationAxes.filter((a) => !SIZE_LIKE.test(a));
  const sizeAxes = p.variationAxes.filter((a) => SIZE_LIKE.test(a));
  const map = new Map<string, Listing>();
  for (const v of vars) {
    const look: Record<string, string> = {}; for (const a of lookAxes) look[a] = v.attributes[a];
    const key = lookAxes.map((a) => look[a]).join("|") || "all";
    if (!map.has(key)) map.set(key, { key, look, sizeAxes, variations: [] });
    map.get(key)!.variations.push(v);
  }
  return [...map.values()];
}
