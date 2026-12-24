/**
 * Cloud tenants (Labs: Intent account) in real Electron: the real main-process
 * cloud-account IPC, session, safeStorage token store, tenant list and token
 * mint, cloud transport (normal TLS) and JSON-RPC client, against a fake
 * account API (docs/protocol/cloud-accounts.md §4, §7) and a fake TLS router
 * that answers `/ws` like intentd-router for a cloud host.
 *
 *  - off (the default): no tenant, nothing to dial, no account API request;
 *  - on: sign in, the tenant list arrives, a tenant connects with a minted
 *    token over checked TLS (one more mint after a 401), and a `1008`
 *    revocation either reconnects once (still listed) or removes the tenant
 *    with a notice and no reconnect (access removed).
 *
 * Manual (playwright.manual.config.ts); needs a display (xvfb-run on Linux):
 *
 *   xvfb-run -a pnpm exec playwright test -c playwright.manual.config.ts electron-cloud-tenants
 */
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import https from 'node:https';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'vite';
import { tlsIdentities } from '../src/features/intent-web/main/intent-web-tls.fixture';
import { closeElectronApp } from './electron-app-close';

const nodeRequire = createRequire(import.meta.url);
const { WebSocketServer } = nodeRequire('ws') as typeof import('ws');

interface Seen {
  method: string;
  path: string;
  authorization: string | null;
}

let mainBundle: string;
let profile: string;
let caFile: string;
let accounts: Server;
let accountsUrl: string;
let router: https.Server;
let routerPort: number;
let seen: Seen[] = [];
let rotation = 0;
let mints = 0;
/** Tenants the fake account API lists for the user. */
let listed: Array<{ id: string; name: string }> = [];
/** Bearers the fake router refuses with 401. */
const refusedTokens = new Set<string>();
const upgrades: string[] = [];
const routerSockets: import('ws').WebSocket[] = [];

const [IDENTITY] = tlsIdentities;

function grant() {
  rotation += 1;
  return {
    refresh_token: `irt_e2e-refresh-${rotation}`,
    session_id: 'sid-e2e',
    refresh_expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    access_token: `eyJ.e2e-access-${rotation}`,
    access_token_expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
    token_type: 'Bearer',
    user: {
      id: '01JFUSER',
      display_name: 'Ada Lovelace',
      avatar_url: null,
      primary_email: 'ada@example.com',
      identities: [{ provider: 'github', login: 'ada', email: 'ada@example.com' }],
    },
  };
}

function tenantWire(t: { id: string; name: string }) {
  return {
    id: t.id,
    org_id: 'o1',
    name: t.name,
    status: 'active',
    // A development account API may name a local host and port (cloud-tenants.ts).
    host: `localhost:${routerPort}`,
    role: 'member',
  };
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown> | null> {
  let text = '';
  for await (const chunk of request) text += String(chunk);
  return text ? (JSON.parse(text) as Record<string, unknown>) : null;
}

function startFakeAccounts(): Promise<void> {
  const pending = new Map<string, string>();
  accounts = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const body = request.method === 'POST' ? await readBody(request) : null;
      const authorization = request.headers.authorization ?? null;
      seen.push({ method: request.method ?? '', path: url.pathname, authorization });
      const json = (status: number, value: unknown) => {
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(value));
      };
      const bearerOk = authorization === `Bearer eyJ.e2e-access-${rotation}`;
      if (request.method === 'GET' && url.pathname === '/v1/auth/github/start') {
        const code = `code-${seen.length}`;
        pending.set(code, url.searchParams.get('code_challenge') ?? '');
        const back = new URL(url.searchParams.get('redirect_uri')!);
        back.searchParams.set('code', code);
        back.searchParams.set('state', url.searchParams.get('state')!);
        response.writeHead(302, { Location: back.toString() });
        response.end();
        return;
      }
      if (request.method === 'POST' && url.pathname === '/v1/auth/token') {
        const challenge = pending.get(String(body?.code));
        const verifier = String(body?.code_verifier ?? '');
        return challenge && createHash('sha256').update(verifier).digest('base64url') === challenge
          ? json(200, grant())
          : json(400, { error: 'invalid_grant', error_description: '' });
      }
      if (request.method === 'POST' && url.pathname === '/v1/session/refresh') {
        return body?.refresh_token === `irt_e2e-refresh-${rotation}`
          ? json(200, grant())
          : json(400, { error: 'refresh_reused', error_description: '' });
      }
      if (request.method === 'GET' && url.pathname === '/v1/tenants') {
        if (!bearerOk) return json(401, { error: 'invalid_token', error_description: '' });
        return json(200, { tenants: listed.map(tenantWire) });
      }
      const mint = /^\/v1\/tenants\/([^/]+)\/token$/.exec(url.pathname);
      if (request.method === 'POST' && mint) {
        if (!bearerOk) return json(401, { error: 'invalid_token', error_description: '' });
        const tenant = listed.find((t) => t.id === decodeURIComponent(mint[1]));
        if (!tenant) return json(403, { error: 'forbidden', error_description: '' });
        mints += 1;
        return json(200, {
          access_token: `tenant-${tenant.id}-${mints}`,
          expires_at: new Date(Date.now() + 24 * 3_600_000).toISOString(),
          tenant: tenantWire(tenant),
        });
      }
      json(404, { error: 'not_found', error_description: '' });
    })();
  });
  return new Promise((done) =>
    accounts.listen(0, '127.0.0.1', () => {
      accountsUrl = `http://127.0.0.1:${(accounts.address() as AddressInfo).port}`;
      done();
    }),
  );
}

/** Answers `/ws` like the router for a cloud host: bearer check at the upgrade, then JSON-RPC. */
function startFakeRouter(): Promise<void> {
  router = https.createServer({ cert: IDENTITY.cert, key: IDENTITY.key });
  const wss = new WebSocketServer({ noServer: true });
  router.on('upgrade', (req, socket, head) => {
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    upgrades.push(token);
    const refused =
      !token.startsWith('tenant-') ||
      refusedTokens.has(token) ||
      req.url?.includes('token=') ||
      req.headers['sec-websocket-protocol'] !== undefined;
    if (refused) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      routerSockets.push(ws);
      ws.on('message', (data) => {
        const request = JSON.parse(String(data)) as { id: number; method: string };
        ws.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { tenant: true } }));
      });
    });
  });
  return new Promise((done) =>
    router.listen(0, () => {
      routerPort = (router.address() as AddressInfo).port;
      done();
    }),
  );
}

function revokeOpenSockets(): void {
  for (const socket of routerSockets.splice(0)) socket.close(1008, 'access revoked');
}

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const electronPath = nodeRequire('electron') as unknown as string;
  const app = await electron.launch({
    executablePath: electronPath,
    args: [mainBundle, '--no-sandbox'],
    env: {
      ...process.env,
      CLOUD_TENANTS_E2E_PROFILE: profile,
      CLOUD_TENANTS_E2E_CA: caFile,
      INTENT_ACCOUNTS_URL: accountsUrl,
      ELECTRON_ENABLE_LOGGING: '1',
    },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => document.title === 'cloud-tenants-e2e');
  return { app, page };
}

function invoke<T = unknown>(page: Page, channel: string, payload: unknown = {}): Promise<T> {
  return page.evaluate(
    ([c, p]) =>
      (window as unknown as { require: NodeRequire }).require('electron').ipcRenderer.invoke(c, p),
    [channel, payload] as const,
  ) as Promise<T>;
}

type Status = {
  status: string;
  events: Array<Record<string, unknown>>;
  changes: Array<{ removed: string[]; reconnect: string[]; accessEnded?: string[] }>;
};

const listIds = async (page: Page) =>
  (await invoke<Array<{ id: string }>>(page, 'e2e:list')).map((r) => r.id);

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const code = resolve('.dev/cloud-tenants-e2e/code');
  await rm(code, { recursive: true, force: true });
  await build({
    configFile: false,
    logLevel: 'error',
    resolve: {
      alias: [
        {
          find: /^.*\/main\/open-external$/,
          replacement: resolve('test/fixtures/cloud-account/open-external.ts'),
        },
        ...['lib', 'store', 'features', 'shared'].map((name) => ({
          find: `$${name}`,
          replacement: resolve(`src/${name}`),
        })),
      ],
    },
    ssr: { noExternal: true },
    build: {
      ssr: resolve('test/fixtures/cloud-tenants/main-entry.ts'),
      outDir: code,
      emptyOutDir: false,
      minify: false,
      rollupOptions: {
        external: ['electron', 'ws', 'bufferutil', 'utf-8-validate'],
        output: { format: 'cjs', entryFileNames: 'main.cjs' },
      },
    },
  });
  mainBundle = join(code, 'main.cjs');
  profile = await mkdtemp(join(tmpdir(), 'cloud-tenants-e2e-'));
  caFile = join(profile, 'router-ca.pem');
  await writeFile(caFile, IDENTITY.cert);
  await startFakeAccounts();
  await startFakeRouter();
});

test.afterAll(async () => {
  accounts?.close();
  for (const socket of routerSockets) socket.terminate();
  router?.close();
  if (profile) await rm(profile, { recursive: true, force: true });
});

test('Labs switch off (default): no cloud tenant, nothing to dial, no account API request', async () => {
  seen = [];
  listed = [{ id: 'tabc', name: 'Acme' }];
  const { app, page } = await launch();
  try {
    expect(await listIds(page)).toEqual([]);
    expect(await invoke(page, 'e2e:connect', 'cloud:tabc')).toEqual({
      ok: false,
      error: 'unknown',
    });
    expect(seen).toEqual([]);
    expect(upgrades).toEqual([]);
  } finally {
    await closeElectronApp(app);
  }
});

test('Labs switch on: list tenants, connect over checked TLS, mint once more after a 401', async () => {
  seen = [];
  const { app, page } = await launch();
  try {
    await invoke(page, 'cloud-account:set-lab', { enabled: true });
    // Signed out: still nothing listed and no tenant request.
    expect(await listIds(page)).toEqual([]);
    expect(seen.filter((r) => r.path.startsWith('/v1/tenants'))).toEqual([]);

    await invoke(page, 'cloud-account:sign-in', { provider: 'github' });
    await expect.poll(() => listIds(page), { timeout: 15_000 }).toEqual(['cloud:tabc']);
    const listCall = seen.find((r) => r.path === '/v1/tenants')!;
    expect(listCall.authorization).toBe(`Bearer eyJ.e2e-access-${rotation}`);

    // The router refuses the first minted token: one more mint, then connected.
    refusedTokens.add(`tenant-tabc-${mints + 1}`);
    const before = upgrades.length;
    expect(await invoke(page, 'e2e:connect', 'cloud:tabc')).toEqual({
      ok: true,
      result: { tenant: true },
    });
    expect(upgrades.slice(before)).toEqual([`tenant-tabc-${mints - 1}`, `tenant-tabc-${mints}`]);
    expect(seen.filter((r) => r.path === '/v1/tenants/tabc/token')).toHaveLength(2);
    // The account bearer never goes to the tenant, and the tenant token never to the account API.
    expect(upgrades.some((t) => t.startsWith('eyJ.e2e-access'))).toBe(false);
    expect(seen.some((r) => r.authorization?.includes('tenant-'))).toBe(false);

    // A revocation while still listed (a role change): one reconnect with a new token.
    const reconnectFrom = upgrades.length;
    revokeOpenSockets();
    await expect
      .poll(async () => (await invoke<Status>(page, 'e2e:status', 'cloud:tabc')).events)
      .toContainEqual({ id: 'cloud:tabc', outcome: 'reconnect' });
    await expect
      .poll(async () => (await invoke<Status>(page, 'e2e:status', 'cloud:tabc')).status)
      .toBe('connected');
    expect(upgrades.length).toBe(reconnectFrom + 1);

    // Access removed: the account no longer lists it, the router closes with 1008.
    listed = [];
    const removedFrom = upgrades.length;
    revokeOpenSockets();
    await expect
      .poll(async () => (await invoke<Status>(page, 'e2e:status', 'cloud:tabc')).changes)
      .toContainEqual({ removed: ['cloud:tabc'], reconnect: [], accessEnded: ['Acme'] });
    const status = await invoke<Status>(page, 'e2e:status', 'cloud:tabc');
    expect(status.events).toContainEqual({ id: 'cloud:tabc', outcome: 'removed' });
    expect(status.status).toBe('none');
    expect(await listIds(page)).toEqual([]);
    // No reconnect loop.
    await page.waitForTimeout(500);
    expect(upgrades.length).toBe(removedFrom);
  } finally {
    await closeElectronApp(app);
  }
});

test('the last list survives a restart, and turning the switch off hides it again', async () => {
  listed = [{ id: 'tabc', name: 'Acme' }];
  let { app, page } = await launch();
  try {
    await expect.poll(() => listIds(page), { timeout: 15_000 }).toEqual(['cloud:tabc']);
  } finally {
    await closeElectronApp(app);
  }
  seen = [];
  listed = [];
  ({ app, page } = await launch());
  try {
    // From the cache before the refresh answers; the refresh then drops it.
    expect(await listIds(page)).toEqual(['cloud:tabc']);
    await expect.poll(() => listIds(page), { timeout: 15_000 }).toEqual([]);
    listed = [{ id: 'tabc', name: 'Acme' }];
    await invoke(page, 'cloud-account:set-lab', { enabled: false });
    expect(await listIds(page)).toEqual([]);
    const requests = seen.length;
    expect(await invoke(page, 'e2e:connect', 'cloud:tabc')).toEqual({
      ok: false,
      error: 'unknown',
    });
    expect(seen.length).toBe(requests);
  } finally {
    await closeElectronApp(app);
  }
});
