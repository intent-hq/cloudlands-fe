/**
 * Intent account sign-in (Labs) in real Electron: the real main-process IPC,
 * session, safeStorage token store and loopback PKCE listener, against a fake
 * account API that follows docs/protocol/cloud-accounts.md. Covers both states
 * of Settings → Labs → Intent account:
 *  - off (the default): every channel answers "off" and no request reaches the
 *    account API;
 *  - on: sign in with GitHub, the session survives a restart without a network
 *    call, and sign-out revokes it on the server and deletes it here.
 *
 * Manual (playwright.manual.config.ts); needs a display (xvfb-run on Linux):
 *
 *   xvfb-run -a pnpm exec playwright test -c playwright.manual.config.ts electron-cloud-account
 */
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'vite';
import { closeElectronApp } from './electron-app-close';

interface Seen {
  method: string;
  path: string;
  query: Record<string, string>;
  body: Record<string, unknown> | null;
  authorization: string | null;
}

let mainBundle: string;
let profile: string;
let server: Server;
let accountsUrl: string;
let seen: Seen[] = [];
/** code → PKCE challenge of the start that issued it. */
const pending = new Map<string, string>();
let rotation = 0;

const USER = {
  id: '01JFUSER',
  display_name: 'Ada Lovelace',
  avatar_url: null,
  primary_email: 'ada@example.com',
  identities: [
    {
      provider: 'github',
      login: 'ada',
      email: 'ada@example.com',
      email_verified: true,
      linked_at: '2026-12-20T11:00:00Z',
    },
  ],
};

function grant() {
  rotation += 1;
  return {
    refresh_token: `irt_e2e-refresh-${rotation}`,
    session_id: 'sid-e2e',
    refresh_expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    access_token: `eyJ.e2e-access-${rotation}`,
    access_token_expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
    token_type: 'Bearer',
    user: USER,
  };
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown> | null> {
  let text = '';
  for await (const chunk of request) text += String(chunk);
  return text ? (JSON.parse(text) as Record<string, unknown>) : null;
}

/** The account API as docs/protocol/cloud-accounts.md describes it; the provider step is skipped. */
function startFakeAccounts(): Promise<void> {
  server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const body = request.method === 'POST' ? await readBody(request) : null;
      seen.push({
        method: request.method ?? '',
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        body,
        authorization: request.headers.authorization ?? null,
      });
      const json = (status: number, value: unknown) => {
        response.writeHead(status, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        });
        response.end(JSON.stringify(value));
      };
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
        pending.delete(String(body?.code));
        const verifier = String(body?.code_verifier ?? '');
        const ok =
          challenge && createHash('sha256').update(verifier).digest('base64url') === challenge;
        return ok
          ? json(200, grant())
          : json(400, { error: 'invalid_grant', error_description: 'bad code' });
      }
      if (request.method === 'POST' && url.pathname === '/v1/session/refresh') {
        return body?.refresh_token === `irt_e2e-refresh-${rotation}`
          ? json(200, grant())
          : json(400, { error: 'refresh_reused', error_description: 'reused' });
      }
      if (request.method === 'POST' && url.pathname === '/v1/session/logout') {
        response.writeHead(204);
        response.end();
        return;
      }
      json(404, { error: 'not_found', error_description: 'no such endpoint' });
    })();
  });
  return new Promise((done) =>
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      accountsUrl = `http://127.0.0.1:${port}`;
      done();
    }),
  );
}

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const electronPath = createRequire(import.meta.url)('electron') as unknown as string;
  const app = await electron.launch({
    executablePath: electronPath,
    args: [mainBundle, '--no-sandbox'],
    env: {
      ...process.env,
      CLOUD_ACCOUNT_E2E_PROFILE: profile,
      INTENT_ACCOUNTS_URL: accountsUrl,
      ELECTRON_ENABLE_LOGGING: '1',
    },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => document.title === 'cloud-account-e2e');
  await page.evaluate(() => {
    const w = window as unknown as { __snapshots: unknown[]; require: NodeRequire };
    w.__snapshots = [];
    w.require('electron').ipcRenderer.on('cloud-account:changed', (_e: unknown, s: unknown) =>
      w.__snapshots.push(s),
    );
  });
  return { app, page };
}

function invoke(page: Page, channel: string, payload: unknown = {}) {
  return page.evaluate(
    ([c, p]) =>
      (window as unknown as { require: NodeRequire }).require('electron').ipcRenderer.invoke(c, p),
    [channel, payload] as const,
  );
}

function lastPushed(page: Page) {
  return page.evaluate(() => {
    const list = (window as unknown as { __snapshots: unknown[] }).__snapshots;
    return list[list.length - 1] ?? null;
  });
}

const SIGNED_OUT = { status: 'signed-out', problem: null };
const SIGNED_IN = {
  status: 'signed-in',
  user: {
    id: '01JFUSER',
    displayName: 'Ada Lovelace',
    avatarUrl: null,
    primaryEmail: 'ada@example.com',
    identities: [{ provider: 'github', login: 'ada', email: 'ada@example.com' }],
  },
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const code = resolve('.dev/cloud-account-e2e/code');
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
      ssr: resolve('test/fixtures/cloud-account/main-entry.ts'),
      outDir: code,
      emptyOutDir: false,
      minify: false,
      rollupOptions: {
        external: ['electron'],
        output: { format: 'cjs', entryFileNames: 'main.cjs' },
      },
    },
  });
  mainBundle = join(code, 'main.cjs');
  profile = await mkdtemp(join(tmpdir(), 'cloud-account-e2e-'));
  await startFakeAccounts();
});

test.afterAll(async () => {
  server?.close();
  if (profile) await rm(profile, { recursive: true, force: true });
});

test('Labs switch off (default): no account UI state, no account API request', async () => {
  seen = [];
  const { app, page } = await launch();
  try {
    expect(await invoke(page, 'cloud-account:get-state')).toEqual({
      labEnabled: false,
      account: SIGNED_OUT,
    });
    expect(await invoke(page, 'cloud-account:sign-in', { provider: 'github' })).toEqual({
      labEnabled: false,
      account: SIGNED_OUT,
    });
    expect(await invoke(page, 'cloud-account:sign-out')).toEqual({
      labEnabled: false,
      account: SIGNED_OUT,
    });
    // A sign-in that had started would have reached /start by now: the round trip
    // above went through main after it.
    expect(await invoke(page, 'cloud-account:get-state')).toEqual({
      labEnabled: false,
      account: SIGNED_OUT,
    });
    expect(seen).toEqual([]);
    expect(existsSync(join(profile, 'cloud-account.json'))).toBe(false);
  } finally {
    await closeElectronApp(app);
  }
});

test('Labs switch on: sign in, survive a restart, sign out', async () => {
  seen = [];
  let { app, page } = await launch();
  try {
    expect(await invoke(page, 'cloud-account:set-lab', { enabled: true })).toEqual({
      labEnabled: true,
      account: SIGNED_OUT,
    });
    expect(seen).toEqual([]);

    await invoke(page, 'cloud-account:sign-in', { provider: 'github' });
    await expect.poll(() => lastPushed(page)).toEqual({ labEnabled: true, account: SIGNED_IN });

    const start = seen.find((r) => r.path === '/v1/auth/github/start')!;
    expect(start.query.code_challenge_method).toBe('S256');
    expect(start.query.redirect_uri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(seen.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /v1/auth/github/start',
      'POST /v1/auth/token',
    ]);

    const stored = readFileSync(join(profile, 'cloud-account.json'), 'utf8');
    expect(stored).not.toContain('irt_e2e-refresh-1');
    expect(JSON.parse(stored)).toMatchObject({ version: 1, sessionId: 'sid-e2e' });
  } finally {
    await closeElectronApp(app);
  }

  // Restart: the Labs switch and the session come back from disk, with no request.
  seen = [];
  ({ app, page } = await launch());
  try {
    expect(await invoke(page, 'cloud-account:get-state')).toEqual({
      labEnabled: true,
      account: SIGNED_IN,
    });
    expect(seen).toEqual([]);

    // Sign-out: no access token is held after a restart, so it refreshes once, then logs out.
    expect(await invoke(page, 'cloud-account:sign-out')).toEqual({
      labEnabled: true,
      account: SIGNED_OUT,
    });
    expect(seen.map((r) => `${r.method} ${r.path}`)).toEqual([
      'POST /v1/session/refresh',
      'POST /v1/session/logout',
    ]);
    expect(seen[0].body).toEqual({ refresh_token: 'irt_e2e-refresh-1' });
    expect(seen[0].authorization).toBeNull();
    expect(seen[1].authorization).toBe('Bearer eyJ.e2e-access-2');
    expect(existsSync(join(profile, 'cloud-account.json'))).toBe(false);

    // Off again: back to no account state.
    expect(await invoke(page, 'cloud-account:set-lab', { enabled: false })).toEqual({
      labEnabled: false,
      account: SIGNED_OUT,
    });
  } finally {
    await closeElectronApp(app);
  }
});
