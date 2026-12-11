"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Product } from "@/lib/types";
import Editor from "./Editor";

type Row = { id: string; asin: string; status: string; error?: string; draftStatus: string; createdAt: string; title: string; thumb: string | null; offerIds: string[] };
const STAGES = [
  ["retrieving", "Retrieving product information"],
  ["extracting", "Extracting images and variations"],
  ["preparing", "Preparing eBay listing"],
  ["ready", "Ready to create draft"],
] as const;

export default function App() {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [dup, setDup] = useState<string | null>(null);
  const [current, setCurrent] = useState<{ id: string; product: Product } | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [ebay, setEbay] = useState<boolean | null>(null);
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
    if (j.product) { setCurrent({ id, product: j.product }); setError(""); window.scrollTo({ top: 0, behavior: "smooth" }); }
    else setError(j.error || "This import has no saved product data.");
  }

  async function run(force = false) {
    setError(""); setDup(null); setCurrent(null); setBusy(true); setStage("retrieving");
    const id = crypto.randomUUID();
    timer.current = setInterval(async () => {
      const r = await fetch(`/api/import/${id}`); if (r.ok) { const j = await r.json(); if (j.stage) setStage(j.stage); }
    }, 1200);
    try {
      const r = await fetch("/api/import", { method: "POST", body: JSON.stringify({ url, id, force }) });
      const j = await r.json();
      if (r.status === 409) { setDup(j.existingId); setError(j.error); }
      else if (!r.ok) setError(j.error || "Import failed");
      else { setCurrent({ id, product: j.product }); setUrl(""); }
    } catch { setError("Network error. Your progress is saved in history; try again."); }
    finally { if (timer.current) clearInterval(timer.current); setBusy(false); setStage(null); loadHistory(); }
  }

  const idx = stage ? STAGES.findIndex(([k]) => k === stage) : -1;
  return (
    <main className="mx-auto max-w-4xl p-4 sm:p-8 space-y-8">
      <header className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Opex</h1>
        <div className="flex items-center gap-3 text-sm">
          {ebay === null ? null : ebay
            ? <span className="text-emerald-700">● eBay connected</span>
            : <a href="/api/ebay/connect" className="rounded-lg bg-blue-600 text-white px-3 py-1.5">Connect eBay</a>}
          <button className="text-zinc-500 hover:text-zinc-900" onClick={async () => { await fetch("/api/auth", { method: "DELETE" }); location.reload(); }}>Sign out</button>
        </div>
      </header>

      <form onSubmit={(e) => { e.preventDefault(); if (url && !busy) run(); }} className="flex gap-2">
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
          {dup && <span className="flex gap-3 shrink-0"><button className="underline" onClick={() => open(dup)}>Open existing</button><button className="underline" onClick={() => run(true)}>Re-import</button></span>}
        </div>
      )}

      {current && <Editor key={current.id} id={current.id} initial={current.product} ebayConnected={!!ebay} onChanged={loadHistory} />}

      <section>
        <h2 className="text-sm font-medium text-zinc-500 mb-2">History</h2>
        {rows.length === 0 ? <p className="text-sm text-zinc-400">Nothing imported yet.</p> : (
          <ul className="divide-y divide-zinc-200 rounded-lg border border-zinc-200 bg-white">
            {rows.map((r) => (
              <li key={r.id} className="flex items-center gap-3 p-3">
                {r.thumb ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={r.thumb} alt="" className="h-12 w-12 rounded object-cover bg-zinc-100" /> : <div className="h-12 w-12 rounded bg-zinc-100" />}
                <div className="min-w-0 flex-1">
                  <button onClick={() => open(r.id)} className="block max-w-full truncate text-left text-sm font-medium hover:underline">{r.title}</button>
                  <p className="text-xs text-zinc-500">{new Date(r.createdAt).toLocaleString()} · {r.asin}</p>
                  {r.error && <p className="text-xs text-red-600 truncate">{r.error}</p>}
                </div>
                <div className="text-right text-xs space-y-1 shrink-0">
                  <div className={r.status === "failed" ? "text-red-600" : "text-zinc-600"}>{r.status}</div>
                  <div className={r.draftStatus === "created" ? "text-emerald-700" : r.draftStatus === "failed" ? "text-red-600" : "text-zinc-400"}>
                    {r.draftStatus === "created" ? <a className="underline" target="_blank" href="https://www.ebay.com/sh/lst/drafts">draft created ↗</a> : `draft: ${r.draftStatus}`}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
