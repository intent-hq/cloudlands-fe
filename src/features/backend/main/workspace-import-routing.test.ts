/**
 * "Import Workspace from File…" end to end through the main process: the IPC
 * handler, the real import relay and the real transfer-connection pool. On a
 * remote backend, each `workspace.import.chunk` (up to ~21 MiB of base64) must
 * ride its own transfer connection so it never blocks the window's main
 * connection and its heartbeat; the control calls stay on the main client.
 * The local UDS socket keeps everything.
 */
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ipcMain } from 'electron';
import { IPC_CHANNELS } from '$shared/ipc-registry';
import type { BackendConnectionConfig } from './backend-connection';
import { JsonRpcClient } from './json-rpc-client';
import {
  __resetTransferConnectionsForTesting,
  __setTransferClientFactoryForTesting,
} from './transfer-connections';

const getBackendClientForIpcEvent = vi.fn();
vi.mock('./backend.ipc', () => ({
  getBackendClientForIpcEvent: (event: unknown) => getBackendClientForIpcEvent(event),
}));

const showOpenDialog = vi.fn();
vi.mock('../../../main/file-dialogs', () => ({
  showOpenDialog: (...args: unknown[]) => showOpenDialog(...args),
}));

// The archive parser has its own real-ZIP coverage in workspace-import-relay.test.ts.
vi.mock('./zip-manifest', () => ({
  readZipManifest: vi.fn(async () => ({ formatVersion: 1, workspaceId: 'ws-1' })),
}));

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  BrowserWindow: { getAllWindows: vi.fn(() => []), getFocusedWindow: vi.fn(() => null) },
  webContents: { fromId: vi.fn(() => ({ isDestroyed: () => false })) },
}));

const ARCHIVE = Buffer.from('0123456789');
const MAX_CHUNK_BYTES = 4;
const wssConfig: BackendConnectionConfig = {
  transport: 'wss',
  host: 'remote.example',
  port: 5181,
  token: 'test-token',
};
const udsConfig: BackendConnectionConfig = { transport: 'uds', socketPath: '/tmp/intentd.sock' };

/** A daemon socket that answers every request frame with an empty result. */
class AnsweringSocket extends EventEmitter {
  frames: Array<{ id: number; method: string; params: { seq?: number } }> = [];
  destroyed = false;

  write(data: string): boolean {
    for (const line of data.split('\n').filter(Boolean)) {
      const frame = JSON.parse(line);
      this.frames.push(frame);
      queueMicrotask(() =>
        this.emit(
          'data',
          Buffer.from(`${JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: {} })}\n`),
        ),
      );
    }
    return true;
  }

  destroy(): void {
    this.destroyed = true;
  }
}

function installTransferSockets(): AnsweringSocket[] {
  const sockets: AnsweringSocket[] = [];
  __setTransferClientFactoryForTesting(
    (config) =>
      new JsonRpcClient({
        config,
        socketFactory: () => {
          const socket = new AnsweringSocket();
          sockets.push(socket);
          queueMicrotask(() => socket.emit('connect'));
          return socket as unknown as Duplex;
        },
        heartbeatIntervalMs: 0,
        requestTimeoutMs: 1000,
      }),
  );
  return sockets;
}

function mainClient(config: BackendConnectionConfig) {
  return {
    getConfig: () => config,
    on: vi.fn(),
    off: vi.fn(),
    request: vi.fn(async (method: string, _params?: unknown, _options?: unknown) => {
      if (method === 'workspace.import.begin') {
        return { importId: 'imp-1', maxChunkBytes: MAX_CHUNK_BYTES };
      }
      if (method === 'workspace.import.commit') return { workspace: { id: 'ws-new' } };
      return {};
    }),
  };
}

async function importStartHandler(): Promise<Function> {
  const mod = await import('./workspace-import.ipc');
  mod.registerWorkspaceImportHandlers();
  const calls = (ipcMain.handle as any).mock.calls as Array<[string, Function]>;
  return calls.find(([channel]) => channel === IPC_CHANNELS.TRANSFER.IMPORT_START)![1];
}

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'import-routing-'));
  const archivePath = path.join(dir, 'workspace.zip');
  await writeFile(archivePath, ARCHIVE);
  showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [archivePath] });
});

afterEach(async () => {
  __resetTransferConnectionsForTesting();
  __setTransferClientFactoryForTesting(null);
  await rm(dir, { recursive: true, force: true });
});

describe('Import Workspace from File — chunk routing', () => {
  it('sends each chunk on its own transfer connection on a remote backend', async () => {
    const sockets = installTransferSockets();
    const main = mainClient(wssConfig);
    getBackendClientForIpcEvent.mockReturnValue({ client: main, backendId: 'remote-1' });

    const result = await (await importStartHandler())({ sender: { id: 7 } }, {});

    expect(result).toMatchObject({ success: true, workspaceId: 'ws-new' });
    expect(main.request.mock.calls.map(([method]) => method)).toEqual([
      'workspace.import.begin',
      'workspace.import.commit',
    ]);
    expect(sockets).toHaveLength(3);
    const chunkFrames = sockets.flatMap((socket) => socket.frames);
    expect(chunkFrames.map((frame) => [frame.method, frame.params.seq])).toEqual([
      ['workspace.import.chunk', 0],
      ['workspace.import.chunk', 1],
      ['workspace.import.chunk', 2],
    ]);
    expect(sockets.every((socket) => socket.destroyed)).toBe(true);
  });

  it('keeps every import call on the local socket', async () => {
    const sockets = installTransferSockets();
    const main = mainClient(udsConfig);
    getBackendClientForIpcEvent.mockReturnValue({ client: main, backendId: 'local' });

    const result = await (await importStartHandler())({ sender: { id: 7 } }, {});

    expect(result).toMatchObject({ success: true, workspaceId: 'ws-new' });
    expect(main.request.mock.calls.map(([method]) => method)).toEqual([
      'workspace.import.begin',
      'workspace.import.chunk',
      'workspace.import.chunk',
      'workspace.import.chunk',
      'workspace.import.commit',
    ]);
    expect(sockets).toHaveLength(0);
  });
});
