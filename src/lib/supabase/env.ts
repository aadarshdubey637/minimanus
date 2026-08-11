/**
 * Reads the two public Supabase settings, failing loudly instead of letting a
 * missing key surface later as an opaque `fetch failed`.
 *
 * Both are `NEXT_PUBLIC_` because the browser needs them. The anon key is safe
 * to ship — row level security is what protects the data, not the key.
 */
export function supabaseEnv() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    throw new Error(
      'Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL and ' +
        'NEXT_PUBLIC_SUPABASE_ANON_KEY in .env.local, then restart the dev server.',
    );
  }
  return { url, anonKey };
}
