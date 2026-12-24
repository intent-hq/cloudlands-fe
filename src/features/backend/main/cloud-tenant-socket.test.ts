/**
 * The cloud tenant transport against a real local TLS WebSocket server
 * (A0 §12 A5b red-first tests): normal certificate checking with no pin
 * fallback, one mint and retry on `401`, and `1008` as a revocation.
 */
import https from 'node:https';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';

import { tlsIdentities } from '../../intent-web/main/intent-web-tls.fixture';
import { createBackendSocket, describeBackendConfig } from './backend-connection';
import { CloudAccessError, REVOCATION_CLOSE_CODE } from './cloud-tenant-socket';
import { JsonRpcClient } from './json-rpc-client';

const nodeRequire = createRequire(import.meta.url);
const { WebSocketServer } = nodeRequire('ws') as typeof import('ws');

const [TRUSTED, OTHER] = tlsIdentities;

interface Upgrade {
  authorization: string | undefined;
  protocol: string | undefined;
  url: string | undefined;
}

interface FakeRouter {
  port: number;
  upgrades: Upgrade[];
  /** Raw HTTP requests that reached the server at all (TLS completed). */
  requests: number;
  sockets: import('ws').WebSocket[];
  close(): Promise<void>;
}

const routers: FakeRouter[] = [];

/** A TLS WebSocket server (cert CN=localhost) answering `/ws` like the router. */
async function startRouter(
  options: {
    identity?: { cert: string; key: string };
    /** Status for an upgrade with this bearer; `undefined` accepts it. */
    refuse?: (token: string) => number | undefined;
    onMessage?: (socket: import('ws').WebSocket, text: string) => void;
  } = {},
): Promise<FakeRouter> {
  const identity = options.identity ?? TRUSTED;
  const server = https.createServer({ cert: identity.cert, key: identity.key });
  const wss = new WebSocketServer({ noServer: true });
  const router: FakeRouter = {
    port: 0,
    upgrades: [],
    requests: 0,
    sockets: [],
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of router.sockets) socket.terminate();
        wss.close();
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
  server.on('request', (_req, res) => {
    router.requests += 1;
    res.writeHead(404).end();
  });
  server.on('upgrade', (req, socket, head) => {
    router.requests += 1;
    router.upgrades.push({
      authorization: req.headers.authorization,
      protocol: req.headers['sec-websocket-protocol'],
      url: req.url,
    });
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    const status = options.refuse?.(token);
    if (status) {
      socket.end(`HTTP/1.1 ${status} Refused\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      router.sockets.push(ws);
      ws.on('message', (data) => {
        const text = String(data);
        if (options.onMessage) {
          options.onMessage(ws, text);
          return;
        }
        const request = JSON.parse(text) as { id: number };
        ws.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { ok: true } }));
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  router.port = (server.address() as AddressInfo).port;
  routers.push(router);
  return router;
}

afterEach(async () => {
  await Promise.all(routers.splice(0).map((router) => router.close()));
});

function tokens(...values: string[]) {
  const calls: Array<{ force: boolean }> = [];
  let next = 0;
  return {
    calls,
    getToken: async (options: { force: boolean }) => {
      calls.push(options);
      return values[Math.min(next++, values.length - 1)];
    },
  };
}

function settle(socket: Duplex): Promise<{ connected: boolean; error: Error | null }> {
  return new Promise((resolve) => {
    socket.once('connect', () => resolve({ connected: true, error: null }));
    socket.once('error', (error: Error) => resolve({ connected: false, error }));
  });
}

function cloudSocket(
  router: FakeRouter,
  getToken: (options: { force: boolean }) => Promise<string>,
  options: { host?: string; ca?: string | null } = {},
): Duplex {
  return createBackendSocket({
    transport: 'wss',
    host: options.host ?? 'localhost',
    port: router.port,
    // Ignored for cloud: no pin, no fingerprint, no stored token.
    fingerprint: 'AA:BB',
    token: 'stored-owner-token',
    cloud: {
      tenantId: 'tabc',
      getToken,
      ...(options.ca === null ? {} : { ca: options.ca ?? TRUSTED.cert }),
    },
  });
}

describe('cloud tenant transport', () => {
  it('connects with normal TLS checking and the minted token as a bearer header only', async () => {
    const router = await startRouter();
    const minted = tokens('tenant-jwt-1');
    const socket = cloudSocket(router, minted.getToken);
    expect(await settle(socket)).toEqual({ connected: true, error: null });
    expect(router.upgrades).toEqual([
      { authorization: 'Bearer tenant-jwt-1', protocol: undefined, url: '/ws' },
    ]);
    expect(minted.calls).toEqual([{ force: false }]);
    socket.destroy();
  });

  it('refuses a certificate the system does not trust: no pin fallback and no bearer sent', async () => {
    const router = await startRouter({ identity: OTHER });
    const minted = tokens('tenant-jwt-1');
    // Trusts TRUSTED only; the server presents OTHER (also CN=localhost).
    const result = await settle(cloudSocket(router, minted.getToken));
    expect(result.connected).toBe(false);
    expect(result.error).not.toBeInstanceOf(CloudAccessError);
    expect(router.requests).toBe(0);
  });

  it('refuses a self-signed certificate when no extra CA is given', async () => {
    const router = await startRouter();
    const result = await settle(cloudSocket(router, tokens('t').getToken, { ca: null }));
    expect(result.connected).toBe(false);
    expect(router.requests).toBe(0);
  });

  it('refuses a trusted certificate for another host name', async () => {
    const router = await startRouter();
    const result = await settle(cloudSocket(router, tokens('t').getToken, { host: '127.0.0.1' }));
    expect(result.connected).toBe(false);
    expect(router.requests).toBe(0);
  });

  it('mints once more after a 401 and retries the upgrade', async () => {
    const router = await startRouter({ refuse: (token) => (token === 'stale' ? 401 : undefined) });
    const minted = tokens('stale', 'fresh');
    expect(await settle(cloudSocket(router, minted.getToken))).toEqual({
      connected: true,
      error: null,
    });
    expect(minted.calls).toEqual([{ force: false }, { force: true }]);
    expect(router.upgrades.map((u) => u.authorization)).toEqual(['Bearer stale', 'Bearer fresh']);
  });

  it('gives up as signed out after a second 401', async () => {
    const router = await startRouter({ refuse: () => 401 });
    const minted = tokens('a', 'b', 'c');
    const result = await settle(cloudSocket(router, minted.getToken));
    expect(result.error).toBeInstanceOf(CloudAccessError);
    expect(result.error).toMatchObject({ reason: 'signed-out', tenantId: 'tabc' });
    expect(minted.calls).toHaveLength(2);
  });

  it.each(['x@127.0.0.1/', 'localhost/x', 'localhost?x', 'localhost#x', 'user:pw@localhost'])(
    'refuses a host %s whose URL would point somewhere else, before minting',
    async (host) => {
      const router = await startRouter();
      const minted = tokens('tenant-jwt-1');
      const result = await settle(cloudSocket(router, minted.getToken, { host }));
      expect(result.connected).toBe(false);
      expect(minted.calls).toEqual([]);
      expect(router.requests).toBe(0);
    },
  );

  it('passes on a mint failure without dialing', async () => {
    const router = await startRouter();
    const result = await settle(
      cloudSocket(router, async () => {
        throw new CloudAccessError('removed', 'tabc');
      }),
    );
    expect(result.error).toMatchObject({ reason: 'removed' });
    expect(router.requests).toBe(0);
  });

  it('describes the target without host secrets', () => {
    expect(
      describeBackendConfig({
        transport: 'wss',
        host: 'tabc.cloud.intentapp.dev',
        port: 443,
        cloud: { tenantId: 'tabc', getToken: async () => 'x' },
      }),
    ).toBe('cloud:tabc');
  });

  it('turns a 1008 close into a revocation that stops the reconnect loop', async () => {
    const router = await startRouter();
    const minted = tokens('tenant-jwt-1');
    const client = new JsonRpcClient({
      config: {
        transport: 'wss',
        host: 'localhost',
        port: router.port,
        cloud: { tenantId: 'tabc', getToken: minted.getToken, ca: TRUSTED.cert },
      },
      reconnectDelayMs: 10,
      maxReconnectDelayMs: 10,
      heartbeatIntervalMs: 0,
    });
    const errors: Error[] = [];
    client.on('error', (error: Error) => errors.push(error));
    try {
      await expect(client.request('host.status')).resolves.toEqual({ ok: true });
      router.sockets[0].close(REVOCATION_CLOSE_CODE, 'access revoked');
      await expect.poll(() => client.getStatus()).toBe('disconnected');
      await expect.poll(() => errors.some((e) => e instanceof CloudAccessError)).toBe(true);
      expect(errors.find((e) => e instanceof CloudAccessError)).toMatchObject({
        reason: 'revoked',
      });
      // No automatic reconnect: still one upgrade, one mint.
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(router.upgrades).toHaveLength(1);
      expect(minted.calls).toHaveLength(1);
    } finally {
      client.dispose();
    }
  });

  it('reconnects with a new upgrade after an ordinary close', async () => {
    const router = await startRouter();
    const minted = tokens('tenant-jwt-1');
    const client = new JsonRpcClient({
      config: {
        transport: 'wss',
        host: 'localhost',
        port: router.port,
        cloud: { tenantId: 'tabc', getToken: minted.getToken, ca: TRUSTED.cert },
      },
      reconnectDelayMs: 10,
      maxReconnectDelayMs: 10,
      heartbeatIntervalMs: 0,
    });
    client.on('error', () => {});
    try {
      await client.request('host.status');
      router.sockets[0].close(1001, 'going away');
      await expect.poll(() => router.upgrades.length).toBe(2);
      expect(minted.calls).toEqual([{ force: false }, { force: false }]);
    } finally {
      client.dispose();
    }
  });
});
