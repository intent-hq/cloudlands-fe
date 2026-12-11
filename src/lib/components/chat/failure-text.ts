/**
 * Plain-language readings of provider and transport failure text, for the
 * chat's failure rows. The raw text always stays available as details.
 */
import { m } from '$shared/paraglide/messages.js';

// Transport layers wrap the provider's own message, outermost first:
// `internal error: session/prompt failed: JSON-RPC error -32603: Internal error: …`.
const WRAPPER_PREFIXES = [
  /^internal error:\s*/i,
  /^session\/[a-z_]+(?: failed)?:\s*/i,
  /^JSON-RPC error -?\d+:\s*/i,
];
// A trailing machine payload such as `: {"errorKind":"server_error"}`.
const TRAILING_PAYLOAD = /:\s*\{[^{}]*\}\s*$/;
// `⚠ NOT_FOUND (code 404): Requested entity was not found.`
const STATUS_CODE_ERROR = /^\W*([A-Z][A-Z_]+)\s+\(code\s+(\d{3})\)\s*:\s*([\s\S]*)$/;
// Anthropic request and message IDs: a type prefix and 24 base58 characters.
const PROVIDER_ID = /\b(req|msg)_[A-Za-z0-9]{24}/;

function readableStatus(status: string, code: number): string {
  if (status === 'NOT_FOUND' || code === 404) return m.chat_providerError_notFound_label();
  if (status === 'UNAUTHENTICATED' || code === 401)
    return m.chat_providerError_unauthenticated_label();
  if (status === 'PERMISSION_DENIED' || code === 403)
    return m.chat_providerError_permissionDenied_label();
  if (status === 'RESOURCE_EXHAUSTED' || code === 429)
    return m.chat_providerError_rateLimited_label();
  if (status === 'DEADLINE_EXCEEDED' || code === 504) return m.chat_providerError_timedOut_label();
  if (status === 'UNAVAILABLE' || code === 503) return m.chat_providerError_unavailable_label();
  if (code >= 400 && code < 500) return m.chat_providerError_rejected_label();
  return m.chat_providerError_generic_label();
}

function firstSentence(text: string): string {
  const line =
    text
      .split('\n')
      .map((part) => part.trim())
      .find(Boolean) ?? '';
  const end = line.search(/[.!?](\s|$)/);
  return end === -1 ? line : line.slice(0, end + 1);
}

/**
 * One readable line for a failure notice: the provider's own first sentence
 * without the transport wrappers, or a plain reading of a bare status code.
 */
export function plainFailureLine(reason: string): string {
  let text = reason.trim();
  for (let changed = true; changed;) {
    changed = false;
    for (const prefix of WRAPPER_PREFIXES) {
      const next = text.replace(prefix, '');
      if (next !== text) {
        text = next;
        changed = true;
      }
    }
  }
  text = text.replace(TRAILING_PAYLOAD, '');
  const status = STATUS_CODE_ERROR.exec(text);
  if (status) return readableStatus(status[1], Number(status[2]));
  const line = firstSentence(text);
  return line.charAt(0).toUpperCase() + line.slice(1);
}

// Provider error text carries bare URLs; markdown links make them clickable.
function linkUrls(text: string): string {
  return text.replace(/https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]/g, (url) => `[${url}](${url})`);
}

export interface ProviderErrorText {
  /** Markdown the reader needs: what happened and what to do next. */
  summary: string;
  /** Diagnostic text (codes, request and message IDs) for the disclosure. */
  details: string;
}

export function parseQuotaReset(text: string, timestamp?: string | number | Date) {
  if (timestamp == null || !text.includes('quota reached.')) return null;
  const match =
    /^(⚠️? [^\n]+ quota reached\.[^\n]*?) Resets in (?=\d)(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?\.$/u.exec(
      text.trim(),
    );
  if (!match) return null;
  const [, warning, hours, minutes, seconds] = match;
  const duration = Number(hours ?? 0) * 3600 + Number(minutes ?? 0) * 60 + Number(seconds ?? 0);
  const resetAt = new Date(new Date(timestamp).getTime() + duration * 1000).getTime();
  return Number.isFinite(resetAt) ? { warning, resetAt } : null;
}

/**
 * A provider error saved as the reply itself. Recognizes a status-code error
 * and an `API Error:` reply with request diagnostics; any other text is prose.
 */
export function parseProviderErrorText(text: string): ProviderErrorText | null {
  const trimmed = text.trim();
  const status = STATUS_CODE_ERROR.exec(trimmed);
  if (status) {
    return { summary: readableStatus(status[1], Number(status[2])), details: trimmed };
  }
  if (!trimmed.startsWith('API Error:')) return null;
  const detailsStart = trimmed.search(/\n\s*(?:Details|Request ID|Message ID):/);
  if (detailsStart === -1) return null;
  const summary = trimmed.slice('API Error:'.length, detailsStart).trim();
  let details = trimmed.slice(detailsStart).trim();
  // The provider appends its policy explanation straight after the message ID,
  // with no separator. It is the plainest sentence here, so keep it readable.
  let explanation = '';
  const lastId = [...details.matchAll(new RegExp(PROVIDER_ID, 'g'))].at(-1);
  if (lastId?.index !== undefined) {
    const end = lastId.index + lastId[0].length;
    explanation = details.slice(end).trim();
    details = details.slice(0, end).trim();
  }
  return {
    summary: linkUrls([summary, explanation].filter(Boolean).join('\n\n')),
    details: details.replace(/`/g, ''),
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The app tab's "can't reach localhost" error pasted as a whole message.
 * Returns the port ('' when the error names none), or null for other text.
 * Matches the English text and the current locale's wording.
 */
export function browserConnectErrorPort(text: string): string | null {
  const trimmed = text.trim();
  const PORT = '__PORT__';
  const templates = [
    // i18n-ignore: matches the English error text pasted from any locale
    'Cannot connect to localhost:__PORT__. The server may not be running.',
    // i18n-ignore: matches the English error text pasted from any locale
    'Cannot connect to localhost. The server may not be running.',
    m.browser_embedded_localhostRefusedPort_error({ port: PORT }),
    m.browser_embedded_localhostRefused_error(),
  ];
  for (const template of templates) {
    const pattern = new RegExp(`^${escapeRegExp(template).replace(PORT, '(\\d{1,5})')}$`);
    const match = pattern.exec(trimmed);
    if (match) return match[1] ?? '';
  }
  return null;
}
