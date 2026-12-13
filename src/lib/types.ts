export type Variation = {
  asin?: string;
  attributes: Record<string, string>;   // e.g. { Color: "Red", Size: "M" }
  images: string[];
  upc?: string;
  price?: number;       // Amazon price for this variation (absent when Amazon showed none)
  listPrice?: string;   // your eBay list price for this variation (from the calculator or typed in)
};

export type Product = {
  asin: string;
  sourceUrl: string;
  title: string;            // original Amazon title
  ebayTitle: string;        // <= 80 chars
  brand: string;
  manufacturer: string;
  model: string;
  mpn: string;
  gtin: string;             // UPC/EAN/GTIN if present
  description: string;      // plain text/HTML-safe
  features: string[];
  images: string[];
  specifics: Record<string, string>;   // eBay item specifics (Brand, Color, Material ...)
  details: Record<string, string>;     // all Amazon product details; matched to eBay aspects when names line up
  dimensions: string;
  weight: string;
  amazonCategory: string;
  ebayCategoryId: string;
  ebayCategoryName: string;
  variationAxes: string[];  // e.g. ["Color","Size"]
  variations: Variation[];
  amazonPrice?: number;     // Amazon's current price for the pasted product, when known
  price?: string;           // optional list price chosen in the calculator; used in the draft CSV
  missing: string[];        // human-readable gaps; never guessed
};

export type Stage = "retrieving" | "extracting" | "preparing" | "ready";
