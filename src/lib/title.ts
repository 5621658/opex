import type { Product } from "./types";

// Cassini-friendly eBay titles, built only from words Amazon already gave us (nothing invented):
// brand first, product name next, no marketing filler or repeated words, whole phrases kept together, up to 80 characters.

const FLUFF = /\b(amazon'?s? choice|best seller|#1|new arrival|limited time|free shipping|hot sale)\b/gi;
const FILLER: RegExp[] = [
  /\b(?:perfect|great|ideal|best|ultimate|amazing|ideal)\s+(?:christmas |holiday |birthday |valentine'?s? )?gifts?\b[^,|;]*/gi,
  /\b(?:christmas|holiday|birthday|valentine'?s?|mother'?s|father'?s)\s+gifts?\b/gi,
  /\bgifts?\s+(?:for|idea)\b[^,|;]*/gi,
  /\b(?:newest|upgraded|updated|latest|improved|premium|deluxe|brand[- ]new)\b/gi,
  /\b(?:high|top|superior)[- ]quality\b/gi,
  /\b20(?:2[2-9])\s*(?:new|version|edition|model|upgrade[d]?)?\b/gi,
  /\b(?:look|wow|great deal|must have|hot)\b!*/gi,
];
const STOP_END = /^(for|with|and|&|or|the|a|an|in|of|to|by|on|-)$/i;
const stem = (w: string) => w.toLowerCase().replace(/['’]s$/, "").replace(/s$/, "");

const nz = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, "");

export function buildEbayTitle(p: Pick<Product, "title" | "brand"> & Partial<Pick<Product, "variations" | "specifics">>, max = 80): string {
  let t = p.title.replace(FLUFF, " ");
  for (const re of FILLER) t = t.replace(re, " ");
  t = t.replace(/[()\[\]{}*!@#~^]/g, " ").replace(/\s+/g, " ").trim();

  // keep the phrase structure: Amazon puts the product name first, then comma/dash separated features
  // a comma-separated chunk that is just this product's own color or size ("Black/Grey/Black", "10") is left out: each listing adds its own color
  const own = new Set<string>([...(p.variations ?? []).flatMap((v) => Object.values(v.attributes)), p.specifics?.Color ?? "", p.specifics?.Size ?? ""].map(nz).filter(Boolean));
  const segs = t.split(/\s*(?:,|\||;|\s[-–—]\s)\s*/).map((s) => s.trim()).filter((s, i) => s && (i === 0 || !own.has(nz(s))));
  const brand = p.brand.trim();
  const seen = new Set<string>();
  const out: string[] = [];
  let len = 0;
  const add = (w: string) => { out.push(w); len += (out.length > 1 ? 1 : 0) + w.length; };
  const brandWords = brand ? brand.split(/\s+/) : [];
  if (brand && !t.toLowerCase().startsWith(brand.toLowerCase())) { brandWords.forEach(add); brandWords.forEach((w) => seen.add(stem(w))); }

  outer: for (const seg of segs) {
    const words = seg.split(" ").filter((w) => {
      const s = stem(w);
      if (s.length > 2 && seen.has(s) && !/\d/.test(w) && !(brandWords.length === 0 && out.length === 0)) return false; // drop repeated words
      return true;
    });
    if (!words.length) continue;
    const need = words.join(" ").length + (out.length ? 1 : 0);
    if (len + need <= max) { words.forEach((w) => { add(w); seen.add(stem(w)); }); continue; }
    // does not fit whole: take words that fit, at most up to a sensible stopping point, then stop
    for (const w of words) {
      if (len + 1 + w.length > max) break outer;
      add(w); seen.add(stem(w));
    }
  }
  while (out.length && STOP_END.test(out[out.length - 1])) { len -= out[out.length - 1].length + 1; out.pop(); }
  let title = out.join(" ").replace(/[,\-–|:;/&]+$/, "").trim();
  if (!title) title = p.title.slice(0, max).trim();
  return title.slice(0, max).trim();
}

export type TitleNote = { ok: boolean; text: string };
/** Quick checks shown under the title. */
export function titleChecks(title: string, brand: string): TitleNote[] {
  const notes: TitleNote[] = [];
  const first = title.slice(0, 45);
  notes.push({ ok: !brand || title.toLowerCase().startsWith(brand.toLowerCase()), text: brand ? (title.toLowerCase().startsWith(brand.toLowerCase()) ? "Starts with the brand" : "Doesn't start with the brand") : "No brand set" });
  notes.push({ ok: title.length >= 55, text: title.length >= 55 ? `Uses ${title.length} of 80 characters` : `Only ${title.length} of 80 characters used: add searchable words (type, material, model)` });
  if (/[!*@#$%^~]|\b(look|wow|l@@k)\b/i.test(title)) notes.push({ ok: false, text: "Remove filler like Wow, Look, !!! or ***" });
  const words = title.toLowerCase().split(/\s+/).map(stem).filter((w) => w.length > 3);
  const dup = words.find((w, i) => words.indexOf(w) !== i);
  if (dup) notes.push({ ok: false, text: `"${dup}" appears twice` });
  notes.push({ ok: true, text: `Phones show about: “${first}${title.length > 45 ? "…" : ""}”` });
  return notes;
}
