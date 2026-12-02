/**
 * Wire-contract tests for the file IPC bridge seeder.
 *
 * Asserts each legacy `file:*` channel (a) forwards to the daemon filesystem
 * surface (`file.read` / `file.write` / `file.delete` / `file.rename`,
 * PROTOCOL §5.9, and `host.directoryStatus`, §5.14) with the exact params, and
 * (b) maps the daemon result back to the legacy envelope the call sites
 * (context-api, diff viewers, FilesPanel, the explorer CRUD, the file-explorer
 * route) already consume.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// FAKE transport only: the daemon bridge is mocked so no IPC ever fires.
vi.mock('$lib/client/live/backend-transport', async () =>
  (await import('../../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    backendRequest: vi.fn(),
  }),
);

import { backendRequest } from '$lib/client/live/backend-transport';
import { mockInvoke } from '$shared/ipc-mock-router';
import { IPC_CHANNELS } from '$shared/ipc-registry';

const mockedRequest = vi.mocked(backendRequest);

describe('file-bridge-seeder', () => {
  beforeAll(async () => {
    // Importing the seeder runs its `registerMockIpcHandler` side effects.
    await import('./file-bridge-seeder');
  });

  afterEach(() => vi.clearAllMocks());

  describe('file:read → file.read (§5.9)', () => {
    it('forwards workspaceId + path and folds the bare string into the double shape', async () => {
      mockedRequest.mockResolvedValueOnce('hello world');

      const result = await mockInvoke(IPC_CHANNELS.FILE.READ, {
        path: '/ws/src/x.ts',
        workspaceId: 'ws-1',
      });

      expect(mockedRequest).toHaveBeenCalledWith('file.read', {
        workspaceId: 'ws-1',
        path: '/ws/src/x.ts',
        maxBytes: 480_000,
      });
      expect(result).toEqual({
        success: true,
        content: 'hello world',
        data: { content: 'hello world', isBinary: false, truncated: false },
      });
    });

    it('returns the shaped missing-workspace error when workspaceId is omitted', async () => {
      const result = await mockInvoke(IPC_CHANNELS.FILE.READ, { path: '/ws/notes/a.md' });

      expect(result).toEqual({
        success: false,
        error: { code: 'NO_WORKSPACE', message: 'No workspace available for file.read' },
      });
      expect(mockedRequest).not.toHaveBeenCalled();
    });

    it('folds a daemon error into the legacy IpcResponse error object', async () => {
      mockedRequest.mockRejectedValueOnce(new Error('Access denied: path outside workspace'));

      const result = await mockInvoke(IPC_CHANNELS.FILE.READ, {
        path: '/etc/passwd',
        workspaceId: 'ws-1',
      });

      expect(result).toEqual({
        success: false,
        error: { code: 'FILE_READ_FAILED', message: 'Access denied: path outside workspace' },
      });
    });

    it('prefers the structured data.detail over a bare -32603 "Internal error" message', async () => {
      // BackendError shape (PROTOCOL §1.4): a -32603's message is the opaque
      // "Internal error"; the actionable reason rides in `data.detail`.
      const daemonError = Object.assign(new Error('Internal error'), {
        code: 'INTERNAL_ERROR',
        data: { code: 'INTERNAL_ERROR', detail: 'Access denied: path outside workspace' },
        rpcCode: -32603,
      });
      mockedRequest.mockRejectedValueOnce(daemonError);

      const result = await mockInvoke(IPC_CHANNELS.FILE.READ, {
        path: '/etc/passwd',
        workspaceId: 'ws-1',
      });

      expect(result).toEqual({
        success: false,
        error: { code: 'FILE_READ_FAILED', message: 'Access denied: path outside workspace' },
      });
    });
  });

  describe('file:read base64 → real preload bridge (remote attachment host read, monorepo#2495)', () => {
    const originalElectronAPI = (window as { electronAPI?: unknown }).electronAPI;

    afterEach(() => {
      (window as { electronAPI?: unknown }).electronAPI = originalElectronAPI;
    });

    it('forwards an encoding:base64 read verbatim to the preload bridge, never the daemon', async () => {
      // Regression (monorepo#2495): the remote-attachment data arm reads the
      // dragged file's bytes off the FE HOST via `file:read` with
      // `encoding: 'base64'`. Routing that to the daemon `file.read` fails
      // every ≤25MB remote attachment: the host path is outside the workspace
      // root, so the daemon answers -32603 "Internal error" (detail: "Access
      // denied: path outside workspace") — folded into the generic toast.
      const response = { success: true, data: { content: 'aGVsbG8=', isBinary: false } };
      const invokeSpy = vi.fn(async () => response);
      (window as { electronAPI?: unknown }).electronAPI = {
        versions: { electron: '35.0.0' },
        invoke: invokeSpy,
      };

      const request = {
        path: '/host/Downloads/notes.md',
        encoding: 'base64',
        maxSize: 25 * 1024 * 1024,
        truncateIfLarge: false,
      };
      const result = await mockInvoke(IPC_CHANNELS.FILE.READ, request);

      expect(invokeSpy).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS.FILE.READ, request);
      expect(result).toEqual(response);
      expect(mockedRequest).not.toHaveBeenCalled();
    });

    it('rejects a base64 read loudly on web (no native bridge)', async () => {
      (window as { electronAPI?: unknown }).electronAPI = undefined;

      await expect(
        mockInvoke(IPC_CHANNELS.FILE.READ, { path: '/host/notes.md', encoding: 'base64' }),
      ).rejects.toThrow(/requires the native Electron bridge/);
      expect(mockedRequest).not.toHaveBeenCalled();
    });

    it('keeps utf8 (default-encoding) reads on the daemon file.read', async () => {
      const invokeSpy = vi.fn();
      (window as { electronAPI?: unknown }).electronAPI = {
        versions: { electron: '35.0.0' },
        invoke: invokeSpy,
      };
      mockedRequest.mockResolvedValueOnce('text body');

      await mockInvoke(IPC_CHANNELS.FILE.READ, { path: '/ws/src/x.ts', workspaceId: 'ws-1' });

      expect(mockedRequest).toHaveBeenCalledWith('file.read', {
        workspaceId: 'ws-1',
        path: '/ws/src/x.ts',
        maxBytes: 480_000,
      });
      expect(invokeSpy).not.toHaveBeenCalled();
    });
  });

  describe('file:write → file.write (§5.9)', () => {
    it('forwards workspaceId + path + content and reports bytesWritten', async () => {
      mockedRequest.mockResolvedValueOnce({ ok: true, path: 'src/x.ts', size: 5 });

      const result = await mockInvoke(IPC_CHANNELS.FILE.WRITE, {
        path: '/ws/src/x.ts',
        content: 'hello',
        workspaceId: 'ws-1',
      });

      expect(mockedRequest).toHaveBeenCalledWith('file.write', {
        workspaceId: 'ws-1',
        path: '/ws/src/x.ts',
        content: 'hello',
      });
      expect(result).toEqual({ success: true, data: { bytesWritten: 5 } });
    });

    it('rejects base64 (binary) writes shaped, without touching the wire', async () => {
      const result = (await mockInvoke(IPC_CHANNELS.FILE.WRITE, {
        path: '/ws/img.png',
        content: 'aGVsbG8=',
        encoding: 'base64',
        workspaceId: 'ws-1',
      })) as { success: boolean; error: { code: string } };

      expect(result.success).toBe(false);
      expect(result.error.code).toBe('UNSUPPORTED_ENCODING');
      expect(mockedRequest).not.toHaveBeenCalled();
    });

    it('returns the shaped missing-workspace error when workspaceId is omitted', async () => {
      const result = await mockInvoke(IPC_CHANNELS.FILE.WRITE, {
        path: '/ws/x.ts',
        content: 'hello',
      });

      expect(result).toEqual({
        success: false,
        error: { code: 'NO_WORKSPACE', message: 'No workspace available for file.write' },
      });
      expect(mockedRequest).not.toHaveBeenCalled();
    });
  });

  describe('file:open / file:save (file-explorer route)', () => {
    it('open reads via file.read and returns top-level content', async () => {
      mockedRequest.mockResolvedValueOnce('file body');

      const result = await mockInvoke('file:open', {
        path: '/ws/readme.md',
        workspaceId: 'ws-1',
      });

      expect(mockedRequest).toHaveBeenCalledWith('file.read', {
        workspaceId: 'ws-1',
        path: '/ws/readme.md',
        maxBytes: 480_000,
      });
      expect(result).toEqual({ success: true, content: 'file body' });
    });

    it('save maps filePath → file.write path', async () => {
      mockedRequest.mockResolvedValueOnce({ ok: true });

      const result = await mockInvoke('file:save', {
        filePath: '/ws/readme.md',
        content: 'updated',
        workspaceId: 'ws-1',
      });

      expect(mockedRequest).toHaveBeenCalledWith('file.write', {
        workspaceId: 'ws-1',
        path: '/ws/readme.md',
        content: 'updated',
      });
      expect(result).toEqual({ success: true });
    });

    it('returns the established string error when workspaceId is omitted', async () => {
      const result = await mockInvoke('file:open', { path: '/ws/readme.md' });
      expect(result).toEqual({ success: false, error: 'No workspace available for file.read' });
      expect(mockedRequest).not.toHaveBeenCalled();
    });

    it('requires workspaceId for file:save', async () => {
      const result = await mockInvoke('file:save', {
        filePath: '/ws/readme.md',
        content: 'updated',
      });
      expect(result).toEqual({ success: false, error: 'No workspace available for file.write' });
      expect(mockedRequest).not.toHaveBeenCalled();
    });
  });

  describe('file:exists → host.directoryStatus (§5.14)', () => {
    it('maps the host existence probe into the legacy double shape', async () => {
      mockedRequest.mockResolvedValueOnce({ exists: true, isDirectory: false });

      const result = await mockInvoke(IPC_CHANNELS.FILE.EXISTS, { path: '/ws/src/x.ts' });

      expect(mockedRequest).toHaveBeenCalledWith('host.directoryStatus', {
        path: '/ws/src/x.ts',
      });
      expect(result).toEqual({ success: true, exists: true, data: true });
    });

    it('folds a transport throw into exists:false', async () => {
      mockedRequest.mockRejectedValueOnce(new Error('daemon unavailable'));

      const result = await mockInvoke(IPC_CHANNELS.FILE.EXISTS, { path: '/ws/x' });

      expect(result).toEqual({ success: false, exists: false, error: 'daemon unavailable' });
    });
  });

  describe('file:delete → file.delete (§5.9)', () => {
    it('forwards workspaceId + path and returns the legacy success envelope', async () => {
      mockedRequest.mockResolvedValueOnce({ ok: true, path: '/ws/x', deleted: true });

      const result = await mockInvoke(IPC_CHANNELS.FILE.DELETE, {
        path: '/ws/x',
        workspaceId: 'ws-1',
      });

      expect(mockedRequest).toHaveBeenCalledWith('file.delete', {
        workspaceId: 'ws-1',
        path: '/ws/x',
      });
      expect(result).toEqual({ success: true, data: undefined });
    });

    it('folds a daemon error into the legacy string error', async () => {
      mockedRequest.mockRejectedValueOnce(new Error('No such file'));

      const result = await mockInvoke(IPC_CHANNELS.FILE.DELETE, {
        path: '/ws/missing',
        workspaceId: 'ws-1',
      });

      expect(result).toEqual({ success: false, error: 'No such file' });
    });

    it('requires workspaceId', async () => {
      const result = await mockInvoke(IPC_CHANNELS.FILE.DELETE, { path: '/ws/x' });
      expect(result).toEqual({ success: false, error: 'No workspace available for file.delete' });
      expect(mockedRequest).not.toHaveBeenCalled();
    });
  });

  describe('file:move → file.rename (§5.9)', () => {
    it('forwards oldPath/newPath with the explicit workspace', async () => {
      mockedRequest.mockResolvedValueOnce({ ok: true, oldPath: '/ws/a', newPath: '/ws/b' });

      const result = await mockInvoke(IPC_CHANNELS.FILE.MOVE, {
        oldPath: '/ws/a',
        newPath: '/ws/b',
        workspaceId: 'ws-1',
      });

      expect(mockedRequest).toHaveBeenCalledWith('file.rename', {
        workspaceId: 'ws-1',
        oldPath: '/ws/a',
        newPath: '/ws/b',
      });
      expect(result).toEqual({ success: true, data: undefined });
    });

    it('requires workspaceId', async () => {
      const result = await mockInvoke(IPC_CHANNELS.FILE.MOVE, {
        oldPath: '/ws/a',
        newPath: '/ws/b',
      });
      expect(result).toEqual({ success: false, error: 'No workspace available for file.rename' });
      expect(mockedRequest).not.toHaveBeenCalled();
    });
  });

  describe('file:copy → file.read + file.write compose', () => {
    it('reads the source then writes the destination and reports a file copy', async () => {
      mockedRequest.mockResolvedValueOnce('source body');
      mockedRequest.mockResolvedValueOnce({ ok: true });

      const result = await mockInvoke(IPC_CHANNELS.FILE.COPY, {
        sourcePath: '/ws/a.txt',
        destinationPath: '/ws/b.txt',
        workspaceId: 'ws-1',
      });

      expect(mockedRequest).toHaveBeenNthCalledWith(1, 'file.read', {
        workspaceId: 'ws-1',
        path: '/ws/a.txt',
        maxBytes: 480_000,
      });
      expect(mockedRequest).toHaveBeenNthCalledWith(2, 'file.write', {
        workspaceId: 'ws-1',
        path: '/ws/b.txt',
        content: 'source body',
      });
      expect(result).toEqual({ success: true, data: { isDirectory: false } });
    });

    it('folds an unreadable (e.g. directory) source into the legacy string error', async () => {
      mockedRequest.mockRejectedValueOnce(new Error('Is a directory (os error 21)'));

      const result = await mockInvoke(IPC_CHANNELS.FILE.COPY, {
        sourcePath: '/ws/dir',
        destinationPath: '/ws/dir-copy',
        workspaceId: 'ws-1',
      });

      expect(result).toEqual({ success: false, error: 'Is a directory (os error 21)' });
      expect(mockedRequest).toHaveBeenCalledTimes(1);
    });

    it('requires workspaceId', async () => {
      const result = await mockInvoke(IPC_CHANNELS.FILE.COPY, {
        sourcePath: '/ws/a.txt',
        destinationPath: '/ws/b.txt',
      });
      expect(result).toEqual({
        success: false,
        error: 'No workspace available for file.read/write',
      });
      expect(mockedRequest).not.toHaveBeenCalled();
    });
  });

  describe('file:download → real preload bridge (native save dialog)', () => {
    const originalElectronAPI = (window as { electronAPI?: unknown }).electronAPI;

    afterEach(() => {
      (window as { electronAPI?: unknown }).electronAPI = originalElectronAPI;
    });

    it('forwards verbatim to the real preload bridge on electron and returns its response', async () => {
      const invokeSpy = vi.fn(async () => ({ success: true, data: { filePath: '/dl/x.zip' } }));
      (window as { electronAPI?: unknown }).electronAPI = {
        versions: { electron: '35.0.0' },
        invoke: invokeSpy,
      };

      const result = await mockInvoke(IPC_CHANNELS.FILE.DOWNLOAD, { path: '/ws/dir' });

      expect(invokeSpy).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS.FILE.DOWNLOAD, {
        path: '/ws/dir',
      });
      expect(result).toEqual({ success: true, data: { filePath: '/dl/x.zip' } });
      expect(mockedRequest).not.toHaveBeenCalled();
    });

    it('rejects loudly on web (no native bridge) instead of folding to a fake success', async () => {
      (window as { electronAPI?: unknown }).electronAPI = undefined;

      await expect(mockInvoke(IPC_CHANNELS.FILE.DOWNLOAD, { path: '/ws/a.txt' })).rejects.toThrow(
        /requires the native Electron bridge/,
      );
    });

    it('forwards file:download-attachment verbatim to the preload bridge', async () => {
      const invokeSpy = vi.fn(async () => ({ success: true, data: { filePath: '/dl/a.zip' } }));
      (window as { electronAPI?: unknown }).electronAPI = {
        versions: { electron: '35.0.0' },
        invoke: invokeSpy,
      };
      const arg = { workspaceId: 'ws-1', path: '.intent/attachments/a.zip', fileName: 'a.zip' };

      const result = await mockInvoke(IPC_CHANNELS.FILE.DOWNLOAD_ATTACHMENT, arg);

      expect(invokeSpy).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS.FILE.DOWNLOAD_ATTACHMENT, arg);
      expect(result).toEqual({ success: true, data: { filePath: '/dl/a.zip' } });
      expect(mockedRequest).not.toHaveBeenCalled();
    });

    it('rejects file:download-attachment loudly on web (no native bridge)', async () => {
      (window as { electronAPI?: unknown }).electronAPI = undefined;

      await expect(
        mockInvoke(IPC_CHANNELS.FILE.DOWNLOAD_ATTACHMENT, {
          workspaceId: 'ws-1',
          path: '.intent/attachments/a.zip',
          fileName: 'a.zip',
        }),
      ).rejects.toThrow(/requires the native Electron bridge/);
    });
  });

  describe('file:read-chunk / file:hash → real preload bridge (chunked upload host reads)', () => {
    const originalElectronAPI = (window as { electronAPI?: unknown }).electronAPI;

    afterEach(() => {
      (window as { electronAPI?: unknown }).electronAPI = originalElectronAPI;
    });

    it('forwards file:read-chunk verbatim to the preload bridge and returns its response', async () => {
      const response = {
        success: true,
        data: { content: 'aGVsbG8=', bytesRead: 5, size: 42 },
      };
      const invokeSpy = vi.fn(async () => response);
      (window as { electronAPI?: unknown }).electronAPI = {
        versions: { electron: '35.0.0' },
        invoke: invokeSpy,
      };

      const result = await mockInvoke(IPC_CHANNELS.FILE.READ_CHUNK, {
        path: '/host/big.bin',
        offset: 0,
        length: 5,
      });

      expect(invokeSpy).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS.FILE.READ_CHUNK, {
        path: '/host/big.bin',
        offset: 0,
        length: 5,
      });
      expect(result).toEqual(response);
      expect(mockedRequest).not.toHaveBeenCalled();
    });

    it('forwards file:hash verbatim to the preload bridge and returns its response', async () => {
      const response = { success: true, data: { sha256: 'ab'.repeat(32), size: 42 } };
      const invokeSpy = vi.fn(async () => response);
      (window as { electronAPI?: unknown }).electronAPI = {
        versions: { electron: '35.0.0' },
        invoke: invokeSpy,
      };

      const result = await mockInvoke(IPC_CHANNELS.FILE.HASH, { path: '/host/big.bin' });

      expect(invokeSpy).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS.FILE.HASH, {
        path: '/host/big.bin',
      });
      expect(result).toEqual(response);
      expect(mockedRequest).not.toHaveBeenCalled();
    });

    it('rejects loudly on web (no native bridge) for both channels', async () => {
      (window as { electronAPI?: unknown }).electronAPI = undefined;

      await expect(
        mockInvoke(IPC_CHANNELS.FILE.READ_CHUNK, { path: '/host/a.bin', offset: 0, length: 1 }),
      ).rejects.toThrow(/requires the native Electron bridge/);
      await expect(mockInvoke(IPC_CHANNELS.FILE.HASH, { path: '/host/a.bin' })).rejects.toThrow(
        /requires the native Electron bridge/,
      );
    });
  });
});
