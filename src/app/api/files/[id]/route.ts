import { serveStoredFile } from '@/lib/db/signed-file';

export const runtime = 'nodejs';

/** A generated PDF. `?download=1` forces a save rather than an inline view. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const download = new URL(req.url).searchParams.get('download') === '1';
  return serveStoredFile('task_files', id, download);
}
