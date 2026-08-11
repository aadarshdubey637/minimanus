/**
 * What the user is allowed to attach to a prompt, and how it reaches Claude.
 *
 * Shared by the browser (validate before upload) and the server (validate again
 * before building content blocks) — the client-side check is a courtesy, the
 * server-side one is the rule.
 */

export const MAX_FILES = 5;
/** Per file. Base64 inflates by ~1.37x on the way to the API. */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
/**
 * Across all files in one prompt. The Messages API caps a request at 32 MB;
 * 18 MB of raw bytes encodes to ~24.6 MB, leaving room for the prompt itself.
 */
export const MAX_TOTAL_BYTES = 18 * 1024 * 1024;

/** MIME type -> how it becomes a Claude content block. */
const KIND: Record<string, 'pdf' | 'image' | 'text'> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'image',
  'image/png': 'image',
  'image/gif': 'image',
  'image/webp': 'image',
  'text/plain': 'text',
  'text/markdown': 'text',
  'text/csv': 'text',
};

export const ACCEPT = Object.keys(KIND).join(',');

export function kindOf(mime: string) {
  return KIND[mime] ?? null;
}

/** Metadata the browser sends after uploading the bytes itself. */
export interface AttachmentRef {
  name: string;
  path: string;
  mime: string;
  bytes: number;
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Returns an error message, or null when the set is acceptable.
 * `files` only needs a name, size, and type — File and AttachmentRef both fit.
 */
export function validate(files: { name: string; size: number; type: string }[]): string | null {
  if (files.length > MAX_FILES) {
    return `Attach at most ${MAX_FILES} files.`;
  }
  for (const f of files) {
    if (!kindOf(f.type)) {
      return `${f.name}: unsupported type. Attach a PDF, image, or text file.`;
    }
    if (f.size > MAX_FILE_BYTES) {
      return `${f.name} is ${formatBytes(f.size)} — the limit is ${formatBytes(MAX_FILE_BYTES)} per file.`;
    }
    if (f.size === 0) {
      return `${f.name} is empty.`;
    }
  }
  const total = files.reduce((sum, f) => sum + f.size, 0);
  if (total > MAX_TOTAL_BYTES) {
    return `Attachments total ${formatBytes(total)} — the limit is ${formatBytes(MAX_TOTAL_BYTES)}.`;
  }
  return null;
}

/**
 * Storage key for an upload. The leading `{userId}/` is what the bucket's RLS
 * policy checks, and the random prefix keeps two files of the same name apart.
 */
export function uploadPath(userId: string, unique: string, name: string) {
  const safe = name.replace(/[^\w.\- ]+/g, '_').slice(0, 80) || 'file';
  return `${userId}/uploads/${unique}-${safe}`;
}

/** Guards against a client claiming a path outside its own upload prefix. */
export function isOwnUploadPath(path: string, userId: string) {
  return path.startsWith(`${userId}/uploads/`) && !path.includes('..');
}
