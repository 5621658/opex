"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Product } from "@/lib/types";
import Editor from "./Editor";
import Research from "./Research";
import Discover from "./Discover";
import StockWatch, { StockLine } from "./StockWatch";

type Row = { id: string; asin: string; status: string; error?: string; draftStatus: string; createdAt: string; sourceUrl: string; title: string; thumb: string | null; offerIds: string[]; cost?: number | null; listAt?: number | null };
const STAGES = [
  ["retrieving", "Retrieving product information"],
  ["extracting", "Extracting images and variations"],
  ["preparing", "Preparing eBay listing"],
  ["ready", "Ready to create draft"],
] as const;

export default function App() {
  const [tab, setTab] = useState<"import" | "discover" | "research" | "history">("import");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [dup, setDup] = useState<string | null>(null);
  const [current, setCurrent] = useState<{ id: string; product: Product } | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [watchTick, setWatchTick] = useState(0);
  const [ebay, setEbay] = useState<boolean | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const loadHistory = useCallback(async () => { const r = await fetch("/api/history"); if (r.ok) setRows((await r.json()).rows); }, []);
  useEffect(() => {
    loadHistory();
    fetch("/api/ebay/status").then((r) => r.json()).then((j) => { setEbay(j.connected); if (j.error) setError(j.error); });
    const sp = new URLSearchParams(location.search); const q = sp.get("ebay");
    if (q) { if (q !== "connected") setError(`eBay connection ${q === "denied" ? "was cancelled or failed verification" : "failed"}${sp.get("msg") ? `: ${sp.get("msg")}` : ""}. Try again.`); history.replaceState({}, "", "/"); }
  }, [loadHistory]);

  async function open(id: string) {
    const r = await fetch(`/api/import/${id}`); const j = await r.json();
    if (j.product) { setCurrent({ id, product: j.product }); setError(""); setDup(null); setTab("import"); window.scrollTo({ top: 0, behavior: "smooth" }); }
    else setError(j.error || "This import has no saved product data.");
  }

  async function remove(id: string) {
    await fetch(`/api/import/${id}`, { method: "DELETE" });
    setConfirmDel(null);
    if (current?.id === id) setCurrent(null);
    loadHistory();
  }
  async function clearFailed() { await fetch("/api/history", { method: "DELETE" }); loadHistory(); }

  async function run(target: string, force = false, listAt?: number) {
    setTab("import"); setError(""); setDup(null); setCurrent(null); setBusy(true); setStage("retrieving");
    const id = crypto.randomUUID();
    timer.current = setInterval(async () => {
      const r = await fetch(`/api/import/${id}`); if (r.ok) { const j = await r.json(); if (j.stage) setStage(j.stage); }
    }, 1200);
    try {
      const r = await fetch("/api/import", { method: "POST", body: JSON.stringify({ url: target, id, force }) });
      const j = await r.json();
      if (r.status === 409) { setDup(j.existingId); setError(j.error); }
      else if (!r.ok) setError(j.error || "Import failed");
      else {
        let product = j.product as Product;
        // came from a Discover card: start with the price eBay buyers pay, still editable. Variation listings keep a price per size/color.
        if (listAt && !product.variations.length) { product = { ...product, price: listAt.toFixed(2) }; await fetch(`/api/import/${id}`, { method: "PATCH", body: JSON.stringify({ product }) }).catch(() => undefined); }
        setCurrent({ id, product }); setUrl("");
      }
    } catch { setError("Network error. Your progress is saved in history; try again."); }
    finally { if (timer.current) clearInterval(timer.current); setBusy(false); setStage(null); loadHistory(); }
  }

  const idx = stage ? STAGES.findIndex(([k]) => k === stage) : -1;
  const failedCount = rows.filter((r) => r.status === "failed").length;
  const tabCls = (t: string) => `px-3 py-1.5 text-sm rounded-lg ${tab === t ? "bg-zinc-900 text-white" : "text-zinc-600 hover:bg-zinc-200"}`;

  return (
    <main className="mx-auto max-w-4xl p-4 sm:p-8 space-y-6">
      <header className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Opex</h1>
        <div className="flex items-center gap-3 text-sm">
          <button className="text-zinc-500 hover:text-zinc-900" onClick={async () => { await fetch("/api/auth", { method: "DELETE" }); location.reload(); }}>Sign out</button>
        </div>
      </header>

      <nav className="flex gap-2">
        <button className={tabCls("import")} onClick={() => setTab("import")}>Import</button>
        <button className={tabCls("discover")} onClick={() => setTab("discover")}>Discover</button>
        <button className={tabCls("research")} onClick={() => setTab("research")}>Research</button>
        <button className={tabCls("history")} onClick={() => { setTab("history"); loadHistory(); }}>History{rows.length ? ` (${rows.length})` : ""}</button>
      </nav>

      {tab === "import" && (
        <>
          <form onSubmit={(e) => { e.preventDefault(); if (url && !busy) run(url); }} className="flex gap-2">
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Paste an amazon.com product URL" className="flex-1 rounded-lg border border-zinc-300 bg-white px-4 py-3" />
            <button disabled={busy || !url.trim()} className="rounded-lg bg-zinc-900 text-white px-5 disabled:opacity-40">Import</button>
          </form>

          {busy && (
            <ol className="space-y-2 text-sm">
              {STAGES.map(([k, label], i) => (
                <li key={k} className={i < idx ? "text-emerald-700" : i === idx ? "font-medium" : "text-zinc-400"}>
                  {i < idx ? "✓" : i === idx ? "…" : "○"} {label}
                </li>
              ))}
            </ol>
          )}
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 flex items-center justify-between gap-3">
              <span>{error}</span>
              {dup && <span className="flex gap-3 shrink-0"><button className="underline" onClick={() => open(dup)}>Open existing</button><button className="underline" onClick={() => run(url, true)}>Re-import</button></span>}
            </div>
          )}

          {current && <Editor key={current.id} id={current.id} initial={current.product} ebayConnected={!!ebay} onChanged={loadHistory} />}
          {!current && !busy && !error && <p className="text-sm text-zinc-400">Paste a product link above. Previous imports are in the History tab.</p>}
        </>
      )}

      {tab === "discover" && <Discover onImport={(u, listAt) => { setUrl(u); if (!busy) run(u, false, listAt); else setTab("import"); }} />}
      {tab === "research" && <Research onImport={(u) => { setUrl(u); setTab("import"); }} />}

      {tab === "history" && (
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium text-zinc-500">{rows.length} import{rows.length === 1 ? "" : "s"}</h2>
            {failedCount > 0 && <button onClick={clearFailed} className="text-sm text-zinc-500 hover:text-red-600">Clear {failedCount} failed</button>}
          </div>
          <StockWatch rows={rows} onDone={() => setWatchTick((n) => n + 1)} />
          {rows.length === 0 ? <p className="text-sm text-zinc-400">Nothing imported yet.</p> : (
            <ul className="divide-y divide-zinc-200 rounded-lg border border-zinc-200 bg-white">
              {rows.map((r) => (
                <li key={r.id} className="flex items-center gap-3 p-3">
                  {r.thumb ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={r.thumb} alt="" className="h-12 w-12 rounded object-cover bg-zinc-100" /> : <div className="h-12 w-12 rounded bg-zinc-100" />}
                  <div className="min-w-0 flex-1">
                    <button onClick={() => open(r.id)} disabled={r.status === "failed"} className="block max-w-full truncate text-left text-sm font-medium hover:underline disabled:no-underline disabled:cursor-default">{r.title}</button>
                    <p className="text-xs text-zinc-500">{new Date(r.createdAt).toLocaleString()} · {r.asin}</p>
                    {r.status !== "failed" && <StockLine key={watchTick} row={r} />}
                    {r.error && <p className="text-xs text-red-600 truncate" title={r.error}>{r.error}</p>}
                  </div>
                  <div className="text-right text-xs space-y-1 shrink-0">
                    <div className={r.status === "failed" ? "text-red-600" : "text-zinc-600"}>{r.status}</div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {r.status !== "failed" && <button onClick={() => open(r.id)} className="text-xs rounded border border-zinc-300 px-2 py-1 text-zinc-700 hover:bg-zinc-50">Edit</button>}
                    {r.status === "failed" && <button onClick={() => run(r.sourceUrl, true)} disabled={busy} className="text-xs underline text-zinc-600 disabled:opacity-40">Retry</button>}
                    {confirmDel === r.id ? (
                      <span className="flex items-center gap-2 text-xs">
                        <button onClick={() => remove(r.id)} className="text-red-600 font-medium">Delete</button>
                        <button onClick={() => setConfirmDel(null)} className="text-zinc-500">Cancel</button>
                      </span>
                    ) : (
                      <button onClick={() => setConfirmDel(r.id)} aria-label="Delete import" title="Delete import" className="text-zinc-400 hover:text-red-600">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6" /></svg>
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-zinc-400">Deleting an import removes it from Opex only. Listings already uploaded to eBay are not touched.</p>
        </section>
      )}
    </main>
  );
}
