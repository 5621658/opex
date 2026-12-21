// The delivery rule: a product only counts as an opportunity when it can be in your hands within your limit (default 3 days) AND that was checked, not assumed.
// Pure logic, no network calls. Every Delivery says where its information came from and when it was checked.

export type Delivery = {
  // verified  = an official per-product, per-location source said so (Best Buy store stock near your ZIP)
  // confirmed = you read the date off the store's own page or checkout for your address and entered it
  // reported  = the store's page said so, but for the scraper's location, not yours
  // none      = nothing usable (no data, or a lookup failed)
  // blocked   = shown not to work (no store near you has it, or the store says it can't be picked up)
  status: "verified" | "confirmed" | "reported" | "none" | "blocked";
  method: "pickup" | "ship";
  days?: number;          // whole days from today until you have it (0 = today)
  text: string;           // plain words for the card
  source: string;         // who said so
  at: number;             // when it was checked (ms)
  shipCost?: number;      // delivery charge found in the same text (0 = free, undefined = not stated)
  place?: string; miles?: number; lowStock?: boolean;
};
export type Qualification = { q: "qualified" | "needs_check" | "unqualified"; why: string };

export const TZ = "America/Chicago";
// hours a check stays trustworthy: store stock changes by the hour, a date read at checkout lasts about a day
const TTL_H = { verified: 6, confirmed: 24 } as const;

const pad = (n: number) => String(n).padStart(2, "0");
/** Calendar date (YYYY-MM-DD) in the given time zone. */
export function localDay(ms: number, tz = TZ): string {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms));
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${g("year")}-${g("month")}-${g("day")}`;
}
export const diffDays = (fromIso: string, toIso: string) => Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86400_000);
const dow = (iso: string) => new Date(`${iso}T12:00:00Z`).getUTCDay();
/** Calendar days from today until n business days (Saturdays and Sundays skipped; holidays aren't known). */
export function addBusinessDays(todayIso: string, n: number): number {
  let d = 0, c = 0; const start = dow(todayIso);
  while (c < n && d < 400) { d++; const w = (start + d) % 7; if (w !== 0 && w !== 6) c++; }
  return d;
}

const MON = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const DATE_RE = new RegExp(`\\b(${MON})\\.?\\s+(\\d{1,2})(?!\\d)(?:st|nd|rd|th)?(?:\\s*(?:-|–|—|to)\\s*(\\d{1,2})(?!\\d)(?:st|nd|rd|th)?)?`, "g");
const WEEKDAY_RE = /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tues?|wed|thu(?:rs?)?|fri|sat)\b/;

/**
 * Days from today until the LATEST arrival mentioned in a piece of text ("FREE delivery Tuesday, December 23", "Tomorrow", "Dec 23 - 26",
 * "ready in 2 hours", "3 business days"). Latest, because a range has to be judged by its worst case. Undefined when no arrival can be read.
 */
export function arrivalDays(text: string, now = Date.now(), tz = TZ): number | undefined {
  const t = text.toLowerCase().replace(/\s+/g, " "); const today = localDay(now, tz); const y = Number(today.slice(0, 4)); const out: number[] = [];
  let dated = false;
  for (const m of t.matchAll(DATE_RE)) {
    const mon = MONTHS.indexOf(m[1].slice(0, 3));
    for (const ds of [m[2], m[3]]) {
      if (!ds) continue; const day = Number(ds); if (day < 1 || day > 31) continue;
      let d = diffDays(today, `${y}-${pad(mon + 1)}-${pad(day)}`);
      if (d < -45) d = diffDays(today, `${y + 1}-${pad(mon + 1)}-${pad(day)}`);   // "Jan 2" read in late December
      if (d >= 0 && d <= 90) { out.push(d); dated = true; }
    }
  }
  if (/\btoday\b|\bsame[- ]?day\b/.test(t)) out.push(0);
  if (/\btomorrow\b/.test(t)) out.push(1);
  if (!dated) {   // a bare weekday ("Tuesday"): the next one, today included
    const w = t.match(WEEKDAY_RE);
    if (w) out.push((WEEKDAYS.indexOf(w[1].slice(0, 3)) - dow(today) + 7) % 7);
  }
  // pickup readiness. Only after the words ready / pickup / available, so "Order within 2 hrs" (an ordering cutoff) is never read as an arrival.
  const h = t.match(/\b(?:ready|pick ?-?up|available)\b[^.;]{0,40}?\b(\d{1,3})(?:\s*(?:-|–|to)\s*(\d{1,3}))?\s*(?:hours?|hrs?)\b/);
  if (h) out.push(diffDays(today, localDay(now + Math.max(Number(h[1]), Number(h[2] ?? 0)) * 3600_000, tz)));
  if (!out.length) {
    const r = t.match(/\b(\d{1,2})\s*(?:-|–|to)\s*(\d{1,2})\s*(business )?days?\b/) ?? t.match(/\b(\d{1,2})\s*(business )?days?\b/);
    if (r) {
      const range = r.length === 4; const n = Math.max(Number(r[1]), range ? Number(r[2]) : 0); const biz = range ? r[3] : r[2];
      out.push(biz ? addBusinessDays(today, n) : n);
    }
  }
  return out.length ? Math.max(...out) : undefined;
}

/** A delivery charge in the same text: "FREE delivery" = 0, "$5.99 delivery" = 5.99, nothing stated = undefined. */
export function shipCostOf(s: string): number | undefined {
  const paid = s.match(/\$\s?(\d+(?:\.\d{1,2})?)\s*(?:delivery|shipping)/i);
  if (/\bfree\b/i.test(s)) return 0;
  return paid ? Number(paid[1]) : undefined;
}

const strings = (v: unknown, depth = 0): string[] => {
  if (typeof v === "string") return [v]; if (depth > 2) return [];
  if (Array.isArray(v)) return v.flatMap((x) => strings(x, depth + 1));
  if (v && typeof v === "object") return Object.values(v as object).flatMap((x) => strings(x, depth + 1));
  return [];
};
const KEY = /deliver|arriv|fastest|shipping_(info|date|time)|ship_?date/i;

/** Which fields of an Amazon record talk about delivery. Shown on screen, so a missing field is visible instead of silently ignored. */
export function deliveryFields(raw: Record<string, any>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) if (/deliver|arriv|fastest|ship|prime|fulfil/i.test(k) && v !== null && v !== undefined && v !== "") out[k] = (typeof v === "string" ? v : JSON.stringify(v)).slice(0, 110);
  return out;
}

/**
 * What the Amazon product page itself says about arrival. Bright Data can't be told your ZIP (its Amazon input takes only a URL), so this is "reported", never "verified":
 * it is Amazon's own promise for the scraper's location. The FREE option decides, because that's the cost the profit math assumes.
 * Returns nothing when the record has no delivery text it can read.
 */
export function amazonDelivery(raw: Record<string, any>, now = Date.now(), tz = TZ): Delivery | undefined {
  const all: string[] = [];
  for (const [k, v] of Object.entries(raw)) if (KEY.test(k)) all.push(...strings(v).map((s) => s.replace(/\s+/g, " ").trim()).filter((s) => s.length > 2 && s.length < 400));
  if (!all.length) return undefined;
  const free = all.filter((s) => /\bfree\b/i.test(s) && !/fastest/i.test(s));
  const plain = all.filter((s) => !/fastest/i.test(s));
  const use = free.length ? free : plain.length ? plain : all;
  const read = use.map((s) => ({ s, d: arrivalDays(s, now, tz) })).filter((x): x is { s: string; d: number } => x.d !== undefined);
  if (!read.length) return undefined;
  const worst = read.reduce((a, b) => (b.d > a.d ? b : a));
  const prime = raw.is_prime === true || raw.prime === true || all.some((s) => /\bprime\b/i.test(s));
  return {
    status: "reported", method: "ship", days: worst.d, shipCost: free.length ? 0 : shipCostOf(worst.s),
    text: `Amazon's page says: "${worst.s.slice(0, 100)}"${prime ? " (Prime)" : ""}.`, source: "Amazon page (the scraper's location, not your ZIP)", at: now,
  };
}

/** What you read off the store's own page or checkout for your address, pasted or typed ("FREE delivery Tuesday, Dec 23", "Dec 23", "ready in 2 hours"). Undefined if no arrival can be read. */
export function confirmDelivery(text: string, store: string, now = Date.now(), tz = TZ): Delivery | undefined {
  const t = text.replace(/\s+/g, " ").trim(); if (!t) return undefined;
  const days = arrivalDays(t, now, tz); if (days === undefined) return undefined;
  const when = days <= 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
  return {
    status: "confirmed", method: /\b(pick ?-?up|ready|in[- ]store)\b/i.test(t) ? "pickup" : "ship", days, shipCost: shipCostOf(t),
    text: `You confirmed it arrives ${when}, from ${store}: "${t.slice(0, 90)}".`, source: `You, from ${store} for your address`, at: now,
  };
}

/** Is this good enough to buy against? Delivery is the first gate: nothing is "qualified" on an assumption. */
export function qualify(d: Delivery | undefined, maxDays: number, now = Date.now()): Qualification {
  if (!d || d.status === "none") return { q: "needs_check", why: d?.text ?? "No delivery information yet. Open the store's page with your ZIP set and enter the arrival date to qualify it." };
  if (d.status === "blocked") return { q: "unqualified", why: d.text };
  if (d.days !== undefined && d.days > maxDays) return { q: "unqualified", why: `${d.text} That is ${d.days} day${d.days === 1 ? "" : "s"}; your limit is ${maxDays}.${d.status === "reported" ? " (This is for the scraper's location. Enter your own date to override.)" : ""}` };
  if (d.status === "reported") return { q: "needs_check", why: `${d.text} That is for the scraper's location, not your ZIP: confirm the date for your address before you buy.` };
  const age = (now - d.at) / 3600_000; const ttl = TTL_H[d.status];
  if (age > ttl) return { q: "needs_check", why: `${d.text} Checked ${Math.round(age)} h ago (${d.status === "verified" ? "store stock changes by the hour" : "a date read at checkout goes stale"}): check again.` };
  if (d.days === undefined) return { q: "needs_check", why: `${d.text} No arrival time was given.` };
  return { q: "qualified", why: d.text };
}

/** Ranking multiplier: same day 1.0, then 4% less per day; official store stock beats a date you typed, which beats a page estimate. */
export function deliveryFactor(d: Delivery | undefined): number {
  if (!d || d.status === "none" || d.status === "blocked") return 0.7;
  const speed = Math.max(0.5, 1 - 0.04 * Math.max(0, d.days ?? 3));
  const trust = d.status === "verified" ? 1 : d.status === "confirmed" ? 0.97 : 0.85;
  return speed * trust;
}

// ---------- Best Buy store pickup ----------
export type BbStore = { id: string; name: string; city: string; distance: number; lowStock: boolean; minPickupHours?: number };
export type PickupLookup = { ispu: boolean; stores: BbStore[] };

/**
 * Turn Best Buy's "stores that have this SKU in stock near this ZIP" into a Delivery. Nothing is assumed: no store near you with stock means blocked.
 * (Best Buy's free API gives no delivery dates for shipping, so pickup is the only thing it can prove.)
 */
export function pickupDelivery(res: PickupLookup, zip: string, maxMiles: number, now = Date.now(), tz = TZ): Delivery {
  const base = { method: "pickup" as const, source: `Best Buy store inventory near ${zip}`, at: now, shipCost: 0 };
  const sorted = [...res.stores].sort((a, b) => a.distance - b.distance);
  if (!sorted.length) return { ...base, status: "blocked", text: `No Best Buy store near ${zip} shows this in stock for pickup.` };
  if (!res.ispu) return { ...base, status: "blocked", text: "Best Buy says this item isn't eligible for store pickup." };
  const near = sorted.filter((s) => s.distance <= maxMiles);
  if (!near.length) return { ...base, status: "blocked", text: `The closest Best Buy with it in stock is ${sorted[0].name} (${sorted[0].distance.toFixed(0)} miles away), beyond your ${maxMiles}-mile limit.` };
  const s = near[0]; const h = s.minPickupHours;
  const days = h === undefined ? 1 : diffDays(localDay(now, tz), localDay(now + Math.max(0, h) * 3600_000, tz));
  const ready = h === undefined ? "ready time not stated" : h <= 1 ? "ready in about an hour" : h < 48 ? `ready in about ${Math.round(h)} hours` : `ready in about ${Math.ceil(h / 24)} days`;
  return {
    ...base, status: "verified", days, place: `Best Buy ${s.name}`, miles: s.distance, lowStock: s.lowStock,
    text: `Pickup at Best Buy ${s.name}, ${s.distance.toFixed(1)} miles away, ${ready}${s.lowStock ? ", low stock" : ""}. ${near.length} store${near.length === 1 ? "" : "s"} within ${maxMiles} miles ${near.length === 1 ? "has" : "have"} it.`,
  };
}
/** The store lookup itself failed: that is "not checked", never "not available". */
export const pickupFailed = (msg: string, zip: string, now = Date.now()): Delivery => ({ status: "none", method: "pickup", text: `Couldn't check Best Buy store stock near ${zip}: ${msg.slice(0, 120)}`, source: "Best Buy store inventory", at: now });
