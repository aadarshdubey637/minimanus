import { NextResponse } from 'next/server';
import { supabaseServer } from '../supabase/server';
import { FILES_BUCKET } from '../supabase/database.types';

/** Long enough for the redirect to land, short enough not to be worth sharing. */
const SIGNED_URL_TTL = 60;

/**
 * Serves one stored object by its database row id.
 *
 * RLS on the row *is* the ownership check — someone else's id simply returns no
 * row. Nothing here touches the filesystem, so there is no path to traverse.
 */
export async function serveStoredFile(
  table: 'task_files' | 'task_attachments',
  id: string,
  download: boolean,
): Promise<Response> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return new Response('Not found', { status: 404 });
  }

  const supabase = await supabaseServer();

  const { data: row } = await supabase
    .from(table)
    .select('name, storage_path')
    .eq('id', id)
    .maybeSingle();

  if (!row) return new Response('Not found', { status: 404 });

  const { data: signed, error } = await supabase.storage
    .from(FILES_BUCKET)
    .createSignedUrl(row.storage_path, SIGNED_URL_TTL, {
      // A string here makes Supabase set Content-Disposition: attachment.
      download: download ? row.name : false,
    });

  if (error || !signed) return new Response('Not found', { status: 404 });

  return NextResponse.redirect(signed.signedUrl, {
    headers: { 'Cache-Control': 'private, no-store' },
  });
}
