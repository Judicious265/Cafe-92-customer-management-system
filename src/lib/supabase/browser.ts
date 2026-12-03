import { createBrowserClient } from "@supabase/ssr";

/** Browser client for staff dashboards (uses the anon key; RLS applies). */
export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  );
}
