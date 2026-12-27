/**
 * Turns a copied Amazon search page (Ctrl+A, Ctrl+C) into clean listings. Runs in the browser only; nothing here talks to Amazon.
 * The clipboard carries two versions of the page. The HTML one keeps product links and photos, so it is used when present; the plain text one is the fallback.
 */
import { arrivalDays } from "./delivery";

export type PasteItem = {
  asin: string;            // "" when only plain text was pasted
  title: string; price: number; url: string; image: string;
  days?: number; delivery: string; bought: number; coupon: string; minOrder: number; lowStock: string;
  store?: "aliexpress";    // unset = Amazon
  id?: string;             // AliExpress item number, when the paste had links
  fastest?: boolean;       // the date is only the best case, not a promise
  promo?: string;          // the price is a special offer that may not repeat
  options?: string;        // one listing, several sizes/counts: the price could be for any of them
};

const ASIN_IN_URL = /(?:\/|%2F)(?:dp|gp(?:\/|%2F)product)(?:\/|%2F)([A-Z0-9]{10})(?![A-Z0-9])/i;
const MONEY = /\$\s?(\d{1,3}(?:,\d{3})*|\d+)(?:\s*\.\s*|\s*\n\s*)(\d{2})(?!\d)/g;
const clean = (s: string) => s.replace(/[\u00a0\u200b-\u200f\u202a-\u202e]/g, " ").replace(/[ \t]+/g, " ").trim();
const searchUrl = (t: string) => `https://www.amazon.com/s?k=${encodeURIComponent(t.slice(0, 80))}`;

/** The price you'd pay: the first one that isn't a struck-through, unit, coupon or used-offer price. 0 when there isn't one. */
export function priceIn(text: string): number {
  for (const m of text.matchAll(MONEY)) {
    const before = text.slice(Math.max(0, m.index! - 28), m.index!); const after = text.slice(m.index! + m[0].length, m.index! + m[0].length + 30);
    if (/(list|typical|was|limited time deal price was)\s*(price)?\s*:?\s*(\$[\d.,]+)?\s*$/i.test(before)) continue;
    if (/(save|extra)\s*$/i.test(before) || /\($/.test(before.trim()) || /^\s*(\/|off\b|with coupon|delivery|shipping)/i.test(after)) continue;
    if (/no featured offers|more buying choices/i.test(text.slice(Math.max(0, m.index! - 80), m.index!))) return 0;
    return Number(`${m[1].replace(/,/g, "")}.${m[2]}`);
  }
  return 0;
}

/** Delivery date, coupon, sales badge and stock warning from the text of one listing. */
export function extras(text: string, now: number) {
  const lines = text.replace(/\bovernight\b/gi, "tomorrow").split("\n").map(clean).filter(Boolean);
  // "Delivery Tue, Dec 29" / "FREE delivery Tomorrow". The date sometimes lands on the next line.
  const found: { line: string; fastest: boolean }[] = [];
  lines.forEach((l, i) => { if (/\bdelivery\b|\barrives\b/i.test(l)) found.push({ line: arrivalDays(l, now) === undefined && lines[i + 1] ? `${l} ${lines[i + 1]}` : l, fastest: /fastest|prime members get/i.test(l) }); });
  // the standard (free) date is what you get without paying extra, so it wins over the "fastest" one
  const use = [...found.filter((f) => !f.fastest), ...found.filter((f) => f.fastest)].find((f) => arrivalDays(f.line, now) !== undefined);
  const days = use ? arrivalDays(use.line.replace(/order within[^.]*$/i, ""), now) : undefined;
  const b = text.match(/([\d.,]+)\s*([KkMm])?\+?\s*bought in past month/);
  const bought = b ? Math.round(Number(b[1].replace(/,/g, "")) * (/k/i.test(b[2] ?? "") ? 1000 : /m/i.test(b[2] ?? "") ? 1e6 : 1)) : 0;
  const coupon = clean(text.match(/(?:save|extra)\s+(?:\$[\d.]+|\d+%)[^\n]{0,20}coupon|(?:\$[\d.]+|\d+%)\s+(?:off )?coupon[^\n]{0,20}/i)?.[0] ?? "");
  const minOrder = Number(use?.line.match(/on \$(\d+) of (?:items|qualifying)/i)?.[1] ?? 0);
  const lowStock = clean(text.match(/only \d+ left in stock[^\n]{0,20}/i)?.[0] ?? "");
  return { days, delivery: use ? use.line.slice(0, 110) : "", bought, coupon, minOrder, lowStock };
}

const BLOCK = new Set(["DIV", "P", "LI", "UL", "OL", "H1", "H2", "H3", "H4", "H5", "TR", "TABLE", "SECTION", "ARTICLE", "BR"]);
/** Element text with line breaks where the page had separate blocks (textContent alone glues everything together). */
function textOf(el: Node): string {
  if (el.nodeType === 3) return (el.textContent ?? "").replace(/\s+/g, " ");
  if (el.nodeType !== 1) return "";
  const tag = (el as Element).tagName; if (tag === "SCRIPT" || tag === "STYLE") return "";
  const inner = Array.from(el.childNodes).map(textOf).join("");
  return BLOCK.has(tag) ? `\n${inner}\n` : inner;
}

const NOT_TITLE = /^(sponsored|overall pick|best seller|amazon's choice|limited time deal|add to cart|see options|\$|free delivery|delivery|or fastest|list:|typical|save |options:|\+|[\d.]+ out of 5|[\d.,]+k?\+? bought|small business|more buying|no featured|leave ad feedback|results\b|check each product)/i;
const titleLike = (s: string) => s.length >= 20 && s.length <= 400 && /[a-z]{3}/i.test(s) && !NOT_TITLE.test(s) && !/^[\d.,()\s]+$/.test(s);

function asinOf(a: Element): string {
  const href = a.getAttribute("href") ?? "";
  return href.match(ASIN_IN_URL)?.[1]?.toUpperCase() ?? "";
}

export function parseHtml(doc: Document, now = Date.now()): PasteItem[] {
  const links = Array.from(doc.querySelectorAll("a[href]")).map((a) => ({ a, asin: asinOf(a) })).filter((x) => x.asin);
  // how many different products sit under each element: a listing's box is the biggest element that holds only its own product
  // (only title links count: a listing's color swatches link to other products and would cut its box in half)
  const named = links.filter((l) => titleLike(clean(l.a.textContent ?? "")));
  const under = new Map<Element, Set<string>>();
  for (const { a, asin } of named.length ? named : links) for (let el: Element | null = a; el; el = el.parentElement) { const s = under.get(el) ?? new Set<string>(); s.add(asin); under.set(el, s); }
  const out = new Map<string, PasteItem>();
  for (const { a, asin } of named.length ? named : links) {
    if (out.has(asin)) continue;
    let box: Element = a;
    while (box.parentElement && box.parentElement.tagName !== "BODY" && (under.get(box.parentElement)?.size ?? 0) === 1) box = box.parentElement;
    const text = textOf(box).split("\n").map(clean).filter(Boolean).join("\n");
    const price = priceIn(text); if (!price) continue;
    const names = [
      ...Array.from(box.querySelectorAll("h2, h3")).map((h) => clean(h.textContent ?? "")),
      ...named.filter((l) => l.asin === asin).map((l) => clean(l.a.textContent ?? "")),
      ...Array.from(box.querySelectorAll("img[alt]")).map((i) => clean(i.getAttribute("alt") ?? "").replace(/^sponsored ad\s*[-–]\s*/i, "")),
    ].filter(titleLike);
    let title = names.sort((x, y) => y.length - x.length)[0] ?? text.split("\n").filter(titleLike)[0] ?? "";
    // some pages show the brand on its own line above the title
    const brandLine = Array.from(box.querySelectorAll("h2")).map((h) => clean(h.textContent ?? "")).find((t) => t && t.length < 25 && !NOT_TITLE.test(t));
    if (brandLine && title && !title.toLowerCase().startsWith(brandLine.toLowerCase())) title = `${brandLine} ${title}`;
    title = title.replace(/^sponsored (ad )?[-–]?\s*/i, "");
    if (!title) continue;
    const image = Array.from(box.querySelectorAll("img[src]")).map((i) => i.getAttribute("src") ?? "").find((s) => /^https:\/\/(m\.media-amazon\.com|images-na\.ssl-images-amazon\.com)\/images\/I\//.test(s)) ?? "";
    out.set(asin, { asin, title: title.slice(0, 300), price, url: `https://www.amazon.com/dp/${asin}`, image, ...extras(text, now) });
  }
  return [...out.values()];
}

/** Plain text only: every listing ends in "Add to cart" or "See options", so split there. No links or photos in this form. */
export function parseText(text: string, now = Date.now()): PasteItem[] {
  const lines = text.split(/\r?\n/).map(clean).filter(Boolean);
  const chunks: string[][] = [[]];
  for (const l of lines) { if (/^(add to cart|see options)$/i.test(l)) chunks.push([]); else chunks[chunks.length - 1].push(l); }
  chunks.pop();   // whatever follows the last button is the page footer
  const out = new Map<string, PasteItem>();
  for (const c of chunks) {
    const rating = c.findIndex((l) => /out of 5 stars|^\d\.\d\s*\(?[\d.,Kk]+\)?$/.test(l));
    const firstPrice = c.findIndex((l) => /\$\s?\d/.test(l));
    const end = rating >= 0 ? rating : firstPrice; if (end < 0) continue;
    const before = c.slice(0, end); const names = before.filter(titleLike);
    let title = names[names.length - 1] ?? ""; if (!title) continue;
    const i = before.lastIndexOf(title); const above = before[i - 1] ?? "";
    if (above && above.length < 25 && /^[A-Z][\w&' .-]+$/.test(above) && !NOT_TITLE.test(above)) title = `${above} ${title}`;
    const body = c.slice(end).join("\n"); const price = priceIn(body); if (!price) continue;
    const key = title.toLowerCase();
    if (!out.has(key)) out.set(key, { asin: "", title: title.slice(0, 300), price, url: searchUrl(title), image: "", ...extras(body, now) });
  }
  return [...out.values()];
}

// ---------------- AliExpress ----------------
// The page text is read line by line: title, (category, "8 sold", rating), price printed twice ("$18.89$18.89"), then offer and delivery lines.
// Single prices belong to the "similar item" pop-ups and your cart sidebar, so they are ignored.
const DOUBLE = /^\$\s?([\d,]+\.\d{2})\s*\$\s?\1$/;
const SINGLE = /^\$\s?([\d,]+\.\d{2})$/;
const ALI_SKIP = /^([\d.,]+[KkMm]?\+? sold|\d(\.\d)?|\([\d.,Kk]+\+?\)|[^,·]{2,30} · [^,·]{2,30}|choice|local\+?|bundle deals|welcome deal|super ?deals|sale|new|top selling)$/i;
const OPTIONS = /\b\d+(?:\s*\/\s*\d+)+\s*-?\s*(?:pcs?|pack|count|colou?rs?|sets?|inch|cm|gb)\b|multi[- ]?sizes?|size options|various sizes|multiple options/i;

export function parseAliText(text: string, now = Date.now()): PasteItem[] {
  const lines = text.split(/\r?\n/).map((l) => clean(l).replace(/ {2,}/g, " ")).filter(Boolean);
  let at = lines.map((l, i) => (DOUBLE.test(l) ? i : -1)).filter((i) => i >= 0);
  if (!at.length) at = lines.map((l, i) => (SINGLE.test(l) && !/^only \d+ left/i.test(lines[i - 1] ?? "") && lines.slice(i + 1, i + 7).some((x) => /delivery|free shipping/i.test(x)) ? i : -1)).filter((i) => i >= 0);
  const out = new Map<string, PasteItem>();
  at.forEach((p, n) => {
    let j = p - 1; while (j >= 0 && ALI_SKIP.test(lines[j])) j--;
    const title = lines[j] ?? "";
    if (title.length < 10 || /^\$|saved$|delivery|shipping|similar item|returning shoppers|lowest price|no interest/i.test(title)) return;
    const after = lines.slice(p + 1, Math.min(p + 12, at[n + 1] ?? lines.length));
    const stop = after.findIndex((l) => /^(best similar item|similar items|only \d+ left)$/i.test(l) || SINGLE.test(l));
    const own = stop >= 0 ? after.slice(0, stop) : after;
    const dated = own.filter((l) => /delivery|arrives/i.test(l) && arrivalDays(l, now) !== undefined);
    const line = dated.find((l) => !/fastest/i.test(l)) ?? dated[0];
    const fee = own.join("\n").match(/shipping:?\s*\$([\d.]+)|\$([\d.]+)\s+shipping/i);
    const price = Number(lines[p].match(/[\d,]+\.\d{2}/)![0].replace(/,/g, "")) + Number(fee?.[1] ?? fee?.[2] ?? 0);
    const sold = lines.slice(j + 1, p).join("\n").match(/([\d.,]+)\s*([KkMm])?\+? sold/);
    const minOrder = Number(own.join(" ").match(/free shipping (?:on )?(?:orders )?over \$(\d+)/i)?.[1] ?? 0);
    const item: PasteItem = {
      store: "aliexpress", asin: "", title: title.slice(0, 300), price: Math.round(price * 100) / 100, image: "",
      url: `https://www.aliexpress.com/wholesale?SearchText=${encodeURIComponent(title.slice(0, 80))}`,
      days: line ? arrivalDays(line, now) : undefined, delivery: line?.slice(0, 110) ?? "", fastest: !!line && /fastest/i.test(line),
      bought: sold ? Math.round(Number(sold[1].replace(/,/g, "")) * (/k/i.test(sold[2] ?? "") ? 1000 : /m/i.test(sold[2] ?? "") ? 1e6 : 1)) : 0,
      coupon: "", minOrder, lowStock: "",
      promo: own.find((l) => /returning shoppers|new shoppers|welcome deal|\bsaved$/i.test(l)) ?? "",
      options: title.match(OPTIONS)?.[0] ?? "",
    };
    if (item.price > 0 && !out.has(title.toLowerCase())) out.set(title.toLowerCase(), item);
  });
  return [...out.values()];
}

const ALI_ITEM = /\/item\/(\d{8,20})\.html/;
const bare = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
/** The copied HTML adds what the text can't carry: each product's own link and photo, matched back by title. */
export function addAliLinks(items: PasteItem[], doc: Document): PasteItem[] {
  const by = new Map<string, { text: string; image: string; host: string }>();
  for (const a of Array.from(doc.querySelectorAll("a[href]"))) {
    const href = a.getAttribute("href") ?? ""; const id = href.match(ALI_ITEM)?.[1]; if (!id) continue;
    const e = by.get(id) ?? { text: "", image: "", host: /aliexpress\.us/i.test(href) ? "www.aliexpress.us" : "www.aliexpress.com" };
    e.text += ` ${bare(a.textContent ?? "")} ${Array.from(a.querySelectorAll("img[alt]")).map((i) => bare(i.getAttribute("alt") ?? "")).join(" ")}`;
    if (!e.image) for (const img of Array.from(a.querySelectorAll("img[src]"))) {
      let src = img.getAttribute("src") ?? ""; if (src.startsWith("//")) src = `https:${src}`;
      // the first large picture is the product; tiny badges and icons are PNGs with their size in the name
      if (/^https:\/\/[\w.-]+\.(alicdn\.com|aliexpress-media\.com)\/kf\//.test(src) && !/\/\d{1,2}x\d{1,2}\.png/i.test(src)) { e.image = src; break; }
    }
    by.set(id, e);
  }
  const used = new Set<string>();
  return items.map((it) => {
    const want = bare(it.title).slice(0, 60);
    const hit = [...by].find(([id, e]) => !used.has(id) && e.text.includes(want));
    if (!hit) return it;
    used.add(hit[0]);
    return { ...it, id: hit[0], url: `https://${hit[1].host}/item/${hit[0]}.html`, image: hit[1].image };
  });
}

export function readPaste(html: string, text: string, now = Date.now()): PasteItem[] {
  if (/\baliexpress\b/i.test(text) && !/^add to cart$/im.test(text) || /aliexpress\.(com|us)\/item\//i.test(html)) {
    const items = parseAliText(text, now);
    return html && items.length ? addAliLinks(items, new DOMParser().parseFromString(html, "text/html")) : items;
  }
  const fromHtml = html ? parseHtml(new DOMParser().parseFromString(html, "text/html"), now) : [];
  const fromText = text ? parseText(text, now) : [];
  return fromHtml.length >= fromText.length * 0.5 && fromHtml.length ? fromHtml : fromText;
}

export const keyOfItem = (i: PasteItem) => i.asin || (i.store ? `ali:${i.title.toLowerCase().slice(0, 90)}` : i.title.toLowerCase().slice(0, 80));
