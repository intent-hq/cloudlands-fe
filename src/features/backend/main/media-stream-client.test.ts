import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  clearMediaTicketCache,
  fetchMediaResponse,
  type MediaStreamBackend,
  type MintedMediaTicket,
} from './media-stream-client';

const servers: http.Server[] = [];
const dirs: string[] = [];

afterEach(async () => {
  clearMediaTicketCache();
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections?.();
        }),
    ),
  );
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function startUdsMediaServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'intent-media-test-'));
  dirs.push(dir);
  const socketPath = path.join(dir, 'intentd.sock');
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => resolve());
  });
  return socketPath;
}

describe('media-stream-client', () => {
  it('streams HTTP Range bytes over UDS and caches tickets', async () => {
    const body = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz');
    const seenPaths: string[] = [];
    const socketPath = await startUdsMediaServer((req, res) => {
      seenPaths.push(req.url ?? '');
      const range = req.headers.range;
      if (range === 'bytes=4-9') {
        res.writeHead(206, {
          'Content-Type': 'video/mp4',
          'Content-Range': `bytes 4-9/${body.length}`,
          'Content-Length': '6',
          'Accept-Ranges': 'bytes',
          ETag: '"v1"',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(req.method === 'HEAD' ? undefined : body.subarray(4, 10));
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Content-Length': String(body.length),
        'Accept-Ranges': 'bytes',
        ETag: '"v1"',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    });

    const mintTicket = vi.fn(async (): Promise<MintedMediaTicket> => ({
      ticket: 'tok-1',
      path: '/media/tok-1',
      mimeType: 'video/mp4',
      size: body.length,
      etag: '"v1"',
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    }));
    const backend: MediaStreamBackend = {
      backendId: 'local',
      config: { transport: 'uds', socketPath },
      mintTicket,
    };

    const first = await fetchMediaResponse(
      backend,
      'ws-1',
      { kind: 'file', path: 'clip.mp4' },
      { method: 'GET', range: 'bytes=4-9' },
      { Vary: 'Origin' },
    );
    expect(first.status).toBe(206);
    expect(first.headers.get('content-range')).toBe(`bytes 4-9/${body.length}`);
    expect(first.headers.get('vary')).toBe('Origin');
    expect(Buffer.from(await first.arrayBuffer()).toString()).toBe('456789');

    // Second request reuses the cached ticket without minting again.
    const second = await fetchMediaResponse(
      backend,
      'ws-1',
      { kind: 'file', path: 'clip.mp4' },
      { method: 'HEAD' },
    );
    expect(second.status).toBe(200);
    expect(second.headers.get('content-length')).toBe(String(body.length));
    expect(mintTicket).toHaveBeenCalledTimes(1);
    expect(seenPaths).toEqual(['/media/tok-1', '/media/tok-1']);
  });

  it('refreshes the ticket once on HTTP 401 and retries', async () => {
    const socketPath = await startUdsMediaServer((req, res) => {
      if (req.url === '/media/expired') {
        res.writeHead(401, { 'Content-Length': '0' });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': '4' });
      res.end('ok!!');
    });

    let calls = 0;
    const mintTicket = vi.fn(async (): Promise<MintedMediaTicket> => {
      calls += 1;
      const ticket = calls === 1 ? 'expired' : 'fresh';
      return {
        ticket,
        path: `/media/${ticket}`,
        mimeType: 'image/png',
        size: 4,
        etag: '"e"',
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      };
    });
    const backend: MediaStreamBackend = {
      backendId: 'local',
      config: { transport: 'uds', socketPath },
      mintTicket,
    };

    const response = await fetchMediaResponse(
      backend,
      'ws-1',
      { kind: 'asset', assetId: 'shot.png' },
      { method: 'GET' },
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('ok!!');
    expect(mintTicket).toHaveBeenCalledTimes(2);
  });

  it('aborts an in-flight media request when AbortSignal fires', async () => {
    const socketPath = await startUdsMediaServer((_req, _res) => {
      // Intentionally stall without sending response headers.
    });
    const backend: MediaStreamBackend = {
      backendId: 'local',
      config: { transport: 'uds', socketPath },
      mintTicket: async () => ({
        ticket: 'stall',
        path: '/media/stall',
        mimeType: 'video/mp4',
        size: 100,
        etag: '"s"',
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      }),
    };

    const controller = new AbortController();
    const pending = fetchMediaResponse(
      backend,
      'ws-1',
      { kind: 'file', path: 'stall.mp4' },
      { method: 'GET', signal: controller.signal },
    );
    setTimeout(() => controller.abort(new Error('cancelled')), 25);
    await expect(pending).rejects.toThrow(/cancelled|aborted/i);
  });
});
