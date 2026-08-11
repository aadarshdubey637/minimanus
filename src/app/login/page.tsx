'use client';

import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { supabaseBrowser } from '@/lib/supabase/client';

type Mode = 'signin' | 'signup';

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = params.get('next') || '/';

  const [mode, setMode] = useState<Mode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  // /auth/callback bounces failures back here as ?error=.
  const [error, setError] = useState<string | null>(params.get('error'));
  const [notice, setNotice] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;

    setBusy(true);
    setError(null);
    setNotice(null);

    try {
      const supabase = supabaseBrowser();

      if (mode === 'signup') {
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: { emailRedirectTo: `${location.origin}/auth/callback?next=${encodeURIComponent(next)}` },
        });
        if (error) throw error;

        // With "Confirm email" on, signUp returns a user but no session.
        if (!data.session) {
          setNotice(`Check ${email} for a confirmation link, then sign in.`);
          setMode('signin');
          return;
        }
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
      }

      // Full navigation so middleware sees the new cookies.
      router.replace(next);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="authwrap">
      <form className="authcard" onSubmit={submit}>
        <div className="brand" style={{ padding: '0 0 18px' }}>
          <span className="brand-mark">m</span>
          <span className="brand-name">miniManus</span>
        </div>

        <h2 className="authtitle">{mode === 'signin' ? 'Sign in' : 'Create an account'}</h2>
        <p className="authsub">Your tasks, sources, and PDFs are saved to your account.</p>

        <label className="authlabel" htmlFor="email">
          Email
        </label>
        <input
          id="email"
          className="authinput"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />

        <label className="authlabel" htmlFor="password">
          Password
        </label>
        <input
          id="password"
          className="authinput"
          type="password"
          autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
          required
          minLength={6}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />

        {error && <div className="errbox" style={{ marginTop: 14 }}>{error}</div>}
        {notice && <div className="noticebox">{notice}</div>}

        <button className="authsubmit" type="submit" disabled={busy}>
          {busy ? 'Working…' : mode === 'signin' ? 'Sign in' : 'Sign up'}
        </button>

        <button
          className="authswap"
          type="button"
          onClick={() => {
            setMode(mode === 'signin' ? 'signup' : 'signin');
            setError(null);
            setNotice(null);
          }}
        >
          {mode === 'signin' ? 'No account? Sign up' : 'Already have an account? Sign in'}
        </button>
      </form>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="authwrap" />}>
      <LoginForm />
    </Suspense>
  );
}
