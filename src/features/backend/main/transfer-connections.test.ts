/**
 * Per-transfer JSON-RPC connections for bulk payloads (monorepo#2458):
 * a slow-draining transfer never head-of-line-blocks the main channel,
 * at most 4 transfer connections are open at once (FIFO waiting above
 * that), every settle path disposes its socket, and the chunked upload
 * session rides one socket keyed by uploadId.
 */
import { EventEmitter } from 'node:events';
import type { Duplex } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BackendConnectionConfig } from './backend-connection';
import { JsonRpcClient } from './json-rpc-client';
import {
  __getActiveTransferCountForTesting,
  __resetTransferConnectionsForTesting,
  __setTransferClientFactoryForTesting,
  acquireTransferConnection,
  createStreamTransferRequester,
  disposeAllTransferConnections,
  disposeTransferConnectionsForBackend,
  isTransferMethod,
  MAX_TRANSFER_CONNECTIONS,
  requestOverTransferConnection,
  requestRouted,
  SESSION_LEASE_IDLE_TTL_MS,
  shouldUseTransferConnection,
  STREAM_TRANSFER_IDLE_MS,
  TRANSFER_REQUEST_TIMEOUT_MS,
  withTransferConnection,
} from './transfer-connections';

/** In-memory fake socket (same shape as json-rpc-client.test.ts). */
class FakeSocket extends EventEmitter {
  writes: string[] = [];
  destroyed = false;

  write(data: string): boolean {
    this.writes.push(data);
    return true;
  }

  destroy(): void {
    this.destroyed = true;
  }

  receive(chunk: string): void {
    this.emit('data', Buffer.from(chunk));
  }

  open(): void {
    this.emit('connect');
  }
}

const wssConfig: BackendConnectionConfig = {
  transport: 'wss',
  host: 'remote.example',
  port: 5181,
  token: 'test-token',
};

/**
 * Install a transfer-client factory backed by FakeSockets that auto-open on
 * the next macrotask, and track every created socket + client.
 */
function installFakeFactory(options: { requestTimeoutMs?: number; autoOpen?: boolean } = {}) {
  const sockets: FakeSocket[] = [];
  const clients: JsonRpcClient[] = [];
  __setTransferClientFactoryForTesting((config) => {
    const client = new JsonRpcClient({
      config,
      socketFactory: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        if (options.autoOpen !== false) {
          queueMicrotask(() => socket.open());
        }
        return socket as unknown as Duplex;
      },
      heartbeatIntervalMs: 0,
      requestTimeoutMs: options.requestTimeoutMs ?? 1000,
    });
    clients.push(client);
    return client;
  });
  return { sockets, clients };
}

/** Await the microtask queue so socket-open + request writes settle. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** Respond to the last write on `socket` with `result`. */
function respondLast(socket: FakeSocket, result: unknown): void {
  const frame = JSON.parse(socket.writes[socket.writes.length - 1]);
  socket.receive(`${JSON.stringify({ jsonrpc: '2.0', id: frame.id, result })}\n`);
}

afterEach(() => {
  __resetTransferConnectionsForTesting();
  __setTransferClientFactoryForTesting(null);
  vi.useRealTimers();
});

describe('isTransferMethod', () => {
  it('matches exactly the attachment placement, chunked upload/download, export/import and app bundle calls', () => {
    for (const method of [
      'file.placeAttachment',
      'file.attachmentUpload.begin',
      'file.attachmentUpload.chunk',
      'file.attachmentUpload.commit',
      'file.attachmentUpload.abort',
      'file.readChunk',
      'git.showFileChunk',
      'note.readAssetChunk',
      'workspace.export.read',
      'workspace.import.chunk',
      'app.readBundle',
      'app.fs.read',
    ]) {
      expect(isTransferMethod(method)).toBe(true);
    }
    // The whole-object reads are capped under the read budget and stay on
    // the main channel (PROTOCOL §5.9 "Bounded object reads").
    for (const method of [
      'host.status',
      'file.read',
      'git.showFile',
      'note.readAsset',
      'events.subscribe',
      'file.getAttachmentInfo',
      'workspace.export.start',
      'workspace.import.begin',
      'workspace.import.commit',
    ]) {
      expect(isTransferMethod(method)).toBe(false);
    }
  });
});

describe('shouldUseTransferConnection', () => {
  it('routes transfer methods on remote transports and routes bulk chunk reads on local UDS too', () => {
    const udsConfig: BackendConnectionConfig = { transport: 'uds', socketPath: '/tmp/i.sock' };
    expect(shouldUseTransferConnection('file.placeAttachment', wssConfig)).toBe(true);
    expect(shouldUseTransferConnection('file.attachmentUpload.chunk', wssConfig)).toBe(true);
    expect(shouldUseTransferConnection('note.readAssetChunk', wssConfig)).toBe(true);
    expect(shouldUseTransferConnection('note.readAssetChunk', udsConfig)).toBe(true);
    expect(shouldUseTransferConnection('file.readChunk', udsConfig)).toBe(true);
    expect(shouldUseTransferConnection('file.placeAttachment', udsConfig)).toBe(false);
    expect(shouldUseTransferConnection('file.attachmentUpload.chunk', udsConfig)).toBe(false);
    expect(shouldUseTransferConnection('host.status', wssConfig)).toBe(false);
    expect(shouldUseTransferConnection('host.status', udsConfig)).toBe(false);
    // Intent app bulk reads: over WSS they never share the main channel.
    expect(shouldUseTransferConnection('app.readBundle', wssConfig)).toBe(true);
    expect(shouldUseTransferConnection('app.fs.read', wssConfig)).toBe(true);
    expect(shouldUseTransferConnection('app.fs.read', udsConfig)).toBe(false);
  });
});

describe('requestRouted', () => {
  it('sends a transfer method on its own connection and everything else on the main client', async () => {
    const { sockets } = installFakeFactory();
    const main = {
      getConfig: () => wssConfig,
      request: vi.fn(async (method: string) => ({ via: 'main', method })),
    };
    const routed = requestRouted(main as never, 'workspace.export.read', { exportId: 'e', seq: 0 });
    await flush();
    expect(sockets).toHaveLength(1);
    expect(JSON.parse(sockets[0].writes[0]).method).toBe('workspace.export.read');
    respondLast(sockets[0], { data: 'AA==' });
    await expect(routed).resolves.toEqual({ data: 'AA==' });
    await flush();
    expect(sockets[0].destroyed).toBe(true);
    expect(main.request).not.toHaveBeenCalled();

    await expect(requestRouted(main as never, 'workspace.export.start', {})).resolves.toEqual({
      via: 'main',
      method: 'workspace.export.start',
    });
    expect(sockets).toHaveLength(1);
  });

  it('routes note.readAssetChunk and file.readChunk off the local UDS main socket while keeping other UDS reads local', async () => {
    const { sockets } = installFakeFactory();
    const main = {
      getConfig: (): BackendConnectionConfig => ({ transport: 'uds', socketPath: '/tmp/i.sock' }),
      request: vi.fn(async (method: string) => ({ via: 'main', method })),
    };
    const assetChunk = requestRouted(main as never, 'note.readAssetChunk', {
      workspaceId: 'ws-1',
      asset: 'video.mp4',
      offset: 0,
      length: 1024,
    });
    await flush();
    expect(sockets).toHaveLength(1);
    expect(JSON.parse(sockets[0].writes[0]).method).toBe('note.readAssetChunk');
    expect(main.request).not.toHaveBeenCalled();
    respondLast(sockets[0], { content: 'AA==', bytesRead: 1, size: 1 });
    await expect(assetChunk).resolves.toEqual({ content: 'AA==', bytesRead: 1, size: 1 });
    expect(sockets[0].destroyed).toBe(true);

    const fileChunk = requestRouted(main as never, 'file.readChunk', {
      workspaceId: 'ws-1',
      path: 'clip.mp4',
      offset: 0,
      length: 1024,
    });
    await flush();
    expect(sockets).toHaveLength(2);
    expect(JSON.parse(sockets[1].writes[0]).method).toBe('file.readChunk');
    expect(main.request).not.toHaveBeenCalled();
    respondLast(sockets[1], { content: 'AQ==', bytesRead: 1, size: 1 });
    await expect(fileChunk).resolves.toEqual({ content: 'AQ==', bytesRead: 1, size: 1 });
    expect(sockets[1].destroyed).toBe(true);

    await expect(requestRouted(main as never, 'file.read', {})).resolves.toEqual({
      via: 'main',
      method: 'file.read',
    });
    expect(sockets).toHaveLength(2);
  });
});

describe('withTransferConnection', () => {
  it('runs the transfer on its own connection and disposes it on success', async () => {
    const { sockets, clients } = installFakeFactory();

    const result = await withTransferConnection(wssConfig, async (connection) => {
      const promise = connection.request('file.placeAttachment', { workspaceId: 'ws-1' });
      await flush();
      expect(sockets).toHaveLength(1);
      respondLast(sockets[0], { ok: true, attachmentId: 'att-1' });
      return promise;
    });

    expect(result).toEqual({ ok: true, attachmentId: 'att-1' });
    expect(clients[0].getStatus()).toBe('disconnected');
    expect(__getActiveTransferCountForTesting()).toBe(0);
  });

  it('disposes the connection and releases the slot on failure', async () => {
    const { sockets, clients } = installFakeFactory();

    await expect(
      withTransferConnection(wssConfig, async (connection) => {
        const promise = connection.request('file.placeAttachment', { workspaceId: 'ws-1' });
        await flush();
        sockets[0].emit('error', new Error('connection reset'));
        return promise;
      }),
    ).rejects.toThrow();

    expect(clients[0].getStatus()).toBe('disconnected');
    expect(__getActiveTransferCountForTesting()).toBe(0);
  });
});

describe('concurrency cap', () => {
  it(`caps open transfer connections at ${MAX_TRANSFER_CONNECTIONS}; a 5th waits FIFO and starts when one settles`, async () => {
    installFakeFactory();

    const leases = await Promise.all(
      Array.from({ length: MAX_TRANSFER_CONNECTIONS }, () => acquireTransferConnection(wssConfig)),
    );
    expect(__getActiveTransferCountForTesting()).toBe(MAX_TRANSFER_CONNECTIONS);

    // 5th and 6th queue behind the cap, in order.
    const fifthStarted = vi.fn();
    const sixthStarted = vi.fn();
    const fifth = acquireTransferConnection(wssConfig).then((lease) => {
      fifthStarted();
      return lease;
    });
    const sixth = acquireTransferConnection(wssConfig).then((lease) => {
      sixthStarted();
      return lease;
    });
    await flush();
    expect(fifthStarted).not.toHaveBeenCalled();
    expect(sixthStarted).not.toHaveBeenCalled();

    // One transfer settles → exactly the FIRST waiter starts.
    leases[0].release();
    await flush();
    expect(fifthStarted).toHaveBeenCalled();
    expect(sixthStarted).not.toHaveBeenCalled();
    expect(__getActiveTransferCountForTesting()).toBe(MAX_TRANSFER_CONNECTIONS);

    leases[1].release();
    await flush();
    expect(sixthStarted).toHaveBeenCalled();

    (await fifth).release();
    (await sixth).release();
    leases[2].release();
    leases[3].release();
    expect(__getActiveTransferCountForTesting()).toBe(0);
  });

  it('a failing transfer releases its slot for the next waiter', async () => {
    const { sockets } = installFakeFactory();

    const running = Array.from({ length: MAX_TRANSFER_CONNECTIONS }, () =>
      withTransferConnection(wssConfig, async (connection) => {
        return connection.request('file.placeAttachment', { workspaceId: 'ws-1' });
      }),
    );
    await flush();
    expect(sockets).toHaveLength(MAX_TRANSFER_CONNECTIONS);

    const waiterStarted = vi.fn();
    const waiter = withTransferConnection(wssConfig, async (connection) => {
      waiterStarted();
      const promise = connection.request('file.placeAttachment', { workspaceId: 'ws-1' });
      await flush();
      respondLast(sockets[sockets.length - 1], { ok: true });
      return promise;
    });
    await flush();
    expect(waiterStarted).not.toHaveBeenCalled();

    // Fail one in-flight transfer: its slot frees and the waiter starts.
    sockets[0].emit('error', new Error('connection reset'));
    await expect(running[0]).rejects.toThrow();
    await expect(waiter).resolves.toEqual({ ok: true });

    for (let i = 1; i < MAX_TRANSFER_CONNECTIONS; i++) {
      respondLast(sockets[i], { ok: true });
      await expect(running[i]).resolves.toEqual({ ok: true });
    }
    expect(__getActiveTransferCountForTesting()).toBe(0);
  });
});

describe('chunked upload session routing', () => {
  it('runs begin/chunk/commit on ONE connection keyed by uploadId, then disposes it', async () => {
    const { sockets, clients } = installFakeFactory();

    const begin = requestOverTransferConnection(wssConfig, 'file.attachmentUpload.begin', {
      workspaceId: 'ws-1',
      fileName: 'big.zip',
    });
    await flush();
    expect(sockets).toHaveLength(1);
    respondLast(sockets[0], { uploadId: 'up-1', maxChunkBytes: 16 * 1024 * 1024 });
    await expect(begin).resolves.toEqual({ uploadId: 'up-1', maxChunkBytes: 16 * 1024 * 1024 });
    expect(__getActiveTransferCountForTesting()).toBe(1);

    const chunk = requestOverTransferConnection(wssConfig, 'file.attachmentUpload.chunk', {
      uploadId: 'up-1',
      seq: 0,
      data: 'AAAA',
    });
    await flush();
    // Same socket — no new connection for the chunk.
    expect(sockets).toHaveLength(1);
    respondLast(sockets[0], { uploadId: 'up-1', seq: 0, receivedBytes: 3 });
    await expect(chunk).resolves.toEqual({ uploadId: 'up-1', seq: 0, receivedBytes: 3 });

    const commit = requestOverTransferConnection(wssConfig, 'file.attachmentUpload.commit', {
      uploadId: 'up-1',
    });
    await flush();
    expect(sockets).toHaveLength(1);
    respondLast(sockets[0], { ok: true, attachmentId: 'att-1' });
    await expect(commit).resolves.toEqual({ ok: true, attachmentId: 'att-1' });

    // Commit settles the transfer: socket disposed, slot released.
    expect(clients[0].getStatus()).toBe('disconnected');
    expect(__getActiveTransferCountForTesting()).toBe(0);
  });

  it('abort rides the session connection and disposes it (error path)', async () => {
    const { sockets, clients } = installFakeFactory();

    const begin = requestOverTransferConnection(wssConfig, 'file.attachmentUpload.begin', {
      workspaceId: 'ws-1',
      fileName: 'big.zip',
    });
    await flush();
    respondLast(sockets[0], { uploadId: 'up-2', maxChunkBytes: 1024 });
    await begin;

    const abort = requestOverTransferConnection(wssConfig, 'file.attachmentUpload.abort', {
      uploadId: 'up-2',
    });
    await flush();
    expect(sockets).toHaveLength(1);
    respondLast(sockets[0], { uploadId: 'up-2', aborted: true });
    await expect(abort).resolves.toEqual({ uploadId: 'up-2', aborted: true });

    expect(clients[0].getStatus()).toBe('disconnected');
    expect(__getActiveTransferCountForTesting()).toBe(0);
  });

  it('releases the connection when begin itself fails', async () => {
    const { sockets, clients } = installFakeFactory();

    const begin = requestOverTransferConnection(wssConfig, 'file.attachmentUpload.begin', {
      workspaceId: 'ws-1',
      fileName: 'big.zip',
    });
    await flush();
    sockets[0].emit('error', new Error('connection reset'));
    await expect(begin).rejects.toThrow();

    expect(clients[0].getStatus()).toBe('disconnected');
    expect(__getActiveTransferCountForTesting()).toBe(0);
  });

  it('a failed commit still disposes the session connection (abort then falls back to a one-shot connection)', async () => {
    const { sockets, clients } = installFakeFactory();

    const begin = requestOverTransferConnection(wssConfig, 'file.attachmentUpload.begin', {
      workspaceId: 'ws-1',
      fileName: 'big.zip',
    });
    await flush();
    respondLast(sockets[0], { uploadId: 'up-3', maxChunkBytes: 1024 });
    await begin;

    const commit = requestOverTransferConnection(wssConfig, 'file.attachmentUpload.commit', {
      uploadId: 'up-3',
    });
    await flush();
    const frame = JSON.parse(sockets[0].writes[sockets[0].writes.length - 1]);
    sockets[0].receive(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: frame.id,
        error: { code: -32602, message: 'sha256 mismatch' },
      })}\n`,
    );
    await expect(commit).rejects.toThrow(/sha256 mismatch/);
    expect(clients[0].getStatus()).toBe('disconnected');
    expect(__getActiveTransferCountForTesting()).toBe(0);

    // The renderer's follow-up abort has no session connection left — it
    // settles the daemon-side session over a fresh one-shot connection.
    const abort = requestOverTransferConnection(wssConfig, 'file.attachmentUpload.abort', {
      uploadId: 'up-3',
    });
    await flush();
    expect(sockets).toHaveLength(2);
    respondLast(sockets[1], { uploadId: 'up-3', aborted: true });
    await expect(abort).resolves.toEqual({ uploadId: 'up-3', aborted: true });
    expect(clients[1].getStatus()).toBe('disconnected');
    expect(__getActiveTransferCountForTesting()).toBe(0);
  });

  it('fails a chunk for an unknown uploadId without opening a connection', async () => {
    const { sockets } = installFakeFactory();
    await expect(
      requestOverTransferConnection(wssConfig, 'file.attachmentUpload.chunk', {
        uploadId: 'up-gone',
        seq: 0,
        data: 'AAAA',
      }),
    ).rejects.toThrow(/no live transfer connection/);
    expect(sockets).toHaveLength(0);
  });

  it('reclaims an idle session lease after the TTL (renderer reload/crash mid-upload)', async () => {
    vi.useFakeTimers();
    const { sockets, clients } = installFakeFactory();

    const begin = requestOverTransferConnection(wssConfig, 'file.attachmentUpload.begin', {
      workspaceId: 'ws-1',
      fileName: 'big.zip',
    });
    await vi.advanceTimersByTimeAsync(0);
    respondLast(sockets[0], { uploadId: 'up-idle', maxChunkBytes: 1024 });
    await begin;
    expect(__getActiveTransferCountForTesting()).toBe(1);

    // Session activity re-arms the timer: a chunk part-way through the TTL
    // keeps the lease alive past the original deadline.
    await vi.advanceTimersByTimeAsync(SESSION_LEASE_IDLE_TTL_MS - 1000);
    const chunk = requestOverTransferConnection(wssConfig, 'file.attachmentUpload.chunk', {
      uploadId: 'up-idle',
      seq: 0,
      data: 'AAAA',
    });
    await vi.advanceTimersByTimeAsync(0);
    respondLast(sockets[0], { uploadId: 'up-idle', seq: 0, receivedBytes: 3 });
    await chunk;
    await vi.advanceTimersByTimeAsync(2000);
    expect(__getActiveTransferCountForTesting()).toBe(1);

    // No commit/abort ever arrives: the idle TTL reclaims socket + slot.
    await vi.advanceTimersByTimeAsync(SESSION_LEASE_IDLE_TTL_MS);
    expect(clients[0].getStatus()).toBe('disconnected');
    expect(__getActiveTransferCountForTesting()).toBe(0);

    // A late chunk fails via the self-contained no-live-connection path…
    await expect(
      requestOverTransferConnection(wssConfig, 'file.attachmentUpload.chunk', {
        uploadId: 'up-idle',
        seq: 1,
        data: 'BBBB',
      }),
    ).rejects.toThrow(/no live transfer connection/);

    // …and a late abort settles the daemon side over a one-shot connection.
    const abort = requestOverTransferConnection(wssConfig, 'file.attachmentUpload.abort', {
      uploadId: 'up-idle',
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(2);
    respondLast(sockets[1], { uploadId: 'up-idle', aborted: true });
    await expect(abort).resolves.toEqual({ uploadId: 'up-idle', aborted: true });
    expect(__getActiveTransferCountForTesting()).toBe(0);
  });
});

describe('disposeAllTransferConnections', () => {
  it('disposes only the selected backend transfer connections', async () => {
    const { clients } = installFakeFactory();
    const leaseA = await acquireTransferConnection(wssConfig, 'A');
    const leaseB = await acquireTransferConnection(wssConfig, 'B');

    disposeTransferConnectionsForBackend('A');

    expect(clients[0].getStatus()).toBe('disconnected');
    expect(clients[1].getStatus()).not.toBe('disconnected');
    expect(__getActiveTransferCountForTesting()).toBe(1);
    leaseA.release();
    leaseB.release();
  });

  it('disposes open connections, clears sessions, and fails queued waiters (backend switch)', async () => {
    const { clients } = installFakeFactory();

    const leases = await Promise.all(
      Array.from({ length: MAX_TRANSFER_CONNECTIONS }, () => acquireTransferConnection(wssConfig)),
    );
    const waiter = acquireTransferConnection(wssConfig);
    const waiterExpectation = expect(waiter).rejects.toThrow(/disposed/);

    disposeAllTransferConnections();
    await waiterExpectation;
    for (const client of clients) {
      expect(client.getStatus()).toBe('disconnected');
    }
    expect(__getActiveTransferCountForTesting()).toBe(0);
    // Releasing an already-released lease is a no-op (idempotent).
    for (const lease of leases) lease.release();
    expect(__getActiveTransferCountForTesting()).toBe(0);
  });

  it('fails a waiter handed a slot in the same tick as a dispose (handoff race)', async () => {
    const { sockets } = installFakeFactory();

    const leases = await Promise.all(
      Array.from({ length: MAX_TRANSFER_CONNECTIONS }, () => acquireTransferConnection(wssConfig)),
    );
    const socketsBefore = sockets.length;
    const waiter = acquireTransferConnection(wssConfig);

    // A settling transfer hands its slot to the waiter, then a backend
    // switch disposes everything in the SAME tick — before the waiter's
    // continuation runs. The waiter must fail, not connect to the old
    // backend.
    leases[0].release();
    disposeAllTransferConnections();

    await expect(waiter).rejects.toThrow(/disposed/);
    expect(sockets).toHaveLength(socketsBefore);
    expect(__getActiveTransferCountForTesting()).toBe(0);
  });
});

describe('main-channel isolation (regression, monorepo#2458)', () => {
  it('a slow-draining transfer connection does not delay main-channel requests or the heartbeat', async () => {
    vi.useFakeTimers();

    // Main channel: own socket, 1s heartbeat probing host.status with a
    // strict threshold — exactly the production posture that used to trip.
    const mainSocket = new FakeSocket();
    const heartbeatProbes: number[] = [];
    const mainClient = new JsonRpcClient({
      socketFactory: () => mainSocket as unknown as Duplex,
      heartbeatIntervalMs: 1000,
      requestTimeoutMs: 500,
      healthCheck: async () => {
        const probe = mainClient.request('host.status');
        await flushProbe();
        heartbeatProbes.push(mainSocket.writes.length - 1);
        respondLast(mainSocket, { ok: true });
        await probe;
      },
      healthCheckFailureThreshold: 2,
    });
    const connectionFailed = vi.fn();
    mainClient.on('status', (status: string) => {
      if (status === 'disconnected') connectionFailed();
    });
    const flushProbe = () => vi.advanceTimersByTimeAsync(0);
    mainClient.start();
    mainSocket.open();

    // Transfer connection: its socket accepts the huge frame but NEVER
    // answers within the main channel's timeout window (slow uplink).
    const { sockets: transferSockets } = installFakeFactory({
      requestTimeoutMs: TRANSFER_REQUEST_TIMEOUT_MS,
    });
    const transfer = requestOverTransferConnection(wssConfig, 'file.placeAttachment', {
      workspaceId: 'ws-1',
      data: 'A'.repeat(1024),
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(transferSockets).toHaveLength(1);

    // While the transfer is stalled, main-channel requests answer promptly…
    const mainRequest = mainClient.request('workspace.list');
    await vi.advanceTimersByTimeAsync(0);
    respondLast(mainSocket, { workspaces: [] });
    await expect(mainRequest).resolves.toEqual({ workspaces: [] });

    // …and several heartbeat ticks pass without a single failure.
    await vi.advanceTimersByTimeAsync(3000);
    expect(heartbeatProbes.length).toBeGreaterThanOrEqual(3);
    expect(connectionFailed).not.toHaveBeenCalled();
    expect(mainClient.getStatus()).toBe('connected');

    // The transfer eventually completes on its own connection.
    respondLast(transferSockets[0], { ok: true, attachmentId: 'att-slow' });
    await expect(transfer).resolves.toEqual({ ok: true, attachmentId: 'att-slow' });
    expect(__getActiveTransferCountForTesting()).toBe(0);

    mainClient.dispose();
  });

  it('a burst of local UDS note.readAssetChunk reads stays off the main socket and respects the concurrency cap', async () => {
    const udsConfig: BackendConnectionConfig = { transport: 'uds', socketPath: '/tmp/i.sock' };
    const main = {
      getConfig: () => udsConfig,
      request: vi.fn(async (method: string) => ({ via: 'main', method })),
    };
    const { sockets: transferSockets } = installFakeFactory();

    const assetReads = Array.from({ length: MAX_TRANSFER_CONNECTIONS + 2 }, (_, index) =>
      requestRouted(main as never, 'note.readAssetChunk', {
        workspaceId: 'ws-1',
        asset: `video-${index}.mp4`,
        offset: 0,
        length: 16 * 1024 * 1024,
      }),
    );
    await flush();

    // Only MAX_TRANSFER_CONNECTIONS open at once; the main socket is untouched.
    expect(transferSockets).toHaveLength(MAX_TRANSFER_CONNECTIONS);
    expect(__getActiveTransferCountForTesting()).toBe(MAX_TRANSFER_CONNECTIONS);
    expect(main.request).not.toHaveBeenCalled();

    // Control RPCs on the main UDS socket answer immediately while chunks are in flight.
    await expect(requestRouted(main as never, 'models.list', {})).resolves.toEqual({
      via: 'main',
      method: 'models.list',
    });

    // Complete transfers in order; queued reads start FIFO as slots free.
    for (let index = 0; index < assetReads.length; index++) {
      await flush();
      expect(transferSockets.length).toBeGreaterThan(index);
      const frame = JSON.parse(transferSockets[index].writes[0]);
      expect(frame).toMatchObject({
        method: 'note.readAssetChunk',
        params: { asset: `video-${index}.mp4` },
      });
      respondLast(transferSockets[index], { content: 'AA==', bytesRead: 1, size: 1 });
      await expect(assetReads[index]).resolves.toEqual({ content: 'AA==', bytesRead: 1, size: 1 });
    }
    expect(__getActiveTransferCountForTesting()).toBe(0);
  });
});

// protocol-version-ok-file: dedicated transfer connection support fixtures.
describe.each(['file.read', 'file.readChunk'])('registered-root %s transfers', (method) => {
  it.each([
    ['11.1', true],
    ['12.0', true],
    ['11.0', false],
    ['13.0', true],
    ['13.0.1', true],
    ['14.0', true],
    ['15.0', true],
    // No upper bound: clients never cap the protocol version (intent-hq/intent#7206).
    ['16.0', true],
    ['12.0-preview', false],
    [undefined, false],
  ])('negotiates on the dedicated socket with version %s', async (protocolVersion, supported) => {
    const { sockets } = installFakeFactory();
    const params = {
      workspaceId: 'ws',
      path: 'same.pdf',
      gitRootId: 'root-a',
      ...(method === 'file.readChunk' ? { offset: 0, length: 1024 } : {}),
    };
    const result = requestOverTransferConnection(wssConfig, method, params).catch((error) => error);
    await flush();
    expect(sockets[0].writes.map((frame) => JSON.parse(frame).method)).toEqual(['client.hello']);
    respondLast(sockets[0], { protocolVersion });
    await flush();
    if (supported) {
      expect(JSON.parse(sockets[0].writes.at(-1)!)).toMatchObject({ method, params });
      const response = method === 'file.read' ? 'R' : { content: 'Ug==', size: 1, bytesRead: 1 };
      respondLast(sockets[0], response);
      expect(await result).toEqual(response);
    } else {
      expect(await result).toBeInstanceOf(Error);
      expect(sockets[0].writes).toHaveLength(1);
    }
    expect(sockets[0].destroyed).toBe(true);
    expect(__getActiveTransferCountForTesting()).toBe(0);
  });

  it.each(['12.0', '13.0', '14.0', '15.0'])(
    'does not reuse protocol %s support if the dedicated socket reconnects after hello',
    async (protocolVersion) => {
      vi.useFakeTimers();
      const { sockets } = installFakeFactory();
      const result = requestOverTransferConnection(wssConfig, method, {
        workspaceId: 'ws',
        path: 'same.pdf',
        gitRootId: 'root-a',
        ...(method === 'file.readChunk' ? { offset: 0, length: 1024 } : {}),
      }).catch((error) => error);
      await vi.advanceTimersByTimeAsync(0);
      expect(sockets[0].writes.map((frame) => JSON.parse(frame).method)).toEqual(['client.hello']);
      respondLast(sockets[0], { protocolVersion });
      sockets[0].emit('close');
      await vi.advanceTimersByTimeAsync(1000);
      expect(await result).toBeInstanceOf(Error);
      expect(sockets).toHaveLength(2);
      expect(sockets[1].writes).toEqual([]);
      expect(sockets[1].destroyed).toBe(true);
      expect(__getActiveTransferCountForTesting()).toBe(0);
    },
  );
});

describe('createStreamTransferRequester', () => {
  it('reuses one transfer connection across sequential chunk reads and closes on idle', async () => {
    vi.useFakeTimers();
    const { sockets } = installFakeFactory();
    const requester = createStreamTransferRequester(wssConfig, 'remote-1');

    const p1 = requester.request('file.readChunk', {
      workspaceId: 'ws',
      path: 'a.mp4',
      offset: 0,
      length: 512,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(1);
    respondLast(sockets[0], { content: 'AA==', bytesRead: 1, size: 10 });
    await expect(p1).resolves.toEqual({ content: 'AA==', bytesRead: 1, size: 10 });
    expect(__getActiveTransferCountForTesting()).toBe(1);

    const p2 = requester.request('file.readChunk', {
      workspaceId: 'ws',
      path: 'a.mp4',
      offset: 1,
      length: 512,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(1);
    respondLast(sockets[0], { content: 'AQ==', bytesRead: 1, size: 10 });
    await expect(p2).resolves.toEqual({ content: 'AQ==', bytesRead: 1, size: 10 });

    // Idle expiry releases the socket and pool slot so paused videos do not starve the pool.
    await vi.advanceTimersByTimeAsync(STREAM_TRANSFER_IDLE_MS);
    expect(sockets[0].destroyed).toBe(true);
    expect(__getActiveTransferCountForTesting()).toBe(0);

    // Resuming playback transparently opens a fresh transfer connection.
    const p3 = requester.request('file.readChunk', {
      workspaceId: 'ws',
      path: 'a.mp4',
      offset: 2,
      length: 512,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(2);
    respondLast(sockets[1], { content: 'Ag==', bytesRead: 1, size: 10 });
    await expect(p3).resolves.toEqual({ content: 'Ag==', bytesRead: 1, size: 10 });

    requester.close();
    expect(sockets[1].destroyed).toBe(true);
    expect(__getActiveTransferCountForTesting()).toBe(0);
  });

  it('immediately releases the slot on close and never leaks a slot while queued behind full pool', async () => {
    const { sockets } = installFakeFactory();
    const blockers = await Promise.all(
      Array.from({ length: MAX_TRANSFER_CONNECTIONS }, () =>
        acquireTransferConnection(wssConfig, 'remote-1'),
      ),
    );
    expect(__getActiveTransferCountForTesting()).toBe(MAX_TRANSFER_CONNECTIONS);

    const requester = createStreamTransferRequester(wssConfig, 'remote-1');
    const pending = requester
      .request('file.readChunk', { workspaceId: 'ws', path: 'a.mp4', offset: 0, length: 1 })
      .catch((error) => error);

    requester.close();
    for (const lease of blockers) lease.release();
    await flush();

    expect(await pending).toBeInstanceOf(Error);
    expect(__getActiveTransferCountForTesting()).toBe(0);
    expect(sockets).toHaveLength(MAX_TRANSFER_CONNECTIONS);
  });

  it('drops a failed lease so the next request acquires a fresh connection', async () => {
    const { sockets } = installFakeFactory();
    const requester = createStreamTransferRequester(wssConfig, 'remote-1');

    const failed = requester
      .request('file.readChunk', { workspaceId: 'ws', path: 'a.mp4', offset: 0, length: 1 })
      .catch((error) => error);
    await flush();
    const req = JSON.parse(sockets[0].writes[0]);
    sockets[0].receive(
      `${JSON.stringify({ jsonrpc: '2.0', id: req.id, error: { code: -32603, message: 'boom' } })}\n`,
    );
    expect(await failed).toBeInstanceOf(Error);
    expect(sockets[0].destroyed).toBe(true);
    expect(__getActiveTransferCountForTesting()).toBe(0);

    const next = requester.request('file.readChunk', {
      workspaceId: 'ws',
      path: 'a.mp4',
      offset: 0,
      length: 1,
    });
    await flush();
    expect(sockets).toHaveLength(2);
    respondLast(sockets[1], { content: 'AA==', bytesRead: 1, size: 1 });
    await expect(next).resolves.toEqual({ content: 'AA==', bytesRead: 1, size: 1 });
    requester.close();
    expect(__getActiveTransferCountForTesting()).toBe(0);
  });
});
