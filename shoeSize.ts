import type { Product } from "./types";

// Amazon often writes shoe sizes with the width attached ("7 Wide", "10.5 X-Wide"). eBay's US Shoe Size only accepts the number,
// and the width is a separate item specific (Width). This splits them. Nothing is guessed: only words actually present are used.
type Aspect = { name: string; values?: string[] };
type Kind = "xwide" | "wide" | "narrow" | "medium";

const SIZE_RE = /^(\d{1,2}(?:\.\d)?)\s*(?:[-,(]\s*)?(.*?)\)?\s*$/;
function kindOf(rest: string): Kind | null | undefined {
  const r = rest.toLowerCase().replace(/\s+/g, " ").replace(/\bwidth\b/g, "").trim();
  if (!r) return null; // no suffix
  if (/^(x{1,2}[- ]?wide|extra[- ]?wide|2e|3e|4e|ee+)$/.test(r)) return "xwide";
  if (/^(wide|w|e)$/.test(r)) return "wide";
  if (/^(narrow|n|b|slim)$/.test(r)) return "narrow";
  if (/^(medium|regular|standard|m|d)$/.test(r)) return "medium";
  return undefined; // some other text: leave this size alone
}
const FALLBACK: Record<Kind, string> = { xwide: "X-Wide", wide: "Wide", narrow: "Narrow", medium: "Medium" };
const MATCH: Record<Kind, RegExp> = { xwide: /(x{1,2}[- ]?wide|extra[- ]?wide)/i, wide: /^wide/i, narrow: /narrow/i, medium: /^medium/i };

export function splitWidths(p: Product, axisNames: Record<string, string>, aspects?: Aspect[]): { p: Product; axisNames: Record<string, string> } {
  const sizeAxis = p.variationAxes.find((a) => /^size$|shoe size/i.test(a));
  if (!sizeAxis || p.variations.length < 2) return { p, axisNames };
  const parsed = p.variations.map((v) => {
    const m = (v.attributes[sizeAxis] ?? "").trim().match(SIZE_RE);
    return m ? { size: m[1], kind: kindOf(m[2]) } : null;
  });
  if (parsed.some((x) => !x || x.kind === undefined)) return { p, axisNames };   // not a clean shoe-size list: untouched
  const kinds = parsed.map((x) => x!.kind as Kind | null);
  if (!kinds.some(Boolean)) return { p, axisNames };                              // no widths anywhere

  const wAspect = aspects?.find((a) => /^width$/i.test(a.name));
  const label = (k: Kind) => wAspect?.values?.find((v) => MATCH[k].test(v)) ?? FALLBACK[k];
  // an unlabeled size next to labeled ones is Amazon's standard width
  const eff = kinds.map((k) => k ?? "medium") as Kind[];
  const distinct = [...new Set(eff)];
  const widthName = wAspect?.name ?? "Width";

  if (distinct.length === 1) {
    return {
      axisNames,
      p: { ...p, specifics: { ...p.specifics, [widthName]: label(distinct[0]) },
        variations: p.variations.map((v, i) => ({ ...v, attributes: { ...v.attributes, [sizeAxis]: parsed[i]!.size } })) },
    };
  }
  return {
    axisNames: { ...axisNames, Width: widthName },
    p: { ...p, variationAxes: [...p.variationAxes, "Width"],
      variations: p.variations.map((v, i) => ({ ...v, attributes: { ...v.attributes, [sizeAxis]: parsed[i]!.size, Width: label(eff[i]) } })) },
  };
}

// Amazon sometimes lists a shoe size as a range ("5-6", "7-8"). eBay only takes single sizes, so a range becomes each size it covers
// (5-6 -> 5, 5.5, 6), each as its own variation with the same price and photos. If eBay's list is known, sizes it doesn't have are dropped.
const RANGE_RE = /^(\d{1,2}(?:\.\d)?)\s*(?:-|–|to)\s*(\d{1,2}(?:\.\d)?)$/i;
const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
export function hasSizeRanges(p: Product): boolean {
  const ax = p.variationAxes.find((a) => /^size$|shoe size/i.test(a));
  return !!ax && p.variations.some((v) => RANGE_RE.test((v.attributes[ax] ?? "").trim()));
}
export function expandSizeRanges(p: Product, aspects?: Aspect[]): Product {
  const ax = p.variationAxes.find((a) => /^size$|shoe size/i.test(a));
  if (!ax || !hasSizeRanges(p)) return p;
  const asp = aspects?.find((a) => /^(us )?shoe size$|^size$/i.test(a.name) && a.values?.length);
  const allowed = asp?.values && asp.values.length < 400 ? new Set(asp.values.map((v) => v.trim().toLowerCase())) : null;
  const out: Product["variations"] = []; const seen = new Set<string>();
  for (const v of p.variations) {
    const m = (v.attributes[ax] ?? "").trim().match(RANGE_RE);
    let sizes = [v.attributes[ax]];
    if (m) {
      const a = Number(m[1]), b = Number(m[2]);
      if (b > a && b - a <= 4) {
        const all: string[] = []; for (let x = a; x <= b + 1e-9; x += 0.5) all.push(fmt(x));
        const ok = allowed ? all.filter((s) => allowed.has(s.toLowerCase())) : all;
        if (ok.length) sizes = ok;
      }
    }
    sizes.forEach((s, i) => {
      const attributes = { ...v.attributes, [ax]: s };
      const key = p.variationAxes.map((a) => attributes[a]).join("|");
      if (seen.has(key)) return; seen.add(key);
      out.push(sizes.length === 1 ? { ...v, attributes } : { ...v, attributes, asin: `${v.asin ?? p.asin}-${s}`, upc: i === 0 ? v.upc : undefined });
    });
  }
  return { ...p, variations: out };
}
