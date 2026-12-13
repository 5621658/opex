"use client";
import { useEffect, useMemo, useState } from "react";
import type { Product } from "@/lib/types";
import Calculator from "./Calculator";
import { csvFileName } from "@/lib/csv";

type Aspect = { name: string; required: boolean; values: string[]; freeText?: boolean };
type Sugg = { id: string; name: string; path: string };

export default function Editor({ id, initial, ebayConnected, onChanged }: { id: string; initial: Product; ebayConnected: boolean; onChanged: () => void }) {
  const [p, setP] = useState<Product>(initial);
  const [editing, setEditing] = useState(false);
  const [aspects, setAspects] = useState<Aspect[]>([]);
  const [sugg, setSugg] = useState<Sugg[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; needs?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [loc, setLoc] = useState({ postalCode: "", country: "US" });
  const set = <K extends keyof Product>(k: K, v: Product[K]) => setP((x) => ({ ...x, [k]: v }));

  useEffect(() => {
    if (!p.ebayCategoryId) return;
    fetch(`/api/ebay/aspects?categoryId=${p.ebayCategoryId}`).then((r) => r.json()).then((j) => {
      const list: Aspect[] = j.aspects ?? [];
      setAspects(list);
      setP((x) => {
        const have = new Set(Object.keys(x.specifics).map((k) => k.toLowerCase()));
        const add: Record<string, string> = {};
        for (const a of list) {
          const hit = Object.entries(x.details ?? {}).find(([k]) => k.toLowerCase() === a.name.toLowerCase());
          if (!hit || have.has(a.name.toLowerCase())) continue;
          const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, "");
          const want = norm(hit[1]);
          if (a.freeText || a.values.length === 0) { add[a.name] = hit[1]; continue; }
          const match = a.values.find((v) => norm(v) === want) ?? a.values.find((v) => norm(v) && (want.startsWith(norm(v)) || norm(v).startsWith(want)));
          if (match) add[a.name] = match;
        }
        return Object.keys(add).length ? { ...x, specifics: { ...x.specifics, ...add } } : x;
      });
    }).catch(() => setAspects([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.ebayCategoryId]);

  const requiredMissing = useMemo(
    () => aspects.filter((a) => a.required && !p.specifics[a.name] && !p.variationAxes.some((x) => a.name.toLowerCase().includes(x.toLowerCase()))),
    [aspects, p.specifics, p.variationAxes],
  );

  async function save() {
    const r = await fetch(`/api/import/${id}`, { method: "PATCH", body: JSON.stringify({ product: p }) });
    if (!r.ok) throw new Error((await r.json()).error || "Couldn't save edits");
  }
  async function findCategories() {
    const r = await fetch(`/api/ebay/category?q=${encodeURIComponent(p.ebayTitle)}`); const j = await r.json();
    setSugg(j.suggestions ?? []); if (j.error) setMsg({ ok: false, text: j.error });
  }
  async function downloadCsv() {
    setMsg(null);
    try { await save(); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); return; }
    const r = await fetch(`/api/import/${id}/csv`);
    if (!r.ok) { setMsg({ ok: false, text: (await r.json().catch(() => ({}))).error || "Couldn't build the file" }); return; }
    const url = URL.createObjectURL(await r.blob());
    const a = document.createElement("a"); a.href = url; a.download = csvFileName(p); a.click(); URL.revokeObjectURL(url);
    setMsg({ ok: true, text: "Downloaded. In Seller Hub go to Reports → Uploads → Upload, choose Create new drafts, and upload the file. Drafts appear under Listings → Drafts. Price is left blank for you to set." });
  }
  async function create() {
    setBusy(true); setMsg(null);
    try {
      await save();
      const needsLoc = !!loc.postalCode;
      const r = await fetch("/api/drafts", { method: "POST", body: JSON.stringify({ id, ...(needsLoc ? { location: loc } : {}) }) });
      const j = await r.json();
      if (r.ok) setMsg({ ok: true, text: `API offer${j.offerIds.length > 1 ? "s" : ""} created (${j.offerIds.length}). These do not show in Seller Hub.${j.warnings?.length ? " Note: " + j.warnings.join(" ") : ""}` });
      else setMsg({ ok: false, text: j.error, needs: j.needs });
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
    finally { setBusy(false); onChanged(); }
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
        <span className="text-xs text-zinc-500">Item specifics</span>
        <div className="grid sm:grid-cols-2 gap-x-3 gap-y-1">
          {Object.entries(p.specifics).map(([k, v]) => (
            <label key={k} className="flex items-center gap-2 text-sm"><span className="w-32 shrink-0 text-zinc-500 truncate">{k}</span>
              <input value={v} readOnly={!editing} onChange={(e) => set("specifics", { ...p.specifics, [k]: e.target.value })} className={cls()} /></label>
          ))}
          {requiredMissing.map((a) => (
            <label key={a.name} className="flex items-center gap-2 text-sm"><span className="w-32 shrink-0 text-red-600 truncate">{a.name} *</span>
              <input list={`dl-${a.name}`} placeholder="required by eBay" value={p.specifics[a.name] ?? ""} onChange={(e) => set("specifics", { ...p.specifics, [a.name]: e.target.value })} className="w-full rounded border border-red-300 bg-white px-2 py-1.5 text-sm" />
              <datalist id={`dl-${a.name}`}>{a.values.map((v) => <option key={v} value={v} />)}</datalist></label>
          ))}
        </div>
      </div>

      {p.variations.length > 0 && (
        <div className="overflow-x-auto"><span className="text-xs text-zinc-500">Variations ({p.variations.length})</span>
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
          {msg.needs === "location" && (
            <div className="mt-2 flex gap-2"><input placeholder="Postal code" value={loc.postalCode} onChange={(e) => setLoc({ ...loc, postalCode: e.target.value })} className="rounded border border-zinc-300 px-2 py-1" />
              <input placeholder="US" maxLength={2} value={loc.country} onChange={(e) => setLoc({ ...loc, country: e.target.value.toUpperCase() })} className="w-16 rounded border border-zinc-300 px-2 py-1" />
              <button onClick={create} className="underline">Create location & retry</button></div>)}
        </div>
      )}

      <div className="flex gap-2 justify-end">
        <button onClick={async () => { if (editing) { try { await save(); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); return; } } setEditing(!editing); }} className="rounded-lg border border-zinc-300 px-4 py-2 text-sm">{editing ? "Done editing" : "Edit Listing"}</button>
        <button onClick={create} disabled={busy || !ebayConnected || !p.ebayCategoryId} title="Creates an offer through the API. It will not appear in Seller Hub." className="rounded-lg border border-zinc-300 px-4 py-2 text-sm disabled:opacity-40">{busy ? "Creating…" : "API offer (not in Seller Hub)"}</button>
        <button onClick={downloadCsv} disabled={busy || !p.ebayCategoryId} className="rounded-lg bg-blue-600 text-white px-4 py-2 text-sm disabled:opacity-40">Download Seller Hub draft file</button>
      </div>
    </section>
  );
}
