'use client';

import { createBrowserClient } from '@supabase/ssr';
import type { Database } from './database.types';
import { supabaseEnv } from './env';

let cached: ReturnType<typeof createBrowserClient<Database>> | null = null;

/**
 * Browser client, memoised so every component shares one auth session and one
 * token-refresh timer.
 */
export function supabaseBrowser() {
  if (cached) return cached;
  const { url, anonKey } = supabaseEnv();
  cached = createBrowserClient<Database>(url, anonKey);
  return cached;
}
