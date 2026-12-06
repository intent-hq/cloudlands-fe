/**
 * Main-process loopback OAuth callback relay for guided provider sign-in on
 * remote daemons (PROTOCOL §5.62).
 *
 * When the daemon runs on a remote host, `claude` listens on `127.0.0.1:<port>`
 * on the remote machine while the user's browser runs locally. This relay binds
 * a temporary single-use listener on local `127.0.0.1:<port>`, catches the
 * `GET /callback?code=...&state=...` redirect, closes immediately, and returns
 * the validated query string to the renderer so it can call
 * `providers.authFlow.deliverCallback`.
 */
import http from 'node:http';
import { ipcMain, type WebContents } from 'electron';
import { IPC_CHANNELS } from '../../../shared/ipc-registry';
import type { ProviderAuthCallbackRelayResult } from '../../../shared/provider-auth-flow';

const RELAY_TIMEOUT_MS = 10 * 60 * 1000;

const SUCCESS_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Intent</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; background: #111; color: #f5f5f5; }
  main { text-align: center; padding: 24px; max-width: 360px; }
  h1 { font-size: 18px; font-weight: 500; margin: 0 0 8px; }
  p { font-size: 14px; color: #a3a3a3; margin: 0; }
</style></head>
<body><main><h1>Sign-in received</h1><p>You can close this tab and return to Intent.</p></main></body>
</html>`;

interface ActiveRelay {
  port: number;
  server: http.Server;
  finish: (result: ProviderAuthCallbackRelayResult) => void;
  resultPromise: Promise<ProviderAuthCallbackRelayResult>;
  consumed: boolean;
}

let activeRelay: ActiveRelay | null = null;
let registered = false;

function stopActiveRelay(reason: ProviderAuthCallbackRelayResult['reason'] = 'stopped'): void {
  const current = activeRelay;
  if (!current) return;
  activeRelay = null;
  current.finish({ ok: false, reason });
}

function parseCallbackQuery(urlStr: string | undefined): string | null {
  if (!urlStr) return null;
  let parsed: URL;
  try {
    parsed = new URL(urlStr, 'http://127.0.0.1');
  } catch {
    return null;
  }
  if (parsed.pathname !== '/callback') return null;
  const code = parsed.searchParams.get('code');
  const state = parsed.searchParams.get('state');
  if (!code || !state) return null;
  const rawQuery = parsed.search.startsWith('?') ? parsed.search.slice(1) : parsed.search;
  if (!rawQuery || rawQuery.includes('#') || rawQuery.includes('/')) return null;
  return rawQuery;
}

/** @internal */
export function bindCallbackRelay(
  port: number,
  sender?: WebContents,
  timeoutMs: number = RELAY_TIMEOUT_MS,
): Promise<ProviderAuthCallbackRelayResult> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return Promise.resolve({ ok: false, reason: 'invalid-port' });
  }

  stopActiveRelay('stopped');

  let resolveResult!: (result: ProviderAuthCallbackRelayResult) => void;
  const resultPromise = new Promise<ProviderAuthCallbackRelayResult>((resolve) => {
    resolveResult = resolve;
  });

  return new Promise<ProviderAuthCallbackRelayResult>((resolveBind) => {
    let settled = false;
    let bindSettled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let detachSender: (() => void) | null = null;

    const finishBind = (result: ProviderAuthCallbackRelayResult) => {
      if (bindSettled) return;
      bindSettled = true;
      resolveBind(result);
    };

    const server = http.createServer((req, res) => {
      if (req.method !== 'GET') {
        res.writeHead(405, {
          'Content-Type': 'text/plain; charset=utf-8',
          Connection: 'close',
        });
        res.end('Method not allowed'); // i18n-ignore (HTTP status response)
        return;
      }
      const query = parseCallbackQuery(req.url);
      if (!query) {
        res.writeHead(400, {
          'Content-Type': 'text/plain; charset=utf-8',
          Connection: 'close',
        });
        res.end('Invalid callback'); // i18n-ignore (HTTP status response)
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'close',
      });
      res.end(SUCCESS_HTML);
      finish({ ok: true, query });
    });

    const finish = (result: ProviderAuthCallbackRelayResult) => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (detachSender) {
        detachSender();
        detachSender = null;
      }
      if (activeRelay?.server === server && activeRelay.consumed) {
        activeRelay = null;
      }
      try {
        server.close();
      } catch {
        // Ignore close errors during teardown.
      }
      finishBind(result);
      resolveResult(result);
    };

    activeRelay = { port, server, finish, resultPromise, consumed: false };

    if (sender) {
      const onGone = () => finish({ ok: false, reason: 'stopped' });
      sender.once('destroyed', onGone);
      sender.once('render-process-gone', onGone);
      sender.once('did-navigate', onGone);
      detachSender = () => {
        sender.removeListener('destroyed', onGone);
        sender.removeListener('render-process-gone', onGone);
        sender.removeListener('did-navigate', onGone);
      };
    }

    timer = setTimeout(() => finish({ ok: false, reason: 'timeout' }), timeoutMs);
    timer.unref?.();

    server.once('listening', () => {
      finishBind({ ok: true, listening: true });
    });

    server.once('error', (err: NodeJS.ErrnoException) => {
      finish({
        ok: false,
        reason: err.code === 'EADDRINUSE' ? 'port-in-use' : 'error',
      });
    });

    server.listen(port, '127.0.0.1');
  });
}

/** @internal */
export function waitCallbackRelay(port: number): Promise<ProviderAuthCallbackRelayResult> {
  if (!activeRelay || activeRelay.port !== port || activeRelay.consumed) {
    return Promise.resolve({ ok: false, reason: 'stopped' });
  }
  const relay = activeRelay;
  relay.consumed = true;
  return relay.resultPromise.finally(() => {
    if (activeRelay === relay) {
      activeRelay = null;
    }
  });
}

/** @internal */
export async function startCallbackRelay(
  port: number,
  sender?: WebContents,
  timeoutMs: number = RELAY_TIMEOUT_MS,
): Promise<ProviderAuthCallbackRelayResult> {
  const bound = await bindCallbackRelay(port, sender, timeoutMs);
  if (!bound.ok) return bound;
  return waitCallbackRelay(port);
}

/** @internal */
export function stopCallbackRelay(): { ok: true } {
  stopActiveRelay('stopped');
  return { ok: true };
}

export function registerProviderAuthCallbackHandlers(): void {
  if (registered) return;
  registered = true;

  ipcMain.handle(
    IPC_CHANNELS.PROVIDER_AUTH_FLOW.START_CALLBACK_RELAY,
    async (event, params?: unknown): Promise<ProviderAuthCallbackRelayResult> => {
      const obj = params && typeof params === 'object' ? (params as Record<string, unknown>) : null;
      const port = obj && 'port' in obj ? Number(obj.port) : NaN;
      const mode = obj?.mode;
      if (mode === 'bind') {
        return bindCallbackRelay(port, event.sender);
      }
      if (mode === 'wait') {
        return waitCallbackRelay(port);
      }
      return startCallbackRelay(port, event.sender);
    },
  );

  ipcMain.handle(IPC_CHANNELS.PROVIDER_AUTH_FLOW.STOP_CALLBACK_RELAY, () => stopCallbackRelay());
}
