import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PinMismatchError } from './backend-connection';
import {
  clearMediaTicketCache,
  fetchMediaResponse,
  type MediaStreamBackend,
  type MintedMediaTicket,
} from './media-stream-client';

const WSS_CERT_PEM = Buffer.from(
  'LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0tCk1JSUJtVENDQVQrZ0F3SUJBZ0lVWVlzc05zWkxXdTZXZXdkb2p6UlpFY3k0LzRzd0NnWUlLb1pJemowRUF3SXcKRkRFU01CQUdBMVVFQXd3SmJHOWpZV3hvYjNOME1CNFhEVEkyTURnd056QXhOVGt6TkZvWERUTTJNRGd3TkRBeApOVGt6TkZvd0ZERVNNQkFHQTFVRUF3d0piRzlqWVd4b2IzTjBNRmt3RXdZSEtvWkl6ajBDQVFZSUtvWkl6ajBECkFRY0RRZ0FFSlkvM2I0RHdRQXAyVVdIay84SGljZEFxaVdXL0pBVnRtMkRFbmUrZ3RBa0daVmo1VGlYUDZBREkKeXltbEc0bWRWU25QVUtXS2NUYmFxT3NWZVVGd2Y2TnZNRzB3SFFZRFZSME9CQllFRk80WTZBc2c2NEJVV1RhQgo2SzBUeDgvczR2S21NQjhHQTFVZEl3UVlNQmFBRk80WTZBc2c2NEJVV1RhQjZLMFR4OC9zNHZLbU1BOEdBMVVkCkV3RUIvd1FGTUFNQkFmOHdHZ1lEVlIwUkJCTXdFWUlKYkc5allXeG9iM04waHdSL0FBQUJNQW9HQ0NxR1NNNDkKQkFNQ0EwZ0FNRVVDSVFET3hKTXBKcy9DcmQwOG95U2tGdVRueVo0c3VqVklvL3BDK1RVWUpRMEY5UUlnU2pvagppWG56RlZ0Q1U0Wll2VWFtRkc0bFNUYmlQano5QXlubWxpSkI1a289Ci0tLS0tRU5EIENFUlRJRklDQVRFLS0tLS0K',
  'base64',
).toString('utf8');

const WSS_KEY_PEM = Buffer.from(
  'LS0tLS1CRUdJTiBFQyBQQVJBTUVURVJTLS0tLS0KQmdncWhrak9QUU1CQnc9PQotLS0tLUVORCBFQyBQQVJBTUVURVJTLS0tLS0KLS0tLS1CRUdJTiBFQyBQUklWQVRFIEtFWS0tLS0tCk1IY0NBUUVFSVBLTnFYZll2aEdqbDErMmNpMmEyOFZDNC9BbTVWLzBOV1JvS0cxeWlLbWFvQW9HQ0NxR1NNNDkKQXdFSG9VUURRZ0FFSlkvM2I0RHdRQXAyVVdIay84SGljZEFxaVdXL0pBVnRtMkRFbmUrZ3RBa0daVmo1VGlYUAo2QURJeXltbEc0bWRWU25QVUtXS2NUYmFxT3NWZVVGd2Z3PT0KLS0tLS1FTkQgRUMgUFJJVkFURSBLRVktLS0tLQo=',
  'base64',
).toString('utf8');

const servers: Array<http.Server | https.Server> = [];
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

  it('enforces certificate pinning on pinned WSS media requests and rejects mismatched certs before sending the ticket', async () => {
    const body = Buffer.from('pinned-tls-media-payload');
    const seenUrls: string[] = [];
    const server = https.createServer({ cert: WSS_CERT_PEM, key: WSS_KEY_PEM }, (req, res) => {
      seenUrls.push(req.url ?? '');
      res.writeHead(206, {
        'Content-Type': 'video/mp4',
        'Content-Range': `bytes 0-5/${body.length}`,
        'Content-Length': '6',
        'Accept-Ranges': 'bytes',
      });
      res.end(body.subarray(0, 6));
    });
    servers.push(server);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const { port } = server.address() as AddressInfo;
    const realFingerprint = new crypto.X509Certificate(WSS_CERT_PEM).fingerprint256;

    const mintTicket = vi.fn(async (): Promise<MintedMediaTicket> => ({
      ticket: 'secret-media-ticket',
      path: '/media/secret-media-ticket',
      mimeType: 'video/mp4',
      size: body.length,
      etag: '"p1"',
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    }));

    // Wrong fingerprint must fail with PinMismatchError BEFORE any HTTP request reaches the server.
    const badBackend: MediaStreamBackend = {
      backendId: 'remote-bad-pin',
      config: {
        transport: 'wss',
        host: '127.0.0.1',
        port,
        fingerprint:
          '00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF',
      },
      mintTicket,
    };
    await expect(
      fetchMediaResponse(
        badBackend,
        'ws-1',
        { kind: 'file', path: 'clip.mp4' },
        { method: 'GET', range: 'bytes=0-5' },
      ),
    ).rejects.toBeInstanceOf(PinMismatchError);
    expect(seenUrls).toEqual([]);

    // Matching fingerprint succeeds and streams the ranged bytes.
    const goodBackend: MediaStreamBackend = {
      backendId: 'remote-good-pin',
      config: {
        transport: 'wss',
        host: '127.0.0.1',
        port,
        fingerprint: realFingerprint,
      },
      mintTicket,
    };
    const okResp = await fetchMediaResponse(
      goodBackend,
      'ws-1',
      { kind: 'file', path: 'clip.mp4' },
      { method: 'GET', range: 'bytes=0-5' },
    );
    expect(okResp.status).toBe(206);
    expect(Buffer.from(await okResp.arrayBuffer()).toString()).toBe('pinned');
    expect(seenUrls).toEqual(['/media/secret-media-ticket']);
  });

  it('strips upstream Cross-Origin-Resource-Policy: same-origin for Electron custom schemes and errors ReadableStream on premature close', async () => {
    const socketPath = await startUdsMediaServer((req, res) => {
      if (req.url === '/media/corp-check') {
        res.writeHead(200, {
          'Content-Type': 'video/mp4',
          'Content-Length': '4',
          'Cross-Origin-Resource-Policy': 'same-origin',
        });
        res.end('data');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Content-Length': '100',
      });
      res.flushHeaders();
      res.write('part', () => {
        setTimeout(() => res.socket?.destroy(), 10);
      });
    });

    const corpBackend: MediaStreamBackend = {
      backendId: 'local-corp',
      config: { transport: 'uds', socketPath },
      mintTicket: async () => ({
        ticket: 'corp-check',
        path: '/media/corp-check',
        mimeType: 'video/mp4',
        size: 4,
        etag: '"c1"',
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      }),
    };
    const corpResp = await fetchMediaResponse(
      corpBackend,
      'ws-1',
      { kind: 'file', path: 'a.mp4' },
      { method: 'GET' },
    );
    expect(corpResp.headers.get('cross-origin-resource-policy')).toBeNull();
    expect(await corpResp.text()).toBe('data');

    const truncatedBackend: MediaStreamBackend = {
      backendId: 'local-trunc',
      config: { transport: 'uds', socketPath },
      mintTicket: async () => ({
        ticket: 'trunc',
        path: '/media/trunc',
        mimeType: 'video/mp4',
        size: 100,
        etag: '"t1"',
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      }),
    };
    const truncResp = await fetchMediaResponse(
      truncatedBackend,
      'ws-1',
      { kind: 'file', path: 'b.mp4' },
      { method: 'GET' },
    );
    await expect(truncResp.arrayBuffer()).rejects.toThrow(/premature|aborted|closed/i);
  });
});
