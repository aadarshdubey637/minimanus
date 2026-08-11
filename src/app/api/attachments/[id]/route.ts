import { serveStoredFile } from '@/lib/db/signed-file';

export const runtime = 'nodejs';

/** A file the user attached to a prompt. `?download=1` forces a save. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const download = new URL(req.url).searchParams.get('download') === '1';
  return serveStoredFile('task_attachments', id, download);
}
