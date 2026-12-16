// Your standing eBay settings. Every file Opex produces uses these. Edit here if a policy is renamed in Seller Hub.
// The policy names must match the names in Seller Hub > Account > Business policies EXACTLY.
export const SELLER = {
  quantity: 9,                                            // per item / per variation
  shippingProfile: "Free Shipping",
  paymentProfile: "eBay Managed Payments (283181775018)",
  returnProfile: "Returns allowed 14 days, buyer pays.",
  location: "Sugar Land, TX",                             // eBay wants "City, ST" in this column (no zip)
  postalCode: "77498",
  conditionId: "1000",                                    // New
  scheduleDaysAhead: 20,                                  // eBay allows scheduling up to 3 weeks out
};
