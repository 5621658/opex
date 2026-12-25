// Pure helpers for the Research tab: price math (same formula as the calculator) and the verdict.
const STOP = new Set(["the", "and", "for", "with", "of", "in", "to", "a", "an", "pack", "set", "by", "from"]);

/** Brand first, then the first few meaningful words of the Amazon title. Editable in the UI. */
export function searchWords(title: string, brand: string, max = 7): string {
  const words = title.replace(/\([^)]*\)|\[[^\]]*\]/g, " ").split(/[^A-Za-z0-9'+.-]+/).map((w) => w.replace(/^[.-]+|[.-]+$/g, "")).filter(Boolean);
  const out: string[] = [];
  const b = brand.trim();
  if (b) out.push(...b.split(/\s+/));
  for (const w of words) {
    if (out.length >= max) break;
    if (STOP.has(w.toLowerCase()) || out.some((o) => o.toLowerCase() === w.toLowerCase())) continue;
    out.push(w);
  }
  return out.join(" ");
}

export type Settings = { ship: number; profit: number; maxCost: number; fee: number; tax: number; extra: number };

/** List price that nets `profit` after eBay's fee (charged on price + tax), the shipping label and your cost. Ends in .99. */
export function priceFor(amazonPrice: number, s: Settings): number {
  const k = (s.fee / 100) * (1 + s.tax / 100);
  const raw = (amazonPrice * (1 + s.extra / 100) + s.ship + s.profit) / (1 - k);
  let p = Math.ceil(raw) - 0.01; if (p < raw) p += 1;
  return p;
}

export type Verdict = { level: "good" | "maybe" | "skip" | "unknown"; text: string };

export function competitionVerdict(amazonPrice: number | undefined, ourPrice: number | undefined, prices: number[] | undefined, maxCost: number): Verdict {
  if (amazonPrice === undefined || ourPrice === undefined) return { level: "unknown", text: "Amazon showed no price for this product." };
  if (amazonPrice > maxCost) return { level: "skip", text: `Costs more than your $${maxCost} limit.` };
  if (!prices) return { level: "unknown", text: "Checking eBay…" };
  if (prices.length === 0) return { level: "maybe", text: "No matching listings on eBay. Either a gap or nobody wants it: check the sold numbers." };
  const cheaper = prices.filter((x) => x < ourPrice).length;
  const share = cheaper / prices.length;
  const pct = Math.round(share * 100);
  if (share >= 0.5) return { level: "skip", text: `${pct}% of ${prices.length} listings are priced below your $${ourPrice.toFixed(2)}.` };
  if (share > 0.25) return { level: "maybe", text: `${pct}% of ${prices.length} listings are below your $${ourPrice.toFixed(2)}.` };
  return { level: "good", text: `Only ${cheaper} of ${prices.length} listings are below your $${ourPrice.toFixed(2)}.` };
}

/** Adds the 90-day sold count you read from Product Research. */
export function finalVerdict(comp: Verdict, sold: number | undefined): Verdict {
  if (comp.level === "skip" || comp.level === "unknown" || sold === undefined) return comp;
  if (sold === 0) return { level: "skip", text: "Nothing sold in 90 days. " + comp.text };
  if (sold < 5) return { level: "maybe", text: `Only ${sold} sold in 90 days. ${comp.text}` };
  return { level: comp.level === "good" ? "good" : "maybe", text: `${sold} sold in 90 days. ${comp.text}` };
}

export const median = (a: number[]) => (a.length ? (a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2) : undefined);
