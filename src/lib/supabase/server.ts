import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import type { Database } from './database.types';
import { supabaseEnv } from './env';

/**
 * Server client bound to the request's cookies, so queries run as the signed-in
 * user and RLS applies. There is deliberately no service-role client anywhere in
 * this project — every write goes through the caller's own permissions.
 */
export async function supabaseServer() {
  const { url, anonKey } = supabaseEnv();
  const store = await cookies();

  return createServerClient<Database>(url, anonKey, {
    cookies: {
      getAll: () => store.getAll(),
      setAll(list) {
        try {
          for (const { name, value, options } of list) store.set(name, value, options);
        } catch {
          // Server Components cannot set cookies; middleware refreshes the
          // session on every request, so dropping the write here is safe.
        }
      },
    },
  });
}

/** The signed-in user, or null. */
export async function currentUser() {
  const supabase = await supabaseServer();
  const { data } = await supabase.auth.getUser();
  return data.user;
}
