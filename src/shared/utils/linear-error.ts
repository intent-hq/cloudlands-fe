/**
 * Structured `error.data.code` values returned by daemon `linear.*` methods
 * (PROTOCOL §5.28, §9).
 */
export type LinearRpcErrorCode = 'not-configured' | 'rate-limited' | 'unauthorized' | 'not-found';

const LINEAR_RPC_ERROR_CODES: ReadonlySet<string> = new Set<LinearRpcErrorCode>([
  'not-configured',
  'rate-limited',
  'unauthorized',
  'not-found',
]);

// i18n-ignore (JSON-RPC -32603 wire error message from intentd)
const INTERNAL_RPC_ERROR_MESSAGE = 'Internal error';

// Legacy fallback for older daemons that flattened all Linear failures into
// untyped JSON-RPC -32603 internal errors carrying English detail text.
const LEGACY_NOT_CONFIGURED_RE = /^(?:Internal error:\s*)?linear(?: is)? not configured(?::|\.|$)/i;
const LEGACY_RATE_LIMITED_RE = /^(?:Internal error:\s*)?linear rate limited(?::|\.|$)/i;
const LEGACY_UNAUTHORIZED_RE = /^(?:Internal error:\s*)?linear auth error(?::|\.|$)/i;
const LEGACY_NOT_FOUND_RE = /^(?:Internal error:\s*)?not found(?::|\.|$)/i;

function asLinearRpcErrorCode(value: unknown): LinearRpcErrorCode | null {
  return typeof value === 'string' && LINEAR_RPC_ERROR_CODES.has(value)
    ? (value as LinearRpcErrorCode)
    : null;
}

function extractLegacyDaemonErrorText(error: unknown): string {
  if (!error) return '';
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'object' && 'message' in error && typeof error.message === 'string'
        ? error.message
        : typeof error === 'string'
          ? error
          : '';
  if (typeof error === 'object' && 'data' in error) {
    const data = (error as { data?: unknown }).data;
    if (typeof data === 'string' && data.length > 0) {
      return message === INTERNAL_RPC_ERROR_MESSAGE || !message ? data : `${message}: ${data}`;
    }
    if (data && typeof data === 'object' && 'detail' in data) {
      const detail = (data as { detail?: unknown }).detail;
      if (typeof detail === 'string' && detail.length > 0) {
        return message === INTERNAL_RPC_ERROR_MESSAGE || !message
          ? detail
          : `${message}: ${detail}`;
      }
    }
  }
  return message;
}

/**
 * Extract the typed Linear RPC error code from a daemon error response.
 *
 * Prefers the structured `error.data.code` (or mirrored `error.code`) defined
 * in PROTOCOL §5.28 / §9, and falls back to matching legacy English error text
 * so older daemons keep working seamlessly.
 */
export function linearRpcErrorCode(error: unknown): LinearRpcErrorCode | null {
  if (error && typeof error === 'object') {
    if ('data' in error) {
      const data = (error as { data?: unknown }).data;
      if (data && typeof data === 'object' && 'code' in data) {
        const structured = asLinearRpcErrorCode((data as { code?: unknown }).code);
        if (structured) return structured;
      }
    }
    if ('code' in error) {
      const structured = asLinearRpcErrorCode((error as { code?: unknown }).code);
      if (structured) return structured;
    }
  }

  const text = extractLegacyDaemonErrorText(error).trim();
  if (!text) return null;
  if (LEGACY_NOT_CONFIGURED_RE.test(text)) return 'not-configured';
  if (LEGACY_RATE_LIMITED_RE.test(text)) return 'rate-limited';
  if (LEGACY_UNAUTHORIZED_RE.test(text)) return 'unauthorized';
  if (LEGACY_NOT_FOUND_RE.test(text)) return 'not-found';
  return null;
}
