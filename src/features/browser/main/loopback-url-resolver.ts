/**
 * Shared loopback URL resolution: rewrite → reachability probe → tunnel
 * fallback (intent-hq/monorepo#2323).
 *
 * Extracted from `browser-action-executor.ts` so the same resolution backs
 * both `browser.exec` navigate/openTab and the renderer-facing
 * `browser:resolve-url` IPC (programmatic UI entry points: script URL and
 * terminal link clicks, plus an explicit `daemon.localhost` /
 * `client.localhost` alias typed into the address bar per
 * intent-hq/intent#5710 — bare loopback address-bar input loads literally
 * per intent-hq/monorepo#2404). Pure of Electron imports; callers inject the
 * loopback context and the tunnel provider.
 */

import { Logger } from '../../../shared/logger';
import { relayErrorMessage } from '../../backend/main/json-rpc-errors';
import { TunnelForbiddenError, TunnelNotSharedError } from '../../backend/main/tunnel-manager';
import {
  classifyLoopbackHost,
  rewriteLoopbackUrl,
  type LoopbackRewriteContext,
  type LoopbackRewriteResult,
} from './loopback-rewrite';

const logger = new Logger('LoopbackUrlResolver');

/** Timeout for the remote-rewrite reachability probe. */
const REMOTE_REWRITE_PROBE_TIMEOUT_MS = 1500;

/** Preserve the failed stage's detail without exposing credentials or arbitrary error data. */
function tunnelFailureDetail(error: unknown): string {
  const detail = relayErrorMessage(error);
  const cause = error instanceof Error ? error.cause : undefined;
  if (cause instanceof Error || typeof cause === 'string') {
    const causeDetail = relayErrorMessage(cause);
    if (causeDetail !== detail) return `${detail} (${causeDetail})`;
  }
  return detail;
}

/**
 * Minimal tunnel surface the resolver and the `browser.exec` tunnel actions
 * need: `TunnelManager` (`features/backend/main/tunnel-manager.ts`, remote
 * `/tunnel` mux) and `DirectRelay` (`features/backend/main/direct-relay.ts`,
 * local transports) both satisfy it, and tests inject a mock so the resolver
 * stays testable without a real `/tunnel` WebSocket.
 */
export interface TunnelProvider {
  /** Forward daemon-loopback `remotePort`; resolves with the local port. */
  forwardPort(remotePort: number): Promise<number>;
  /**
   * Active forwards (remote → local port pairs), used to recognize URLs that
   * already point at one of this provider's own tunnel-local listeners.
   * Optional so minimal mocks/providers without forward introspection still
   * satisfy the interface; absent means "no active forwards known".
   */
  activeForwards?(): Array<{ remotePort: number; localPort: number }>;
  /**
   * Close the forward for `remotePort`; true when a forward existed.
   * Optional so minimal mocks satisfy the interface; the `closeTunnel`
   * action reports an error when absent.
   */
  closeForward?(remotePort: number): boolean;
  /**
   * Which backend this provider forwards through: `"tunnel"` (daemon
   * `/tunnel` mux, remote transports) or `"direct"` (FE-side loopback relay,
   * local transports). Echoed in tunnel action results; absent on minimal
   * mocks defaults to `"tunnel"`.
   */
  backend?: 'tunnel' | 'direct';
  /**
   * Hook invoked with the remote port whenever the provider drops a forward
   * itself (e.g. a definitively refused connect/OPEN) or via `closeForward`.
   * Mutable so the ownership wrapper can keep its registry in sync with
   * internal drops; optional so minimal mocks satisfy the interface.
   */
  onForwardDropped?: ((remotePort: number) => void) | null;
}

/** Outcome of {@link resolveRewrittenRemoteTarget}. */
export interface RemoteTargetResolution {
  /** Rewrite whose `url`/`reason` reflect the tunnel forward when tunneled. */
  rewrite: LoopbackRewriteResult;
  /** True when the URL was redirected through a daemon tunnel forward. */
  tunneled: boolean;
  /** Explanatory agent-facing error when unreachable and not tunnelable. */
  error?: string;
  /** The daemon refused the forward for lacking host-level access; `error` is set too. */
  forbidden?: true;
  /** Guest service preview: no running service serves the port; `error` is set too. */
  notShared?: true;
}

/**
 * Detect a bare-loopback requested URL that already points at one of our own
 * active tunnel-local forwards, and pass it through untouched. Re-resolving
 * such a URL would rewrite it to the daemon host — where the ephemeral
 * forward port does not exist — fail the probe, and mint a dead second-hop
 * tunnel (intent-hq/monorepo#2404). This covers the executor→renderer
 * openTab/navigate handoff (the EmbeddedBrowser re-resolves the executor's
 * already-tunneled URL) and a user pasting a tunnel URL into the address
 * bar. Explicit `daemon.localhost` URLs are never passed through: they name
 * the daemon machine, even if the port coincides with a local forward.
 */
function findTunnelLocalPassthrough(
  rewrite: LoopbackRewriteResult,
  getTunnelProvider?: () => TunnelProvider | null,
): RemoteTargetResolution | null {
  if (rewrite.requestedUrl === undefined) return null;
  let requested: URL;
  try {
    requested = new URL(rewrite.requestedUrl);
  } catch {
    return null;
  }
  if (classifyLoopbackHost(requested.hostname) !== 'bare-loopback' || !requested.port) return null;
  const port = Number(requested.port);
  // The getter may lazily construct the provider; failures mean "no known
  // forwards", never a rejected resolution.
  let forwards: Array<{ remotePort: number; localPort: number }>;
  try {
    forwards = getTunnelProvider?.()?.activeForwards?.() ?? [];
  } catch {
    return null;
  }
  const forward = forwards.find((f) => f.localPort === port);
  if (!forward) return null;
  // Residual limitation: if the idle sweep closed this forward between the
  // executor's resolution and a re-resolution, no forward matches anymore and
  // the URL falls through to the ordinary rewrite → probe → tunnel path (the
  // URL does not carry the remote port, so nothing better is possible here).
  //
  // The forward listener binds 127.0.0.1 only and Chromium does not fall back
  // to IPv4 for an explicit IPv6 literal, so an `[::1]` host is normalized to
  // 127.0.0.1 instead of passing through to a listener that does not exist.
  const isIpv6Loopback = requested.hostname === '[::1]' || requested.hostname === '::1';
  logger.info('URL points at an active tunnel-local forward; passing it through', {
    requestedUrl: rewrite.requestedUrl,
    localPort: forward.localPort,
    remotePort: forward.remotePort,
    ipv6Normalized: isIpv6Loopback,
  });
  const forwardNote =
    // i18n-ignore (agent-facing protocol detail, not user-facing)
    `${requested.hostname}:${port} is this machine's active daemon-tunnel forward for remote ` +
    // i18n-ignore (agent-facing protocol detail, not user-facing)
    `port ${forward.remotePort}`;
  if (isIpv6Loopback) {
    const normalized = new URL(rewrite.requestedUrl);
    normalized.hostname = '127.0.0.1';
    return {
      rewrite: {
        url: normalized.toString(),
        rewritten: true,
        requestedUrl: rewrite.requestedUrl,
        reason:
          // i18n-ignore (agent-facing protocol detail, not user-facing)
          `${forwardNote}, which listens on 127.0.0.1 only; hostname normalized to 127.0.0.1`,
      },
      tunneled: false,
    };
  }
  return {
    rewrite: {
      url: rewrite.requestedUrl,
      rewritten: false,
      // i18n-ignore (agent-facing protocol detail, not user-facing)
      reason: `${forwardNote}; the URL is already resolved and passed through untouched`,
    },
    tunneled: false,
  };
}

/**
 * Probe the origin of a URL that was rewritten to the REMOTE daemon host
 * before navigating to it. Any HTTP response (including error statuses)
 * proves the host:port is reachable from this machine; only a network-level
 * failure (connection refused, unroutable, timeout) fails the probe. URLs
 * that were not rewritten to a remote host are never probed. Tailcat and saved
 * remotes reached through client loopback skip the probe because their
 * transport endpoints are not directly reachable daemon hostnames.
 *
 * A requested URL already pointing at one of our own active tunnel-local
 * forwards is passed through untouched instead of being probed/re-tunneled
 * (intent-hq/monorepo#2404).
 *
 * On probe failure, falls back to forwarding the port over the daemon's
 * `/tunnel` WebSocket when a tunnel provider is available (Electron main):
 * the returned rewrite then targets `http(s)://127.0.0.1:<localPort>` and is
 * flagged `tunneled`. Without a provider (non-Electron/web contexts, where no
 * local listener is possible) or when the tunnel itself fails, `error`
 * carries the explanatory agent-facing message instead.
 */
export async function resolveRewrittenRemoteTarget(
  rewrite: LoopbackRewriteResult,
  getTunnelProvider?: () => TunnelProvider | null,
): Promise<RemoteTargetResolution> {
  if (!rewrite.rewritten || !rewrite.remoteHost) return { rewrite, tunneled: false };
  const passthrough = findTunnelLocalPassthrough(rewrite, getTunnelProvider);
  if (passthrough) return passthrough;
  const target = new URL(rewrite.url);
  let probeError: unknown;
  if (!rewrite.requiresTunnel) {
    try {
      const response = await fetch(target.origin, {
        signal: AbortSignal.timeout(REMOTE_REWRITE_PROBE_TIMEOUT_MS),
      });
      // Only reachability matters — cancel the body so undici releases the
      // connection instead of holding it until GC.
      void response.body?.cancel().catch(() => {});
      return { rewrite, tunneled: false };
    } catch (error) {
      probeError = error;
    }
  }
  const detail = rewrite.requiresTunnel
    ? 'direct probe skipped because daemon-local URLs require a tunnel for this connection'
    : probeError instanceof Error
      ? probeError.cause instanceof Error
        ? probeError.cause.message
        : probeError.message
      : String(probeError);
  const port = target.port || (target.protocol === 'https:' ? '443' : '80');
  const directTargetReason = rewrite.requiresTunnel
    ? `${target.origin} must be reached through the daemon tunnel`
    : `${target.origin} is not directly reachable from this machine`;
  logger.warn(
    rewrite.requiresTunnel
      ? 'Direct probe skipped for a remote target that requires a tunnel' // i18n-ignore (log message)
      : 'Reachability probe failed for rewritten remote URL', // i18n-ignore (log message)
    {
      requestedUrl: rewrite.requestedUrl,
      rewrittenUrl: rewrite.url,
      origin: target.origin,
      detail,
    },
  );

  // The getter may lazily construct the provider; a construction failure
  // must degrade to the best-effort error result below, not reject.
  let tunnel: TunnelProvider | null = null;
  // i18n-ignore (agent-facing protocol diagnostic)
  let forwardingFailure = 'tunnel provider is unavailable';
  try {
    tunnel = getTunnelProvider?.() ?? null;
  } catch (providerError) {
    // i18n-ignore (agent-facing protocol diagnostic)
    forwardingFailure = `tunnel provider failed: ${tunnelFailureDetail(providerError)}`;
    logger.warn('Tunnel provider unavailable for rewritten remote URL', {
      requestedUrl: rewrite.requestedUrl,
      rewrittenUrl: rewrite.url,
      error: forwardingFailure,
    });
  }
  if (tunnel) {
    try {
      const remotePort = Number(port);
      // forwardPort is idempotent on both real providers (TunnelManager,
      // DirectRelay): a repeat call for an already-forwarded remote port
      // returns the existing forward's local port, so repeat resolutions of
      // the same requested URL yield an identical final URL and openTab's
      // exact-URL dedupe can match (intent-hq/monorepo#2787). Always call
      // it — never shortcut via activeForwards — so the ownership wrapper
      // seam records the requesting workspace as a co-owner of the forward
      // (refcounted cleanup, cloudlands-fe#1325).
      const localPort = await tunnel.forwardPort(remotePort);
      // Known limitation: an `https` URL keeps its scheme with the host
      // swapped to 127.0.0.1, so the origin server's cert fails hostname
      // verification in the embedded browser. Nothing better is possible
      // without terminating TLS locally; the practical targets are `http`
      // dev servers.
      const tunneledUrl = new URL(rewrite.url);
      tunneledUrl.hostname = '127.0.0.1';
      tunneledUrl.port = String(localPort);
      logger.info(
        rewrite.requiresTunnel
          ? 'Remote target requires forwarding through the daemon tunnel' // i18n-ignore (log message)
          : 'Rewritten remote origin unreachable; falling back to the daemon tunnel', // i18n-ignore (log message)
        {
          requestedUrl: rewrite.requestedUrl,
          rewrittenUrl: rewrite.url,
          remotePort,
          localPort,
        },
      );
      return {
        rewrite: {
          ...rewrite,
          url: tunneledUrl.toString(),
          reason:
            // i18n-ignore (agent-facing protocol detail, not user-facing)
            `${rewrite.reason}; ${directTargetReason}, ` +
            // i18n-ignore (agent-facing protocol detail, not user-facing)
            `so port ${port} is forwarded over the daemon tunnel to 127.0.0.1:${localPort}`,
        },
        tunneled: true,
      };
    } catch (tunnelError) {
      // i18n-ignore (agent-facing protocol diagnostic)
      forwardingFailure = `tunnel forwarding failed: ${tunnelFailureDetail(tunnelError)}`;
      logger.warn('Tunnel fallback failed for rewritten remote URL', {
        requestedUrl: rewrite.requestedUrl,
        rewrittenUrl: rewrite.url,
        remotePort: Number(port),
        error: forwardingFailure,
      });
      // Host-level access is required: a workspace guest cannot forward,
      // so the reachability lecture below does not apply.
      if (tunnelError instanceof TunnelNotSharedError) {
        return {
          rewrite,
          tunneled: false,
          notShared: true,
          // i18n-ignore (agent-facing protocol error; the renderer shows a localized message off `notShared`)
          error: `${tunnelError.message}: start the server for ${rewrite.requestedUrl} as a service script to share port ${port} with workspace guests.`,
        };
      }
      if (tunnelError instanceof TunnelForbiddenError) {
        return {
          rewrite,
          tunneled: false,
          forbidden: true,
          // i18n-ignore (agent-facing protocol error; the renderer shows a localized message off `forbidden`)
          error: `${tunnelFailureDetail(tunnelError)}: ${rewrite.requestedUrl} lives on the daemon machine's loopback and port ${port} cannot be forwarded for this connection.`,
        };
      }
    }
  }

  return {
    rewrite,
    tunneled: false,
    error: rewrite.requiresTunnel
      ? // i18n-ignore (agent-facing protocol error, not user-facing)
        `The requested URL ${rewrite.requestedUrl} requires the daemon tunnel, but port ${port} could not be forwarded (${forwardingFailure}).` // i18n-ignore (agent-facing protocol error)
      : // i18n-ignore (agent-facing protocol error, not user-facing)
        `The requested URL ${rewrite.requestedUrl} was rewritten to ${rewrite.url} because the daemon runs on a remote machine, ` + // i18n-ignore (agent-facing protocol error)
        // i18n-ignore (agent-facing protocol error, not user-facing)
        `but ${target.origin} is not reachable from this machine (probe failed within ${REMOTE_REWRITE_PROBE_TIMEOUT_MS}ms: ${detail}). ` +
        // i18n-ignore (agent-facing protocol error, not user-facing)
        `The server on the daemon machine is likely listening on 127.0.0.1 only — it must bind 0.0.0.0 to accept remote ` +
        // i18n-ignore (agent-facing protocol error, not user-facing)
        `connections — or a firewall is blocking port ${port}. Tunnel fallback: ${forwardingFailure}.`,
  };
}

/**
 * Result of {@link resolveBrowserUrl}, the flat shape returned over the
 * `browser:resolve-url` IPC. `url` is always loadable-or-best-effort: on a
 * probe+tunnel failure it carries the original rewritten URL alongside the
 * structured `error` (the caller decides how to surface it).
 */
export interface ResolvedBrowserUrl {
  /** Final URL to load (the rewritten URL even when `error` is set). */
  url: string;
  rewritten: boolean;
  /** Original URL as requested; present only when `rewritten` is true. */
  requestedUrl?: string;
  /** Why the URL was (or could not be) rewritten/tunneled. */
  reason?: string;
  /** True when the URL was redirected through a daemon tunnel forward. */
  tunneled?: boolean;
  /** Ambiguity warning for bare-loopback rewrites in remote mode. */
  warning?: string;
  /** Explanatory error when the remote target is unreachable and not tunnelable. */
  error?: string;
  /** Host-level access was refused: render a localized message, not `error`. */
  forbidden?: true;
  /** Guest service preview refused the port: render a localized message, not `error`. */
  notShared?: true;
}

/** Options for {@link resolveBrowserUrl}. */
export interface ResolveBrowserUrlOptions {
  /**
   * Apply the loopback rewrite only — NO reachability probe and NO tunnel.
   * For display-only callers (e.g. the script detected-URL chip) that need
   * to show where a link points without side effects.
   */
  rewriteOnly?: boolean;
}

/**
 * Full rewrite → probe → tunnel resolution for a single URL. Never throws:
 * unparseable URLs pass through non-rewritten, and probe/tunnel failures are
 * reported via `error` while `url` keeps the rewritten target. With
 * `rewriteOnly` the probe/tunnel stage is skipped entirely (display-only).
 */
export async function resolveBrowserUrl(
  rawUrl: string,
  context: LoopbackRewriteContext,
  getTunnelProvider?: () => TunnelProvider | null,
  options?: ResolveBrowserUrlOptions,
): Promise<ResolvedBrowserUrl> {
  const rewrite = rewriteLoopbackUrl(rawUrl, context);
  const resolution: RemoteTargetResolution = options?.rewriteOnly
    ? { rewrite, tunneled: false }
    : await resolveRewrittenRemoteTarget(rewrite, getTunnelProvider);
  const finalRewrite = resolution.rewrite;
  return {
    url: finalRewrite.url,
    rewritten: finalRewrite.rewritten,
    ...(finalRewrite.requestedUrl !== undefined ? { requestedUrl: finalRewrite.requestedUrl } : {}),
    ...(finalRewrite.reason !== undefined ? { reason: finalRewrite.reason } : {}),
    ...(resolution.tunneled ? { tunneled: true } : {}),
    ...(finalRewrite.warning !== undefined ? { warning: finalRewrite.warning } : {}),
    ...(resolution.error !== undefined ? { error: resolution.error } : {}),
    ...(resolution.forbidden ? { forbidden: true } : {}),
    ...(resolution.notShared ? { notShared: true } : {}),
  };
}
