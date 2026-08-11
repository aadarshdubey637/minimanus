'use client';

import { useEffect, useRef, useState } from 'react';
import { ACCEPT, MAX_FILES, formatBytes, validate } from '@/lib/attachments';

const DEFAULT_PLACEHOLDER =
  'Give miniManus a task — attach a PDF or image, and it can research and hand you back a report.';

export default function Composer({
  onSubmit,
  onStop,
  busy,
  autoFocus,
  placeholder = DEFAULT_PLACEHOLDER,
}: {
  onSubmit: (prompt: string, files: File[]) => void;
  onStop?: () => void;
  busy: boolean;
  autoFocus?: boolean;
  placeholder?: string;
}) {
  const [value, setValue] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 260)}px`;
  }, [value]);

  const ready = value.trim().length > 0 && !busy && !error;

  function addFiles(picked: FileList | null) {
    if (!picked?.length) return;
    // Same name and size twice is the double-click case, not two real files.
    const merged = [...files];
    for (const f of picked) {
      if (!merged.some((m) => m.name === f.name && m.size === f.size)) merged.push(f);
    }
    const problem = validate(merged);
    setError(problem);
    setFiles(merged);
  }

  function removeFile(index: number) {
    const next = files.filter((_, i) => i !== index);
    setFiles(next);
    setError(validate(next));
  }

  function fire() {
    if (!ready) return;
    onSubmit(value.trim(), files);
    setValue('');
    setFiles([]);
    setError(null);
  }

  return (
    <div className="composer">
      <input
        ref={picker}
        type="file"
        multiple
        accept={ACCEPT}
        hidden
        onChange={(e) => {
          addFiles(e.target.files);
          // Reset so picking the same file again still fires onChange.
          e.target.value = '';
        }}
      />

      <textarea
        ref={ref}
        value={value}
        autoFocus={autoFocus}
        placeholder={placeholder}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            fire();
          }
        }}
      />

      {files.length > 0 && (
        <div className="attachrow">
          {files.map((f, i) => (
            <span className="attachchip" key={`${f.name}-${f.size}-${i}`}>
              <span className="attachname" title={f.name}>
                {f.name}
              </span>
              <span className="attachsize">{formatBytes(f.size)}</span>
              <button type="button" onClick={() => removeFile(i)} aria-label={`Remove ${f.name}`}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </span>
          ))}
        </div>
      )}

      {error && <div className="attacherr">{error}</div>}

      <div className="composer-bar">
        <button
          className="icon-btn"
          aria-label="Attach files"
          title={`Attach up to ${MAX_FILES} PDFs, images, or text files`}
          type="button"
          onClick={() => picker.current?.click()}
        >
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
        <span className="chip-btn">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
            <circle cx="12" cy="12" r="9" />
            <path d="M3 12h18M12 3a15 15 0 010 18 15 15 0 010-18" />
          </svg>
          Web search
        </span>
        <span className="chip-btn">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
            <path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z" />
            <path d="M14 3v5h5" />
          </svg>
          PDF export
        </span>
        <button
          className={ready || (busy && onStop) ? 'send ready' : 'send'}
          onClick={busy ? onStop : fire}
          disabled={busy ? !onStop : !ready}
          aria-label={busy ? 'Stop' : 'Send'}
          type="button"
        >
          {busy ? (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
              <rect x="6" y="6" width="12" height="12" rx="2" />
            </svg>
          ) : (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 19V5M5 12l7-7 7 7" />
            </svg>
          )}
        </button>
      </div>
    </div>
  );
}
