# Amazon → eBay Draft — status

## Built (typechecks, `next build` passes)
- Password-gated single-user app (Next.js 15, TS, Tailwind, Supabase).
- Import: amazon.com URL/ASIN validation, duplicate detection, Bright Data Amazon Scraper (sync, async fallback, retries),
  tolerant normalizer (images upgraded to full size, item specifics, UPC, variations; nothing invented), raw response always stored.
  Child variation pages fetched (max 12) for exact attributes + per-variation images.
- Real stage tracking (retrieving → extracting → preparing → ready) from the DB, polled by the UI.
- eBay: OAuth (encrypted tokens), category suggestion, required-specifics check, image re-hosting via Media API (falls back to original URL),
  inventory items, variation group, UNPUBLISHED offers (never publishes), resumable progress after partial failure.
- UI: import bar, preview/edit, missing-info panel, history with draft status.

## NOT yet verified against live services (needs your keys)
1. Bright Data response field names — normalizer is defensive, but check the first real import and tell me what's blank.
2. Whether API-created unpublished offers appear in Seller Hub Drafts. If they don't, the Seller Hub CSV fallback you chose is NOT built yet.
3. Media API image hosting scope/endpoint on your production keyset.
4. Variation-group creation on a real multi-variant product.

## Known limits
- amazon.com only, US eBay only. Short links (a.co) not resolved.
- Placeholder price 9999.00 on every offer (eBay requires one). Uses your first shipping/payment/return policy.
- Quantity 1. Condition NEW.
- Amazon images/descriptions may be copyrighted by the brand/seller; eBay can remove listings (VeRO). Review before publishing.
- Scraping providers operate against Amazon's terms; this is why no official API is used.

## Credentials needed
| Var | Where |
|---|---|
| BRIGHTDATA_API_KEY | brightdata.com → free account → API key (5,000 free credits/month) |
| EBAY_CLIENT_ID / CLIENT_SECRET / RUNAME | you have these; RuName's "Auth accepted URL" = https://YOUR-APP.vercel.app/api/ebay/callback |
| SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY | new Supabase project; run supabase/schema.sql in SQL editor |
| APP_PASSWORD, SESSION_SECRET, TOKEN_ENCRYPTION_KEY | choose / `openssl rand -base64 32` |
| APP_URL | your Vercel URL |

## Deploy
GitHub: you have a verified Student Developer Pack (through 2028-09-27). The app needs nothing from it; a normal private repo is enough.
Push to GitHub → import in Vercel → add the env vars above → deploy → open app → Connect eBay.



