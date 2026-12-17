import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '$lib/electron-bridge';
import { openWorkspaceFileInDefaultApp } from './open-in-default-app';

vi.mock('$lib/electron-bridge', () => ({
  invoke: vi.fn(),
}));

const invokeMock = vi.mocked(invoke);

describe('openWorkspaceFileInDefaultApp', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('forwards workspace path and basename to file:open-in-default-app', async () => {
    invokeMock.mockResolvedValue({ success: true, data: { filePath: '/repo/docs/report.pdf' } });

    const result = await openWorkspaceFileInDefaultApp({
      workspaceId: 'ws-1',
      path: 'docs/report.pdf',
    });

    expect(invokeMock).toHaveBeenCalledExactlyOnceWith('file:open-in-default-app', {
      workspaceId: 'ws-1',
      path: 'docs/report.pdf',
      fileName: 'report.pdf',
    });
    expect(result).toEqual({ success: true, data: { filePath: '/repo/docs/report.pdf' } });
  });

  it('forwards assetId, gitRootId, and explicit fileName when provided', async () => {
    invokeMock.mockResolvedValue({ success: true, data: { filePath: '/tmp/Quarterly.pdf' } });

    await openWorkspaceFileInDefaultApp({
      workspaceId: 'ws-1',
      assetId: 'm1-abc.pdf',
      gitRootId: 'root-2',
      fileName: 'Quarterly Report.pdf',
    });

    expect(invokeMock).toHaveBeenCalledExactlyOnceWith('file:open-in-default-app', {
      workspaceId: 'ws-1',
      assetId: 'm1-abc.pdf',
      gitRootId: 'root-2',
      fileName: 'Quarterly Report.pdf',
    });
  });
});
