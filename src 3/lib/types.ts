export type Variation = {
  asin?: string;
  attributes: Record<string, string>;   // e.g. { Color: "Red", Size: "M" }
  images: string[];
  upc?: string;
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
  price?: string;           // optional list price chosen in the calculator; used in the draft CSV
  missing: string[];        // human-readable gaps; never guessed
};

export type Stage = "retrieving" | "extracting" | "preparing" | "ready";
