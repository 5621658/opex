import type { Product } from "./types";

export type AspectDef = { name: string; required: boolean; recommended?: boolean; selectionOnly?: boolean; values: string[]; freeText?: boolean; multi?: boolean };

const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, "");
const clean = (t: string) => t.replace(/\s+/g, " ").replace(/^[\s:,;\-–]+|[\s:,;\-–]+$/g, "").trim();
const BAD = /^(other|does not apply|n\/a|na|none|unbranded|not specified|no|yes)$/i;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

type Syn = [RegExp, string[]]; // pattern in Amazon text -> eBay value alternatives, best first

const MATERIAL: Syn[] = [
  [/\b(?:faux|artificial|synthetic|vegan|imitation|man-?made)[ -]leather\b|\bpu\b|\bpolyurethane\b|\bpleather\b/i, ["Faux Leather", "Synthetic Leather", "Synthetic", "Manmade Materials", "Man-Made", "Vegan Leather"]],
  [/\b(?:faux|artificial|synthetic)[ -]fur\b/i, ["Faux Fur", "Synthetic", "Fur"]],
  [/\bplush\b|\bfleece\b|\bsherpa\b/i, ["Fleece", "Faux Fur", "Plush", "Synthetic"]],
  [/\b(?:micro ?suede|faux[ -]suede)\b/i, ["Faux Suede", "Suede", "Synthetic"]],
  [/\bsuede\b/i, ["Suede", "Leather"]],
  [/(?<!faux |artificial |synthetic |vegan |imitation |pu )\bleather\b/i, ["Leather"]],
  [/\bcanvas\b/i, ["Canvas", "Fabric", "Textile"]],
  [/\bmesh\b/i, ["Mesh", "Fabric", "Textile"]],
  [/\bknit(?:ted)?\b/i, ["Knit", "Fabric", "Textile"]],
  [/\bnylon\b/i, ["Nylon", "Fabric", "Textile"]],
  [/\bpolyester\b/i, ["Polyester", "Fabric", "Textile"]],
  [/\bcotton\b/i, ["Cotton", "Fabric", "Textile"]],
  [/\bwool\b/i, ["Wool"]],
  [/\boxford\b|\bcloth\b|\bfabric\b|\btextile\b/i, ["Fabric", "Textile"]],
  [/\brubber\b|\btpr\b|\btpu\b|\bthermoplastic\b|\belastomer/i, ["Rubber", "Thermoplastic Rubber", "TPR", "Synthetic", "Thermoplastic Elastomer"]],
  [/\beva\b/i, ["EVA", "Foam", "Synthetic"]],
  [/\bfoam\b|\bmemory foam\b/i, ["Foam", "Memory Foam", "Synthetic"]],
  [/\bpvc\b/i, ["PVC", "Synthetic"]],
  [/\bfur\b/i, ["Fur", "Faux Fur"]],
];
const CLOSURE: Syn[] = [
  [/lace[- ]?up|\blaces?\b|\blacing\b/i, ["Lace Up", "Lace-Up", "Laced", "Laces"]],
  [/\bzip(?:per)?\b/i, ["Zip", "Zipper", "Zip-Up", "Side Zip"]],
  [/slip[- ]?on|pull[- ]?on/i, ["Slip On", "Pull On", "Pull-On", "Slip-On"]],
  [/\bbuckle\b/i, ["Buckle"]],
  [/velcro|hook (?:and|&) loop/i, ["Hook & Loop", "Hook and Loop", "Velcro"]],
];
const SEASON: Syn[] = [
  [/all[- ]season/i, ["All Seasons", "All Season"]], [/winter|snow/i, ["Winter"]], [/summer/i, ["Summer"]], [/fall|autumn/i, ["Fall", "Autumn"]], [/spring/i, ["Spring"]],
];
const DEPT: Syn[] = [
  [/\b(?:women'?s?|womens|ladies|female)\b/i, ["Women", "Women's"]], [/\bgirls?\b/i, ["Girls"]], [/\bboys?\b/i, ["Boys"]],
  [/\bmen'?s?\b|\bmens\b|\bmale\b/i, ["Men", "Men's"]], [/\bunisex\b/i, ["Unisex Adult", "Unisex"]], [/\bkids?\b|\bchildren/i, ["Unisex Kids", "Kids"]],
];
const TOE: Syn[] = [
  [/round/i, ["Round Toe", "Round"]], [/point(?:ed|y)/i, ["Pointed Toe", "Pointed"]], [/square/i, ["Square Toe", "Square"]],
  [/almond/i, ["Almond Toe", "Almond"]], [/open/i, ["Open Toe", "Open"]], [/closed/i, ["Closed Toe", "Closed"]],
];
const SHAFT: Syn[] = [
  [/over[- ]the[- ]knee|thigh/i, ["Over the Knee", "Thigh-High", "Thigh High"]], [/knee/i, ["Knee-High", "Knee High", "Knee"]],
  [/mid[- ]?calf/i, ["Mid-Calf", "Mid Calf"]], [/ankle|bootie|short/i, ["Ankle", "Ankle-High", "Bootie"]],
];

function findAllowed(a: AspectDef, alts: string[]): string | undefined {
  const byNorm = new Map(a.values.map((v) => [norm(v), v]));
  for (const alt of alts) { const hit = byNorm.get(norm(alt)); if (hit) return hit; }
  return undefined;
}

/** Turn text from Amazon into a value eBay accepts for this aspect, or undefined (never invent). */
function toAllowed(a: AspectDef, raw: string, syn: Syn[] = [], opts: { mixed?: boolean; maxLen?: number } = {}): string | undefined {
  const r = clean(raw); if (!r || r.length > (opts.maxLen ?? 120) || BAD.test(r)) return undefined;
  const free = a.freeText || !a.values.length;
  if (free) return r.length <= 65 ? r : undefined;
  const n = norm(r);
  const exact = a.values.find((v) => norm(v) === n); if (exact) return exact;
  // synonyms, ordered by where they appear in the text
  const hits = syn.map(([re, alts]) => ({ i: r.search(re), alts })).filter((h) => h.i >= 0).sort((x, y) => x.i - y.i);
  const found = [...new Set(hits.map((h) => findAllowed(a, h.alts)).filter((x): x is string => !!x))];
  if (found.length > 1 && opts.mixed) { const mixed = a.values.find((v) => /^mixed materials?$|^multi-?material/i.test(v)); if (mixed) return mixed; }
  if (found.length) return found[0];
  // an allowed value inside the text (longest wins): "Snow Boot" -> "Snow"
  const inside = a.values.filter((v) => norm(v).length >= 3 && !BAD.test(v) && n.includes(norm(v))).sort((x, y) => norm(y).length - norm(x).length)[0];
  return inside;
}

/** First allowed value that appears as a whole word in any of the texts (earliest in the first text that has one). */
function scanAllowed(a: AspectDef, texts: (string | undefined)[]): string | undefined {
  const vals = a.values.filter((v) => norm(v).length >= 3 && !BAD.test(v));
  for (const t of texts) {
    if (!t) continue;
    let best: { v: string; i: number } | undefined;
    for (const v of vals) {
      const m = new RegExp(`(?<![a-z])${esc(v).replace(/\\? /g, "[ -]?")}(?![a-z])`, "i").exec(t);
      if (m && (!best || m.index < best.i || (m.index === best.i && v.length > best.v.length))) best = { v, i: m.index };
    }
    if (best) return best.v;
  }
  return undefined;
}

const before = (text: string, word: RegExp, n = 45) => {
  const m = word.exec(text); if (!m) return undefined;
  const seg = text.slice(Math.max(0, m.index - n), m.index);
  return clean(seg.split(/[.;:\n]/).pop() ?? "");
};
const sentenceWith = (text: string, word: RegExp) => text.split(/[.;:\n]/).find((s) => word.test(s));

/** Fill item specifics from what Amazon already tells us. Only returns values for aspects not yet filled. */
export function inferSpecifics(p: Product, aspects: AspectDef[]): Record<string, string> {
  const have = new Set(Object.entries(p.specifics).filter(([, v]) => v).map(([k]) => k.toLowerCase()));
  const axes = p.variations.length > 1 ? p.variationAxes.map((x) => x.toLowerCase()) : [];
  const det = new Map(Object.entries(p.details ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  const d = (...keys: string[]) => keys.map((k) => det.get(k)).find(Boolean);
  const feat = p.features.join(". ");
  const body = `${feat}. ${p.description}`;
  const cats = p.amazonCategory;
  const title = `${p.title}. ${p.ebayTitle}`;
  const out: Record<string, string> = {};

  for (const a of aspects) {
    const n = a.name.toLowerCase();
    if (have.has(n) || axes.some((x) => n.includes(x))) continue;
    let v: string | undefined;
    const mat = (detailKeys: string[], textFn: () => string | undefined) => {
      const dv = d(...detailKeys); if (dv) { v = toAllowed(a, dv, MATERIAL, { mixed: true }); if (v) return; }
      const tx = textFn(); if (tx) v = toAllowed(a, tx, MATERIAL, { mixed: true, maxLen: 600 });
    };
    switch (true) {
      case n === "upper material": mat(["upper material", "outer material", "material", "fabric type", "material type"], () => before(body, /\bupper\b/i) || before(title, /\bupper\b/i)); break;
      case n === "lining material": mat(["lining material", "lining", "inner material", "lining description"], () => sentenceWith(body, /\blining\b/i) || before(body, /\blined\b/i, 30)); break;
      case n === "outsole material": mat(["outsole material", "sole material", "outer sole material"], () => before(body, /\b(?:out)?sole\b/i)); break;
      case n === "insole material": mat(["insole material", "insole"], () => before(body, /\binsole\b/i, 22)); break;
      case n === "material" || n === "fabric type" || n === "exterior material": mat(["material", "fabric type", "material type", "outer material"], () => undefined); break;
      case n === "department": v = toAllowed(a, `${d("department", "gender") ?? ""} ${cats} ${p.title}`, DEPT, { maxLen: 600 }); break;
      case n === "type": v = scanAllowed(a, [d("boot form type", "item type name", "shoe type", "type"), cats.split(">").slice(-2).join(" "), p.title]); break;
      case n === "style": { const s = d("style name", "style"); if (s) v = toAllowed(a, s) ?? scanAllowed(a, [s]); break; }
      case n === "closure": { const c = d("closure type", "closure"); v = c ? toAllowed(a, c, CLOSURE) : toAllowed(a, `${title} ${feat}`, CLOSURE, { maxLen: 900 }); break; }
      case n === "season": { const s = d("seasons", "season"); v = toAllowed(a, s ?? `${p.title} ${feat}`, SEASON, { maxLen: 900 }); break; }
      case n === "features": v = scanAllowed(a, [d("special feature", "special features", "features", "water resistance level"), title]); break;
      case n === "occasion": { const o = d("occasion"); if (o) v = toAllowed(a, o) ?? scanAllowed(a, [o]); break; }
      case n === "pattern": { const o = d("pattern", "pattern type"); if (o) v = toAllowed(a, o); break; }
      case n === "toe shape" || n === "toe style": { const t = d("toe style", "toe shape"); if (t) v = toAllowed(a, t, TOE); break; }
      case n === "heel type": { const h = d("heel type"); if (h) v = toAllowed(a, h); break; }
      case n === "heel height": { const h = d("heel height"); if (h) v = toAllowed(a, h); break; }
      case /^(boot )?shaft height$|^boot height$|^shoe shaft style$/.test(n): { const s = d("shoe height map", "shaft height", "boot height", "shoe height"); v = s ? toAllowed(a, s, SHAFT) : toAllowed(a, `${title} ${cats}`, SHAFT, { maxLen: 600 }); break; }
      case n === "country/region of manufacture": { const c = d("country of origin", "country/region of manufacture"); if (c) v = toAllowed(a, c); break; }
      case n === "model": v = p.model || undefined; break;
      case n === "mpn": v = p.mpn || undefined; break;
      case n === "brand": v = p.brand || undefined; break;
      default: { const dv = det.get(n); if (dv) v = toAllowed(a, dv); }
    }
    if (v) out[a.name] = v;
  }
  return out;
}

/** Match a typed/Amazon value to eBay's own wording for a pick-from-the-list field ("Women's" -> "Women"). Undefined when nothing fits. */
export function snapToAllowed(values: string[], raw: string): string | undefined {
  const n = norm(raw); if (!n) return undefined;
  const base = (x: string) => norm(x).replace(/s$/, "");
  const exact = values.find((v) => norm(v) === n) ?? values.find((v) => base(v) === base(raw));
  if (exact) return exact;
  // only widen when eBay's value merely adds words to ours ("Round" -> "Round Toe"); never narrow ("Faux Leather" must not become "Leather")
  const near = n.length >= 3 ? values.filter((v) => norm(v).startsWith(n) || norm(v).endsWith(n)) : [];
  return near.length === 1 ? near[0] : undefined;
}
