// What you pay a store on top of its price. Texas sales tax at ZIP 77498 (Sugar Land) is 8.25% (6.25% state + 2% city).
// One setting shared by the Calculator, Research and Discover tabs (localStorage key "calc:extra"), so a profit number means the same thing everywhere.
// Counting the tax is the safe default: it only lowers the profit shown. Set it to 0 if you buy tax-exempt (for example with a resale certificate).
export const DEFAULT_BUY_TAX = "8.25";
export const BUY_TAX_KEY = "calc:extra";

/** The stored percentage. The first time this runs, an unset or zero value becomes 8.25 once (the old default was 0); after that your own value, including 0, is kept. */
export function readBuyTax(): string {
  try {
    const v = localStorage.getItem(BUY_TAX_KEY);
    if (!localStorage.getItem("calc:extraV20")) {
      localStorage.setItem("calc:extraV20", "1");
      if (v === null || v.trim() === "" || parseFloat(v) === 0) { localStorage.setItem(BUY_TAX_KEY, DEFAULT_BUY_TAX); return DEFAULT_BUY_TAX; }
    }
    return v ?? DEFAULT_BUY_TAX;
  } catch { return DEFAULT_BUY_TAX; }
}
