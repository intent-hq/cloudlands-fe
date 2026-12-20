/**
 * Structured dictation diagnostics: one `[Dictation]` log line per step of a
 * recording (capture, upload, response, insertion), keyed by a request ID that
 * also travels to the daemon as `voice.transcribe` `requestId`, so a renderer
 * line and a daemon line for the same attempt can be matched.
 *
 * Lines carry sizes, timings, formats and sanitized error details only: never
 * audio, transcript text, API keys or URLs. The main process forwards these
 * info lines to the persistent log (see `forwardRendererConsoleToMainLog`).
 */
import { createLogger } from '$lib/utils/client-logger';

const logger = createLogger('Dictation');

export type DictationSource =
  'composer' | 'key' | 'discussion' | 'prompt' | 'settings-test' | 'assistant';

export type DictationEvent =
  | 'capture.started'
  | 'capture.finished'
  | 'capture.discarded'
  | 'capture.failed'
  | 'capture.silent'
  | 'transcribe.started'
  | 'transcribe.succeeded'
  | 'transcribe.failed'
  | 'transcribe.cancelled'
  | 'insert.succeeded'
  | 'insert.skipped'
  | 'insert.failed';

export type DictationLogFields = Record<string, string | number | boolean | null | undefined>;

/** A short, log-safe ID for one dictation attempt (also accepted by the daemon). */
export function createDictationRequestId(): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(16).slice(2, 14).padEnd(12, '0');
  return `dict-${random}`;
}

const MAX_DETAIL_CHARS = 200;

/**
 * Error text that is safe to log: URLs (signed or not) and bearer-like tokens
 * are replaced, whitespace collapsed, and the result bounded.
 */
export function sanitizeDictationErrorDetail(detail: string): string {
  const cleaned = detail
    .replace(/\b(?:https?|wss?|data|blob):\S+/gi, '<url>')
    .replace(/\bBearer\s+\S+/gi, 'Bearer <redacted>')
    .replace(/\b(Key|Token)\s+(?=[^\s]*\d)[A-Za-z0-9._:-]{16,}/gi, '$1 <redacted>')
    .replace(/\b(sk|pk|fal|xi)[-_][A-Za-z0-9_-]{8,}/g, '<redacted>')
    // Any other long key-like token (letters and digits, no spaces or
    // slashes), such as an unprefixed provider key.
    .replace(/[A-Za-z0-9_:.+=-]{24,}/g, (token) =>
      /[A-Za-z]/.test(token) && /\d/.test(token) ? '<redacted>' : token,
    )
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > MAX_DETAIL_CHARS ? `${cleaned.slice(0, MAX_DETAIL_CHARS)}…` : cleaned;
}

/** The log-safe identity of a failure: a stable code plus a sanitized detail. */
export function describeDictationError(error: unknown): { code: string; detail?: string } {
  const data = (error as { data?: unknown })?.data;
  const dataCode =
    typeof data === 'object' && data !== null ? (data as { code?: unknown }).code : undefined;
  const ownCode = (error as { code?: unknown })?.code;
  const name = (error as { name?: unknown })?.name;
  const code =
    typeof dataCode === 'string'
      ? dataCode
      : typeof ownCode === 'string' || typeof ownCode === 'number'
        ? String(ownCode)
        : typeof name === 'string' && name.length > 0
          ? name
          : 'unknown';
  const rawDetail =
    typeof data === 'object' &&
    data !== null &&
    typeof (data as { detail?: unknown }).detail === 'string'
      ? (data as { detail: string }).detail
      : typeof data === 'string'
        ? data
        : (error as { message?: unknown })?.message;
  return typeof rawDetail === 'string' && rawDetail.trim().length > 0
    ? { code, detail: sanitizeDictationErrorDetail(rawDetail) }
    : { code };
}

function compact(fields: DictationLogFields): DictationLogFields {
  const out: DictationLogFields = {};
  for (const [key, value] of Object.entries(fields)) if (value !== undefined) out[key] = value;
  return out;
}

/** Write one dictation step. Failures log at warn so they always reach the log file. */
export function logDictationEvent(event: DictationEvent, fields: DictationLogFields): void {
  const payload = compact(fields);
  if (
    event === 'capture.failed' ||
    event === 'capture.silent' ||
    event === 'transcribe.failed' ||
    event === 'insert.failed'
  ) {
    logger.warn(event, payload);
    return;
  }
  logger.info(event, payload);
}
