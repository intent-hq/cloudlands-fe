/**
 * The transport to a cloud tenant (docs/protocol/cloud-accounts.md §7).
 *
 * A cloud tenant is `wss://<tenant id>.cloud.intentapp.dev/ws` behind a public
 * wildcard certificate. Unlike paired, self-hosted and desktop connections:
 *  - TLS is checked normally (`rejectUnauthorized: true`, `servername` = the
 *    host). There is no fingerprint pin and no trust-on-first-use fallback: a
 *    certificate the system does not trust fails the handshake before the
 *    upgrade (and so the token) is written.
 *  - The credential is a short-lived tenant access token minted by the main
 *    process before each connect, sent only as `Authorization: Bearer`. Never
 *    as a `?token=` query (the router refuses it) and never together with the
 *    `intent.bearer.` subprotocol (the router refuses both at once).
 *  - An upgrade `401` mints a new token once and retries; a second `401`, or a
 *    session that has ended, fails with {@link CloudAccessError} (`signed-out`).
 *  - A close with `1008` is a revocation (§2.4): it fails with
 *    {@link CloudAccessError} (`revoked`) so the client stops reconnecting and
 *    the main process decides what the user sees.
 */
import { createRequire } from 'node:module';
import type { IncomingMessage } from 'node:http';
import { Duplex } from 'node:stream';
import type { WebSocket as WsWebSocket } from 'ws';

import type { BackendConnectionConfig } from './backend-connection';
import { ConnectionLimitError, parseRetryAfterMs, WebSocketDuplex } from './backend-connection';

const nodeRequire = createRequire(import.meta.url);
const { WebSocket: NodeWebSocket } = nodeRequire('ws') as {
  WebSocket: typeof import('ws').WebSocket;
};

/**
 * The WebSocket close code the router and server use for a revocation.
 *
 * @internal
 */
export const REVOCATION_CLOSE_CODE = 1008;

/** Bound on one connect attempt: token mint plus TLS and upgrade. */
const CLOUD_CONNECT_TIMEOUT_MS = 20_000;

/**
 * Why a cloud tenant cannot be used now. The JSON-RPC client stops its
 * reconnect loop on this error, like an auth rejection: retrying cannot help
 * until the user or the account changes something.
 *  - `signed-out`: no Intent account session (or it ended).
 *  - `revoked`: the server closed the socket with `1008`.
 *  - `removed`: the account API says this user has no access (`403 forbidden`).
 *  - `unavailable`: the tenant is provisioning or suspended (`409 tenant_unavailable`).
 *  - `access-removed`: revoked again after its one automatic reconnect; nothing
 *    dials until the user retries, signs in again or turns the Labs switch off and on.
 */
export type CloudAccessReason =
  'signed-out' | 'revoked' | 'removed' | 'unavailable' | 'access-removed';

export class CloudAccessError extends Error {
  constructor(
    readonly reason: CloudAccessReason,
    readonly tenantId: string,
  ) {
    // i18n-ignore (main-process error for logs; the renderer shows its own copy)
    super(`Cloud tenant ${tenantId} is not reachable: ${reason}`);
    this.name = 'CloudAccessError';
  }
}

/** What the transport needs to reach one cloud tenant. */
export interface CloudTenantDial {
  tenantId: string;
  /**
   * A tenant access token: the cached one while it has an hour left, else a
   * new one. `force` mints a new one whatever is cached (after a `401`).
   * Rejects with {@link CloudAccessError} when no token can be had.
   */
  getToken(options: { force: boolean }): Promise<string>;
  /** Extra trusted CA certificates (PEM). Tests only; production uses the system store. */
  ca?: string | string[];
}

function wsUrl(host: string, port: number): string {
  const authority = port === 443 ? host : `${host}:${port}`;
  return `wss://${authority}/ws`;
}

/** Whether `wss://<host>[:port]/ws` parses back to exactly `host` and `port`. */
function urlPointsAt(host: string, port: number): boolean {
  try {
    const url = new URL(wsUrl(host, port));
    return (
      url.hostname === host.toLowerCase() &&
      (url.port === '' ? 443 : Number(url.port)) === port &&
      url.username === '' &&
      url.password === '' &&
      url.pathname === '/ws' &&
      url.search === '' &&
      url.hash === ''
    );
  } catch {
    return false;
  }
}

type Attempt =
  | { kind: 'open'; inner: WebSocketDuplex }
  | { kind: 'unauthorized' }
  | { kind: 'failed'; error: Error };

/**
 * Open one upgrade with `token`. Settles once: `open` after the upgrade,
 * `unauthorized` on `401`, `failed` on anything else.
 */
function attempt(
  host: string,
  port: number,
  token: string,
  dial: CloudTenantDial,
): { result: Promise<Attempt>; abort(): void } {
  const ws: WsWebSocket = new NodeWebSocket(wsUrl(host, port), {
    // `ws` sets the TLS server name (SNI and the name checked) from the URL host.
    rejectUnauthorized: true,
    headers: { Authorization: `Bearer ${token}` },
    ...(dial.ca ? { ca: dial.ca } : {}),
  });
  let settled = false;
  const inner = new WebSocketDuplex(ws, {
    closeError: (code) =>
      code === REVOCATION_CLOSE_CODE ? new CloudAccessError('revoked', dial.tenantId) : null,
  });
  const result = new Promise<Attempt>((resolve) => {
    const settle = (value: Attempt) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    inner.once('connect', () => settle({ kind: 'open', inner }));
    inner.once('error', (error: Error) => settle({ kind: 'failed', error }));
    inner.once('close', () => settle({ kind: 'failed', error: new Error('Connection closed') }));
    ws.on('unexpected-response', (_request, response: IncomingMessage) => {
      const status = response.statusCode ?? 0;
      inner.destroy();
      if (status === 401) {
        settle({ kind: 'unauthorized' });
      } else if (status === 403) {
        settle({ kind: 'failed', error: new CloudAccessError('removed', dial.tenantId) });
      } else if (status === 503) {
        settle({
          kind: 'failed',
          error: new ConnectionLimitError(parseRetryAfterMs(response.headers['retry-after'])),
        });
      } else {
        settle({ kind: 'failed', error: new Error(`Unexpected server response: ${status}`) });
      }
    });
  });
  return {
    result,
    abort: () => {
      settled = true;
      inner.removeAllListeners();
      inner.on('error', () => {});
      inner.destroy();
    },
  };
}

/**
 * The socket for a `wss` config with `cloud` set. Returns at once; the token
 * mint and the upgrade happen behind it, and it emits `connect` once the
 * upgrade succeeds, like every other transport.
 */
export function createCloudTenantSocket(config: BackendConnectionConfig): Duplex {
  const dial = config.cloud;
  const host = config.host;
  const port = config.port ?? 443;
  if (!dial || !host) throw new Error('Cloud transport requires a tenant and a host');

  let inner: Duplex | null = null;
  let current: { abort(): void } | null = null;
  const facade = new Duplex({
    allowHalfOpen: false,
    read() {
      // Inbound data is pushed from the inner socket's `data` events.
    },
    write(chunk, encoding, callback) {
      if (inner) {
        inner.write(chunk, encoding, callback);
        return;
      }
      callback(new Error('Socket is not connected'));
    },
    destroy(error, callback) {
      clearTimeout(timer);
      current?.abort();
      if (inner) {
        inner.removeAllListeners();
        inner.on('error', () => {});
        inner.destroy();
      }
      callback(error);
    },
  });
  const timer = setTimeout(() => {
    if (!facade.destroyed && !inner) {
      facade.destroy(
        Object.assign(
          new Error(`Cloud tenant did not connect within ${CLOUD_CONNECT_TIMEOUT_MS}ms`),
          {
            code: 'ETIMEDOUT',
          },
        ),
      );
    }
  }, CLOUD_CONNECT_TIMEOUT_MS);
  timer.unref?.();

  const fail = (error: unknown) => {
    if (!facade.destroyed)
      facade.destroy(error instanceof Error ? error : new Error(String(error)));
  };

  void (async () => {
    // The tenant token goes only to the host named here: refuse anything that
    // would make the URL's authority differ (`user@`, `/`, `?`, `#`).
    if (!urlPointsAt(host, port)) {
      throw new Error(`Cloud tenant host is not a plain host name: ${JSON.stringify(host)}`);
    }
    // At most two upgrades: the second with a freshly minted token after a 401.
    for (const force of [false, true]) {
      const token = await dial.getToken({ force });
      if (facade.destroyed) return;
      const running = attempt(host, port, token, dial);
      current = running;
      const outcome = await running.result;
      current = null;
      if (facade.destroyed) {
        if (outcome.kind === 'open') running.abort();
        return;
      }
      if (outcome.kind === 'failed') throw outcome.error;
      if (outcome.kind === 'unauthorized') continue;
      clearTimeout(timer);
      inner = outcome.inner;
      inner.on('data', (chunk: Buffer | string) => facade.push(chunk));
      inner.once('error', (error: Error) => fail(error));
      inner.once('close', () => {
        if (!facade.destroyed) facade.destroy();
      });
      facade.emit('connect');
      return;
    }
    throw new CloudAccessError('signed-out', dial.tenantId);
  })().catch(fail);

  return facade;
}
