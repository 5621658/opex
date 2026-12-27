"use client";
import { useEffect, useRef, useState } from "react";
import { confirmDelivery, localDay } from "@/lib/delivery";
import { demandFor, netProfit, type Money } from "@/lib/discover";
import type { SoldInfo } from "@/lib/ebay";
import { keyOfItem, readPaste, type PasteItem } from "@/lib/pasteparse";
import { difference, SAME_PHOTO, signature } from "@/lib/photo";
import type { Checked, Hit } from "@/lib/pastecheck";

type Row = { item: PasteItem; hits?: Hit[]; rejected?: { title: string; why: string }[]; error?: string; at?: number };
const usd = (v: number) => (v < 0 ? "-$" : "$") + Math.abs(v).toFixed(2);
const read = <T,>(k: string, d: T): T => { try { return (JSON.parse(localStorage.getItem(k) ?? "") as T) ?? d; } catch { return d; } };
const save = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked: keep going */ } };
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const low = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor((s.length - 1) * 0.25)]; };
const FRESH = 12 * 3600_000;
const CHUNK = 10;
type Dated = { days: number; text: string; at: number };
const storeOf = (i: PasteItem) => (i.store ? "AliExpress" : "Amazon");
const bulky = (t: string) => [...t.matchAll(/(\d{2,3})\s*(?:x|×)\s*(\d{2,3})\s*(?:inch|in\b|")/gi)].some((m) => Math.max(Number(m[1]), Number(m[2])) >= 18);
/** "Sat, Jan 2": the day you have to ship an order placed today. */
export const shipBy = (days: number, now = Date.now()) => new Date(`${localDay(now + days * 86400_000)}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

/** What one product would earn, from the eBay listings you haven't ruled out. */
export function value(row: Row, no: Set<string>, money: Money) {
  const hits = (row.hits ?? []).filter((h) => !no.has(`${keyOfItem(row.item)}|${h.itemId}`));
  if (!hits.length) return undefined;
  const all = hits.map((h) => h.price); const soldOnes = hits.filter((h) => (h.sold ?? 0) > 0).map((h) => h.price);
  // the careful number: what the listings that sold are priced at, but never above the middle asking price
  const sell = soldOnes.length ? Math.min(median(soldOnes), median(all)) : low(all);
  const map = new Map<string, SoldInfo>(hits.map((h) => [h.itemId, { itemId: h.itemId, ok: true, sold: h.sold, created: h.created }]));
  const d = demandFor(hits.map((h) => h.itemId), map);
  return { hits, sell, sold: d.soldTotal, perMonth: d.perMonth, ...netProfit(sell, row.item.price, money) };
}

const sigCache = new Map<string, Promise<number[]>>();
function photoSignature(src: string): Promise<number[]> {
  let p = sigCache.get(src);
  if (!p) {
    p = new Promise<number[]>((done) => {
      const img = new Image();
      img.onload = () => {
        try {
          const k = Math.min(1, 200 / Math.max(img.width, img.height)); const w = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k));
          const c = document.createElement("canvas"); c.width = w; c.height = h; const x = c.getContext("2d")!; x.fillStyle = "#fff"; x.fillRect(0, 0, w, h); x.drawImage(img, 0, 0, w, h);
          done(signature(x.getImageData(0, 0, w, h)));
        } catch { done([]); }
      };
      img.onerror = () => done([]);
      img.src = `/api/img?u=${encodeURIComponent(src)}`;
    });
    sigCache.set(src, p);
  }
  return p;
}

function Photo({ src, alt }: { src: string; alt: string }) {
  // eslint-disable-next-line @next/next/no-img-element
  return src ? <img src={src} alt={alt} referrerPolicy="no-referrer" className="h-28 w-28 rounded bg-zinc-50 object-contain" /> : <div className="flex h-28 w-28 items-center justify-center rounded bg-zinc-100 text-[10px] text-zinc-400">no photo</div>;
}

/** The eBay listings next to the Amazon item, with the ones that reuse Amazon's photo marked and moved first. */
function Compare({ row, hits, onNo }: { row: Row; hits: Hit[]; onNo: (itemId: string) => void }) {
  const [same, setSame] = useState<Record<string, boolean>>({});
  useEffect(() => {
    let live = true;
    if (!row.item.image) return;
    (async () => {
      const a = await photoSignature(row.item.image); if (!a.length) return;
      const out: Record<string, boolean> = {};
      for (const h of hits.slice(0, 8)) if (h.image) out[h.itemId] = difference(a, await photoSignature(h.image)) <= SAME_PHOTO;
      if (live) setSame(out);
    })();
    return () => { live = false; };
  }, [row.item.image, hits.map((h) => h.itemId).join()]);   // eslint-disable-line react-hooks/exhaustive-deps
  const order = [...hits].sort((a, b) => Number(same[b.itemId] ?? false) - Number(same[a.itemId] ?? false)).slice(0, 4);
  return (
    <div className="flex gap-3 overflow-x-auto pb-1">
      <figure className="w-28 shrink-0 text-[11px] text-zinc-600">
        <Photo src={row.item.image} alt={`${storeOf(row.item)} item`} />
        <figcaption><b>{storeOf(row.item)} {usd(row.item.price)}</b><br /><a href={row.item.url} target="_blank" rel="noreferrer" className="underline">open</a></figcaption>
      </figure>
      <div className="w-px shrink-0 bg-zinc-200" />
      {order.map((h) => (
        <figure key={h.itemId} className="w-28 shrink-0 text-[11px] text-zinc-600">
          <Photo src={h.image} alt="eBay listing" />
          <figcaption>
            <b>eBay {usd(h.price)}</b>{h.sold !== undefined ? ` · ${h.sold} sold` : ""}<br />
            {same[h.itemId] && <span className="text-emerald-700">Same photo<br /></span>}
            {h.unsure.length > 0 && <span className="text-amber-700">Check {h.unsure.join(", ")}<br /></span>}
            <span className="line-clamp-2" title={h.title}>{h.title}</span>
            <a href={h.url} target="_blank" rel="noreferrer" className="underline">open</a> · <button onClick={() => onNo(h.itemId)} className="text-red-700 underline">Not the same</button>
          </figcaption>
        </figure>
      ))}
    </div>
  );
}

export default function PasteScout({ money, maxDays, excluded, onImport }: { money: Money; maxDays: number; excluded: string[]; onImport: (url: string, listAt?: number) => void }) {
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [no, setNo] = useState<string[]>([]); const [yes, setYes] = useState<string[]>([]);
  const [dates, setDates] = useState<Record<string, Dated>>({}); const [typed, setTyped] = useState<Record<string, string>>({}); const [dateMsg, setDateMsg] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(""); const [note, setNote] = useState(""); const [error, setError] = useState("");
  const rowsRef = useRef<Record<string, Row>>({}); const working = useRef(false);
  const update = (next: Record<string, Row>) => {
    const keep = Object.fromEntries(Object.entries(next).slice(-300));
    rowsRef.current = keep; setRows(keep); save("paste:rows", keep);
  };
  useEffect(() => { rowsRef.current = read("paste:rows", {}); setRows(rowsRef.current); setNo(read("paste:no", [])); setYes(read("paste:yes", [])); setDates(read("paste:dates", {})); }, []);

  // a delivery date you read off the product page today replaces the one from the results page
  const own = (i: PasteItem) => { const d = dates[keyOfItem(i)]; return d && Date.now() - d.at < 24 * 3600_000 ? d : undefined; };
  const daysOf = (i: PasteItem) => own(i)?.days ?? i.days;
  const tooSlow = (i: PasteItem) => (daysOf(i) ?? 0) > maxDays;
  const skipped = (i: PasteItem) => i.price > money.maxCost || tooSlow(i) || !!i.options || /\b(renewed|refurbished|pre-?owned|open box|used)\b/i.test(i.title) || excluded.some((x) => i.title.toLowerCase().includes(x));

  async function take(items: PasteItem[]) {
    if (working.current) return;
    setError(""); setNote("");
    if (!items.length) { setError("No listings found in what you pasted. On an Amazon or AliExpress results page press Ctrl+A, then Ctrl+C, then paste here."); return; }
    if (!(money.ship > 0)) { setError("Enter what a shipping label costs you (Shipping label $ below), then paste again."); return; }
    const next = { ...rowsRef.current };
    for (const item of items) {
      const k = keyOfItem(item); const old = next[k];
      // keep an earlier eBay answer when the Amazon price hasn't changed
      const keep = old?.hits && !old.error && old.item.price === item.price && Date.now() - (old.at ?? 0) < FRESH;
      delete next[k]; next[k] = keep ? { ...old, item } : { item };
    }
    update(next);
    const late = items.filter(tooSlow).length, pricey = items.filter((i) => i.price > money.maxCost).length;
    const todo = items.filter((i) => !skipped(i) && !next[keyOfItem(i)].hits);
    const multi = items.filter((i) => i.options).length;
    const lead = `Read ${items.length} listings${late ? `, ${late} too slow (over ${maxDays} days)` : ""}${pricey ? `, ${pricey} cost over $${money.maxCost}` : ""}${multi ? `, ${multi} hide several sizes behind one price` : ""}.`;
    working.current = true;
    try {
      for (let i = 0; i < todo.length; i += CHUNK) {
        const part = todo.slice(i, i + CHUNK);
        setBusy(`${lead} Checking eBay: ${i} of ${todo.length}…`);
        const r = await fetch("/api/discover/paste", { method: "POST", body: JSON.stringify({ items: part.map((p) => ({ key: keyOfItem(p).slice(0, 100), title: p.title, price: p.price, store: p.store })), money }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
        const done = { ...rowsRef.current };
        for (const c of j.items as Checked[]) {
          const at = Object.keys(done).find((k) => k.slice(0, 100) === c.key); if (!at) continue;
          done[at] = c.error ? { item: done[at].item, error: c.error } : { item: done[at].item, hits: c.hits, rejected: c.rejected, at: Date.now() };
        }
        update(done);
        const limit = (j.items as Checked[]).find((c) => /call limit/i.test(c.error ?? ""));
        if (limit) throw new Error(limit.error);
      }
      setNote(`${lead} Checked ${todo.length} new ones on eBay. Go to the next results page and paste that one too.`);
    } catch (e) { setError((e as Error).message); setNote(lead); }
    finally { working.current = false; setBusy(""); }
  }

  const mark = (list: string[], set: (v: string[]) => void, key: string, v: string) => { const n = [...list.filter((x) => x !== v), v].slice(-2000); set(n); save(key, n); };
  const noSet = new Set(no);
  const all = Object.entries(rows).map(([k, row]) => ({ k, row, v: value(row, noSet, money) }));
  const good = all.filter((x) => !skipped(x.row.item) && x.v && x.v.net >= money.minProfit);
  const sells = good.filter((x) => x.v!.sold > 0).sort((a, b) => Number(yes.includes(b.k)) - Number(yes.includes(a.k)) || b.v!.net * Math.max(0.2, b.v!.perMonth) - a.v!.net * Math.max(0.2, a.v!.perMonth));
  const unproven = good.filter((x) => x.v!.sold === 0);
  const rest = all.filter((x) => !good.includes(x));
  const why = (x: (typeof all)[number]) => {
    const i = x.row.item;
    if (tooSlow(i)) return `arrives in ${daysOf(i)} days${i.fastest && !own(i) ? " at the very fastest" : ""}`;
    if (i.options) return `one price for several options (${i.options}), so it can't be compared fairly`;
    if (i.price > money.maxCost) return `costs ${usd(i.price)}`;
    if (skipped(i)) return "used, renewed or on your never-show list";
    if (x.row.error) return x.row.error;
    if (!x.row.hits) return "not checked yet (paste the page again)";
    if (!x.v) return x.row.rejected?.[0] ? `no exact match on eBay. Closest: ${x.row.rejected[0].why}` : "nothing like it found on eBay";
    return `would make ${usd(x.v.net)} (eBay about ${usd(x.v.sell)})`;
  };

  const checkDate = (k: string, i: PasteItem) => {
    const d = confirmDelivery(typed[k] ?? "", storeOf(i));
    if (d?.days === undefined) { setDateMsg((m) => ({ ...m, [k]: "No date found. Copy the line that says when it arrives, for example: Delivery: Jan 02 - 05." })); return; }
    const next = { ...dates, [k]: { days: d.days, text: (typed[k] ?? "").trim().slice(0, 90), at: Date.now() } };
    setDates(next); save("paste:dates", next); setDateMsg((m) => ({ ...m, [k]: "" }));
  };
  const card = ({ k, row, v }: (typeof all)[number]) => {
    const i = row.item; const sure = yes.includes(k); const dated = own(i);
    // an AliExpress results page only shows the best case, so the real date has to come from the product page
    const needDate = !!i.store && !dated;
    return (
      <div key={k} className={`space-y-2 rounded-lg border bg-white p-3 ${sure ? "border-emerald-400" : "border-zinc-200"}`}>
        <p className="text-sm font-medium text-zinc-900">{i.title}</p>
        <Compare row={row} hits={v!.hits} onNo={(id) => mark(no, setNo, "paste:no", `${k}|${id}`)} />
        <p className="text-xs text-zinc-700">Buy {usd(i.price)}{money.extra > 0 ? " + tax" : ""}, sell about <b>{usd(v!.sell)}</b>, net <b className="text-emerald-700">{usd(v!.net)}</b>. {v!.sold > 0 ? <>{v!.sold} sold, about {v!.perMonth.toFixed(1)} a month.</> : "No sales seen."}</p>
        <ul className="text-xs text-amber-700">
          {dated ? <li className="text-emerald-700">✓ Your date &quot;{dated.text}&quot; reaches you in {dated.days} day{dated.days === 1 ? "" : "s"}, by your {shipBy(maxDays)} ship-by date.{dated.days === maxDays ? " No spare day." : ""}</li>
            : i.days === undefined ? <li>⚠ No delivery date was read: check it on {storeOf(i)}.</li>
              : i.fastest ? <li>⚠ &quot;{i.delivery}&quot; is the best case, not a promise.</li> : <li className="text-zinc-500">{i.delivery}</li>}
          {i.promo && <li>⚠ Offer price ({i.promo}). Check what checkout really charges, especially for a second one.</li>}
          {i.store && i.price < 10 && <li>⚠ Small AliExpress orders may pay shipping. Check checkout.</li>}
          {bulky(i.title) && <li>⚠ Bulky item: the label will likely cost more than your {usd(money.ship)}.</li>}
          {i.minOrder > 0 && <li>⚠ Free delivery only on orders over ${i.minOrder}.</li>}
          {i.coupon && <li className="text-zinc-500">{i.coupon} (not counted in the profit)</li>}
          {i.lowStock && <li>⚠ {i.lowStock}</li>}
          {v!.hits.length === 1 && <li>⚠ Only one matching eBay listing, so the price could be wrong.</li>}
          {v!.sold > 0 && v!.perMonth < 1 && <li>⚠ Sells less than once a month.</li>}
        </ul>
        {!!i.store && <div className="flex flex-wrap items-center gap-2 text-xs">
          <input aria-label="Delivery line from the product page" value={typed[k] ?? ""} onChange={(e) => setTyped((t) => ({ ...t, [k]: e.target.value }))} placeholder="Delivery: Jan 02 - 05" className="min-w-0 flex-1 rounded border border-zinc-300 px-2 py-1" />
          <button onClick={() => checkDate(k, i)} className="rounded border border-zinc-300 px-2.5 py-1">Check date</button>
          {dateMsg[k] && <p className="w-full text-red-700">{dateMsg[k]}</p>}
        </div>}
        <div className="flex flex-wrap items-center gap-3 text-xs">
          {!sure ? <button onClick={() => mark(yes, setYes, "paste:yes", k)} className="rounded border border-emerald-600 px-3 py-1.5 text-emerald-700">✓ Same item</button>
            : i.store ? <span>{needDate ? "Now paste the delivery date from the product page above." : <b className="text-emerald-700">Ready. Opex can&apos;t import AliExpress yet, so create this listing on eBay by hand.</b>}</span>
              : i.asin ? <button onClick={() => onImport(i.url, Math.round(v!.sell * 100) / 100)} className="rounded bg-zinc-900 px-3 py-1.5 text-white">Import and list at {usd(v!.sell)}</button>
              : <a href={i.url} target="_blank" rel="noreferrer" className="underline">Find it on Amazon, then paste its link in Import</a>}
          {sure && <span className="text-emerald-700">Confirmed by you</span>}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-3">
      <div className="space-y-2 rounded-lg border border-zinc-200 bg-white p-3">
        <p className="text-sm font-semibold text-zinc-900">Paste an Amazon or AliExpress results page</p>
        <p className="text-xs text-zinc-500">Scroll to the bottom, press Ctrl+A, then Ctrl+C. Click the box and press Ctrl+V. Uses only eBay&apos;s free lookups.</p>
        <p className="text-xs text-zinc-700">An order placed today ships by <b>{shipBy(maxDays)}</b>, so items must reach you within {maxDays} days.</p>
        <textarea aria-label="Paste a results page here" rows={2} value="" onChange={() => undefined} disabled={!!busy} placeholder={busy ? "Working…" : "Paste here (Ctrl+V)"}
          onPaste={(e) => { e.preventDefault(); void take(readPaste(e.clipboardData.getData("text/html"), e.clipboardData.getData("text/plain"))); }}
          className="w-full rounded border border-dashed border-zinc-400 p-2 text-sm" />
        {busy && <p className="text-xs text-zinc-700">{busy}</p>}
        {note && !busy && <p className="text-xs text-zinc-700">{note}</p>}
        {error && <p className="text-sm text-red-700">{error}</p>}
        {all.length > 0 && !busy && <button onClick={() => { update({}); setNote(""); setError(""); }} className="text-xs text-zinc-500 underline">Clear the list ({all.length})</button>}
      </div>
      {sells.length > 0 && <p className="text-sm font-semibold text-zinc-900">Possible profit ({sells.length}) <span className="font-normal text-zinc-500">compare the photos before you buy</span></p>}
      {sells.map(card)}
      {unproven.length > 0 && <details className="text-xs text-zinc-600"><summary className="cursor-pointer">Price gap but no sales seen ({unproven.length})</summary><div className="mt-2 space-y-3">{unproven.map(card)}</div></details>}
      {rest.length > 0 && !busy && <details className="text-xs text-zinc-500"><summary className="cursor-pointer">Passed over ({rest.length})</summary>
        <ul className="mt-2 space-y-1">{rest.slice(-150).map((x) => <li key={x.k}><a href={x.row.item.url} target="_blank" rel="noreferrer" className="underline">{x.row.item.title.slice(0, 70)}</a>: {why(x)}</li>)}</ul>
        {no.length > 0 && <button onClick={() => { setNo([]); save("paste:no", []); }} className="mt-2 underline">Undo all &quot;Not the same&quot; choices</button>}
      </details>}
    </div>
  );
}
