import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "./env";
// Untyped on purpose: schema lives in supabase/schema.sql and rows are validated at the API boundary.
let c: SupabaseClient<any, "public", any> | null = null;
export function db() {
  if (!c) c = createClient<any, "public", any>(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
  return c;
}
