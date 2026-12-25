"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Product } from "@/lib/types";
import Calculator from "./Calculator";
import { csvFileName } from "@/lib/csv";
import { inferSpecifics, type AspectDef } from "@/lib/specifics";
import { groupListings, SIZE_LIKE } from "@/lib/groups";
import ListingCheck from "./ListingCheck";
import { snapToAllowed } from "@/lib/specifics";
import { SELLER } from "@/lib/sellerDefaults";
import { expandSizeRanges, hasSizeRanges } from "@/lib/shoeSize";

type Aspect = AspectDef;
type Sugg = { id: string; name: string; path: string };

export default function Editor({ id, initial, ebayConnected, onChanged }: { id: string; initial: Product; ebayConnected: boolean; onChanged: () => void }) {
  const [p, setP] = useState<Product>(initial);
  const editing = true; // everything is always editable; changes autosave
  const [saved, setSaved] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const first = useRef(true);
  const [aspects, setAspects] = useState<Aspect[]>([]);
  const [sugg, setSugg] = useState<Sugg[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; needs?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof Product>(k: K, v: Product[K]) => setP((x) => ({ ...x, [k]: v }));

  useEffect(() => {
    if (!p.ebayCategoryId) return;
    fetch(`/api/ebay/aspects?categoryId=${p.ebayCategoryId}`).then((r) => r.json()).then((j) => {
      const list: Aspect[] = j.aspects ?? [];
      setAspects(list);
      setP((x) => {
        const add = inferSpecifics(x, list);
        const next: Record<string, string> = { ...x.specifics, ...add };
        // pick-from-the-list fields must use eBay's exact wording ("Women's" -> "Women")
        for (const a of list) {
          const k = Object.keys(next).find((n) => n.toLowerCase() === a.name.toLowerCase());
          if (k && next[k] && a.selectionOnly && !a.freeText && a.values.length && a.values.length < 400) { const sn = snapToAllowed(a.values, next[k]); if (sn && sn !== next[k]) next[k] = sn; }
        }
        return JSON.stringify(next) === JSON.stringify(x.specifics) ? x : { ...x, specifics: next };
      });
        }).catch(() => setAspects([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.ebayCategoryId]);

  const listings = useMemo(() => groupListings(p), [p]);
  const [undo, setUndo] = useState<{ vars: Product["variations"]; label: string } | null>(null);
  function removeWhere(axis: string, value: string) {
    const keep = p.variations.filter((v) => v.attributes[axis] !== value);
    setUndo({ vars: p.variations, label: `${axis} ${value} (${p.variations.length - keep.length} removed)` });
    set("variations", keep);
  }
  // what eBay counts toward your monthly listing limit: price x quantity, for every variation
  const listValue = useMemo(() => {
    const priceOf = (x?: { listPrice?: string }) => Number(x?.listPrice || p.price || 0) || 0;
    const ex = expandSizeRanges(p).variations;
    const items: ({ listPrice?: string } | undefined)[] = ex.length > 1 ? ex : [undefined];
    return { total: items.reduce((a, v) => a + priceOf(v) * SELLER.quantity, 0), units: items.length * SELLER.quantity };
  }, [p, p.price]);
  const requiredMissing = useMemo(
    () => aspects.filter((a) => a.required && !p.specifics[a.name] && !p.variationAxes.some((x) => a.name.toLowerCase().includes(x.toLowerCase()))),
    [aspects, p.specifics, p.variationAxes],
  );

  const hideAxes = p.variations.length > 1 ? p.variationAxes.map((x) => x.toLowerCase()) : [];
  const isAxis = (n: string) => hideAxes.some((x) => n.toLowerCase().includes(x));
  const specRows = useMemo(() => {
    const names = Object.keys(p.specifics).filter((k) => !isAxis(k));
    for (const a of aspects) if ((a.required || a.recommended) && !isAxis(a.name) && !names.some((n) => n.toLowerCase() === a.name.toLowerCase())) names.push(a.name);
    return names;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.specifics, aspects, p.variationAxes, p.variations.length]);
  const addable = aspects.filter((a) => !isAxis(a.name) && !specRows.some((n) => n.toLowerCase() === a.name.toLowerCase()));

  useEffect(() => {
    if (first.current) { first.current = false; return; }
    setSaved("saving");
    const t = setTimeout(async () => {
      try { const r = await fetch(`/api/import/${id}`, { method: "PATCH", body: JSON.stringify({ product: p }) }); setSaved(r.ok ? "saved" : "error"); }
      catch { setSaved("error"); }
    }, 900);
    return () => clearTimeout(t);
  }, [p, id]);

  async function save() {
    const r = await fetch(`/api/import/${id}`, { method: "PATCH", body: JSON.stringify({ product: p }) });
    if (!r.ok) throw new Error((await r.json()).error || "Couldn't save edits");
  }
  async function findCategories() {
    const r = await fetch(`/api/ebay/category?q=${encodeURIComponent(p.ebayTitle)}`); const j = await r.json();
    setSugg(j.suggestions ?? []); if (j.error) setMsg({ ok: false, text: j.error });
  }
  async function downloadCsv(format: "schedule" | "draft" = "schedule") {
    setMsg(null);
    try { await save(); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); return; }
    const r = await fetch(`/api/import/${id}/csv?format=${format}`);
    if (!r.ok) { setMsg({ ok: false, text: (await r.json().catch(() => ({}))).error || "Couldn't build the file" }); return; }
    const n = r.headers.get("X-Listings"), when = r.headers.get("X-Scheduled-For");
    let left: string[] = []; try { left = JSON.parse(decodeURIComponent(r.headers.get("X-Warnings") || "[]")); } catch { /* ignore */ }
    const leftText = left.length ? ` Left out because eBay's list has no matching value: ${left.join("; ")}.` : "";
    const url = URL.createObjectURL(await r.blob());
    const a = document.createElement("a"); a.href = url; a.download = csvFileName(p); a.click(); URL.revokeObjectURL(url);
    setMsg({ ok: true, text: format === "draft"
      ? "Downloaded plain drafts (one per variation, no variations grouping). Upload in Seller Hub → Reports → Uploads; they appear under Listings → Drafts."
      : `Downloaded ${n} listing${n === "1" ? "" : "s"}. Upload it in Seller Hub → Reports → Uploads. They land under Listings → Scheduled and will go live on ${when?.slice(0, 10)} unless you edit or delete them first.${leftText}` });
  }

  const cls = (extra = "") => `w-full rounded border px-2 py-1.5 text-sm ${editing ? "border-zinc-300 bg-white" : "border-transparent bg-transparent"} ${extra}`;
  return (
    <section className="space-y-5 rounded-xl border border-zinc-200 bg-white p-4 sm:p-6">
      {p.missing.length > 0 && (
        <div className="rounded-lg bg-amber-50 border border-amber-200 p-3 text-sm text-amber-900">
          <p className="font-medium mb-1">Missing or unsupported (left blank, not guessed)</p>
          <ul className="list-disc pl-5 space-y-0.5">{p.missing.map((m) => <li key={m}>{m}</li>)}</ul>
        </div>
      )}

      <div className="flex gap-2 overflow-x-auto pb-1">
        {p.images.map((u, i) => (
          <div key={u} className="relative shrink-0">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={u} alt="" className="h-28 w-28 rounded-lg object-contain bg-zinc-50 border border-zinc-200" />
            {editing && <button onClick={() => set("images", p.images.filter((_, j) => j !== i))} className="absolute -top-1 -right-1 h-5 w-5 rounded-full bg-zinc-900 text-white text-xs">×</button>}
          </div>
        ))}
        {p.images.length === 0 && <p className="text-sm text-zinc-400">No images found.</p>}
      </div>

      <label className="block">
        <span className="text-xs text-zinc-500">eBay title <span className={p.ebayTitle.length > 80 ? "text-red-600" : ""}>({p.ebayTitle.length}/80)</span></span>
        <input value={p.ebayTitle} readOnly={!editing} maxLength={80} onChange={(e) => set("ebayTitle", e.target.value)} className={cls("text-base font-medium")} />
      </label>

      <ListingCheck p={p} aspects={aspects} onUseCategory={(c) => setP((x) => ({ ...x, ebayCategoryId: c.id, ebayCategoryName: c.name || x.ebayCategoryName }))} />

      <div className="grid sm:grid-cols-2 gap-3">
        <label className="block"><span className="text-xs text-zinc-500">Brand</span>
          <input value={p.brand} readOnly={!editing} onChange={(e) => { set("brand", e.target.value); set("specifics", { ...p.specifics, Brand: e.target.value }); }} className={cls()} /></label>
        <div>
          <span className="text-xs text-zinc-500">eBay category</span>
          <div className="flex gap-2 items-center">
            <input value={p.ebayCategoryName || p.ebayCategoryId} readOnly className={cls("flex-1 truncate")} title={p.ebayCategoryId} />
            <button onClick={findCategories} className="text-xs underline shrink-0">Change</button>
          </div>
          {sugg.length > 0 && (
            <ul className="mt-1 rounded border border-zinc-200 text-sm">
              {sugg.map((s) => <li key={s.id}><button className="w-full text-left px-2 py-1 hover:bg-zinc-50" onClick={() => { setP((x) => ({ ...x, ebayCategoryId: s.id, ebayCategoryName: s.path })); setSugg([]); }}>{s.path}</button></li>)}
            </ul>
          )}
        </div>
      </div>

      <label className="block"><span className="text-xs text-zinc-500">Description</span>
        <textarea value={p.description} readOnly={!editing} rows={editing ? 8 : 4} onChange={(e) => set("description", e.target.value)} className={cls()} /></label>

      {p.features.length > 0 && (
        <div><span className="text-xs text-zinc-500">Features</span>
          <ul className="space-y-1">{p.features.map((f, i) => (
            <li key={i} className="flex gap-1">
              <input value={f} readOnly={!editing} onChange={(e) => set("features", p.features.map((x, j) => (j === i ? e.target.value : x)))} className={cls()} />
              {editing && <button onClick={() => set("features", p.features.filter((_, j) => j !== i))} className="text-zinc-400">×</button>}
            </li>))}</ul></div>
      )}

      <div>
        <div className="flex items-center justify-between">
          <span className="text-xs text-zinc-500">Item specifics <span className="text-zinc-400">(pick a suggestion or type your own)</span></span>
          <span className="text-xs text-zinc-400">{saved === "saving" ? "Saving…" : saved === "saved" ? "Saved" : saved === "error" ? <span className="text-red-600">Couldn&apos;t save</span> : ""}</span>
        </div>
        <div className="grid sm:grid-cols-2 gap-x-3 gap-y-1">
          {specRows.map((name) => {
            const asp = aspects.find((x) => x.name.toLowerCase() === name.toLowerCase());
            const val = p.specifics[name] ?? "";
            const need = !!asp?.required && !val;
            const rec = !!asp?.recommended && !asp?.required && !val;
            return (
              <label key={name} className="flex items-center gap-2 text-sm">
                <span className={`w-32 shrink-0 truncate ${need ? "text-red-600" : rec ? "text-amber-600" : "text-zinc-500"}`} title={name}>{name}{asp?.required ? " *" : ""}</span>
                <input list={`dl-${name}`} value={val} placeholder={need ? "required by eBay" : rec ? "recommended" : ""}
                  onChange={(e) => set("specifics", { ...p.specifics, [name]: e.target.value })}
                  className={`w-full rounded border px-2 py-1.5 text-sm bg-white ${need ? "border-red-300" : rec ? "border-amber-300" : "border-zinc-300"}`} />
                {asp && asp.values.length > 0 && <datalist id={`dl-${name}`}>{asp.values.map((v) => <option key={v} value={v} />)}</datalist>}
                <button type="button" title="Remove" onClick={() => { const { [name]: _drop, ...rest } = p.specifics; void _drop; set("specifics", rest); }} className="text-zinc-300 hover:text-red-600">×</button>
              </label>
            );
          })}
        </div>
        {addable.length > 0 && (
          <select value="" onChange={(e) => { if (e.target.value) set("specifics", { ...p.specifics, [e.target.value]: "" }); }} className="mt-2 rounded border border-zinc-300 bg-white px-2 py-1 text-xs text-zinc-600">
            <option value="">+ Add item specific…</option>
            {addable.map((a) => <option key={a.name} value={a.name}>{a.name}</option>)}
          </select>
        )}
      </div>

      {p.variations.length > 0 && (
        <div className="overflow-x-auto"><span className="text-xs text-zinc-500">Variations ({p.variations.length}){listings.length > 1 || listings[0]?.variations.length ? ` · becomes ${listings.length} listing${listings.length === 1 ? "" : "s"}, one per ${p.variationAxes.filter((a) => !SIZE_LIKE.test(a)).join(" / ") || "product"}, with ${p.variationAxes.filter((a) => SIZE_LIKE.test(a)).join(" / ") || "options"} as variations` : ""}</span>
          {p.variations.length > 1 && p.variationAxes.map((axis) => {
            const counts = new Map<string, number>();
            for (const v of p.variations) { const val = v.attributes[axis]; if (val) counts.set(val, (counts.get(val) ?? 0) + 1); }
            if (counts.size < 2) return null;
            return (
              <div key={axis} className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-zinc-500 mr-1">Remove a whole {axis.toLowerCase()}:</span>
                {[...counts].map(([val, n]) => (
                  <button key={val} onClick={() => removeWhere(axis, val)} title={`Remove every variation with ${axis} = ${val}`}
                    className="rounded-full border border-zinc-300 bg-white px-2 py-0.5 text-zinc-700 hover:border-red-300 hover:text-red-600">{val} <span className="text-zinc-400">({n})</span> ×</button>
                ))}
              </div>
            );
          })}
          {hasSizeRanges(p) && <p className="mt-2 text-xs text-zinc-500">Sizes like &quot;5-6&quot; aren&apos;t valid on eBay, so the file splits each range into single sizes (5, 5.5, 6) with the same price.</p>}
          {undo && <p className="mt-2 text-xs text-zinc-600">Removed {undo.label}. <button className="underline text-blue-700" onClick={() => { set("variations", undo.vars); setUndo(null); }}>Undo</button></p>}
          <table className="w-full text-sm mt-1">
            <thead><tr className="text-left text-zinc-500"><th className="font-normal">ASIN</th>{p.variationAxes.map((a) => <th key={a} className="font-normal">{a}</th>)}<th className="font-normal">Images</th><th className="font-normal">Amazon $</th><th className="font-normal">List $</th><th /></tr></thead>
            <tbody>{p.variations.map((v, i) => (
              <tr key={v.asin ?? i} className="border-t border-zinc-100">
                <td className="py-1 pr-2 text-zinc-500">{v.asin}</td>
                {p.variationAxes.map((a) => (
                  <td key={a} className="pr-2"><input value={v.attributes[a] ?? ""} readOnly={!editing}
                    onChange={(e) => set("variations", p.variations.map((x, j) => (j === i ? { ...x, attributes: { ...x.attributes, [a]: e.target.value } } : x)))} className={cls()} /></td>))}
                <td className="text-zinc-500">{v.images.length}</td>
                <td className="text-zinc-500 pr-2">{typeof v.price === "number" ? v.price.toFixed(2) : <span title="Amazon showed no price for this variation">?</span>}</td>
                <td className="pr-2 w-24"><input inputMode="decimal" value={v.listPrice ?? ""} placeholder={p.price ?? ""}
                  onChange={(e) => set("variations", p.variations.map((x, j) => (j === i ? { ...x, listPrice: e.target.value || undefined } : x)))} className="w-full rounded border border-zinc-300 bg-white px-2 py-1 text-sm" /></td>
                <td>{editing && <button onClick={() => set("variations", p.variations.filter((_, j) => j !== i))} className="text-zinc-400">×</button>}</td>
              </tr>))}</tbody>
          </table></div>
      )}

      <Calculator asin={p.asin} price={p.price} onUse={(v) => set("price", v || undefined)}
        variations={p.variations} amazonPrice={p.amazonPrice}
        onApplyVariations={(prices) => set("variations", p.variations.map((x, j) => ({ ...x, listPrice: prices[j] })))} />

      {msg && (
        <div className={`rounded-lg p-3 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-900" : "bg-red-50 text-red-800"}`}>
          {msg.text}
          {msg.ok && msg.text.startsWith("Downloaded") && <> <a className="underline" target="_blank" href="https://www.ebay.com/sh/reports/uploads">Open Uploads</a></>}
        </div>
      )}

      {listValue.total > 0 && (
        <p className={`text-xs text-right ${listValue.total > 100000 ? "text-amber-700" : "text-zinc-500"}`}>
          This file lists {listValue.units.toLocaleString()} items worth about ${Math.round(listValue.total).toLocaleString()} (price × {SELLER.quantity} each). eBay counts that toward your monthly selling limit.
        </p>
      )}
      <div className="flex items-center gap-3 justify-end">
        <button onClick={() => downloadCsv("draft")} className="text-xs text-zinc-500 underline" title="No variations grouping: one plain draft per variation">Plain drafts instead</button>
        <button onClick={() => downloadCsv("schedule")} disabled={!p.ebayCategoryId} className="rounded-lg bg-blue-600 text-white px-4 py-2 text-sm disabled:opacity-40">Download Seller Hub file</button>
      </div>
    </section>
  );
}
