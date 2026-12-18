/**
 * Linear issue details for the link hover card.
 *
 * `loadLinearLinkPreview` resolves a `linear.app/{workspace}/issue/{IDENTIFIER}`
 * (or `linear.app/issue/{IDENTIFIER}`) URL through `AppClient.integrations.linearIssue`,
 * de-duping concurrent hovers for the same issue into one in-flight request.
 * Settled and failed responses are not cached here so subsequent hovers always
 * fetch fresh status and retry errors.
 *
 * `$lib/client` is imported lazily on the first fetch so tooltip barrel
 * consumers do not eagerly pull in the live client.
 */
import type { LinearIssueResult } from '$features/linear-auth/renderer/linear-auth.client';
import { captureIntegrationContext } from '$features/integrations-request-context';
import type { IntegrationsClient } from '$lib/client';
import { parseLinearIssueUrl, type LinearIssueRef } from '$shared/utils/link-helpers';

export type LinearLinkPreviewFailure = 'not-configured' | 'rate-limited' | 'unavailable';

export type LinearPreviewUpdate =
  | { status: 'loading'; provider: 'linear'; ref: LinearIssueRef }
  | { status: 'ready'; provider: 'linear'; ref: LinearIssueRef; data: LinearIssueResult }
  | {
      status: 'error';
      provider: 'linear';
      ref: LinearIssueRef;
      reason: LinearLinkPreviewFailure;
    };

// i18n-ignore (JSON-RPC -32603 wire error message from intentd)
const INTERNAL_RPC_ERROR_MESSAGE = 'Internal error';

function extractDaemonErrorText(error: unknown): string {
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

const LINEAR_NOT_CONFIGURED_RE = /^(?:Internal error:\s*)?linear(?: is)? not configured(?::|\.|$)/i;
const LINEAR_RATE_LIMITED_RE = /^(?:Internal error:\s*)?linear rate limited(?::|\.|$)/i;

/**
 * Classify daemon errors for Linear hover cards.
 *
 * Uses structured `data.code` when present and also recognizes the installed
 * daemon's `Error::Internal` detail for missing Linear credentials (matching
 * `home-integrations-saga.ts`) so the card can prompt the user to connect
 * Linear in Settings.
 */
export function classifyLinearLinkPreviewError(error: unknown): LinearLinkPreviewFailure {
  if (error && typeof error === 'object' && 'data' in error) {
    const data = (error as { data?: unknown }).data;
    if (data && typeof data === 'object' && 'code' in data) {
      const code = (data as { code?: unknown }).code;
      if (code === 'rate-limited') return 'rate-limited';
      if (code === 'not-configured') return 'not-configured';
    }
  }
  const text = extractDaemonErrorText(error).trim();
  if (LINEAR_NOT_CONFIGURED_RE.test(text)) return 'not-configured';
  if (LINEAR_RATE_LIMITED_RE.test(text)) return 'rate-limited';
  return 'unavailable';
}

export type LinearLinkPreviewClient = Pick<IntegrationsClient, 'linearIssue'>;

export interface LoadLinearLinkPreviewOptions {
  /** Rejects the caller's promise on abort while keeping the shared request alive for other hovers. */
  signal?: AbortSignal;
  workspaceId?: string;
  /** Injection seam for tests; defaults to `appClient.integrations`. */
  client?: LinearLinkPreviewClient;
}

const clientIds = new WeakMap<LinearLinkPreviewClient, number>();
let nextClientId = 0;
const inFlight = new Map<string, Promise<LinearIssueResult>>();

async function fetchLinearPreview(
  ref: LinearIssueRef,
  injected: LinearLinkPreviewClient | undefined,
  workspaceId?: string,
): Promise<LinearIssueResult> {
  const client = injected ?? (await import('$lib/client')).appClient.integrations;
  return await client.linearIssue(
    ref.identifier,
    ...(workspaceId === undefined ? [] : [workspaceId]),
  );
}

function abortError(): Error {
  // i18n-ignore (internal AbortError reason, never rendered)
  return new DOMException('The Linear link preview request was aborted.', 'AbortError');
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Resolve a Linear issue URL to its details. Resolves `null` for non-issue URLs;
 * rejects when the daemon call fails (Linear not configured, not found, …).
 */
export async function loadLinearLinkPreview(
  url: string,
  options: LoadLinearLinkPreviewOptions = {},
): Promise<LinearIssueResult | null> {
  const ref = parseLinearIssueUrl(url);
  if (!ref) return null;

  const context = captureIntegrationContext(options.workspaceId);
  const client = options.client ?? (await import('$lib/client')).appClient.integrations;
  let clientId = clientIds.get(client);
  if (clientId === undefined) {
    clientId = ++nextClientId;
    clientIds.set(client, clientId);
  }
  const key = JSON.stringify([context.key, clientId, ref.identifier]);
  let pending = inFlight.get(key);
  if (!pending) {
    pending = fetchLinearPreview(ref, client, context.workspaceId).finally(() => {
      if (inFlight.get(key) === pending) inFlight.delete(key);
    });
    inFlight.set(key, pending);
  }

  return options.signal ? raceAbort(pending, options.signal) : pending;
}

/** Drop every in-flight handle (tests). */
export function clearLinearLinkPreviewCache(): void {
  inFlight.clear();
}
