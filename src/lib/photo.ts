/** Do two product photos show the same picture? Works on raw pixels so it can be tested without a browser. Sellers often reuse the maker's photo; when they don't, this says nothing. */
export type Pixels = { data: Uint8ClampedArray | Uint8Array; width: number; height: number };
const N = 24;

/** Crop away the white border, then shrink to a small fixed grid. */
export function signature(p: Pixels): number[] {
  let x0 = p.width, y0 = p.height, x1 = -1, y1 = -1;
  for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) {
    const i = (y * p.width + x) * 4;
    if (p.data[i] < 235 || p.data[i + 1] < 235 || p.data[i + 2] < 235) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) return [];
  const w = x1 - x0 + 1, h = y1 - y0 + 1; const out: number[] = [];
  for (let gy = 0; gy < N; gy++) for (let gx = 0; gx < N; gx++) {
    const ax = x0 + Math.floor((gx * w) / N), bx = Math.max(ax + 1, x0 + Math.floor(((gx + 1) * w) / N));
    const ay = y0 + Math.floor((gy * h) / N), by = Math.max(ay + 1, y0 + Math.floor(((gy + 1) * h) / N));
    let r = 0, g = 0, b = 0, n = 0;
    for (let y = ay; y < by; y++) for (let x = ax; x < bx; x++) { const i = (y * p.width + x) * 4; r += p.data[i]; g += p.data[i + 1]; b += p.data[i + 2]; n++; }
    out.push(r / n, g / n, b / n);
  }
  return out;
}
/** Average difference per color channel, 0 = identical, 255 = opposite. */
export function difference(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 255;
  let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}
export const SAME_PHOTO = 14;
