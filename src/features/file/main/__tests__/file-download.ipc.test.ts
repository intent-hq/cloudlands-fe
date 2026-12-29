import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, Function>(),
  showSaveDialog: vi.fn(),
  openPath: vi.fn(),
  isIntentOs: vi.fn(() => false),
  stat: vi.fn(),
  realpath: vi.fn(),
  copyFile: vi.fn(),
  writeFile: vi.fn(),
  open: vi.fn(),
  unlink: vi.fn(),
  mkdtemp: vi.fn(),
  rm: vi.fn(),
  renameWithRetry: vi.fn(),
  createZipFromPaths: vi.fn(),
  backendRequest: vi.fn(),
  getBackendClientForIpcEvent: vi.fn(),
  getConfig: vi.fn(),
  shouldUseTransferConnection: vi.fn(),
  withTransferConnection: vi.fn(),
}));

vi.mock('electron', () => ({
  BrowserWindow: vi.fn(),
  ipcMain: {
    handle: vi.fn((channel: string, handler: Function) => {
      mocks.handlers.set(channel, handler);
    }),
  },
  dialog: {
    showSaveDialog: mocks.showSaveDialog,
  },
  shell: {
    openPath: mocks.openPath,
  },
}));

vi.mock('../../../../shared/intent-os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../shared/intent-os')>()),
  isIntentOs: mocks.isIntentOs,
}));

vi.mock('fs', () => ({
  default: {
    promises: {
      stat: mocks.stat,
      realpath: mocks.realpath,
      copyFile: mocks.copyFile,
      writeFile: mocks.writeFile,
      open: mocks.open,
      unlink: mocks.unlink,
      mkdtemp: mocks.mkdtemp,
      rm: mocks.rm,
    },
  },
  promises: {
    stat: mocks.stat,
    realpath: mocks.realpath,
    copyFile: mocks.copyFile,
    writeFile: mocks.writeFile,
    open: mocks.open,
    unlink: mocks.unlink,
    mkdtemp: mocks.mkdtemp,
    rm: mocks.rm,
  },
}));

vi.mock('../../../backend/main/backend.ipc', () => ({
  getBackendClientForIpcEvent: mocks.getBackendClientForIpcEvent,
  getBackendClient: () => ({
    request: mocks.backendRequest,
    getConfig: mocks.getConfig,
  }),
}));

vi.mock('../../../backend/main/transfer-connections', () => ({
  shouldUseTransferConnection: mocks.shouldUseTransferConnection,
  withTransferConnection: mocks.withTransferConnection,
}));

vi.mock('../../../system/main/system.ipc', () => ({
  sendToWorkspaceWindows: vi.fn(),
}));

vi.mock('../../../../shared/main/file-sync-utils', () => ({
  renameWithRetry: mocks.renameWithRetry,
}));

vi.mock('../../../debug-export/main/zip-utils', () => ({
  createZipFromPaths: mocks.createZipFromPaths,
}));

import { IPC_CHANNELS } from '../../../../shared/ipc-registry';
import { CURRENT_PROTOCOL_VERSION } from '../../../../test/current-protocol-version';
import { setupFileIPC } from '../file.ipc';

function getDownloadHandler(): Function {
  setupFileIPC();
  const handler = mocks.handlers.get(IPC_CHANNELS.FILE.DOWNLOAD);
  expect(handler).toBeDefined();
  return handler as Function;
}

describe('file:download IPC handler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handlers.clear();
    mocks.copyFile.mockResolvedValue(undefined);
    mocks.createZipFromPaths.mockResolvedValue(undefined);
  });

  it('copies a regular file to the chosen location', async () => {
    mocks.stat.mockResolvedValue({ isDirectory: () => false });
    mocks.showSaveDialog.mockResolvedValue({ filePath: '/dest/report.txt', canceled: false });

    const result = await getDownloadHandler()({}, { path: '/src/docs/report.txt' });

    expect(mocks.showSaveDialog).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: 'report.txt' }),
    );
    expect(mocks.copyFile).toHaveBeenCalledWith('/src/docs/report.txt', '/dest/report.txt');
    expect(result).toEqual({ success: true, data: { filePath: '/dest/report.txt' } });
  });

  it('zips a directory with entries prefixed by the folder name', async () => {
    mocks.stat.mockResolvedValue({ isDirectory: () => true });
    mocks.showSaveDialog.mockResolvedValue({ filePath: '/dest/myfolder.zip', canceled: false });

    const result = await getDownloadHandler()({}, { path: '/src/myfolder' });

    expect(mocks.showSaveDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: 'myfolder.zip',
        filters: [expect.objectContaining({ extensions: ['zip'] })],
      }),
    );
    expect(mocks.createZipFromPaths).toHaveBeenCalledWith(
      '/src/myfolder',
      '/dest/myfolder.zip',
      'myfolder',
    );
    expect(result).toEqual({ success: true, data: { filePath: '/dest/myfolder.zip' } });
  });

  it('returns canceled when the save dialog is dismissed', async () => {
    mocks.stat.mockResolvedValue({ isDirectory: () => false });
    mocks.showSaveDialog.mockResolvedValue({ filePath: undefined, canceled: true });

    const result = await getDownloadHandler()({}, { path: '/src/docs/report.txt' });

    expect(result).toEqual({ success: false, canceled: true });
    expect(mocks.copyFile).not.toHaveBeenCalled();
  });

  it('returns a NOT_FOUND error for a nonexistent path', async () => {
    mocks.stat.mockRejectedValue(new Error('ENOENT'));

    const result = await getDownloadHandler()({}, { path: '/src/missing.txt' });

    expect(result).toEqual({
      success: false,
      error: {
        code: 'NOT_FOUND',
        message: expect.stringContaining('/src/missing.txt'),
      },
    });
    expect(mocks.showSaveDialog).not.toHaveBeenCalled();
  });

  it('returns a localized DOWNLOAD_FAILED error when the copy fails', async () => {
    mocks.stat.mockResolvedValue({ isDirectory: () => false });
    mocks.showSaveDialog.mockResolvedValue({ filePath: '/dest/report.txt', canceled: false });
    mocks.copyFile.mockRejectedValue(new Error('disk full'));

    const result = await getDownloadHandler()({}, { path: '/src/docs/report.txt' });

    expect(result).toEqual({
      success: false,
      error: {
        code: 'DOWNLOAD_FAILED',
        message: expect.stringContaining('/src/docs/report.txt'),
      },
    });
    // The raw error message is logged in the main process, not surfaced.
    expect(result.error.message).not.toContain('disk full');
  });
});

function getDownloadAttachmentHandler(): Function {
  setupFileIPC();
  const handler = mocks.handlers.get(IPC_CHANNELS.FILE.DOWNLOAD_ATTACHMENT);
  expect(handler).toBeDefined();
  return handler as Function;
}

describe('file:download-attachment IPC handler', () => {
  const request = {
    workspaceId: 'ws-1',
    path: '.intent/attachments/photo.png',
    fileName: 'photo.png',
  };
  const TEMP_PATH_RE = /^\/dest\/photo\.png\.\d+-[a-z0-9]+\.tmp$/;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handlers.clear();
    mocks.copyFile.mockResolvedValue(undefined);
    mocks.unlink.mockResolvedValue(undefined);
    mocks.renameWithRetry.mockResolvedValue(undefined);
    mocks.getConfig.mockReturnValue({ transport: 'uds', socketPath: '/tmp/i.sock' });
    mocks.shouldUseTransferConnection.mockReturnValue(false);
    mocks.getBackendClientForIpcEvent.mockReturnValue({
      backendId: 'local',
      client: { request: mocks.backendRequest, getConfig: mocks.getConfig },
    });
  });

  it('local UDS: preserves the local disk copy fast path even when file.readChunk routes over transfer connections', async () => {
    mocks.getConfig.mockReturnValue({ transport: 'uds', socketPath: '/tmp/intentd.sock' });
    mocks.shouldUseTransferConnection.mockReturnValue(true);
    mocks.showSaveDialog.mockResolvedValue({ filePath: '/dest/photo.png', canceled: false });
    mocks.backendRequest.mockResolvedValue({
      workspace: { worktreePath: '/home/u/worktrees/ws-1' },
    });

    const result = await getDownloadAttachmentHandler()({}, request);

    expect(mocks.copyFile).toHaveBeenCalledWith(
      '/home/u/worktrees/ws-1/.intent/attachments/photo.png',
      expect.stringMatching(TEMP_PATH_RE),
    );
    expect(mocks.withTransferConnection).not.toHaveBeenCalled();
    expect(result).toEqual({ success: true, data: { filePath: '/dest/photo.png' } });
  });

  it('local backend: copies from the workspace root resolved via workspace.get', async () => {
    mocks.showSaveDialog.mockResolvedValue({ filePath: '/dest/photo.png', canceled: false });
    mocks.backendRequest.mockResolvedValue({ workspace: { path: '/home/u/proj' } });

    const result = await getDownloadAttachmentHandler()({}, request);

    expect(mocks.showSaveDialog).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: 'photo.png' }),
    );
    expect(mocks.backendRequest).toHaveBeenCalledWith('workspace.get', { workspaceId: 'ws-1' });
    expect(mocks.copyFile).toHaveBeenCalledWith(
      '/home/u/proj/.intent/attachments/photo.png',
      expect.stringMatching(TEMP_PATH_RE),
    );
    const stagedPath = mocks.copyFile.mock.calls[0]?.[1];
    expect(mocks.renameWithRetry).toHaveBeenCalledWith(stagedPath, '/dest/photo.png');
    expect(result).toEqual({ success: true, data: { filePath: '/dest/photo.png' } });
    expect(mocks.withTransferConnection).not.toHaveBeenCalled();
  });

  it('local backend: prefers the worktree path over the workspace path', async () => {
    mocks.showSaveDialog.mockResolvedValue({ filePath: '/dest/photo.png', canceled: false });
    mocks.backendRequest.mockResolvedValue({
      workspace: { path: '/home/u/proj', worktreePath: '/home/u/worktrees/ws-1' },
    });

    await getDownloadAttachmentHandler()({}, request);

    expect(mocks.copyFile).toHaveBeenCalledWith(
      '/home/u/worktrees/ws-1/.intent/attachments/photo.png',
      expect.stringMatching(TEMP_PATH_RE),
    );
  });

  it('local backend: resolves plain-folder workspaces via repositoryPath when worktreePath and path are absent or empty', async () => {
    mocks.showSaveDialog.mockResolvedValue({ filePath: '/dest/hymn.mp3', canceled: false });
    mocks.backendRequest.mockResolvedValue({
      workspace: {
        worktreePath: '',
        repositoryPath: '/Users/clement/Documents/grandma-memorial',
        path: '',
      },
    });

    const result = await getDownloadAttachmentHandler()(
      {},
      { workspaceId: 'small-mouse', path: 'hymn.mp3', fileName: 'hymn.mp3' },
    );

    expect(mocks.copyFile).toHaveBeenCalledWith(
      '/Users/clement/Documents/grandma-memorial/hymn.mp3',
      expect.stringMatching(/^\/dest\/hymn\.mp3\.\d+-[a-z0-9]+\.tmp$/),
    );
    expect(result).toEqual({ success: true, data: { filePath: '/dest/hymn.mp3' } });
  });

  it('local backend: prefers repositoryPath over path and handles a trailing slash on the root', async () => {
    mocks.showSaveDialog.mockResolvedValue({ filePath: '/dest/photo.png', canceled: false });
    mocks.backendRequest.mockResolvedValue({
      workspace: {
        repositoryPath: '/home/u/plain-folder/',
        path: '/home/u/legacy-path',
      },
    });

    const result = await getDownloadAttachmentHandler()({}, request);

    expect(mocks.copyFile).toHaveBeenCalledWith(
      '/home/u/plain-folder/.intent/attachments/photo.png',
      expect.stringMatching(TEMP_PATH_RE),
    );
    expect(result).toEqual({ success: true, data: { filePath: '/dest/photo.png' } });
  });

  it('remote window: ignores a same-ID local workspace and owns the transfer on the sender backend', async () => {
    const event = { sender: { id: 42 } };
    const remoteConfig = { transport: 'wss', url: 'wss://remote.example' };
    const remoteRequest = vi.fn();
    mocks.getBackendClientForIpcEvent.mockImplementation((ipcEvent) => {
      if (ipcEvent !== event) throw new Error('Unknown sender');
      return {
        backendId: 'remote-42',
        client: { request: remoteRequest, getConfig: () => remoteConfig },
      };
    });
    mocks.backendRequest.mockResolvedValue({ workspace: { path: '/local/same-id-workspace' } });
    mocks.shouldUseTransferConnection.mockImplementation(
      (_method, config) => config.transport !== 'uds',
    );
    mocks.showSaveDialog.mockResolvedValue({ filePath: '/dest/photo.png', canceled: false });
    const bytes = Buffer.from([0, 255, 17, 128]);
    const requestChunk = vi.fn().mockResolvedValue({
      content: bytes.toString('base64'),
      bytesRead: bytes.length,
      size: bytes.length,
    });
    mocks.withTransferConnection.mockImplementation(async (_config, fn) =>
      fn({ request: requestChunk }),
    );
    const write = vi.fn().mockResolvedValue({ bytesWritten: bytes.length });
    const close = vi.fn().mockResolvedValue(undefined);
    mocks.open.mockResolvedValue({ write, close });

    const result = await getDownloadAttachmentHandler()(event, request);

    expect(result).toEqual({ success: true, data: { filePath: '/dest/photo.png' } });
    expect(mocks.withTransferConnection).toHaveBeenCalledExactlyOnceWith(
      remoteConfig,
      expect.any(Function),
      'remote-42',
    );
    expect(requestChunk).toHaveBeenCalledExactlyOnceWith('file.readChunk', {
      workspaceId: 'ws-1',
      path: '.intent/attachments/photo.png',
      offset: 0,
      length: 16 * 1024 * 1024,
    });
    expect(write).toHaveBeenCalledExactlyOnceWith(bytes, 0);
    expect(close).toHaveBeenCalledOnce();
    expect(mocks.backendRequest).not.toHaveBeenCalled();
    expect(remoteRequest).not.toHaveBeenCalled();
    expect(mocks.copyFile).not.toHaveBeenCalled();
  });

  it('captures the sender backend before the Save dialog can outlive a window backend switch', async () => {
    const event = { sender: { id: 42 } };
    const selectedRequest = vi
      .fn()
      .mockResolvedValue({ workspace: { path: '/selected/workspace' } });
    mocks.getBackendClientForIpcEvent.mockReturnValue({
      backendId: 'selected',
      client: { request: selectedRequest, getConfig: mocks.getConfig },
    });
    mocks.backendRequest.mockResolvedValue({ workspace: { path: '/wrong/workspace' } });
    mocks.showSaveDialog.mockImplementation(async () => {
      mocks.getBackendClientForIpcEvent.mockImplementation(() => {
        throw new Error('window switched');
      });
      return { filePath: '/dest/photo.png', canceled: false };
    });

    const result = await getDownloadAttachmentHandler()(event, request);

    expect(result.success).toBe(true);
    expect(mocks.getBackendClientForIpcEvent).toHaveBeenCalledExactlyOnceWith(event);
    expect(selectedRequest).toHaveBeenCalledExactlyOnceWith('workspace.get', {
      workspaceId: 'ws-1',
    });
    expect(mocks.copyFile).toHaveBeenCalledWith(
      '/selected/workspace/.intent/attachments/photo.png',
      expect.stringMatching(TEMP_PATH_RE),
    );
    expect(mocks.backendRequest).not.toHaveBeenCalled();
  });

  it('fails closed when the sender backend is unavailable even if a local workspace shares its ID', async () => {
    mocks.getBackendClientForIpcEvent.mockImplementation(() => {
      throw new Error('remote disconnected');
    });
    mocks.backendRequest.mockResolvedValue({ workspace: { path: '/local/same-id-workspace' } });
    mocks.showSaveDialog.mockResolvedValue({ filePath: '/dest/photo.png', canceled: false });

    const result = await getDownloadAttachmentHandler()({ sender: { id: 42 } }, request);

    expect(result).toEqual({
      success: false,
      error: { code: 'DOWNLOAD_FAILED', message: expect.stringContaining('photo.png') },
    });
    expect(mocks.backendRequest).not.toHaveBeenCalled();
    expect(mocks.copyFile).not.toHaveBeenCalled();
    expect(mocks.withTransferConnection).not.toHaveBeenCalled();
  });

  it('remote backend: loops file.readChunk over a per-transfer connection and streams chunks', async () => {
    mocks.showSaveDialog.mockResolvedValue({ filePath: '/dest/photo.png', canceled: false });
    mocks.getConfig.mockReturnValue({ transport: 'wss', url: 'wss://daemon.example' });
    mocks.shouldUseTransferConnection.mockReturnValue(true);

    const CHUNK = 16 * 1024 * 1024;
    const size = CHUNK + 5;
    // PROTOCOL §5.9: content decodes to exactly bytesRead bytes.
    const first = Buffer.alloc(CHUNK, 1);
    const second = Buffer.from('tail!');
    const connectionRequest = vi
      .fn()
      .mockResolvedValueOnce({ content: first.toString('base64'), bytesRead: CHUNK, size })
      .mockResolvedValueOnce({ content: second.toString('base64'), bytesRead: 5, size });
    mocks.withTransferConnection.mockImplementation(async (_config, fn) =>
      fn({ request: connectionRequest, release: vi.fn() }),
    );
    const write = vi.fn().mockImplementation(async (buffer: Buffer, offset: number) => ({
      bytesWritten: buffer.length - offset,
    }));
    const close = vi.fn().mockResolvedValue(undefined);
    mocks.open.mockResolvedValue({ write, close });

    const result = await getDownloadAttachmentHandler()({}, request);

    expect(mocks.open).toHaveBeenCalledWith(expect.stringMatching(TEMP_PATH_RE), 'w');
    expect(connectionRequest).toHaveBeenNthCalledWith(1, 'file.readChunk', {
      workspaceId: 'ws-1',
      path: '.intent/attachments/photo.png',
      offset: 0,
      length: CHUNK,
    });
    expect(connectionRequest).toHaveBeenNthCalledWith(2, 'file.readChunk', {
      workspaceId: 'ws-1',
      path: '.intent/attachments/photo.png',
      offset: CHUNK,
      length: CHUNK,
    });
    expect(connectionRequest).toHaveBeenCalledTimes(2);
    // Buffer.equals (memcmp) instead of deep-equality matchers: vitest's
    // recursive diff on a 16 MiB buffer takes minutes.
    expect(write).toHaveBeenCalledTimes(2);
    expect((write.mock.calls[0]?.[0] as Buffer).equals(first)).toBe(true);
    expect(write.mock.calls[0]?.[1]).toBe(0);
    expect((write.mock.calls[1]?.[0] as Buffer).equals(second)).toBe(true);
    expect(write.mock.calls[1]?.[1]).toBe(0);
    expect(close).toHaveBeenCalled();
    const stagedPath = mocks.open.mock.calls[0]?.[0];
    expect(mocks.renameWithRetry).toHaveBeenCalledWith(stagedPath, '/dest/photo.png');
    expect(result).toEqual({ success: true, data: { filePath: '/dest/photo.png' } });
    expect(mocks.copyFile).not.toHaveBeenCalled();
  });

  it('remote backend: retries short writes until the whole chunk is on disk', async () => {
    mocks.showSaveDialog.mockResolvedValue({ filePath: '/dest/photo.png', canceled: false });
    mocks.getConfig.mockReturnValue({ transport: 'wss', url: 'wss://daemon.example' });
    mocks.shouldUseTransferConnection.mockReturnValue(true);

    const content = Buffer.from('0123456789');
    const connectionRequest = vi
      .fn()
      .mockResolvedValue({ content: content.toString('base64'), bytesRead: 10, size: 10 });
    mocks.withTransferConnection.mockImplementation(async (_config, fn) =>
      fn({ request: connectionRequest, release: vi.fn() }),
    );
    const write = vi
      .fn()
      .mockResolvedValueOnce({ bytesWritten: 4 })
      .mockResolvedValueOnce({ bytesWritten: 6 });
    const close = vi.fn().mockResolvedValue(undefined);
    mocks.open.mockResolvedValue({ write, close });

    const result = await getDownloadAttachmentHandler()({}, request);

    expect(write).toHaveBeenNthCalledWith(1, content, 0);
    expect(write).toHaveBeenNthCalledWith(2, content, 4);
    expect(write).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ success: true, data: { filePath: '/dest/photo.png' } });
  });

  it('remote backend: fails loudly when content and bytesRead diverge instead of corrupting the file', async () => {
    mocks.showSaveDialog.mockResolvedValue({ filePath: '/dest/photo.png', canceled: false });
    mocks.getConfig.mockReturnValue({ transport: 'wss', url: 'wss://daemon.example' });
    mocks.shouldUseTransferConnection.mockReturnValue(true);

    const connectionRequest = vi.fn().mockResolvedValue({
      content: Buffer.alloc(8, 1).toString('base64'),
      bytesRead: 16 * 1024 * 1024,
      size: 16 * 1024 * 1024 + 5,
    });
    mocks.withTransferConnection.mockImplementation(async (_config, fn) =>
      fn({ request: connectionRequest, release: vi.fn() }),
    );
    const write = vi.fn();
    const close = vi.fn().mockResolvedValue(undefined);
    mocks.open.mockResolvedValue({ write, close });

    const result = await getDownloadAttachmentHandler()({}, request);

    expect(write).not.toHaveBeenCalled();
    expect(mocks.renameWithRetry).not.toHaveBeenCalled();
    expect(result).toEqual({
      success: false,
      error: { code: 'DOWNLOAD_FAILED', message: expect.stringContaining('photo.png') },
    });
  });

  it('local backend: rejects an attachment path that escapes the workspace root', async () => {
    mocks.showSaveDialog.mockResolvedValue({ filePath: '/dest/photo.png', canceled: false });
    mocks.backendRequest.mockResolvedValue({ workspace: { path: '/home/u/proj' } });

    const result = await getDownloadAttachmentHandler()(
      {},
      { workspaceId: 'ws-1', path: '../../etc/passwd', fileName: 'passwd' },
    );

    expect(mocks.copyFile).not.toHaveBeenCalled();
    expect(mocks.renameWithRetry).not.toHaveBeenCalled();
    expect(result).toEqual({
      success: false,
      error: { code: 'DOWNLOAD_FAILED', message: expect.stringContaining('passwd') },
    });
  });

  it('leaves the chosen destination untouched and removes the temp file when the transfer fails', async () => {
    mocks.showSaveDialog.mockResolvedValue({ filePath: '/dest/photo.png', canceled: false });
    mocks.getConfig.mockReturnValue({ transport: 'wss', url: 'wss://daemon.example' });
    mocks.shouldUseTransferConnection.mockReturnValue(true);

    const connectionRequest = vi.fn().mockRejectedValue(new Error('connection dropped'));
    mocks.withTransferConnection.mockImplementation(async (_config, fn) =>
      fn({ request: connectionRequest, release: vi.fn() }),
    );
    const write = vi.fn();
    const close = vi.fn().mockResolvedValue(undefined);
    mocks.open.mockResolvedValue({ write, close });

    const result = await getDownloadAttachmentHandler()({}, request);

    expect(mocks.open).toHaveBeenCalledWith(expect.stringMatching(TEMP_PATH_RE), 'w');
    expect(close).toHaveBeenCalled();
    expect(mocks.renameWithRetry).not.toHaveBeenCalled();
    const stagedPath = mocks.open.mock.calls[0]?.[0];
    expect(mocks.unlink).toHaveBeenCalledWith(stagedPath);
    expect(result).toEqual({
      success: false,
      error: { code: 'DOWNLOAD_FAILED', message: expect.stringContaining('photo.png') },
    });
  });

  it('remote backend: an empty file writes nothing and still succeeds', async () => {
    mocks.showSaveDialog.mockResolvedValue({ filePath: '/dest/photo.png', canceled: false });
    mocks.getConfig.mockReturnValue({ transport: 'wss', url: 'wss://daemon.example' });
    mocks.shouldUseTransferConnection.mockReturnValue(true);
    const connectionRequest = vi.fn().mockResolvedValue({ content: '', bytesRead: 0, size: 0 });
    mocks.withTransferConnection.mockImplementation(async (_config, fn) =>
      fn({ request: connectionRequest, release: vi.fn() }),
    );
    const write = vi.fn();
    const close = vi.fn().mockResolvedValue(undefined);
    mocks.open.mockResolvedValue({ write, close });

    const result = await getDownloadAttachmentHandler()({}, request);

    expect(connectionRequest).toHaveBeenCalledTimes(1);
    expect(write).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
    expect(result).toEqual({ success: true, data: { filePath: '/dest/photo.png' } });
  });

  it('returns canceled without touching the backend when the save dialog is dismissed', async () => {
    mocks.showSaveDialog.mockResolvedValue({ filePath: undefined, canceled: true });

    const result = await getDownloadAttachmentHandler()({}, request);

    expect(result).toEqual({ success: false, canceled: true });
    expect(mocks.backendRequest).not.toHaveBeenCalled();
    expect(mocks.withTransferConnection).not.toHaveBeenCalled();
  });

  it('streams a workspace asset download via note.readAssetChunk', async () => {
    mocks.showSaveDialog.mockResolvedValue({ filePath: '/dest/report.pdf', canceled: false });
    const bytes = Buffer.from('%PDF-1.7 remote report');
    mocks.backendRequest.mockResolvedValue({
      assetId: 'm1-abcd1234.pdf',
      mimeType: 'application/pdf',
      content: bytes.toString('base64'),
      bytesRead: bytes.length,
      size: bytes.length,
    });
    const write = vi.fn().mockResolvedValue({ bytesWritten: bytes.length });
    const close = vi.fn().mockResolvedValue(undefined);
    mocks.open.mockResolvedValue({ write, close });

    const result = await getDownloadAttachmentHandler()(
      {},
      { workspaceId: 'ws-1', assetId: 'm1-abcd1234.pdf', fileName: 'report.pdf' },
    );

    expect(result).toEqual({ success: true, data: { filePath: '/dest/report.pdf' } });
    expect(mocks.backendRequest).toHaveBeenCalledWith('note.readAssetChunk', {
      workspaceId: 'ws-1',
      asset: 'm1-abcd1234.pdf',
      offset: 0,
      length: 16 * 1024 * 1024,
    });
    expect(write).toHaveBeenCalledWith(bytes, 0);
    expect(close).toHaveBeenCalled();
    expect(mocks.copyFile).not.toHaveBeenCalled();
  });

  it('streams a workspace asset download via a transfer connection when shouldUseTransferConnection allows note.readAssetChunk (including local UDS)', async () => {
    const udsConfig = { transport: 'uds' as const, socketPath: '/tmp/intentd.sock' };
    mocks.getConfig.mockReturnValue(udsConfig);
    mocks.shouldUseTransferConnection.mockImplementation(
      (method: string) => method === 'note.readAssetChunk',
    );
    mocks.showSaveDialog.mockResolvedValue({ filePath: '/dest/clip.mp4', canceled: false });
    const bytes = Buffer.from('video-bytes');
    const transferRequest = vi.fn().mockResolvedValue({
      assetId: 'clip-1.mp4',
      mimeType: 'video/mp4',
      content: bytes.toString('base64'),
      bytesRead: bytes.length,
      size: bytes.length,
    });
    mocks.withTransferConnection.mockImplementation(async (_config, fn) =>
      fn({ request: transferRequest, release: vi.fn() }),
    );
    const write = vi.fn().mockResolvedValue({ bytesWritten: bytes.length });
    const close = vi.fn().mockResolvedValue(undefined);
    mocks.open.mockResolvedValue({ write, close });

    const result = await getDownloadAttachmentHandler()(
      {},
      { workspaceId: 'ws-1', assetId: 'clip-1.mp4', fileName: 'clip.mp4' },
    );

    expect(result).toEqual({ success: true, data: { filePath: '/dest/clip.mp4' } });
    expect(mocks.shouldUseTransferConnection).toHaveBeenCalledWith(
      'note.readAssetChunk',
      udsConfig,
    );
    expect(mocks.withTransferConnection).toHaveBeenCalledOnce();
    expect(transferRequest).toHaveBeenCalledWith('note.readAssetChunk', {
      workspaceId: 'ws-1',
      asset: 'clip-1.mp4',
      offset: 0,
      length: 16 * 1024 * 1024,
    });
    expect(mocks.backendRequest).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledWith(bytes, 0);
    expect(close).toHaveBeenCalled();
  });

  it.each(['.', '..'])(
    'rejects dot-segment assetId %s in download schema validation',
    async (badId) => {
      const { FileDownloadAttachmentSchema } = await import('../../../../main/ipc-schemas');
      expect(
        FileDownloadAttachmentSchema.safeParse({
          workspaceId: 'ws-1',
          assetId: badId,
          fileName: 'report.pdf',
        }).success,
      ).toBe(false);
    },
  );

  it('returns a DOWNLOAD_FAILED error naming the attachment when the fetch fails', async () => {
    mocks.showSaveDialog.mockResolvedValue({ filePath: '/dest/photo.png', canceled: false });
    mocks.backendRequest.mockRejectedValue(new Error('daemon unreachable'));

    const result = await getDownloadAttachmentHandler()({}, request);

    expect(result).toEqual({
      success: false,
      error: {
        code: 'DOWNLOAD_FAILED',
        message: expect.stringContaining('photo.png'),
      },
    });
    expect(result.error.message).not.toContain('daemon unreachable');
  });
});

function getSaveMarkdownHandler(): Function {
  setupFileIPC();
  const handler = mocks.handlers.get(IPC_CHANNELS.FILE.SAVE_MARKDOWN);
  expect(handler).toBeDefined();
  return handler as Function;
}

describe('file:save-markdown IPC handler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handlers.clear();
    mocks.writeFile.mockResolvedValue(undefined);
    mocks.unlink.mockResolvedValue(undefined);
    mocks.renameWithRetry.mockResolvedValue(undefined);
  });

  it('prompts with a .md filter and writes UTF-8 atomically', async () => {
    mocks.showSaveDialog.mockResolvedValue({ filePath: '/dest/Spec.md', canceled: false });

    const result = await getSaveMarkdownHandler()(
      {},
      { content: '# Spec\n\nDetails', fileName: 'Spec.md' },
    );

    expect(mocks.showSaveDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: 'Spec.md',
        filters: [{ name: expect.any(String), extensions: ['md'] }],
      }),
    );
    const stagedPath = mocks.writeFile.mock.calls[0]?.[0];
    expect(stagedPath).toMatch(/^\/dest\/Spec\.md\.\d+-[a-z0-9]+\.tmp$/);
    expect(mocks.writeFile).toHaveBeenCalledWith(stagedPath, '# Spec\n\nDetails', 'utf-8');
    expect(mocks.renameWithRetry).toHaveBeenCalledWith(stagedPath, '/dest/Spec.md');
    expect(result).toEqual({ success: true, data: { filePath: '/dest/Spec.md' } });
  });

  it('sanitizes traversal segments and appends .md when missing', async () => {
    mocks.showSaveDialog.mockResolvedValue({ filePath: '/dest/plan.md', canceled: false });

    await getSaveMarkdownHandler()({}, { content: 'body', fileName: '../nested/plan' });

    expect(mocks.showSaveDialog).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: '..-nested-plan.md' }),
    );
  });

  it('returns canceled without writing when the save dialog is dismissed', async () => {
    mocks.showSaveDialog.mockResolvedValue({ filePath: undefined, canceled: true });

    const result = await getSaveMarkdownHandler()({}, { content: 'body', fileName: 'Spec.md' });

    expect(result).toEqual({ success: false, canceled: true });
    expect(mocks.writeFile).not.toHaveBeenCalled();
    expect(mocks.renameWithRetry).not.toHaveBeenCalled();
  });

  it('cleans up the temp file and returns SAVE_MARKDOWN_FAILED when rename fails', async () => {
    mocks.showSaveDialog.mockResolvedValue({ filePath: '/dest/Spec.md', canceled: false });
    mocks.renameWithRetry.mockRejectedValue(new Error('disk full'));

    const result = await getSaveMarkdownHandler()({}, { content: 'body', fileName: 'Spec.md' });

    const stagedPath = mocks.writeFile.mock.calls[0]?.[0];
    expect(mocks.unlink).toHaveBeenCalledWith(stagedPath);
    expect(result).toEqual({
      success: false,
      error: {
        code: 'SAVE_MARKDOWN_FAILED',
        message: expect.stringContaining('Spec.md'),
      },
    });
  });
});

function getOpenInDefaultAppHandler(): Function {
  setupFileIPC();
  const handler = mocks.handlers.get(IPC_CHANNELS.FILE.OPEN_IN_DEFAULT_APP);
  expect(handler).toBeDefined();
  return handler as Function;
}

describe('file:open-in-default-app IPC handler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handlers.clear();
    mocks.isIntentOs.mockReturnValue(false);
    mocks.openPath.mockResolvedValue('');
    mocks.stat.mockResolvedValue({ isDirectory: () => false });
    mocks.realpath.mockImplementation(async (p: string) => p);
    mocks.mkdtemp.mockResolvedValue('/tmp/intent-open-default-abc');
    mocks.rm.mockResolvedValue(undefined);
    mocks.shouldUseTransferConnection.mockReturnValue(false);
    mocks.getConfig.mockReturnValue({ transport: 'uds', socketPath: '/tmp/i.sock' });
    mocks.getBackendClientForIpcEvent.mockReturnValue({
      backendId: 'local',
      client: {
        request: mocks.backendRequest,
        getConfig: mocks.getConfig,
      },
    });
  });

  it('opens a local workspace PDF directly in place via shell.openPath', async () => {
    mocks.backendRequest.mockResolvedValue({
      workspace: { worktreePath: '/repo/ws-1' },
    });

    const result = await getOpenInDefaultAppHandler()(
      {},
      { workspaceId: 'ws-1', path: 'output/pdf/report.pdf', fileName: 'report.pdf' },
    );

    expect(mocks.openPath).toHaveBeenCalledExactlyOnceWith('/repo/ws-1/output/pdf/report.pdf');
    expect(result).toEqual({
      success: true,
      data: { filePath: '/repo/ws-1/output/pdf/report.pdf' },
    });
  });

  it('rejects a local workspace path that escapes the workspace root', async () => {
    mocks.backendRequest.mockResolvedValue({
      workspace: { worktreePath: '/repo/ws-1' },
    });

    const result = await getOpenInDefaultAppHandler()(
      {},
      { workspaceId: 'ws-1', path: '../../etc/passwd', fileName: 'passwd' },
    );

    expect(mocks.openPath).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      success: false,
      error: { code: 'OPEN_IN_DEFAULT_APP_FAILED' },
    });
  });

  it('stages a saved workspace asset to a temp directory and opens it with the sanitized name', async () => {
    const writes: Buffer[] = [];
    const close = vi.fn().mockResolvedValue(undefined);
    mocks.open.mockResolvedValue({
      write: vi.fn(async (buf: Buffer) => {
        writes.push(buf);
        return { bytesWritten: buf.length };
      }),
      close,
    });
    const pdfBytes = Buffer.from('%PDF-1.4 test');
    mocks.backendRequest.mockResolvedValue({
      content: pdfBytes.toString('base64'),
      bytesRead: pdfBytes.length,
      size: pdfBytes.length,
    });

    const result = await getOpenInDefaultAppHandler()(
      {},
      { workspaceId: 'ws-1', assetId: 'm1-abcd.pdf', fileName: 'Quarterly Report.pdf' },
    );

    expect(mocks.backendRequest).toHaveBeenCalledWith('note.readAssetChunk', {
      workspaceId: 'ws-1',
      asset: 'm1-abcd.pdf',
      offset: 0,
      length: 16 * 1024 * 1024,
    });
    expect(Buffer.concat(writes).toString()).toBe('%PDF-1.4 test');
    expect(close).toHaveBeenCalledOnce();
    expect(mocks.openPath).toHaveBeenCalledExactlyOnceWith(
      '/tmp/intent-open-default-abc/Quarterly Report.pdf',
    );
    expect(result).toEqual({
      success: true,
      data: { filePath: '/tmp/intent-open-default-abc/Quarterly Report.pdf' },
    });
  });

  it('cleans up the staged directory and reports failure when shell.openPath returns an error string', async () => {
    mocks.open.mockResolvedValue({
      write: vi.fn(async (buf: Buffer) => ({ bytesWritten: buf.length })),
      close: vi.fn().mockResolvedValue(undefined),
    });
    const pdfBytes = Buffer.from('%PDF-1.4');
    mocks.backendRequest.mockResolvedValue({
      content: pdfBytes.toString('base64'),
      bytesRead: pdfBytes.length,
      size: pdfBytes.length,
    });
    mocks.openPath.mockResolvedValue('No application registered');

    const result = await getOpenInDefaultAppHandler()(
      {},
      { workspaceId: 'ws-1', assetId: 'm1-abcd.pdf', fileName: 'report.pdf' },
    );

    expect(mocks.rm).toHaveBeenCalledWith('/tmp/intent-open-default-abc', {
      recursive: true,
      force: true,
    });
    expect(result).toMatchObject({
      success: false,
      error: { code: 'OPEN_IN_DEFAULT_APP_FAILED' },
    });
  });

  it('refuses on Intent OS without calling shell.openPath', async () => {
    mocks.isIntentOs.mockReturnValue(true);

    const result = await getOpenInDefaultAppHandler()(
      {},
      { workspaceId: 'ws-1', path: 'report.pdf', fileName: 'report.pdf' },
    );

    expect(mocks.openPath).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      success: false,
      error: { code: 'OPEN_IN_DEFAULT_APP_FAILED' },
    });
  });

  it('rejects a local workspace symlink that resolves outside the workspace root', async () => {
    mocks.backendRequest.mockResolvedValue({
      workspace: { worktreePath: '/repo/ws-1' },
    });
    mocks.realpath.mockImplementation(async (p: string) =>
      p === '/repo/ws-1/docs/escape.pdf' ? '/etc/secrets/outside.pdf' : p,
    );

    const result = await getOpenInDefaultAppHandler()(
      {},
      { workspaceId: 'ws-1', path: 'docs/escape.pdf', fileName: 'escape.pdf' },
    );

    expect(mocks.openPath).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      success: false,
      error: { code: 'OPEN_IN_DEFAULT_APP_FAILED' },
    });
  });

  it.each([
    ['report.terminal', 'report.terminal.pdf'],
    ['report.bat', 'report.bat.pdf'],
    ['report.vbs', 'report.vbs.pdf'],
    ['Report v1.2', 'Report v1.2.pdf'], // protocol-version-ok: versioned PDF name
  ])(
    'enforces trusted .pdf extension for staged asset name %s -> %s',
    async (requestedName, expectedStagedName) => {
      mocks.open.mockResolvedValue({
        write: vi.fn(async (buf: Buffer) => ({ bytesWritten: buf.length })),
        close: vi.fn().mockResolvedValue(undefined),
      });
      const pdfBytes = Buffer.from('%PDF-1.4');
      mocks.backendRequest.mockResolvedValue({
        content: pdfBytes.toString('base64'),
        bytesRead: pdfBytes.length,
        size: pdfBytes.length,
      });

      const result = await getOpenInDefaultAppHandler()(
        {},
        { workspaceId: 'ws-1', assetId: 'm1-abcd.pdf', fileName: requestedName },
      );

      expect(mocks.openPath).toHaveBeenCalledExactlyOnceWith(
        `/tmp/intent-open-default-abc/${expectedStagedName}`,
      );
      expect(result).toEqual({
        success: true,
        data: { filePath: `/tmp/intent-open-default-abc/${expectedStagedName}` },
      });
    },
  );

  it('local UDS: still opens a primary workspace file directly in place when file.readChunk uses transfer connections', async () => {
    mocks.shouldUseTransferConnection.mockReturnValue(true);
    mocks.backendRequest.mockResolvedValue({
      workspace: { worktreePath: '/repo/ws-1' },
    });

    const result = await getOpenInDefaultAppHandler()(
      {},
      { workspaceId: 'ws-1', path: 'output/pdf/report.pdf', fileName: 'report.pdf' },
    );

    expect(mocks.openPath).toHaveBeenCalledExactlyOnceWith('/repo/ws-1/output/pdf/report.pdf');
    expect(mocks.withTransferConnection).not.toHaveBeenCalled();
    expect(result).toEqual({
      success: true,
      data: { filePath: '/repo/ws-1/output/pdf/report.pdf' },
    });
  });

  it('strips untrusted extensions when staging an extensionless trusted source', async () => {
    mocks.getConfig.mockReturnValue({ transport: 'wss', url: 'wss://daemon.example' });
    mocks.shouldUseTransferConnection.mockReturnValue(true);
    mocks.open.mockResolvedValue({
      write: vi.fn(async (buf: Buffer) => ({ bytesWritten: buf.length })),
      close: vi.fn().mockResolvedValue(undefined),
    });
    const bytes = Buffer.from('plain');
    mocks.withTransferConnection.mockImplementation(
      async (_cfg: unknown, fn: (conn: { request: Function }) => Promise<void>) => {
        await fn({
          request: vi.fn().mockResolvedValue({
            content: bytes.toString('base64'),
            bytesRead: bytes.length,
            size: bytes.length,
          }),
        });
      },
    );

    const result = await getOpenInDefaultAppHandler()(
      {},
      { workspaceId: 'ws-1', path: 'docs/README', fileName: 'payload.exe.bat' },
    );

    expect(mocks.openPath).toHaveBeenCalledExactlyOnceWith('/tmp/intent-open-default-abc/payload');
    expect(result).toEqual({
      success: true,
      data: { filePath: '/tmp/intent-open-default-abc/payload' },
    });
  });

  it('negotiates client.hello before streaming a remote secondary gitRootId file', async () => {
    mocks.getConfig.mockReturnValue({ transport: 'wss', url: 'wss://daemon.example' });
    mocks.shouldUseTransferConnection.mockReturnValue(true);
    mocks.open.mockResolvedValue({
      write: vi.fn(async (buf: Buffer) => ({ bytesWritten: buf.length })),
      close: vi.fn().mockResolvedValue(undefined),
    });
    const pdfBytes = Buffer.from('%PDF-1.4 remote');
    const calls: Array<{ method: string; params: unknown; options?: unknown }> = [];
    mocks.withTransferConnection.mockImplementation(
      async (_cfg: unknown, fn: (conn: { request: Function }) => Promise<void>) => {
        await fn({
          request: vi.fn(async (method: string, params: unknown, options?: unknown) => {
            calls.push({ method, params, options });
            if (method === 'client.hello') return { protocolVersion: CURRENT_PROTOCOL_VERSION };
            return {
              content: pdfBytes.toString('base64'),
              bytesRead: pdfBytes.length,
              size: pdfBytes.length,
            };
          }),
        });
      },
    );

    const result = await getOpenInDefaultAppHandler()(
      {},
      {
        workspaceId: 'ws-1',
        path: 'sub/report.pdf',
        gitRootId: 'root-2',
        fileName: 'report.pdf',
      },
    );

    expect(calls[0]).toEqual({
      method: 'client.hello',
      params: {},
      options: { timeoutMs: 5_000 },
    });
    expect(calls[1]).toEqual({
      method: 'file.readChunk',
      params: {
        workspaceId: 'ws-1',
        path: 'sub/report.pdf',
        gitRootId: 'root-2',
        offset: 0,
        length: 16 * 1024 * 1024,
      },
      options: undefined,
    });
    expect(mocks.openPath).toHaveBeenCalledExactlyOnceWith(
      '/tmp/intent-open-default-abc/report.pdf',
    );
    expect(result).toEqual({
      success: true,
      data: { filePath: '/tmp/intent-open-default-abc/report.pdf' },
    });
  });
});
