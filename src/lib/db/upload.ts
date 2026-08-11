import type { SupabaseClient } from '@supabase/supabase-js';
import { uploadPath, type AttachmentRef } from '../attachments';
import { FILES_BUCKET, type Database } from '../supabase/database.types';

/**
 * Uploads the user's attachments straight from the browser to Storage, then
 * hands the server only their paths.
 *
 * Going direct keeps multi-megabyte bodies off the app server entirely — the
 * bucket's RLS policy is what authorises the write, since every key starts with
 * the caller's own user id.
 */
export async function uploadAttachments(
  supabase: SupabaseClient<Database>,
  userId: string,
  files: File[],
): Promise<AttachmentRef[]> {
  return Promise.all(
    files.map(async (file) => {
      const path = uploadPath(userId, crypto.randomUUID().slice(0, 8), file.name);

      const { error } = await supabase.storage
        .from(FILES_BUCKET)
        .upload(path, file, { contentType: file.type, upsert: false });

      if (error) throw new Error(`Could not upload ${file.name}: ${error.message}`);

      return { name: file.name, path, mime: file.type, bytes: file.size };
    }),
  );
}
