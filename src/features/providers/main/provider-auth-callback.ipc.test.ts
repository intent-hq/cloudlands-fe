import { EventEmitter } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import type { WebContents } from 'electron';
import { afterEach, describe, expect, it } from 'vitest';
import {
  bindCallbackRelay,
  startCallbackRelay,
  stopCallbackRelay,
  waitCallbackRelay,
} from './provider-auth-callback.ipc';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('no port')));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
    srv.once('error', reject);
  });
}

function httpGet(port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.once('error', reject);
  });
}

describe('provider-auth-callback.ipc', () => {
  afterEach(() => {
    stopCallbackRelay();
  });

  it('rejects invalid callback requests and resolves on valid code + state', async () => {
    const port = await getFreePort();
    const relayPromise = startCallbackRelay(port, undefined, 5000);

    // Wait briefly for the loopback listener to bind.
    await new Promise((r) => setTimeout(r, 40));

    const bad = await httpGet(port, '/callback?code=onlycode');
    expect(bad.status).toBe(400);

    const wrongPath = await httpGet(port, '/other?code=a&state=b');
    expect(wrongPath.status).toBe(400);

    const good = await httpGet(port, '/callback?code=cb123&state=st456');
    expect(good.status).toBe(200);
    expect(good.body).toContain('Sign-in received');

    await expect(relayPromise).resolves.toEqual({
      ok: true,
      query: 'code=cb123&state=st456',
    });
  });

  it('resolves cleanly as stopped when stopCallbackRelay is called', async () => {
    const port = await getFreePort();
    const relayPromise = startCallbackRelay(port, undefined, 5000);
    await new Promise((r) => setTimeout(r, 40));

    expect(stopCallbackRelay()).toEqual({ ok: true });
    await expect(relayPromise).resolves.toEqual({ ok: false, reason: 'stopped' });
  });

  it('rejects out-of-range ports without binding', async () => {
    await expect(startCallbackRelay(0)).resolves.toEqual({ ok: false, reason: 'invalid-port' });
    await expect(startCallbackRelay(70000)).resolves.toEqual({ ok: false, reason: 'invalid-port' });
  });

  it('closes the relay listener when the renderer reloads (did-navigate)', async () => {
    const port = await getFreePort();
    const fakeSender = new EventEmitter() as unknown as WebContents;
    const relayPromise = startCallbackRelay(port, fakeSender, 5000);
    await new Promise((r) => setTimeout(r, 40));

    (fakeSender as unknown as EventEmitter).emit('did-navigate');
    await expect(relayPromise).resolves.toEqual({ ok: false, reason: 'stopped' });
  });

  it('acknowledges listening readiness on bind before awaiting the callback', async () => {
    const port = await getFreePort();
    await expect(bindCallbackRelay(port, undefined, 5000)).resolves.toEqual({
      ok: true,
      listening: true,
    });

    const waitPromise = waitCallbackRelay(port);
    const res = await httpGet(port, '/callback?code=early1&state=st1');
    expect(res.status).toBe(200);
    await expect(waitPromise).resolves.toEqual({
      ok: true,
      query: 'code=early1&state=st1',
    });
  });

  it('retains a callback arriving between bind and wait until wait consumes it', async () => {
    const port = await getFreePort();
    await expect(bindCallbackRelay(port, undefined, 5000)).resolves.toEqual({
      ok: true,
      listening: true,
    });

    // Callback arrives and completes BEFORE waitCallbackRelay is called.
    const res = await httpGet(port, '/callback?code=fast1&state=st2');
    expect(res.status).toBe(200);

    await expect(waitCallbackRelay(port)).resolves.toEqual({
      ok: true,
      query: 'code=fast1&state=st2',
    });
    // Consumed once; a second wait returns stopped.
    await expect(waitCallbackRelay(port)).resolves.toEqual({
      ok: false,
      reason: 'stopped',
    });
  });
});
