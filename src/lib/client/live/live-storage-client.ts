/**
 * Live storage domain backed by intentd (`storage.*`, PROTOCOL §5.61).
 */
import type {
  AppClient,
  StorageClient,
  StorageDeleteResponse,
  StorageRunCleanupResponse,
  StorageScanResponse,
  StorageStatusResponse,
} from '../app-client';
import { backendRequest } from './backend-transport';

export class LiveStorageClient implements StorageClient {
  async status(rangeHours?: number): Promise<StorageStatusResponse> {
    const params: Record<string, unknown> = {};
    if (rangeHours !== undefined) params.rangeHours = rangeHours;
    return backendRequest<StorageStatusResponse>('storage.status', params);
  }

  async scan(force?: boolean): Promise<StorageScanResponse> {
    const params: Record<string, unknown> = {};
    if (force !== undefined) params.force = force;
    return backendRequest<StorageScanResponse>('storage.scan', params);
  }

  async delete(itemIds: string[]): Promise<StorageDeleteResponse> {
    return backendRequest<StorageDeleteResponse>('storage.delete', { itemIds });
  }

  async runCleanup(options?: {
    dryRun?: boolean;
    includeArchivedWorkspaces?: boolean;
  }): Promise<StorageRunCleanupResponse> {
    const params: Record<string, unknown> = {};
    if (options?.dryRun !== undefined) params.dryRun = options.dryRun;
    if (options?.includeArchivedWorkspaces !== undefined) {
      params.includeArchivedWorkspaces = options.includeArchivedWorkspaces;
    }
    return backendRequest<StorageRunCleanupResponse>('storage.runCleanup', params);
  }
}

const _interfaceCheck: AppClient['storage'] | undefined = undefined as
  | LiveStorageClient
  | undefined;
void _interfaceCheck;
