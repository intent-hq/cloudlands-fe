import { describe, expect, it, vi } from 'vitest';
import { LiveStorageClient } from './live-storage-client';

const backendRequestMock = vi.hoisted(() => vi.fn());

vi.mock('./backend-transport', async () =>
  (await import('../../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    backendRequest: backendRequestMock,
  }),
);

describe('LiveStorageClient wire contract', () => {
  const client = new LiveStorageClient();

  it('sends storage.status with optional rangeHours', async () => {
    backendRequestMock.mockResolvedValueOnce({
      volume: null,
      rate: {
        consumptionBytesPerSec: 0,
        windowHours: 1,
        sampleCount: 0,
        predictedTimeToFullSecs: null,
      },
      history: [],
      inventory: {
        scannedAt: null,
        scanDurationMs: null,
        scanning: false,
        totalReclaimableBytes: 0,
        activeWorkspacesBytes: 0,
        protectedDirtyCount: 0,
        protectedTrackedCount: 0,
        byCategory: [],
        items: [],
      },
      recentCleanups: [],
    });

    await client.status(168);
    expect(backendRequestMock).toHaveBeenCalledWith('storage.status', { rangeHours: 168 });

    backendRequestMock.mockClear();
    backendRequestMock.mockResolvedValueOnce({});
    await client.status();
    expect(backendRequestMock).toHaveBeenCalledWith('storage.status', {});

    backendRequestMock.mockClear();
    backendRequestMock.mockResolvedValueOnce({});
    await client.status({ rangeHours: 24, category: 'build_artifact', limit: 200 });
    expect(backendRequestMock).toHaveBeenCalledWith('storage.status', {
      rangeHours: 24,
      category: 'build_artifact',
      limit: 200,
    });

    backendRequestMock.mockClear();
    backendRequestMock.mockResolvedValueOnce({});
    await client.status({ rangeHours: 24, category: 'all' });
    expect(backendRequestMock).toHaveBeenCalledWith('storage.status', { rangeHours: 24 });
  });

  it('sends storage.scan, storage.delete, and storage.runCleanup with exact wire keys', async () => {
    backendRequestMock.mockResolvedValue({ scanning: true, started: true });
    await client.scan(true);
    expect(backendRequestMock).toHaveBeenCalledWith('storage.scan', { force: true });

    backendRequestMock.mockResolvedValue({ deleted: [], failed: [], totalBytesFreed: 0 });
    await client.delete(['st-1', 'st-2']);
    expect(backendRequestMock).toHaveBeenCalledWith('storage.delete', {
      itemIds: ['st-1', 'st-2'],
    });

    backendRequestMock.mockResolvedValue({
      dryRun: true,
      deleted: [],
      totalBytesFreed: 0,
      remainingAvailableBytes: null,
    });
    await client.runCleanup({ dryRun: true, includeArchivedWorkspaces: false });
    expect(backendRequestMock).toHaveBeenCalledWith('storage.runCleanup', {
      dryRun: true,
      includeArchivedWorkspaces: false,
    });
  });
});
