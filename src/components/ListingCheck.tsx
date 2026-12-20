"use client";
import { useEffect, useMemo, useState } from "react";
import type { Product } from "@/lib/types";
import type { AspectDef } from "@/lib/specifics";
import { titleChecks } from "@/lib/title";
import { searchWords } from "@/lib/research";

type Cat = { id: string; name: string; count: number };
type Check = { matched: number; categories: Cat[] } | { error: string } | null;

/** Men's/Women's in the title vs the category it's filed under (a mismatch hides the listing from gender filters). */
export function deptMismatch(title: string, categoryPath: string): string | null {
  const t = title.toLowerCase(), c = categoryPath.toLowerCase();
  const men = /\bmen'?s?\b|\bmens\b/.test(t) && !/\bwomen'?s?\b|\bwomens\b/.test(t);
  const women = /\bwomen'?s?\b|\bwomens\b|\bladies\b/.test(t);
  const catWomen = /women/.test(c), catMen = /\bmen\b|men's/.test(c.replace(/women/g, ""));
  if (men && catWomen) return "The title says Men's but the category is for Women.";
  if (women && catMen) return "The title says Women's but the category is for Men.";
  if ((men || women) && /unisex/.test(c)) return "The title is gendered but the category is Unisex.";
  return null;
}

export default function ListingCheck({ p, aspects, onUseCategory }: { p: Product; aspects: AspectDef[]; onUseCategory: (c: Cat) => void }) {
  const [cat, setCat] = useState<Check>(null);
  const [loading, setLoading] = useState(false);
  const query = useMemo(() => searchWords(p.ebayTitle || p.title, p.brand, 7), [p.ebayTitle, p.title, p.brand]);

  async function run() {
    if (!p.ebayCategoryId || query.length < 2) return;
    setLoading(true);
    try {
      const gtin = p.gtin.match(/\b\d{12}\b/)?.[0];
      const r = await fetch("/api/ebay/categorycheck", { method: "POST", body: JSON.stringify({ q: query, ...(gtin ? { gtin } : {}) }) });
      const j = await r.json(); setCat(r.ok ? j : { error: j.error || "Couldn't check" });
    } catch { setCat({ error: "Network error" }); }
    finally { setLoading(false); }
  }
  // check once when the product opens or its category changes
  useEffect(() => { run(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [p.ebayCategoryId]);

  const axisHide = p.variations.length > 1 ? p.variationAxes.map((x) => x.toLowerCase()) : [];
  const relevant = aspects.filter((a) => (a.required || a.recommended) && !axisHide.some((x) => a.name.toLowerCase().includes(x)));
  const have = (n: string) => !!p.specifics[n] || Object.entries(p.specifics).some(([k, v]) => v && k.toLowerCase() === n.toLowerCase());
  const missReq = relevant.filter((a) => a.required && !have(a.name));
  const missRec = relevant.filter((a) => !a.required && !have(a.name));
  const filled = relevant.length - missReq.length - missRec.length;

  const title = titleChecks(p.ebayTitle, p.brand);
  const mismatch = deptMismatch(p.ebayTitle, p.ebayCategoryName);

  let catLine: { ok: boolean | null; text: string; action?: Cat } = { ok: null, text: loading ? "Checking category against similar eBay listings…" : "" };
  if (cat && "categories" in cat && !loading) {
    const top = cat.categories[0]; const cur = cat.categories.find((c) => c.id === p.ebayCategoryId);
    if (cat.matched < 5 || !top) catLine = { ok: null, text: "Too few similar eBay listings to double-check the category." };
    else if (top.id !== p.ebayCategoryId && top.count / cat.matched >= 0.5) catLine = { ok: false, text: `Most similar listings (${top.count} of ${cat.matched}) are filed under “${top.name || top.id}”.`, action: top };
    else if (cur) catLine = { ok: true, text: `Category matches ${cur.count} of ${cat.matched} similar listings.` };
    else catLine = { ok: null, text: `Similar listings are spread across categories (most common: “${top.name || top.id}”, ${top.count} of ${cat.matched}).`, action: top };
  } else if (cat && "error" in cat && !loading) catLine = { ok: null, text: `Category check unavailable (${cat.error}).` };

  const icon = (ok: boolean | null) => (ok === true ? <span className="text-emerald-600">✓</span> : ok === false ? <span className="text-amber-600">!</span> : <span className="text-zinc-400">•</span>);
  return (
    <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs space-y-1.5">
      <p className="font-medium text-zinc-700">Search check</p>
      {title.map((n, i) => <p key={i} className="flex gap-2">{icon(n.ok)}<span className="text-zinc-600">{n.text}</span></p>)}
      <p className="flex gap-2">{icon(missReq.length ? false : missRec.length ? null : true)}<span className="text-zinc-600">
        Item specifics: {filled} of {relevant.length} required and recommended filled
        {missReq.length > 0 && <> · <b className="text-red-600">required missing: {missReq.map((a) => a.name).join(", ")}</b></>}
        {missRec.length > 0 && <> · recommended empty: {missRec.slice(0, 6).map((a) => a.name).join(", ")}{missRec.length > 6 ? "…" : ""}</>}
      </span></p>
      {(catLine.text || mismatch) && (
        <p className="flex gap-2">{icon(mismatch ? false : catLine.ok)}<span className="text-zinc-600">
          {mismatch ? <>{mismatch} </> : null}{catLine.text}
          {catLine.action && <> <button className="underline text-blue-700" onClick={() => onUseCategory(catLine.action!)}>Use it</button></>}
          {" "}<button className="underline text-zinc-500" onClick={run} disabled={loading}>Recheck</button>
        </span></p>
      )}
    </div>
  );
}
