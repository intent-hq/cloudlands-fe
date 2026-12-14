/// <reference types="vite/client" />

import { BrowserMonitorAttachment } from './browser-monitor-attachment';
import { BrowserTransferPool, isBrowserTransferMethod } from './browser-transfer-pool';
import { supportsReviewMonitoring, type PrMonitorSession } from '$shared/types/pr-monitor';
import { recordDaemonRequest } from './daemon-request-counter';
/**
 * Browser WebSocket implementation of the `BackendTransport` interface.
 *
 * When the renderer runs in a plain browser (no Electron preload bridge) it
 * speaks JSON-RPC 2.0 directly to the intentd daemon over a `WebSocket`
 * (PROTOCOL.md §1–§4): one JSON-RPC object per text frame, bearer token via
 * the `?token=` query param supplied by runtime configuration. Semantics mirror
 * the main-process `JsonRpcClient`
 * (`src/features/backend/main/json-rpc-client.ts`): request/response
 * id-correlation, default + per-call request timeouts, automatic reconnect
 * with exponential backoff, a `reconnected` signal once a connection is
 * re-established after a drop (RESUB-1) so consumers replay their
 * `events.subscribe` calls, and notification fanout.
 *
 * Production web deployments provide the URL through the same-origin
 * `/runtime-config.js` asset. `VITE_INTENTD_WS_URL` remains a development-only
 * convenience. `backend-transport-factory.ts` selects this transport when
 * `window.electronAPI` is absent and the URL is configured. The WebSocket
 * constructor is injectable (`webSocketFactory`) so tests use a fake socket.
 */
import type { PrincipalDiscovery } from '$shared/types/principal';
import { parseProtocolVersion, type ProtocolVersion } from '$shared/protocol-version';
import { pickNodeCapabilities, type NodeCapabilitySnapshot } from '$shared/node-capabilities';
import { assertScopedFileReadSupport } from '$shared/root-file-read-support';
import {
  classifyStartupReply,
  type DaemonStartupState,
  STARTUP_POLL_TIMEOUT_MS,
  STARTUP_STATUS_METHOD,
  StartupPoller,
  type StartupReply,
  type StartupSnapshot,
  startupErrorShape,
} from '$shared/daemon-startup';
import {
  BackendError,
  type BackendErrorPayload,
  type BackendNotification,
  type BackendRequestOptions,
  type BackendTransport,
} from './backend-transport-types';

/**
 * Resolve the configured browser WebSocket URL. Runtime configuration wins;
 * the build-time environment fallback exists only for local development.
 * A single-leading-slash path resolves against the browser page origin. Returns
 * `undefined` when unset, blank, or not a supported path/WS URL so the factory
 * falls back to the Electron-IPC transport's degraded behavior.
 */
export function resolveBrowserWsUrl(
  raw: unknown = (() => {
    const runtimeConfig = (
      globalThis as typeof globalThis & {
        __INTENT_RUNTIME_CONFIG__?: { readonly intentdWsUrl?: unknown };
      }
    ).__INTENT_RUNTIME_CONFIG__;
    if (runtimeConfig?.intentdWsUrl !== undefined) return runtimeConfig.intentdWsUrl;
    return import.meta.env.VITE_INTENTD_WS_URL;
  })(),
): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const url = raw.trim();
  if (!url) return undefined;
  if (url.startsWith('/') && !url.startsWith('//') && !url.includes('\\')) {
    const location = globalThis.location;
    if (location?.host && (location.protocol === 'http:' || location.protocol === 'https:')) {
      const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${protocol}//${location.host}${url}`;
    }
    console.warn(
      '[browser-websocket-transport] Ignoring same-origin WebSocket path without an HTTP page origin',
    );
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    console.warn(
      '[browser-websocket-transport] Ignoring browser WebSocket URL: expected ws:// or wss://',
    );
    return undefined;
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    console.warn(
      '[browser-websocket-transport] Ignoring browser WebSocket URL: expected ws:// or wss://',
    );
    return undefined;
  }
  const isLoopback =
    parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === '[::1]';
  if (parsed.protocol === 'ws:' && !isLoopback) {
    console.warn(
      '[browser-websocket-transport] Ignoring insecure remote WebSocket URL: use wss://',
    );
    return undefined;
  }
  return url;
}

/**
 * Sanitize a WS URL for display by removing userinfo (user:pass@), query
 * parameters, and hash — never exposes secrets/tokens. Mirrors the
 * main-process `transport-info.ts` sanitizer (a `main/` module the renderer
 * must not import). The parse-failure fallback strips the same three
 * components textually so secret material never leaks even for URLs that
 * `new URL()` rejects.
 */
export function sanitizeWsUrlForDisplay(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return rawUrl.replace(/[?#].*$/, '').replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/]*@/i, '$1');
  }
}

/** Connection status union mirroring the main-process ConnectionStatus. */
export type BrowserWsConnectionStatus = 'connecting' | 'connected' | 'disconnected';

// --- JSON-RPC error mapping -------------------------------------------------
// Browser-safe port of `src/features/backend/main/json-rpc-errors.ts` (that
// module lives in a `main/` subtree the renderer must not import at runtime).
// Produces the same `BackendErrorPayload` shape the Electron bridge emits via
// `JsonRpcError.toErrorPayload()` so consumers see identical errors on both
// transports.

/** Raw JSON-RPC error object as received from the daemon. */
interface JsonRpcErrorShape {
  code: number;
  message: string;
  data?: unknown;
}

/** Canonical string codes for the reserved JSON-RPC numeric range. */
const JSON_RPC_ERROR_CODES: Readonly<Record<number, string>> = {
  [-32700]: 'PARSE_ERROR',
  [-32600]: 'INVALID_REQUEST',
  [-32601]: 'METHOD_NOT_FOUND',
  [-32602]: 'INVALID_PARAMS',
  [-32603]: 'INTERNAL_ERROR',
};

/** Map a numeric JSON-RPC code to a stable string code. */
function mapErrorCode(code: number): string {
  const known = JSON_RPC_ERROR_CODES[code];
  if (known) return known;
  // -32099..-32000 is the reserved implementation-defined server-error range.
  if (code <= -32000 && code >= -32099) return 'SERVER_ERROR';
  return 'UNKNOWN_ERROR';
}

/** Extract a daemon-provided `data.code` string if present, else `undefined`. */
function explicitDataCode(data: unknown): string | undefined {
  if (data && typeof data === 'object' && 'code' in data) {
    const value = (data as { code?: unknown }).code;
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return undefined;
}

/** Build the serializable error payload for a JSON-RPC error response. */
function toBackendErrorPayload(error: JsonRpcErrorShape): BackendErrorPayload {
  const code = explicitDataCode(error.data) ?? mapErrorCode(error.code);
  // Ensure the resolved string code is always available on data.code; a
  // non-object daemon `data` is preserved as `data.detail` (parity with
  // JsonRpcError in the main process).
  const data =
    error.data && typeof error.data === 'object'
      ? { ...(error.data as Record<string, unknown>), code }
      : typeof error.data === 'string' && error.data.length > 0
        ? { code, detail: error.data }
        : { code };
  return { code, message: error.message, data, rpcCode: error.code };
}

/** Normalize any thrown value into a `BackendError` transport failure. */
function toTransportError(error: unknown): BackendError {
  if (error instanceof BackendError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new BackendError({
    code: 'TRANSPORT_ERROR',
    message,
    data: { code: 'TRANSPORT_ERROR' },
  });
}

// --- WebSocket seam ---------------------------------------------------------

/**
 * Minimal surface of a browser `WebSocket` used by the transport. Injectable
 * via `webSocketFactory` so tests drive the transport with a fake socket.
 */
export interface BrowserWebSocketLike {
  onopen: ((event?: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event?: unknown) => void) | null;
  onclose: ((event?: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface BrowserWebSocketTransportOptions {
  /** Qualified document composition only. Production factories leave this disabled. */
  reviewMonitoring?: number;
  /** Full `ws(s)://` daemon URL (bearer token via `?token=`, PROTOCOL §2.1). */
  url: string;
  /** WebSocket constructor seam for tests. Defaults to the global `WebSocket`. */
  webSocketFactory?: (url: string) => BrowserWebSocketLike;
  requestTimeoutMs?: number;
  /** Default timeout for bulk requests sent on secondary transfer WebSockets. */
  transferRequestTimeoutMs?: number;
  reconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
  /** Watchdog for a single connect attempt (handshake stalls with neither open nor close). */
  connectTimeoutMs?: number;
}

interface PendingRequest {
  method: string;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_RECONNECT_MS = 1_000;
const DEFAULT_MAX_RECONNECT_MS = 30_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
// Match the desktop handshake bound; legacy/unresponsive daemons must not stall the app.
const HELLO_HANDSHAKE_TIMEOUT_MS = 5_000;

/**
 * `BackendTransport` speaking JSON-RPC 2.0 over a browser WebSocket. One JSON
 * object per text frame (no newline framing — the WebSocket provides message
 * boundaries). Lifecycle mirrors the main-process `JsonRpcClient`: lazy
 * connect on first request, exponential-backoff reconnect, pending requests
 * failed fast on drop, `reconnected` fired after a prior connection or failed dial.
 * Each socket completes a bounded client.hello before queued work/replay. If hello
 * fails, unrelated RPCs remain usable but presence requires a confirmed handshake.
 */
export class BrowserWebSocketTransport implements BackendTransport {
  private readonly url: string;
  private readonly webSocketFactory: (url: string) => BrowserWebSocketLike;
  private readonly requestTimeoutMs: number;
  private readonly reconnectDelayMs: number;
  private readonly maxReconnectDelayMs: number;
  private readonly connectTimeoutMs: number;

  private socket: BrowserWebSocketLike | null = null;
  private connected = false;
  private connecting = false;
  private disposed = false;
  private requestId = 0;
  private currentReconnectDelay: number;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectWaiters: Array<{
    resolve: (socket: BrowserWebSocketLike) => void;
    reject: (e: Error) => void;
  }> = [];
  private clientId: string | undefined;
  private helloConfirmed = false;
  private acknowledgedHello: unknown = null;
  /** The one retry hello `readHello` sends after the connect hello failed on a socket. */
  private helloRetry: { socket: BrowserWebSocketLike; promise: Promise<unknown> } | null = null;
  private nodeCapabilities: NodeCapabilitySnapshot | null = null;
  private capabilityHelloGeneration = 0;
  private reviewMonitoring: unknown;
  private readonly reviewMonitoringRecipient: number | undefined;
  private reviewMonitoringEnabled = false;
  private ordinaryHello = false;
  private monitorRetry: ReturnType<typeof setTimeout> | null = null;
  private readonly monitorRetirements = new Set<() => void>();
  private readonly monitorReady = new Set<() => void>();
  /** This socket's `client.hello` version, parsed once when the hello answers. */
  private protocolVersion: ProtocolVersion | null = null;
  private helloError: Error = new BackendError({
    code: 'UNAVAILABLE',
    message: 'client.hello has not completed on this connection',
  });
  private readonly pending = new Map<number, PendingRequest>();
  /** A successful connection or failed dial requires recovery on the next connect. */
  private hasBeenConnected = false;
  private hasConnectionFailed = false;
  private readonly notificationHandlers = new Set<(n: BackendNotification) => void>();
  private readonly reconnectedHandlers = new Set<() => void>();
  private readonly statusHandlers = new Set<(status: BrowserWsConnectionStatus) => void>();
  /** Last status delivered to statusHandlers, to fire only on transitions. */
  private lastNotifiedStatus: BrowserWsConnectionStatus = 'disconnected';
  /** The daemon is starting or failed to start (docs/protocol/startup-readiness.md). */
  private startupState: DaemonStartupState | null = null;
  /** The socket whose hello was answered with daemon-not-ready, while it is polled. */
  private startupSocket: BrowserWebSocketLike | null = null;
  /** Polls the bootstrap socket; stopped whenever that socket is torn down. */
  private readonly startupPoller = new StartupPoller({
    request: () => {
      const socket = this.startupSocket;
      if (!socket) return Promise.reject(this.startupRefusal());
      return this.requestOnSocket(
        STARTUP_STATUS_METHOD,
        undefined,
        { timeoutMs: STARTUP_POLL_TIMEOUT_MS },
        socket,
      );
    },
    publish: (state) => this.updateStartup(state),
    handoff: (ready) => this.startupHandoff(ready),
    fail: (message, snapshot) => this.failStartup(message, snapshot),
  });
  private readonly startupHandlers = new Set<(state: DaemonStartupState | null) => void>();
  private readonly transferPool: BrowserTransferPool;

  constructor(options: BrowserWebSocketTransportOptions) {
    this.reviewMonitoringEnabled = supportsReviewMonitoring(options.reviewMonitoring);
    this.reviewMonitoringRecipient = supportsReviewMonitoring(options.reviewMonitoring)
      ? options.reviewMonitoring
      : undefined;
    this.url = options.url;
    this.webSocketFactory =
      options.webSocketFactory ?? ((url) => new WebSocket(url) as unknown as BrowserWebSocketLike);
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.reconnectDelayMs = options.reconnectDelayMs ?? DEFAULT_RECONNECT_MS;
    this.maxReconnectDelayMs = options.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_MS;
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.currentReconnectDelay = this.reconnectDelayMs;
    this.transferPool = new BrowserTransferPool({
      url: this.url,
      webSocketFactory: this.webSocketFactory,
      connectTimeoutMs: this.connectTimeoutMs,
      transferRequestTimeoutMs: options.transferRequestTimeoutMs,
      toBackendErrorPayload,
      toTransportError,
    });
  }

  isAvailable(): boolean {
    return !this.disposed;
  }

  async readPrincipal(): Promise<PrincipalDiscovery> {
    if (this.disposed)
      throw new BackendError({ code: 'UNAVAILABLE', message: 'Backend transport disposed' });
    const socket = await this.ensureConnected();
    const generation = this.capabilityHelloGeneration;
    const hello = structuredClone(this.acknowledgedHello);
    const current = () =>
      !this.disposed &&
      this.connected &&
      this.socket === socket &&
      this.capabilityHelloGeneration === generation &&
      this.acknowledgedHello !== null;
    if (!current()) throw this.helloError;
    const principal = await this.requestOnSocket('principal.me', {}, undefined, socket);
    if (!current())
      throw new BackendError({
        code: 'UNAVAILABLE',
        message: 'Principal discovery connection changed',
      });
    return { hello, principal };
  }

  /**
   * The current connection's acknowledged `client.hello` result. Never sends a
   * hello: an outgoing one starts a new generation and retires PR monitor sessions.
   */
  async readHello(): Promise<unknown> {
    if (this.disposed)
      throw new BackendError({ code: 'UNAVAILABLE', message: 'Backend transport disposed' });
    // No handshake exists until the daemon finishes starting.
    if (this.startupState?.state === 'starting')
      throw new BackendError(toBackendErrorPayload(startupErrorShape(this.startupState)));
    const socket = await this.ensureConnected();
    const changed = () =>
      new BackendError({ code: 'UNAVAILABLE', message: 'Backend connection changed' });
    if (this.disposed || !this.connected || this.socket !== socket) throw changed();
    if (this.acknowledgedHello === null) {
      // The connect hello failed or timed out. Say hello once more on this socket,
      // shared by every reader, so one slow handshake does not fail capability
      // reads until the socket drops. One retry per socket: if it fails too,
      // reads reject until the next connection instead of sending more hellos.
      if (this.helloRetry?.socket !== socket) {
        this.helloRetry = {
          socket,
          promise: this.requestOnSocket(
            'client.hello',
            {},
            { timeoutMs: Math.min(this.requestTimeoutMs, HELLO_HANDSHAKE_TIMEOUT_MS) },
            socket,
          ),
        };
      }
      await this.helloRetry.promise;
      if (this.disposed || !this.connected || this.socket !== socket) throw changed();
      if (this.acknowledgedHello === null) throw this.helloError;
    }
    return structuredClone(this.acknowledgedHello);
  }

  async observeNodeCapabilities(): Promise<unknown> {
    if (this.disposed)
      throw new BackendError({ code: 'UNAVAILABLE', message: 'Backend transport disposed' });
    const socket = await this.ensureConnected();
    if (this.disposed || !this.connected || this.socket !== socket)
      throw new BackendError({ code: 'UNAVAILABLE', message: 'Backend connection changed' });
    return { server: { capabilities: this.nodeCapabilities } };
  }

  onMonitorReconnected(handler: () => void): () => void {
    this.monitorReady.add(handler);
    const off = this.onReconnected(handler);
    return () => {
      this.monitorReady.delete(handler);
      off();
    };
  }

  prMonitorBackendId(): string {
    return sanitizeWsUrlForDisplay(this.url);
  }

  async capturePrMonitorSession(workspaceId: string): Promise<PrMonitorSession> {
    const socket = await this.ensureConnected();
    const generation = this.capabilityHelloGeneration;
    const unavailable = () =>
      new BackendError({
        code: 'PR_MONITOR_SESSION_RETIRED',
        message: 'Monitor connection unavailable',
      });
    let attachment: BrowserMonitorAttachment | undefined;
    let retired = false;
    const listeners = new Set<() => void>();
    const subscriptions = new Set<string>();
    const retire = () => {
      if (retired) return;
      retired = true;
      this.monitorRetirements.delete(retire);
      attachment?.close();
      for (const listener of listeners) listener();
      listeners.clear();
    };
    const currentSource = () =>
      !retired &&
      !this.disposed &&
      this.connected &&
      this.helloConfirmed &&
      this.socket === socket &&
      generation === this.capabilityHelloGeneration;
    const current = () => currentSource() && (!attachment || attachment.current());
    if (!current()) throw unavailable();
    this.monitorRetirements.add(retire);
    const advertised = supportsReviewMonitoring(this.reviewMonitoring);
    let support: PrMonitorSession['support'] = advertised ? 'consumer-pending' : 'unsupported';
    if (advertised && this.reviewMonitoringEnabled && this.ordinaryHello && this.clientId) {
      try {
        attachment = new BrowserMonitorAttachment(
          this.webSocketFactory(this.url),
          this.clientId,
          Math.min(this.reviewMonitoringRecipient!, this.reviewMonitoring as number),
          currentSource,
          this.requestTimeoutMs,
          this.connectTimeoutMs,
          () => {
            const recover = currentSource();
            retire();
            if (recover) this.scheduleMonitorRecovery(socket, generation);
          },
        );
        await attachment.ready;
        if (!current()) throw unavailable();
        support = 'supported';
      } catch (error) {
        const recover = currentSource();
        retire();
        if (recover) this.scheduleMonitorRecovery(socket, generation);
        throw error;
      }
    }
    const request = <T>(method: string, params: unknown): Promise<T> =>
      attachment
        ? attachment.request<T>(method, params)
        : this.requestOnSocket<T>(method, params, undefined, socket);
    return {
      origin: {
        backendId: this.prMonitorBackendId(),
        sessionId: crypto.randomUUID(),
        workspaceId,
      },
      support,
      onRetired(handler) {
        if (!current()) {
          handler();
          return () => {};
        }
        listeners.add(handler);
        return () => {
          listeners.delete(handler);
        };
      },
      onNotification: (handler) =>
        (attachment ?? this).onNotification((notification) => {
          if (current()) handler(notification);
        }),
      request: async <T>(
        method: Parameters<PrMonitorSession['request']>[0],
        params: Record<string, unknown>,
      ): Promise<T> => {
        if (!current() || support === 'consumer-pending' || params.workspaceId !== workspaceId)
          throw unavailable();
        const result = await request<T>(method, params);
        const subscriptionId =
          method === 'events.subscribe'
            ? (result as { subscriptionId?: string })?.subscriptionId
            : undefined;
        if (!current()) {
          if (
            subscriptionId &&
            this.socket === socket &&
            this.connected &&
            generation === this.capabilityHelloGeneration
          )
            void request('events.unsubscribe', { workspaceId, subscriptionId }).catch(() => {});
          throw unavailable();
        }
        if (subscriptionId) subscriptions.add(subscriptionId);
        if (method === 'events.unsubscribe') subscriptions.delete(String(params.subscriptionId));
        return result;
      },
      release: async () => {
        const canRelease = current();
        retire();
        if (canRelease && !attachment)
          await Promise.all(
            [...subscriptions].map((subscriptionId) =>
              this.requestOnSocket(
                'events.unsubscribe',
                { workspaceId, subscriptionId },
                undefined,
                socket,
              ).catch(() => {}),
            ),
          );
      },
    };
  }

  request<T = unknown>(
    method: string,
    params?: unknown,
    options?: BackendRequestOptions,
  ): Promise<T> {
    if (isBrowserTransferMethod(method)) {
      if (options?.localMachine) {
        return Promise.reject(
          new BackendError({
            code: 'UNAVAILABLE',
            message: 'Local machine requests require the desktop bridge',
          }),
        );
      }
      if (this.disposed) {
        return Promise.reject(
          new BackendError({ code: 'UNAVAILABLE', message: 'Backend transport disposed' }),
        );
      }
      if (this.startupState?.state === 'starting') {
        return Promise.reject(
          new BackendError(toBackendErrorPayload(startupErrorShape(this.startupState))),
        );
      }
      return this.transferPool.request<T>(method, params, options);
    }
    return this.requestOnSocket(method, params, options);
  }

  private requestOnSocket<T = unknown>(
    method: string,
    params?: unknown,
    options?: BackendRequestOptions,
    handshakeSocket?: BrowserWebSocketLike,
  ): Promise<T> {
    if (options?.localMachine) {
      return Promise.reject(
        new BackendError({
          code: 'UNAVAILABLE',
          message: 'Local machine requests require the desktop bridge',
        }),
      );
    }
    if (this.disposed) {
      return Promise.reject(
        new BackendError({ code: 'UNAVAILABLE', message: 'Backend transport disposed' }),
      );
    }
    // A starting daemon rejects every ordinary request; refuse it here with the
    // same structured error instead of queueing it. Callers recover on
    // `reconnected`, which fires once the daemon is ready.
    if (!handshakeSocket && this.startupState?.state === 'starting') {
      return Promise.reject(
        new BackendError(toBackendErrorPayload(startupErrorShape(this.startupState))),
      );
    }
    const id = ++this.requestId;
    const override = options?.timeoutMs;
    const timeoutMs =
      typeof override === 'number' && Number.isFinite(override) && override > 0
        ? override
        : this.requestTimeoutMs;
    return new Promise<T>((resolve, reject) => {
      // The timeout clock starts at request() entry — not at send — so the
      // bound also covers time spent waiting for the WebSocket handshake
      // (e.g. a stalled connect attempt that never fires `close`).
      let timedOut = false;
      const timeout = setTimeout(() => {
        timedOut = true;
        this.pending.delete(id);
        reject(
          new BackendError({
            code: 'TIMEOUT',
            message: `JSON-RPC request timed out: ${method}`,
            data: { code: 'TIMEOUT' },
          }),
        );
      }, timeoutMs);
      // Register the pending entry and send synchronously once connected, so a
      // response arriving immediately after the frame is correlated correctly.
      const fail = (error: unknown) => {
        clearTimeout(timeout);
        reject(toTransportError(error));
      };
      const send = (socket: BrowserWebSocketLike) => {
        if (timedOut) return;
        if (this.disposed || this.socket !== socket) {
          fail(new BackendError({ code: 'TRANSPORT_ERROR', message: 'Connection replaced' }));
          return;
        }
        if (method === 'presence.update' && !this.helloConfirmed) {
          fail(this.helloError);
          return;
        }
        try {
          assertScopedFileReadSupport(method, params, this.protocolVersion);
        } catch (error) {
          fail(error);
          return;
        }
        // A capability probe must not replace the identity established at connect.
        let wireParams =
          method === 'client.hello' && this.clientId
            ? { clientId: this.clientId, ...(params as Record<string, unknown>) }
            : params;
        if (method === 'client.hello') {
          const hello = { ...(wireParams as Record<string, unknown>) };
          const capabilities = { ...(hello.capabilities as Record<string, unknown>) };
          if (Object.prototype.hasOwnProperty.call(capabilities, 'reviewMonitoring')) {
            this.reviewMonitoringEnabled =
              this.reviewMonitoringRecipient !== undefined &&
              supportsReviewMonitoring(capabilities.reviewMonitoring);
          }
          delete capabilities.reviewMonitoring;
          delete hello.connectionRole;
          if (hello.capabilities !== undefined) hello.capabilities = capabilities;
          wireParams = hello;
        }
        const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params: wireParams });
        const capabilityGeneration =
          method === 'client.hello' ? ++this.capabilityHelloGeneration : 0;
        if (method === 'client.hello') {
          // A replacement generation cannot borrow the preceding hello's confirmation.
          this.helloConfirmed = false;
          this.ordinaryHello = false;
          this.clearMonitorRecovery();
          this.nodeCapabilities = null;
          this.reviewMonitoring = undefined;
          for (const retire of [...this.monitorRetirements]) retire();
          this.acknowledgedHello = null;
        }
        this.pending.set(id, {
          method,
          timeout,
          resolve: (result) => {
            if (
              method === 'client.hello' &&
              this.socket === socket &&
              capabilityGeneration === this.capabilityHelloGeneration
            ) {
              const clientId = (result as { clientId?: unknown } | null)?.clientId;
              // Only the latest valid acknowledgment can establish identity or notify consumers.
              if (typeof clientId === 'string' && clientId.length > 0) {
                const capabilities = (
                  result as { server?: { capabilities?: Record<string, unknown> } }
                ).server?.capabilities;
                this.clientId = clientId;
                this.reviewMonitoring = capabilities?.reviewMonitoring;
                this.ordinaryHello =
                  (result as { connectionRole?: unknown }).connectionRole === undefined;
                this.acknowledgedHello = structuredClone(result);
                this.nodeCapabilities = pickNodeCapabilities(capabilities);
                this.protocolVersion = parseProtocolVersion(
                  (result as { protocolVersion?: unknown }).protocolVersion,
                );
                this.helloConfirmed = true;
                if (this.connected) for (const handler of this.monitorReady) handler();
              }
            }
            resolve(result as T);
          },
          reject,
        });
        try {
          socket.send(payload);
          recordDaemonRequest(method);
        } catch (error) {
          clearTimeout(timeout);
          this.pending.delete(id);
          reject(toTransportError(error));
        }
      };
      if (handshakeSocket) {
        send(handshakeSocket);
      } else if (this.connected && this.socket) {
        send(this.socket);
      } else {
        this.ensureConnected().then(send, fail);
      }
    });
  }

  async subscribe<T = { subscriptionId?: string }>(params: unknown): Promise<T> {
    return this.request<T>('events.subscribe', params);
  }

  async unsubscribe(subscriptionId: string, workspaceId?: string): Promise<void> {
    try {
      await this.request('events.unsubscribe', {
        subscriptionId,
        ...(workspaceId !== undefined ? { workspaceId } : {}),
      });
    } catch {
      // Unsubscribe is best-effort; ignore transport errors on teardown.
    }
  }

  onNotification(handler: (notification: BackendNotification) => void): () => void {
    this.notificationHandlers.add(handler);
    return () => this.notificationHandlers.delete(handler);
  }

  onReconnected(handler: () => void): () => void {
    this.reconnectedHandlers.add(handler);
    return () => this.reconnectedHandlers.delete(handler);
  }

  /** Current connection status (mirrors the main-process ConnectionStatus). */
  getConnectionStatus(): BrowserWsConnectionStatus {
    if (this.connected) return 'connected';
    if (this.connecting) return 'connecting';
    return 'disconnected';
  }

  /**
   * The daemon's startup posture: `starting` while it answers with
   * daemon-not-ready (status stays `connecting`), `failed` after
   * daemon-startup-failed (status is `disconnected`), `null` once ready.
   */
  getStartupState(): DaemonStartupState | null {
    return this.startupState;
  }

  /** Subscribe to startup posture changes; returns an unsubscriber. */
  onStartupChange(handler: (state: DaemonStartupState | null) => void): () => void {
    this.startupHandlers.add(handler);
    return () => this.startupHandlers.delete(handler);
  }

  /** Subscribe to connection-status transitions; returns an unsubscriber. */
  onConnectionStatusChange(handler: (status: BrowserWsConnectionStatus) => void): () => void {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }

  /** Tear down the transport: close the socket, clear timers, reject pending. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearReconnect();
    this.clearConnectTimer();
    this.transferPool.dispose();
    const error = new BackendError({ code: 'UNAVAILABLE', message: 'Backend transport disposed' });
    this.failPending(error);
    this.failWaiters(error);
    this.teardownSocket();
    this.connected = false;
    this.connecting = false;
    this.notifyStatusChange();
    this.notificationHandlers.clear();
    this.reconnectedHandlers.clear();
    this.statusHandlers.clear();
    this.startupHandlers.clear();
  }

  private ensureConnected(): Promise<BrowserWebSocketLike> {
    if (this.connected && this.socket) return Promise.resolve(this.socket);
    return new Promise<BrowserWebSocketLike>((resolve, reject) => {
      this.connectWaiters.push({ resolve, reject });
      this.start();
    });
  }

  /** Begin connecting (idempotent). */
  private start(): void {
    if (this.disposed || this.socket || this.connecting) return;
    // A scheduled reconnect owns the next attempt: new requests queue as
    // connect waiters instead of bypassing the exponential backoff.
    if (this.reconnectTimer) return;
    this.connect();
  }

  private connect(): void {
    this.clearReconnect();
    this.connecting = true;
    this.notifyStatusChange();
    let socket: BrowserWebSocketLike;
    try {
      socket = this.webSocketFactory(this.url);
    } catch (error) {
      this.connecting = false;
      this.onConnectionFailure(toTransportError(error));
      return;
    }
    this.socket = socket;
    this.helloConfirmed = false;
    // Watchdog: if the handshake stalls with neither `open` nor `close`
    // firing, tear the attempt down and arm the reconnect path so the
    // transport recovers instead of staying stuck in `connecting`.
    this.connectTimer = setTimeout(() => {
      this.connectTimer = null;
      if (this.socket !== socket || this.connected) return;
      this.connecting = false;
      this.onConnectionFailure(
        new BackendError({
          code: 'TRANSPORT_ERROR',
          message: `WebSocket connect attempt timed out after ${this.connectTimeoutMs}ms`,
        }),
      );
    }, this.connectTimeoutMs);
    // Guard each callback so events from a torn-down socket cannot disturb a
    // newer connection attempt.
    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.onConnected(socket);
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      this.onMessage(event.data);
    };
    // Browsers always follow `error` with a `close` event; handle the failure
    // there so it runs exactly once per drop.
    socket.onerror = null;
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.connecting = false;
      this.onConnectionFailure(
        new BackendError({ code: 'TRANSPORT_ERROR', message: 'WebSocket connection closed' }),
      );
    };
  }

  private onConnected(socket: BrowserWebSocketLike): void {
    this.clearConnectTimer();
    void this.performHelloHandshake(socket);
  }

  private async performHelloHandshake(socket: BrowserWebSocketLike): Promise<void> {
    try {
      await this.requestOnSocket(
        'client.hello',
        {},
        { timeoutMs: Math.min(this.requestTimeoutMs, HELLO_HANDSHAKE_TIMEOUT_MS) },
        socket,
      );
    } catch (error) {
      if (this.disposed || this.socket !== socket) return;
      const startup = classifyStartupReply(error);
      if (startup) {
        this.enterStartup(socket, startup);
        return;
      }
      // Unrelated RPCs keep their legacy fallback; presence requires a confirmed hello.
      this.helloError = toTransportError(error);
    }
    if (this.disposed || this.socket !== socket) return;
    this.startupPoller.reset();
    this.startupSocket = null;
    // Cleared before the `connected` notification, announced after it, so no
    // listener sees a `connecting` status without startup state in between.
    const leftStartup = this.startupState !== null;
    this.startupState = null;
    this.connecting = false;
    this.connected = true;
    this.currentReconnectDelay = this.reconnectDelayMs;
    const wasReconnect = this.hasBeenConnected || this.hasConnectionFailed;
    this.hasBeenConnected = true;
    this.hasConnectionFailed = false;
    this.notifyStatusChange();
    if (leftStartup) for (const handler of [...this.startupHandlers]) handler(null);
    this.flushWaiters(socket);
    // Fire AFTER waiters so queued sends and the resubscribe replay observe a
    // connected transport; see RESUB-1.
    if (wasReconnect) {
      for (const handler of [...this.reconnectedHandlers]) handler();
    }
  }

  private onConnectionFailure(error: Error): void {
    this.clearConnectTimer();
    if (this.disposed) return;
    // A starting daemon closes its bootstrap sockets once it is ready: reopen
    // one fresh connection and hello again, still `connecting`.
    if (this.startupSocket !== null && this.startupSocket === this.socket) {
      this.startupHandoff(true);
      return;
    }
    // Any other drop ends the wait: the daemon is gone, not starting. A
    // startup failure stays latched until a new attempt or a connect.
    if (this.startupState?.state === 'starting') {
      this.startupPoller.reset();
      this.updateStartup(null);
    }
    this.hasConnectionFailed = true;
    this.connected = false;
    this.notifyStatusChange();
    this.teardownSocket();
    this.failPending(error);
    // Reject in-flight connection waiters so pending request() calls fail fast
    // instead of hanging across reconnect attempts.
    this.failWaiters(error);
    this.scheduleReconnect();
  }

  /** Deliver the derived status to statusHandlers when it transitions. */
  private notifyStatusChange(): void {
    const status = this.getConnectionStatus();
    if (status === this.lastNotifiedStatus) return;
    this.lastNotifiedStatus = status;
    for (const handler of [...this.statusHandlers]) handler(status);
  }

  private onMessage(data: unknown): void {
    if (typeof data !== 'string') return;
    let message: {
      id?: number | string | null;
      method?: string;
      result?: unknown;
      error?: JsonRpcErrorShape;
      params?: unknown;
    };
    try {
      message = JSON.parse(data) as typeof message;
    } catch {
      console.warn('[browser-websocket-transport] Dropping unparseable frame');
      return;
    }
    if (!message || typeof message !== 'object') return;
    const hasMethod = typeof message.method === 'string';
    const hasId = message.id != null;
    // Inbound (reverse) request: has BOTH `method` and `id` (§5.14). The
    // browser client registers no reverse handlers, so decline with -32601
    // rather than leaving the daemon's request hanging.
    if (hasMethod && hasId) {
      this.sendFrame({
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32601, message: `Method not found: ${String(message.method)}` },
      });
      return;
    }
    // Response: correlate by numeric id against a pending outbound request.
    if (hasId) {
      const numericId = Number(message.id);
      const entry = this.pending.get(numericId);
      if (!entry) return;
      this.pending.delete(numericId);
      clearTimeout(entry.timeout);
      if (message.error) {
        entry.reject(new BackendError(toBackendErrorPayload(message.error)));
      } else {
        entry.resolve(message.result);
      }
      return;
    }
    // Notification: has a method and no id.
    if (hasMethod) {
      const notification: BackendNotification = {
        method: message.method as string,
        params: message.params,
      };
      for (const handler of [...this.notificationHandlers]) handler(notification);
    }
  }

  private sendFrame(frame: unknown): void {
    try {
      this.socket?.send(JSON.stringify(frame));
    } catch {
      // Best-effort; a dropped socket surfaces via its close handler.
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer) return;
    const delay = this.currentReconnectDelay;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.currentReconnectDelay = Math.min(delay * 2, this.maxReconnectDelayMs);
      if (!this.disposed) this.connect();
    }, delay);
  }

  private clearReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearConnectTimer(): void {
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private scheduleMonitorRecovery(socket: BrowserWebSocketLike, generation: number): void {
    if (this.monitorRetry || this.disposed) return;
    this.monitorRetry = setTimeout(() => {
      this.monitorRetry = null;
      if (
        !this.disposed &&
        this.connected &&
        this.socket === socket &&
        this.capabilityHelloGeneration === generation
      )
        for (const handler of [...this.monitorReady]) handler();
    }, this.reconnectDelayMs);
  }

  private clearMonitorRecovery(): void {
    if (this.monitorRetry) clearTimeout(this.monitorRetry);
    this.monitorRetry = null;
  }

  private teardownSocket(): void {
    this.startupPoller.stop();
    this.startupSocket = null;
    this.reviewMonitoring = undefined;
    this.clearMonitorRecovery();
    for (const retire of [...this.monitorRetirements]) retire();
    this.acknowledgedHello = null;
    this.helloRetry = null;
    this.nodeCapabilities = null;
    this.capabilityHelloGeneration += 1;
    this.protocolVersion = null;
    if (!this.socket) return;
    const socket = this.socket;
    this.socket = null;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    try {
      socket.close();
    } catch {
      // ignore teardown errors
    }
  }

  private updateStartup(next: DaemonStartupState | null): void {
    this.startupState = next ? Object.freeze({ ...next }) : null;
    for (const handler of [...this.startupHandlers]) handler(this.startupState);
  }

  private startupRefusal(): BackendError {
    return this.startupState
      ? new BackendError(toBackendErrorPayload(startupErrorShape(this.startupState)))
      : new BackendError({ code: 'TRANSPORT_ERROR', message: 'WebSocket connection closed' });
  }

  /** The connect-time hello was answered with the structured startup reply. */
  private enterStartup(socket: BrowserWebSocketLike, reply: StartupReply): void {
    // The eventual ready connect is a recovery: consumers whose requests were
    // refused meanwhile retry on `reconnected`.
    this.hasConnectionFailed = true;
    if (reply.kind === 'failed') {
      this.failStartup(reply.message, reply.snapshot);
      return;
    }
    this.startupSocket = socket;
    this.startupPoller.start(reply);
    this.failWaiters(this.startupRefusal());
  }

  /**
   * Leave the bootstrap socket and dial one fresh connection. Status stays
   * `connecting`; the fresh hello either confirms readiness or re-enters
   * startup. A ready daemon is redialed after the base delay; one whose
   * status is unusable backs off like any other reconnect.
   */
  private startupHandoff(ready: boolean): void {
    const refusal = this.startupRefusal();
    this.teardownSocket();
    this.failPending(refusal);
    if (this.disposed) return;
    this.connecting = true;
    this.notifyStatusChange();
    this.clearReconnect();
    let delay = this.reconnectDelayMs;
    if (ready) this.currentReconnectDelay = this.reconnectDelayMs;
    else {
      delay = this.currentReconnectDelay;
      this.currentReconnectDelay = Math.min(delay * 2, this.maxReconnectDelayMs);
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.disposed) this.connect();
    }, delay);
  }

  /** The daemon reported a terminal startup failure. */
  private failStartup(message: string, snapshot: StartupSnapshot | null): void {
    this.startupPoller.stop();
    this.startupSocket = null;
    this.hasConnectionFailed = true;
    this.updateStartup({ state: 'failed', snapshot, available: snapshot !== null, message });
    this.connecting = false;
    // Normal reconnect backoff continues: the sitter may restart or roll back.
    this.onConnectionFailure(this.startupRefusal());
  }

  private failPending(error: Error): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timeout);
      entry.reject(error);
    }
    this.pending.clear();
  }

  private flushWaiters(socket: BrowserWebSocketLike): void {
    const waiters = this.connectWaiters;
    this.connectWaiters = [];
    for (const waiter of waiters) waiter.resolve(socket);
  }

  private failWaiters(error: Error): void {
    const waiters = this.connectWaiters;
    this.connectWaiters = [];
    for (const waiter of waiters) waiter.reject(error);
  }
}

/** Create the browser WebSocket transport for the given daemon URL. */
export function createBrowserWebSocketTransport(
  options: BrowserWebSocketTransportOptions,
): BrowserWebSocketTransport {
  return new BrowserWebSocketTransport(options);
}
