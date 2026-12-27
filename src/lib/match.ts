/**
 * Is this eBay listing the SAME item as the Amazon one? Titles lie by omission, so the rule is: any difference on something that matters rejects the listing,
 * and whatever passes still has to be confirmed by you from the two photos. Pure logic, no network.
 */
import { multipackOf, packRatio } from "./discover";

const norm = (s: string) => s.toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9.\s/+&-]/g, " ").replace(/\s+/g, " ").trim();
const words = (s: string) => norm(s).split(/[\s/+&,]+/).map((w) => w.replace(/^[.-]+|[.-]+$/g, "")).filter(Boolean);
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Words that describe a kind of thing and can't be a brand or tell two designs apart. */
const FILLER = new Set(("the a an and or for with of in on to by from new brand original genuine official licensed compatible portable premium upgraded upgrade latest version " +
  "case cases carrying carry travel bag pouch cover covers protective protector holder stand storage accessories accessory kit set pack bundle shell skin hard soft slim " +
  "game games card cards console system controller nintendo switch oled lite sony playstation ps4 ps5 xbox microsoft apple iphone ipad samsung galaxy " +
  "inch inches large small mini pro max plus kids adults men women boys girls gift gifts fits fit more other black white red blue green pink gray grey silver gold purple " +
  "yellow orange brown beige navy clear transparent multicolor color colors wireless wired usb charging charger cable adapter 2024 2025 2026 2027 model design style").split(" "));
/** AliExpress titles rarely start with a brand, so there a brand only counts when it is one of these. */
const KNOWN = ["deli", "shuttle art", "lineon", "succebuy", "vevor", "xiaomi", "baseus", "ugreen", "anker", "essager", "lenovo", "logitech", "8bitdo", "gamesir", "hori", "powera", "tomtoc", "casio", "apple", "samsung", "sony", "jbl", "nintendo", "crayola", "sharpie", "pilot", "zebra", "staedtler", "faber-castell"];
export const knownBrand = (title: string) => { const t = ` ${norm(title).slice(0, 60)} `; return KNOWN.find((b) => t.startsWith(` ${b} `)) ?? ""; };
const COLORS = ["black", "white", "red", "blue", "green", "pink", "gray", "silver", "gold", "purple", "yellow", "orange", "brown", "beige", "navy", "teal", "turquoise", "clear"];
const THEMES = ["mario", "zelda", "pikachu", "pokemon", "kirby", "splatoon", "sonic", "animal crossing", "minecraft", "stitch", "hello kitty", "kuromi", "spiderman", "spider-man", "marvel", "star wars", "disney", "donkey kong", "yoshi", "luigi", "peach", "bowser", "metroid", "fortnite", "harry potter", "batman", "eevee", "gengar", "snorlax", "anime", "camo", "galaxy print", "marble", "floral"];
const DEVICES: [string, RegExp][] = [
  ["Switch 2", /switch\s?2\b/], ["Switch Lite", /\blite\b/], ["Switch OLED", /\boled\b/], ["PS5", /\bps5\b|playstation\s?5/], ["PS4", /\bps4\b|playstation\s?4/],
  ["Xbox Series", /xbox series|series [xs]\b/], ["Xbox One", /xbox one/], ["Steam Deck", /steam deck/], ["ROG Ally", /rog ally/],
];
const GRADES = ["pro", "max", "plus", "mini", "ultra", "xl", "deluxe", "collector", "collectors", "limited", "special", "bundle"];
const BAD_CONDITION = /\b(used|pre-?owned|open box|refurbished|renewed|for parts|broken|empty box|box only|case only|manual only|no console|no game|read description|custom)\b/i;

/** A model number: letters and digits together, or a long hyphenated code. Sizes and device names don't count. */
export function modelsIn(title: string): string[] {
  return words(title).filter((t) => /^(?=.*[a-z])(?=.*\d)[a-z0-9-]{4,}$/.test(t) && (t.match(/\d/g)?.length ?? 0) >= 2
    && !/^\d+(\.\d+)?-?(oz|ml|l|lb|g|kg|gb|tb|mah|w|v|mm|cm|inch|in|ft|pack|packs|pk|pcs?|pc|count|ct|k|p|hz|x)$/.test(t) && !/^(usb|hdmi|ps|xbox|wifi|bt)\d/.test(t) && !/^\d+(\.\d+)?x\d+(\.\d+)?/.test(t)).map(squash);
}

/** The brand, when the title starts with one. Empty when it starts with a description ("Carrying Case for..."). */
export function brandOf(title: string): string {
  const w = words(title); const first = w[0] ?? "";
  if (!first || FILLER.has(first) || /^\d/.test(first) || THEMES.includes(first) || first.length < 2) return "";
  return first;
}

const UNIT: Record<string, string> = { oz: "oz", ounce: "oz", ounces: "oz", ml: "ml", l: "l", liter: "l", lb: "lb", lbs: "lb", gb: "gb", tb: "tb", mah: "mah", w: "w", watt: "w", watts: "w", v: "v", mm: "mm", cm: "cm", inch: "in", inches: "in", in: "in", ft: "ft", feet: "ft", game: "game slots", games: "game slots", count: "pieces", ct: "pieces", pcs: "pieces", pc: "pieces", pieces: "pieces", colors: "colors", colours: "colors", color: "colors", tiers: "tiers", tier: "tiers", pages: "pages" };
/** "16oz", "10 inch", "24 game cards" → unit → the numbers given in that unit. */
export function measures(title: string): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  for (const m of norm(title).replace(/\d+(?:\.\d+)?\s?x\s?\d+(?:\.\d+)?(?:\s?(?:inch(?:es)?|in|cm|mm|ft))?\b/g, " ").matchAll(/(\d+(?:\.\d+)?)[\s-]?(ounces?|oz|ml|liter|l|lbs?|gb|tb|mah|watts?|w|v|mm|cm|inch(?:es)?|in|feet|ft|games?|count|ct|pcs?|pieces|colou?rs?|tiers?|pages)\b/g)) {
    const u = UNIT[m[2]]; if (!u) continue; (out.get(u) ?? out.set(u, new Set()).get(u)!).add(Number(m[1]));
  }
  return out;
}

/** "24x18" and "18 x 24" are the same board; "36x24" is another. */
const dims = (s: string) => [...s.matchAll(/(\d+(?:\.\d+)?)\s?(?:x|×|\*)\s?(\d+(?:\.\d+)?)/g)].map((m) => [Number(m[1]), Number(m[2])].sort((a, b) => a - b).join("x"));
/** Numbers standing on their own (a count of pens, a capacity written without a unit). */
const counts = (s: string) => new Set([...s.matchAll(/(?<![\w.\/-])(\d{1,4})(?![\w.\/-])/g)].map((m) => Number(m[1])).filter((n) => n >= 2 && !(n >= 2020 && n <= 2030)));
const found = (list: string[], s: string) => list.filter((x) => new RegExp(`\\b${x}\\b`).test(s));
const devices = (s: string) => DEVICES.filter(([, re]) => re.test(s)).map(([n]) => n);
/** Words specific to this item (design name, product line), used to measure how much of the Amazon item the eBay title really describes. */
export function keyWords(title: string): string[] {
  return [...new Set(words(title).filter((w) => w.length >= 3 && !FILLER.has(w) && !/^\d+$/.test(w)))].slice(0, 12);
}

export type Verdict = { ok: boolean; why: string; strong: boolean; score: number; unsure: string[] };
const no = (why: string): Verdict => ({ ok: false, why, strong: false, score: 0, unsure: [] });

export function judge(amazon: string, ebay: string, loose = false): Verdict {
  const a = norm(amazon).replace(/\bgrey\b/g, "gray"), e = norm(ebay).replace(/\bgrey\b/g, "gray");
  const bad = e.match(BAD_CONDITION); if (bad && !BAD_CONDITION.test(a)) return no(`eBay's title says "${bad[0]}"`);
  const brand = loose ? knownBrand(amazon) : brandOf(amazon); const es = squash(ebay);
  if (brand && !es.includes(squash(brand))) return no(`Brand "${brand}" isn't in eBay's title`);
  const am = modelsIn(amazon), em = modelsIn(ebay);
  if (am.length && !am.some((m) => es.includes(m))) return no(em.length ? `Model number differs (${am[0].toUpperCase()} vs ${em[0].toUpperCase()})` : `Model number ${am[0].toUpperCase()} isn't in eBay's title`);
  if (packRatio(ebay, amazon) !== 1 || (multipackOf(amazon) ?? 1) !== (multipackOf(ebay) ?? multipackOf(amazon) ?? 1)) return no("Different pack size");
  const ma = measures(amazon), me = measures(ebay); const unsure: string[] = [];
  for (const [u, va] of ma) { const ve = me.get(u); if (!ve) { unsure.push(`size (${[...va][0]} ${u})`); continue; } if (![...ve].some((x) => va.has(x))) return no(`Size differs: ${[...va][0]} vs ${[...ve][0]} ${u}`); }
  const sa = dims(amazon.toLowerCase()), se = dims(ebay.toLowerCase());
  if (sa.length && se.length && !se.some((d) => sa.includes(d))) return no(`Size differs: ${sa[0]} vs ${se[0]}`);
  if (sa.length && !se.length) unsure.push(`size (${sa[0]})`);
  if (loose) {
    const na = counts(a), ne = counts(e);
    if (na.size && ne.size && ![...ne].some((n) => na.has(n))) return no(`Numbers differ: ${[...na][0]} vs ${[...ne][0]}`);
    if (na.size && !ne.size) unsure.push(`count (${[...na][0]})`);
    if (!brand) unsure.push("no brand to check");
  }
  const da = devices(a), de = devices(e);
  const onlyA = da.filter((d) => !de.includes(d)), onlyE = de.filter((d) => !da.includes(d));
  if (onlyE.length) return no(`eBay's is for ${onlyE.join("/")}, Amazon's doesn't say so`);
  if (onlyA.some((d) => d !== "Switch OLED")) return no(`eBay's doesn't say ${onlyA.join("/")}`);
  if (onlyA.length) unsure.push("OLED fit");
  const ta = found(THEMES, a), te = found(THEMES, e);
  const theme = [...te.filter((t) => !ta.includes(t)), ...ta.filter((t) => !te.includes(t))];
  if (theme.length) return no(`Different design: "${theme[0]}" is only on one of them`);
  const ca = found(COLORS, a), ce = found(COLORS, e);
  if (ca.length && ce.length && !ce.some((c) => ca.includes(c))) return no(`Color differs: ${ca.join("/")} vs ${ce.join("/")}`);
  if (ce.length && !ca.length) unsure.push(`color (eBay says ${ce[0]})`);
  if (ca.length && !ce.length) unsure.push(`color (${ca[0]})`);
  const ga = found(GRADES, a), ge = found(GRADES, e);
  const grade = [...ge.filter((g) => !ga.includes(g)), ...ga.filter((g) => !ge.includes(g))];
  if (grade.length) return no(`Version differs: "${grade[0]}" is only on one of them`);
  const key = keyWords(amazon).filter((w) => w !== brand); const ew = new Set(words(ebay));
  const share = (list: string[]) => (list.length ? list.filter((w) => ew.has(w) || es.includes(squash(w))).length / list.length : 0);
  // plenty of titles are all everyday words ("tomtoc Slim Protective Case..."): then compare the whole title instead
  const plain = key.length < 2; const score = plain ? share([...new Set(words(amazon).filter((w) => w.length >= 3 && !["for", "with", "and", "the"].includes(w)))].slice(0, 12)) : share(key);
  if (score < (am.length ? 0.15 : loose && !brand ? 0.5 : plain && !brand ? 0.6 : 0.4)) return no("Too few of the same words");
  return { ok: true, why: "", strong: !!brand && (am.length > 0 || score >= 0.7) && !unsure.length, score, unsure };
}

/** eBay needs every search word to match, so ask with few, telling words first and fall back to fewer. */
export function queries(title: string, loose = false): string[] {
  const brand = loose ? knownBrand(title) : brandOf(title), models = modelsIn(title);
  const head = title.split(/[,(\[|]| - /)[0];
  const w = words(head.length > 25 ? head : title).filter((x) => !["for", "with", "and", "the", "of"].includes(x));
  const list = [models.length ? [brand, models[0]].filter(Boolean).join(" ") : "", w.slice(0, 7).join(" "), [brand, ...keyWords(title).filter((x) => x !== brand).slice(0, 2), ...devices(norm(title)).slice(0, 1).map((d) => d.toLowerCase())].filter(Boolean).join(" ")];
  if (loose) list.splice(1, 0, w.slice(0, 5).join(" "));
  return [...new Set(list.filter((q) => q.length >= 5))].slice(0, loose ? 4 : 3);
}
