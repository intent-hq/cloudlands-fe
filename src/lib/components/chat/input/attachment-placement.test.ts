/**
 * Transport-aware attachment placement (monorepo#2144): sourcePath arm on
 * the local sidecar, base64 data arm against a remote backend (≤25MB),
 * the chunked `file.attachmentUpload.*` session above that (PROTOCOL §5.9),
 * the daemon error-detail extraction behind the failed pill/toast copy, and
 * idempotent placement (`idempotencyKey`, intent-hq/intent#4691): the version-gated
 * `idempotencyKey` on placeAttachment / begin and lost-reply recovery
 * through the `file.getAttachmentInfo` key arm.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CURRENT_PROTOCOL_VERSION } from '../../../../test/current-protocol-version';
import {
  withBackendDaemonMode,
  withLegacyPrincipal,
} from '../../../../test/fixtures/principal-state';
import { parseProtocolVersion, type ProtocolVersion } from '$shared/protocol-version';

const invokeMock = vi.hoisted(() => vi.fn());
const backendRequestMock = vi.hoisted(() => vi.fn());
const placeAttachmentMock = vi.hoisted(() => vi.fn());
const mockState = vi.hoisted(() => ({
  daemonHealth: {
    hostLocality: null as 'local' | 'remote' | null,
    transport: null as { mode: string } | null,
    stats: null as { protocolVersion?: ProtocolVersion | null } | null,
  } as {
    hostLocality: 'local' | 'remote' | null;
    transport: { mode: string } | null;
    stats: { protocolVersion?: ProtocolVersion | null } | null;
    health?: string;
    connectionGeneration?: number;
  },
  connections: undefined as unknown,
  workspaceEvents: undefined as unknown,
  principal: undefined as unknown,
}));

vi.mock('$lib/electron-bridge', () => ({ invoke: invokeMock }));
vi.mock('$lib/client/live/backend-transport', async () =>
  (await import('../../../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    backendRequest: backendRequestMock,
  }),
);
vi.mock('./context-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./context-api')>();
  return { ...actual, placeAttachment: placeAttachmentMock };
});
vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  return createAppStoreMockModule({ state: () => mockState });
});

import {
  canUseHostFilePaths,
  extractPlacementErrorDetail,
  isPlacementCancellation,
  MAX_REMOTE_ATTACHMENT_BYTES,
  MAX_REMOTE_ATTACHMENT_TOTAL_BYTES,
  mintPlacementIdempotencyKey,
  placeAttachmentViaTransport,
  recoverPlacementByKey,
  supportsIdempotentPlacementProtocol,
  UPLOAD_CHUNK_BYTES,
} from './attachment-placement';

function setBackendDaemonMode(daemonMode: 'regular' | 'orchestrator') {
  const admitted = withBackendDaemonMode(
    withLegacyPrincipal({ daemonHealth: mockState.daemonHealth }),
    daemonMode,
  );
  mockState.connections = admitted.connections;
  mockState.daemonHealth = {
    ...admitted.daemonHealth,
    hostLocality: mockState.daemonHealth.hostLocality,
    transport: mockState.daemonHealth.transport,
    stats: mockState.daemonHealth.stats,
  };
  mockState.workspaceEvents = admitted.workspaceEvents;
  mockState.principal = admitted.principal;
}

/** Daemon `-32602` as the transports surface it (`rpcCode` + mapped string code). */
function invalidParams(message: string) {
  return Object.assign(new Error(message), {
    code: 'INVALID_PARAMS',
    rpcCode: -32602,
    data: { code: 'INVALID_PARAMS' },
  });
}

/** Transport-level failure (no `rpcCode`: the daemon's reply never arrived). */
function transportLoss() {
  return Object.assign(new Error('Request timed out'), { code: 'TRANSPORT_ERROR' });
}

/** PROTOCOL §5.9 `file.getAttachmentInfo` row for the placed fixture. */
const attachmentInfoRow = {
  attachmentId: 'att-uuid-1',
  fileName: 'notes.txt',
  mimeType: 'text/plain',
  size: 1024,
  uploadedAt: '2026-08-12T00:00:00Z',
  path: '.intent/attachments/notes.txt',
  exists: true,
};

const KEY = '3f2b6c1e-9d3a-4e7b-8a2c-5f1d0e9b7c64';

/** 5-minute per-call bound for chunk sends and commit (see context-api.ts). */
const UPLOAD_TRANSFER_TIMEOUT = { timeoutMs: 5 * 60 * 1000 };

/** Route the size probe (1-byte `file:read-chunk`) to a fixed file size. */
function mockSizeProbe(size: number) {
  invokeMock.mockImplementation(async (channel: string, params: { length?: number }) => {
    if (channel === 'file:read-chunk' && params.length === 1) {
      return { success: true, data: { content: 'AA==', bytesRead: 1, size } };
    }
    throw new Error(`unexpected invoke: ${channel}`);
  });
}

const placedResult = {
  ok: true,
  path: '.intent/attachments/notes.txt',
  fileName: 'notes.txt',
  size: 1024,
  attachmentId: 'att-uuid-1',
  mimeType: 'text/plain',
  uploadedAt: '2026-08-12T00:00:00Z',
};

beforeEach(() => {
  vi.clearAllMocks();
  mockState.daemonHealth = {
    hostLocality: null,
    transport: null,
    stats: null,
  };
  mockState.connections = undefined;
  mockState.workspaceEvents = undefined;
  mockState.principal = undefined;
});

describe('supportsIdempotentPlacementProtocol', () => {
  it(/* protocol-version-ok: gate threshold */ 'accepts 9.13+, rejects older and unknown', () => {
    expect(supportsIdempotentPlacementProtocol(parseProtocolVersion('9.13'))).toBe(true);
    expect(supportsIdempotentPlacementProtocol(parseProtocolVersion('9.14'))).toBe(true);
    expect(supportsIdempotentPlacementProtocol(parseProtocolVersion('10.0'))).toBe(true);
    expect(supportsIdempotentPlacementProtocol(parseProtocolVersion('9.12'))).toBe(false);
    expect(supportsIdempotentPlacementProtocol(parseProtocolVersion('9'))).toBe(false);
    expect(supportsIdempotentPlacementProtocol(parseProtocolVersion('8.20'))).toBe(false);
    expect(supportsIdempotentPlacementProtocol(parseProtocolVersion(undefined))).toBe(false);
    expect(supportsIdempotentPlacementProtocol(parseProtocolVersion(null))).toBe(false);
    expect(supportsIdempotentPlacementProtocol(parseProtocolVersion(''))).toBe(false);
    expect(supportsIdempotentPlacementProtocol(parseProtocolVersion('beta'))).toBe(false);
  });
});

describe('mintPlacementIdempotencyKey', () => {
  it('mints a fresh UUID per call against a daemon with keyed placement', () => {
    mockState.daemonHealth.stats = {
      protocolVersion: parseProtocolVersion(CURRENT_PROTOCOL_VERSION),
    };
    const a = mintPlacementIdempotencyKey();
    const b = mintPlacementIdempotencyKey();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(b).not.toBe(a);
  });

  it('mints nothing before the version is known or against an older daemon', () => {
    expect(mintPlacementIdempotencyKey()).toBeUndefined();
    mockState.daemonHealth.stats = { protocolVersion: parseProtocolVersion('9.12') }; // fixture-protocol-version: older daemon without keyed placement
    expect(mintPlacementIdempotencyKey()).toBeUndefined();
  });

  it('reuses the retained key against a daemon with keyed placement, drops it against one without', () => {
    mockState.daemonHealth.stats = {
      protocolVersion: parseProtocolVersion(CURRENT_PROTOCOL_VERSION),
    };
    expect(mintPlacementIdempotencyKey(KEY)).toBe(KEY);
    mockState.daemonHealth.stats = { protocolVersion: parseProtocolVersion('9.12') }; // fixture-protocol-version: older daemon without keyed placement
    expect(mintPlacementIdempotencyKey(KEY)).toBeUndefined();
  });
});

describe('recoverPlacementByKey', () => {
  it('resolves the key arm of file.getAttachmentInfo into a replayed placement result', async () => {
    backendRequestMock.mockResolvedValueOnce(attachmentInfoRow);

    const result = await recoverPlacementByKey('ws-1', KEY);

    expect(backendRequestMock).toHaveBeenCalledWith('file.getAttachmentInfo', {
      workspaceId: 'ws-1',
      idempotencyKey: KEY,
    });
    expect(result).toEqual({ ...placedResult, replayed: true });
  });

  it('resolves undefined when the key is unknown (placement never landed)', async () => {
    backendRequestMock.mockRejectedValueOnce(invalidParams('unknown idempotency key'));
    expect(await recoverPlacementByKey('ws-1', KEY)).toBeUndefined();
  });
});

describe('canUseHostFilePaths', () => {
  it('is true before any locality evidence (local sidecar default)', () => {
    expect(canUseHostFilePaths()).toBe(true);
  });

  it('honors the daemon-reported locality over the transport heuristic', () => {
    mockState.daemonHealth.hostLocality = 'remote';
    expect(canUseHostFilePaths()).toBe(false);
    mockState.daemonHealth.hostLocality = 'local';
    mockState.daemonHealth.transport = { mode: 'external-ws' };
    expect(canUseHostFilePaths()).toBe(true);
  });

  it('falls back to the transport mode before the first status poll', () => {
    mockState.daemonHealth.transport = { mode: 'external-ws' };
    expect(canUseHostFilePaths()).toBe(false);
  });

  it('is false for a local daemon that is an orchestrator', () => {
    mockState.daemonHealth.hostLocality = 'local';
    setBackendDaemonMode('orchestrator');
    expect(canUseHostFilePaths()).toBe(false);
  });

  it('is true for a local non-orchestrator daemon', () => {
    mockState.daemonHealth.hostLocality = 'local';
    setBackendDaemonMode('regular');
    expect(canUseHostFilePaths()).toBe(true);
  });
});

describe('placeAttachmentViaTransport', () => {
  it('uses the sourcePath arm against the local sidecar (no file read)', async () => {
    placeAttachmentMock.mockResolvedValueOnce(placedResult);

    const result = await placeAttachmentViaTransport('ws-1', 'notes.txt', {
      sourcePath: '/home/user/notes.txt',
      mimeType: 'text/plain',
    });

    expect(invokeMock).not.toHaveBeenCalled();
    expect(placeAttachmentMock).toHaveBeenCalledWith('ws-1', 'notes.txt', {
      sourcePath: '/home/user/notes.txt',
      mimeType: 'text/plain',
    });
    expect(result).toEqual(placedResult);
  });

  it('reads base64 bytes off the FE host and uses the data arm when remote (≤25MB)', async () => {
    mockState.daemonHealth.hostLocality = 'remote';
    invokeMock.mockImplementation(async (channel: string, params: { length?: number }) => {
      if (channel === 'file:read-chunk' && params.length === 1) {
        return { success: true, data: { content: 'AA==', bytesRead: 1, size: 5 } };
      }
      if (channel === 'file:read') {
        return { success: true, data: { content: 'aGVsbG8=' } };
      }
      throw new Error(`unexpected invoke: ${channel}`);
    });
    placeAttachmentMock.mockResolvedValueOnce(placedResult);

    await placeAttachmentViaTransport('ws-1', 'notes.txt', {
      sourcePath: '/home/user/notes.txt',
      mimeType: 'text/plain',
    });

    expect(invokeMock).toHaveBeenCalledWith('file:read', {
      path: '/home/user/notes.txt',
      encoding: 'base64',
      maxSize: MAX_REMOTE_ATTACHMENT_BYTES,
      truncateIfLarge: false,
    });
    expect(placeAttachmentMock).toHaveBeenCalledWith('ws-1', 'notes.txt', {
      data: 'aGVsbG8=',
      mimeType: 'text/plain',
    });
    expect(backendRequestMock).not.toHaveBeenCalled();
  });

  it('uploads bytes instead of sending sourcePath against a local orchestrator', async () => {
    mockState.daemonHealth.hostLocality = 'local';
    setBackendDaemonMode('orchestrator');
    invokeMock.mockImplementation(async (channel: string, params: { length?: number }) => {
      if (channel === 'file:read-chunk' && params.length === 1) {
        return { success: true, data: { content: 'AA==', bytesRead: 1, size: 5 } };
      }
      if (channel === 'file:read') {
        return { success: true, data: { content: 'aGVsbG8=' } };
      }
      throw new Error(`unexpected invoke: ${channel}`);
    });
    placeAttachmentMock.mockResolvedValueOnce(placedResult);

    await placeAttachmentViaTransport('ws-1', 'notes.txt', {
      sourcePath: '/home/user/notes.txt',
      mimeType: 'text/plain',
    });

    expect(invokeMock).toHaveBeenCalledWith('file:read', {
      path: '/home/user/notes.txt',
      encoding: 'base64',
      maxSize: MAX_REMOTE_ATTACHMENT_BYTES,
      truncateIfLarge: false,
    });
    expect(placeAttachmentMock).toHaveBeenCalledWith('ws-1', 'notes.txt', {
      data: 'aGVsbG8=',
      mimeType: 'text/plain',
    });
    expect(backendRequestMock).not.toHaveBeenCalled();
  });

  it('propagates the file read failure reason when remote', async () => {
    mockState.daemonHealth.hostLocality = 'remote';
    invokeMock.mockResolvedValue({
      success: false,
      error: { code: 'FILE_READ_FAILED', message: 'File not found' },
    });

    await expect(
      placeAttachmentViaTransport('ws-1', 'big.bin', { sourcePath: '/home/user/big.bin' }),
    ).rejects.toThrow('File not found');
    expect(placeAttachmentMock).not.toHaveBeenCalled();
  });

  it('rejects files over the 1 GiB daemon cap with a clear oversize error', async () => {
    mockState.daemonHealth.hostLocality = 'remote';
    mockSizeProbe(MAX_REMOTE_ATTACHMENT_TOTAL_BYTES + 1);

    await expect(
      placeAttachmentViaTransport('ws-1', 'huge.bin', { sourcePath: '/home/user/huge.bin' }),
    ).rejects.toThrow(/too large/);
    expect(placeAttachmentMock).not.toHaveBeenCalled();
    expect(backendRequestMock).not.toHaveBeenCalled();
  });
});

describe('placeAttachmentViaTransport — chunked upload (>25MB remote)', () => {
  const CHUNK = UPLOAD_CHUNK_BYTES;
  /** 2 full chunks + 1 partial → 3 chunks. */
  const FILE_SIZE = 2 * CHUNK + 1024;
  const SHA = 'a'.repeat(64);

  /** Wire up file:read-chunk (size probe + slices) and file:hash. */
  function mockChunkedIpc(size: number) {
    invokeMock.mockImplementation(
      async (channel: string, params: { offset?: number; length?: number }) => {
        if (channel === 'file:read-chunk') {
          if (params.length === 1) {
            return { success: true, data: { content: 'AA==', bytesRead: 1, size } };
          }
          const remaining = Math.max(0, size - (params.offset ?? 0));
          const bytesRead = Math.min(params.length ?? 0, remaining);
          return {
            success: true,
            data: { content: `b64-chunk-${(params.offset ?? 0) / CHUNK}`, bytesRead, size },
          };
        }
        if (channel === 'file:hash') {
          return { success: true, data: { sha256: SHA, size } };
        }
        throw new Error(`unexpected invoke: ${channel}`);
      },
    );
  }

  beforeEach(() => {
    mockState.daemonHealth.hostLocality = 'remote';
  });

  it('runs begin → sequential chunks → commit with exact wire shapes', async () => {
    mockChunkedIpc(FILE_SIZE);
    backendRequestMock.mockImplementation(async (method: string) => {
      if (method === 'file.attachmentUpload.begin') {
        return { uploadId: 'upload-1', maxChunkBytes: CHUNK };
      }
      if (method === 'file.attachmentUpload.chunk') {
        return { uploadId: 'upload-1', seq: 0, receivedBytes: 0 };
      }
      if (method === 'file.attachmentUpload.commit') {
        return { ...placedResult, fileName: 'big.bin', size: FILE_SIZE };
      }
      throw new Error(`unexpected method: ${method}`);
    });

    const result = await placeAttachmentViaTransport('ws-1', 'big.bin', {
      sourcePath: '/home/user/big.bin',
      mimeType: 'application/octet-stream',
    });

    // Exact wire shapes per PROTOCOL §5.9.
    expect(backendRequestMock).toHaveBeenNthCalledWith(1, 'file.attachmentUpload.begin', {
      workspaceId: 'ws-1',
      fileName: 'big.bin',
      sizeBytes: FILE_SIZE,
      sha256: SHA,
      mimeType: 'application/octet-stream',
    });
    expect(backendRequestMock).toHaveBeenNthCalledWith(
      2,
      'file.attachmentUpload.chunk',
      { workspaceId: 'ws-1', uploadId: 'upload-1', seq: 0, data: 'b64-chunk-0' },
      UPLOAD_TRANSFER_TIMEOUT,
    );
    expect(backendRequestMock).toHaveBeenNthCalledWith(
      3,
      'file.attachmentUpload.chunk',
      { workspaceId: 'ws-1', uploadId: 'upload-1', seq: 1, data: 'b64-chunk-1' },
      UPLOAD_TRANSFER_TIMEOUT,
    );
    expect(backendRequestMock).toHaveBeenNthCalledWith(
      4,
      'file.attachmentUpload.chunk',
      { workspaceId: 'ws-1', uploadId: 'upload-1', seq: 2, data: 'b64-chunk-2' },
      UPLOAD_TRANSFER_TIMEOUT,
    );
    expect(backendRequestMock).toHaveBeenNthCalledWith(
      5,
      'file.attachmentUpload.commit',
      { workspaceId: 'ws-1', uploadId: 'upload-1' },
      UPLOAD_TRANSFER_TIMEOUT,
    );
    expect(backendRequestMock).toHaveBeenCalledTimes(5);
    // The single-shot data arm was never used.
    expect(placeAttachmentMock).not.toHaveBeenCalled();
    expect(result.size).toBe(FILE_SIZE);

    // Chunk reads were sequential 16 MiB slices at the right offsets.
    const chunkReads = invokeMock.mock.calls.filter(
      ([channel, params]) => channel === 'file:read-chunk' && params.length !== 1,
    );
    expect(chunkReads.map(([, p]) => p)).toEqual([
      { path: '/home/user/big.bin', offset: 0, length: CHUNK },
      { path: '/home/user/big.bin', offset: CHUNK, length: CHUNK },
      { path: '/home/user/big.bin', offset: 2 * CHUNK, length: CHUNK },
    ]);
  });

  it('reports chunk-acknowledged progress fractions', async () => {
    mockChunkedIpc(FILE_SIZE);
    backendRequestMock.mockImplementation(async (method: string) => {
      if (method === 'file.attachmentUpload.begin') {
        return { uploadId: 'upload-1', maxChunkBytes: CHUNK };
      }
      if (method === 'file.attachmentUpload.commit') return placedResult;
      return { uploadId: 'upload-1' };
    });

    const fractions: number[] = [];
    await placeAttachmentViaTransport(
      'ws-1',
      'big.bin',
      { sourcePath: '/home/user/big.bin' },
      (fraction) => fractions.push(fraction),
    );

    expect(fractions).toEqual([1 / 3, 2 / 3, 1]);
  });

  it('aborts the session and rethrows the daemon reason when a chunk fails', async () => {
    mockChunkedIpc(FILE_SIZE);
    backendRequestMock.mockImplementation(async (method: string, params: { seq?: number }) => {
      if (method === 'file.attachmentUpload.begin') {
        return { uploadId: 'upload-1', maxChunkBytes: CHUNK };
      }
      if (method === 'file.attachmentUpload.chunk') {
        if (params.seq === 1) throw new Error('received bytes exceed the declared attachment size');
        return { uploadId: 'upload-1' };
      }
      if (method === 'file.attachmentUpload.abort') {
        return { uploadId: 'upload-1', aborted: true };
      }
      throw new Error(`unexpected method: ${method}`);
    });

    await expect(
      placeAttachmentViaTransport('ws-1', 'big.bin', { sourcePath: '/home/user/big.bin' }),
    ).rejects.toThrow('received bytes exceed the declared attachment size');

    expect(backendRequestMock).toHaveBeenCalledWith('file.attachmentUpload.abort', {
      workspaceId: 'ws-1',
      uploadId: 'upload-1',
    });
    const commitCalls = backendRequestMock.mock.calls.filter(
      ([m]) => m === 'file.attachmentUpload.commit',
    );
    expect(commitCalls).toHaveLength(0);
  });

  it('aborts on commit failure (e.g. checksum mismatch) and rethrows', async () => {
    mockChunkedIpc(FILE_SIZE);
    backendRequestMock.mockImplementation(async (method: string) => {
      if (method === 'file.attachmentUpload.begin') {
        return { uploadId: 'upload-1', maxChunkBytes: CHUNK };
      }
      if (method === 'file.attachmentUpload.chunk') return { uploadId: 'upload-1' };
      if (method === 'file.attachmentUpload.commit') {
        throw new Error('attachment checksum mismatch: expected sha256 aa, got bb');
      }
      if (method === 'file.attachmentUpload.abort') {
        return { uploadId: 'upload-1', aborted: true };
      }
      throw new Error(`unexpected method: ${method}`);
    });

    await expect(
      placeAttachmentViaTransport('ws-1', 'big.bin', { sourcePath: '/home/user/big.bin' }),
    ).rejects.toThrow('attachment checksum mismatch');
    expect(backendRequestMock).toHaveBeenCalledWith('file.attachmentUpload.abort', {
      workspaceId: 'ws-1',
      uploadId: 'upload-1',
    });
  });

  it('surfaces the original error even when the abort itself fails', async () => {
    mockChunkedIpc(FILE_SIZE);
    backendRequestMock.mockImplementation(async (method: string) => {
      if (method === 'file.attachmentUpload.begin') {
        return { uploadId: 'upload-1', maxChunkBytes: CHUNK };
      }
      if (method === 'file.attachmentUpload.chunk') throw new Error('daemon went away');
      if (method === 'file.attachmentUpload.abort') throw new Error('abort also failed');
      throw new Error(`unexpected method: ${method}`);
    });

    await expect(
      placeAttachmentViaTransport('ws-1', 'big.bin', { sourcePath: '/home/user/big.bin' }),
    ).rejects.toThrow('daemon went away');
  });

  it('cancels mid-upload on signal abort: no further chunks, no commit, session aborted', async () => {
    mockChunkedIpc(FILE_SIZE);
    const aborter = new AbortController();
    backendRequestMock.mockImplementation(async (method: string, params: { seq?: number }) => {
      if (method === 'file.attachmentUpload.begin') {
        return { uploadId: 'upload-1', maxChunkBytes: CHUNK };
      }
      if (method === 'file.attachmentUpload.chunk') {
        // User removes the pill while the first chunk is in flight.
        if (params.seq === 0) aborter.abort();
        return { uploadId: 'upload-1', seq: params.seq, receivedBytes: 0 };
      }
      if (method === 'file.attachmentUpload.abort') {
        return { uploadId: 'upload-1', aborted: true };
      }
      throw new Error(`unexpected method: ${method}`);
    });

    const rejection = placeAttachmentViaTransport(
      'ws-1',
      'big.bin',
      { sourcePath: '/home/user/big.bin' },
      undefined,
      aborter.signal,
    ).catch((error: unknown) => error);
    const error = await rejection;

    expect(isPlacementCancellation(error, aborter.signal)).toBe(true);
    const methods = backendRequestMock.mock.calls.map(([method]) => method);
    // Only chunk 0 was sent before the abort; the session was cleaned up.
    expect(
      methods.filter((methodName) => methodName === 'file.attachmentUpload.chunk'),
    ).toHaveLength(1);
    expect(methods).not.toContain('file.attachmentUpload.commit');
    expect(backendRequestMock).toHaveBeenCalledWith('file.attachmentUpload.abort', {
      workspaceId: 'ws-1',
      uploadId: 'upload-1',
    });
  });

  it('cancels before begin when the signal is already aborted (no session opened)', async () => {
    mockChunkedIpc(FILE_SIZE);
    const aborter = new AbortController();
    aborter.abort();

    const error = await placeAttachmentViaTransport(
      'ws-1',
      'big.bin',
      { sourcePath: '/home/user/big.bin' },
      undefined,
      aborter.signal,
    ).catch((caught: unknown) => caught);

    expect(isPlacementCancellation(error, aborter.signal)).toBe(true);
    expect(backendRequestMock).not.toHaveBeenCalled();
  });

  it('honors a smaller daemon maxChunkBytes from begin', async () => {
    const smallCap = 8 * 1024 * 1024;
    // 26 MB: over the 25MB single-shot threshold, split by the daemon's
    // smaller 8 MiB cap → 4 chunks (3 full + 1 partial).
    const size = 26 * 1024 * 1024;
    invokeMock.mockImplementation(
      async (channel: string, params: { offset?: number; length?: number }) => {
        if (channel === 'file:read-chunk') {
          if (params.length === 1) {
            return { success: true, data: { content: 'AA==', bytesRead: 1, size } };
          }
          return {
            success: true,
            data: { content: `b64-${params.offset}`, bytesRead: params.length, size },
          };
        }
        if (channel === 'file:hash') return { success: true, data: { sha256: SHA, size } };
        throw new Error(`unexpected invoke: ${channel}`);
      },
    );
    backendRequestMock.mockImplementation(async (method: string) => {
      if (method === 'file.attachmentUpload.begin') {
        return { uploadId: 'upload-2', maxChunkBytes: smallCap };
      }
      if (method === 'file.attachmentUpload.commit') return placedResult;
      return { uploadId: 'upload-2' };
    });

    await placeAttachmentViaTransport('ws-1', 'big.bin', {
      sourcePath: '/home/user/big.bin',
    });

    const chunkSends = backendRequestMock.mock.calls.filter(
      ([m]) => m === 'file.attachmentUpload.chunk',
    );
    expect(chunkSends).toHaveLength(4);
    const chunkReads = invokeMock.mock.calls.filter(
      ([channel, params]) => channel === 'file:read-chunk' && params.length !== 1,
    );
    expect(chunkReads.map(([, p]) => p.length)).toEqual([smallCap, smallCap, smallCap, smallCap]);
  });
});

describe('placeAttachmentViaTransport — idempotencyKey (keyed placement)', () => {
  beforeEach(() => {
    mockState.daemonHealth.stats = {
      protocolVersion: parseProtocolVersion(CURRENT_PROTOCOL_VERSION),
    };
  });

  it('threads the key onto the sourcePath arm (local sidecar)', async () => {
    placeAttachmentMock.mockResolvedValueOnce(placedResult);

    await placeAttachmentViaTransport('ws-1', 'notes.txt', {
      sourcePath: '/home/user/notes.txt',
      mimeType: 'text/plain',
      idempotencyKey: KEY,
    });

    expect(placeAttachmentMock).toHaveBeenCalledWith('ws-1', 'notes.txt', {
      sourcePath: '/home/user/notes.txt',
      mimeType: 'text/plain',
      idempotencyKey: KEY,
    });
    expect(backendRequestMock).not.toHaveBeenCalled();
  });

  it('sends no key when none was minted (older daemon — behavior unchanged)', async () => {
    mockState.daemonHealth.stats = { protocolVersion: parseProtocolVersion('9.12') }; // fixture-protocol-version: older daemon without keyed placement
    placeAttachmentMock.mockResolvedValueOnce(placedResult);

    await placeAttachmentViaTransport('ws-1', 'notes.txt', {
      sourcePath: '/home/user/notes.txt',
      mimeType: 'text/plain',
      idempotencyKey: mintPlacementIdempotencyKey(),
    });

    const [, , source] = placeAttachmentMock.mock.calls[0];
    expect(source).toEqual({ sourcePath: '/home/user/notes.txt', mimeType: 'text/plain' });
    expect('idempotencyKey' in source).toBe(false);
  });

  it('drops a key retained across a reconnect to a daemon without keyed placement (no key sent, no lookup)', async () => {
    // The item kept its key from a keyed-placement session; the daemon connected now lacks it.
    mockState.daemonHealth.stats = { protocolVersion: parseProtocolVersion('9.12') }; // fixture-protocol-version: older daemon without keyed placement
    placeAttachmentMock.mockRejectedValueOnce(transportLoss());

    await expect(
      placeAttachmentViaTransport('ws-1', 'notes.txt', {
        sourcePath: '/home/user/notes.txt',
        mimeType: 'text/plain',
        idempotencyKey: KEY,
      }),
    ).rejects.toThrow('Request timed out');

    expect(placeAttachmentMock).toHaveBeenCalledWith('ws-1', 'notes.txt', {
      sourcePath: '/home/user/notes.txt',
      mimeType: 'text/plain',
    });
    expect(backendRequestMock).not.toHaveBeenCalled();
  });

  it('passes a replayed result through untouched', async () => {
    placeAttachmentMock.mockResolvedValueOnce({ ...placedResult, replayed: true });

    const result = await placeAttachmentViaTransport('ws-1', 'notes.txt', {
      sourcePath: '/home/user/notes.txt',
      idempotencyKey: KEY,
    });

    expect(result.replayed).toBe(true);
    expect(result.attachmentId).toBe('att-uuid-1');
  });

  it('recovers a lost placeAttachment reply through the key lookup (one placement, original id)', async () => {
    // The daemon placed the file, but the reply never reached the client.
    placeAttachmentMock.mockRejectedValueOnce(transportLoss());
    backendRequestMock.mockResolvedValueOnce(attachmentInfoRow);

    const result = await placeAttachmentViaTransport('ws-1', 'notes.txt', {
      sourcePath: '/home/user/notes.txt',
      mimeType: 'text/plain',
      idempotencyKey: KEY,
    });

    expect(placeAttachmentMock).toHaveBeenCalledTimes(1);
    expect(backendRequestMock).toHaveBeenCalledTimes(1);
    expect(backendRequestMock).toHaveBeenCalledWith('file.getAttachmentInfo', {
      workspaceId: 'ws-1',
      idempotencyKey: KEY,
    });
    expect(result).toEqual({ ...placedResult, replayed: true });
  });

  it('surfaces the original transport failure when the key is unknown (nothing was placed)', async () => {
    placeAttachmentMock.mockRejectedValueOnce(transportLoss());
    backendRequestMock.mockRejectedValueOnce(invalidParams('unknown idempotency key'));

    await expect(
      placeAttachmentViaTransport('ws-1', 'notes.txt', {
        sourcePath: '/home/user/notes.txt',
        idempotencyKey: KEY,
      }),
    ).rejects.toThrow('Request timed out');
    expect(backendRequestMock).toHaveBeenCalledWith('file.getAttachmentInfo', {
      workspaceId: 'ws-1',
      idempotencyKey: KEY,
    });
  });

  it('does not look the key up after a daemon -32602 refusal', async () => {
    placeAttachmentMock.mockRejectedValueOnce(invalidParams('sourcePath is a directory'));

    await expect(
      placeAttachmentViaTransport('ws-1', 'notes.txt', {
        sourcePath: '/home/user/notes.txt',
        idempotencyKey: KEY,
      }),
    ).rejects.toThrow('sourcePath is a directory');
    expect(backendRequestMock).not.toHaveBeenCalled();
  });

  it('does not look the key up on an unkeyed failure', async () => {
    placeAttachmentMock.mockRejectedValueOnce(transportLoss());

    await expect(
      placeAttachmentViaTransport('ws-1', 'notes.txt', { sourcePath: '/home/user/notes.txt' }),
    ).rejects.toThrow('Request timed out');
    expect(backendRequestMock).not.toHaveBeenCalled();
  });

  it('threads the key onto the remote data arm and recovers its lost reply', async () => {
    mockState.daemonHealth.hostLocality = 'remote';
    invokeMock.mockImplementation(async (channel: string, params: { length?: number }) => {
      if (channel === 'file:read-chunk' && params.length === 1) {
        return { success: true, data: { content: 'AA==', bytesRead: 1, size: 5 } };
      }
      if (channel === 'file:read') return { success: true, data: { content: 'aGVsbG8=' } };
      throw new Error(`unexpected invoke: ${channel}`);
    });
    placeAttachmentMock.mockRejectedValueOnce(transportLoss());
    backendRequestMock.mockResolvedValueOnce(attachmentInfoRow);

    const result = await placeAttachmentViaTransport('ws-1', 'notes.txt', {
      sourcePath: '/home/user/notes.txt',
      mimeType: 'text/plain',
      idempotencyKey: KEY,
    });

    expect(placeAttachmentMock).toHaveBeenCalledWith('ws-1', 'notes.txt', {
      data: 'aGVsbG8=',
      mimeType: 'text/plain',
      idempotencyKey: KEY,
    });
    expect(placeAttachmentMock).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ ...placedResult, replayed: true });
  });
});

describe('placeAttachmentViaTransport — chunked upload with idempotencyKey (keyed placement)', () => {
  const CHUNK = UPLOAD_CHUNK_BYTES;
  const FILE_SIZE = 2 * CHUNK + 1024;
  const SHA = 'a'.repeat(64);
  const bigRow = { ...attachmentInfoRow, fileName: 'big.bin', size: FILE_SIZE };

  function mockChunkedIpc(size: number) {
    invokeMock.mockImplementation(
      async (channel: string, params: { offset?: number; length?: number }) => {
        if (channel === 'file:read-chunk') {
          if (params.length === 1) {
            return { success: true, data: { content: 'AA==', bytesRead: 1, size } };
          }
          return { success: true, data: { content: 'b64', bytesRead: params.length, size } };
        }
        if (channel === 'file:hash') return { success: true, data: { sha256: SHA, size } };
        throw new Error(`unexpected invoke: ${channel}`);
      },
    );
  }

  beforeEach(() => {
    mockState.daemonHealth.hostLocality = 'remote';
    mockState.daemonHealth.stats = {
      protocolVersion: parseProtocolVersion(CURRENT_PROTOCOL_VERSION),
    };
    mockChunkedIpc(FILE_SIZE);
  });

  it('threads the key onto begin (exact wire shape)', async () => {
    backendRequestMock.mockImplementation(async (method: string) => {
      if (method === 'file.attachmentUpload.begin') {
        return { uploadId: 'upload-1', maxChunkBytes: CHUNK };
      }
      if (method === 'file.attachmentUpload.commit') {
        return { ...placedResult, fileName: 'big.bin', size: FILE_SIZE };
      }
      return { uploadId: 'upload-1' };
    });

    await placeAttachmentViaTransport('ws-1', 'big.bin', {
      sourcePath: '/home/user/big.bin',
      mimeType: 'application/octet-stream',
      idempotencyKey: KEY,
    });

    expect(backendRequestMock).toHaveBeenNthCalledWith(1, 'file.attachmentUpload.begin', {
      workspaceId: 'ws-1',
      fileName: 'big.bin',
      sizeBytes: FILE_SIZE,
      sha256: SHA,
      mimeType: 'application/octet-stream',
      idempotencyKey: KEY,
    });
    const methods = backendRequestMock.mock.calls.map(([method]) => method);
    expect(methods).not.toContain('file.getAttachmentInfo');
  });

  it('recovers through the lookup when begin says the key is already committed (lost commit reply)', async () => {
    backendRequestMock.mockImplementation(async (method: string) => {
      if (method === 'file.attachmentUpload.begin') {
        throw invalidParams(
          `idempotencyKey "${KEY}" already committed; look it up via file.getAttachmentInfo { workspaceId, idempotencyKey }`,
        );
      }
      if (method === 'file.getAttachmentInfo') return bigRow;
      throw new Error(`unexpected method: ${method}`);
    });

    const result = await placeAttachmentViaTransport('ws-1', 'big.bin', {
      sourcePath: '/home/user/big.bin',
      idempotencyKey: KEY,
    });

    expect(backendRequestMock).toHaveBeenCalledWith('file.getAttachmentInfo', {
      workspaceId: 'ws-1',
      idempotencyKey: KEY,
    });
    const methods = backendRequestMock.mock.calls.map(([method]) => method);
    expect(methods).toEqual(['file.attachmentUpload.begin', 'file.getAttachmentInfo']);
    expect(result).toEqual({
      ...placedResult,
      fileName: 'big.bin',
      size: FILE_SIZE,
      replayed: true,
    });
  });

  it('rethrows other begin -32602 refusals without a lookup', async () => {
    backendRequestMock.mockImplementation(async (method: string) => {
      if (method === 'file.attachmentUpload.begin') {
        throw invalidParams('idempotencyKey already used with a different payload');
      }
      throw new Error(`unexpected method: ${method}`);
    });

    await expect(
      placeAttachmentViaTransport('ws-1', 'big.bin', {
        sourcePath: '/home/user/big.bin',
        idempotencyKey: KEY,
      }),
    ).rejects.toThrow('already used with a different payload');
    expect(backendRequestMock).toHaveBeenCalledTimes(1);
  });

  it('recovers a lost commit reply through the lookup without aborting the session', async () => {
    backendRequestMock.mockImplementation(async (method: string) => {
      if (method === 'file.attachmentUpload.begin') {
        return { uploadId: 'upload-1', maxChunkBytes: CHUNK };
      }
      if (method === 'file.attachmentUpload.chunk') return { uploadId: 'upload-1' };
      if (method === 'file.attachmentUpload.commit') throw transportLoss();
      if (method === 'file.getAttachmentInfo') return bigRow;
      throw new Error(`unexpected method: ${method}`);
    });

    const result = await placeAttachmentViaTransport('ws-1', 'big.bin', {
      sourcePath: '/home/user/big.bin',
      idempotencyKey: KEY,
    });

    const methods = backendRequestMock.mock.calls.map(([method]) => method);
    expect(methods.filter((name) => name === 'file.attachmentUpload.commit')).toHaveLength(1);
    expect(methods).toContain('file.getAttachmentInfo');
    expect(methods).not.toContain('file.attachmentUpload.abort');
    expect(result.attachmentId).toBe('att-uuid-1');
    expect(result.replayed).toBe(true);
  });

  it('aborts and rethrows a lost commit reply when the key resolves to nothing', async () => {
    backendRequestMock.mockImplementation(async (method: string) => {
      if (method === 'file.attachmentUpload.begin') {
        return { uploadId: 'upload-1', maxChunkBytes: CHUNK };
      }
      if (method === 'file.attachmentUpload.chunk') return { uploadId: 'upload-1' };
      if (method === 'file.attachmentUpload.commit') throw transportLoss();
      if (method === 'file.getAttachmentInfo') throw invalidParams('unknown idempotency key');
      if (method === 'file.attachmentUpload.abort') return { uploadId: 'upload-1', aborted: true };
      throw new Error(`unexpected method: ${method}`);
    });

    await expect(
      placeAttachmentViaTransport('ws-1', 'big.bin', {
        sourcePath: '/home/user/big.bin',
        idempotencyKey: KEY,
      }),
    ).rejects.toThrow('Request timed out');
    expect(backendRequestMock).toHaveBeenCalledWith('file.attachmentUpload.abort', {
      workspaceId: 'ws-1',
      uploadId: 'upload-1',
    });
  });

  it('does not look the key up after a chunk failure (nothing committed)', async () => {
    backendRequestMock.mockImplementation(async (method: string) => {
      if (method === 'file.attachmentUpload.begin') {
        return { uploadId: 'upload-1', maxChunkBytes: CHUNK };
      }
      if (method === 'file.attachmentUpload.chunk') throw transportLoss();
      if (method === 'file.attachmentUpload.abort') return { uploadId: 'upload-1', aborted: true };
      throw new Error(`unexpected method: ${method}`);
    });

    await expect(
      placeAttachmentViaTransport('ws-1', 'big.bin', {
        sourcePath: '/home/user/big.bin',
        idempotencyKey: KEY,
      }),
    ).rejects.toThrow('Request timed out');
    const methods = backendRequestMock.mock.calls.map(([method]) => method);
    expect(methods).not.toContain('file.getAttachmentInfo');
    expect(methods).toContain('file.attachmentUpload.abort');
  });
});

describe('extractPlacementErrorDetail', () => {
  it('prefers the structured error.data.detail', () => {
    const error = Object.assign(new Error('Internal error'), {
      data: { code: 'INTERNAL_ERROR', detail: 'sourcePath is a directory' },
    });
    expect(extractPlacementErrorDetail(error)).toBe('sourcePath is a directory');
  });

  it('falls back to a non-generic error message', () => {
    expect(extractPlacementErrorDetail(new Error('sourcePath does not exist'))).toBe(
      'sourcePath does not exist',
    );
  });

  it('returns undefined for the generic Internal error and non-errors', () => {
    expect(extractPlacementErrorDetail(new Error('Internal error'))).toBeUndefined();
    expect(extractPlacementErrorDetail(undefined)).toBeUndefined();
    expect(extractPlacementErrorDetail('boom')).toBeUndefined();
  });

  it('filters transport-generic fallback messages, not just the daemon -32603', () => {
    expect(extractPlacementErrorDetail(new Error('Backend request failed'))).toBeUndefined();
    expect(
      extractPlacementErrorDetail(new Error('file:read returned an unexpected response')),
    ).toBeUndefined();
    expect(extractPlacementErrorDetail(new Error('file:read failed'))).toBeUndefined();
  });
});
