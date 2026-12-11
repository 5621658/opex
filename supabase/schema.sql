create table if not exists imports (
  id uuid primary key default gen_random_uuid(),
  asin text not null,
  marketplace text not null default 'amazon.com',
  source_url text not null,
  status text not null default 'imported',   -- importing | imported | failed | drafted | draft_failed
  stage text,                                 -- last stage reached
  error text,
  raw jsonb,                                  -- untouched provider response, never discarded
  product jsonb,                              -- normalized, user-editable listing
  ebay_sku text,
  ebay_offer_ids jsonb,
  ebay_group_key text,
  draft_status text not null default 'none',  -- none | created | failed
  draft_progress jsonb,                       -- per-step completion for recovery
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists imports_asin_idx on imports(asin);

create table if not exists ebay_auth (
  id int primary key default 1 check (id = 1),
  refresh_token_enc text,
  access_token_enc text,
  access_expires_at timestamptz,
  scopes text,
  updated_at timestamptz not null default now()
);
alter table imports enable row level security;
alter table ebay_auth enable row level security;
-- no policies: only the service-role key (server-side) can read/write.
