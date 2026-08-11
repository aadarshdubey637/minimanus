import { redirect } from 'next/navigation';
import Workspace from '@/components/Workspace';
import { failStaleRuns, listTaskStubs } from '@/lib/db/tasks';
import { supabaseServer } from '@/lib/supabase/server';

// Task history is per-user and changes on every run.
export const dynamic = 'force-dynamic';

export default async function Page() {
  const supabase = await supabaseServer();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  // Middleware already redirects, but a Server Component cannot assume that.
  if (!user) redirect('/login');

  // Runs killed mid-flight are still marked 'running'; settle them before the
  // list is read so the history never shows a task that will never finish.
  await failStaleRuns(supabase);

  // A read failure should not blank the app — start empty and let the run work.
  const stubs = await listTaskStubs(supabase).catch((err) => {
    console.error('Could not list tasks', err);
    return [];
  });

  return (
    <Workspace email={user.email ?? 'signed in'} userId={user.id} initialStubs={stubs} />
  );
}
