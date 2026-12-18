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
