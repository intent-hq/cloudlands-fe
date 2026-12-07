/**
 * Saved hosts sync between Electron's `ConnectionsStore` and the local `intentd`
 * daemon (`savedHosts.*`, PROTOCOL `methods/nodes.md` → "Machine transfer").
 *
 * - Mirrors saved owner hosts (never guest sessions or display-only rows) to
 *   the local daemon so `intentd machines list` and `intentd machines transfer`
 *   CLI commands see the same saved hosts.
 * - Imports newly transferred saved hosts from the local daemon (on connect and
 *   when `savedHosts:changed` with `action: "imported"` arrives) into Electron's
 *   `ConnectionsStore` so Settings → Machines → Hosts updates live.
 * - Tokens stay strictly in main-process memory and never reach the renderer.
 */

import {
  isConnectionAccent,
  isDaemonMode,
  isDetectedDeviceKind,
  isDeviceIconChoice,
  LOCAL_CONNECTION_ID,
  type ConnectionRecord,
} from '$shared/types/connections';
import { normalizeFingerprint } from './backend-connection';
import type { JsonRpcClient, JsonRpcNotification } from './json-rpc-client';
import type { NewConnection } from './connections-store';

interface SavedHostsSyncStore {
  list(): Promise<ConnectionRecord[]>;
  getDecryptedToken(id: string): Promise<string | null>;
  findMatching(identity: {
    hosts: string[];
    port: number;
    fingerprint: string | null;
  }): Promise<ConnectionRecord | null>;
  add(conn: NewConnection): Promise<ConnectionRecord>;
  setHosts(id: string, hosts: string[]): Promise<unknown>;
  setHostname(id: string, hostname: string): Promise<unknown>;
}

export interface SavedHostsSyncDeps {
  store: SavedHostsSyncStore;
  getLocalClient(): JsonRpcClient | undefined;
  broadcastConnectionsChanged(): Promise<void>;
  logger: {
    debug(msg: string, meta?: Record<string, unknown>): void;
    info(msg: string, meta?: Record<string, unknown>): void;
    warn(msg: string, meta?: Record<string, unknown>): void;
  };
}

interface DaemonSavedHostWithToken {
  id?: unknown;
  label?: unknown;
  host?: unknown;
  hosts?: unknown;
  port?: unknown;
  fingerprint?: unknown;
  tcAddress?: unknown;
  hostname?: unknown;
  detectHosts?: unknown;
  accent?: unknown;
  deviceIcon?: unknown;
  detectedDeviceKind?: unknown;
  daemonMode?: unknown;
  updatedAt?: unknown;
  token?: unknown;
}

function normalizedFp(fp: string | null | undefined): string | null {
  const key = normalizeFingerprint(fp ?? '');
  return key === '' ? null : key;
}

function isSavedHostsImportedNotification(notification: JsonRpcNotification): boolean {
  if (notification.method !== 'event:notification') return false;
  const event = (
    notification.params as { event?: { type?: unknown; data?: { action?: unknown } } } | null
  )?.event;
  return event?.type === 'savedHosts:changed' && event.data?.action === 'imported';
}

export interface SavedHostsSyncController {
  /** Import any new hosts from local intentd, then mirror desktop connections back. */
  reconcileWithLocalDaemon(): Promise<void>;
  /** Mirror desktop connections to local intentd (debounced). */
  scheduleMirrorToLocalDaemon(): void;
  /** Handle a live `savedHosts:changed` notification from local intentd. */
  handleLocalNotification(notification: JsonRpcNotification): void;
}

export function createSavedHostsSync(deps: SavedHostsSyncDeps): SavedHostsSyncController {
  let mirrorTimer: ReturnType<typeof setTimeout> | null = null;
  let importingFromDaemon = false;
  let hasCompletedImport = false;
  const incompleteImportIds = new Set<string>();
  let inFlight: Promise<void> = Promise.resolve();

  function enqueue(work: () => Promise<void>): Promise<void> {
    const next = inFlight.then(work, work);
    inFlight = next.catch(() => {});
    return next;
  }

  function localSupportsTransfer(client: JsonRpcClient | undefined): client is JsonRpcClient {
    return (
      client !== undefined &&
      client.getStatus() === 'connected' &&
      client.getNodeCapabilities()?.machineTransfer === 1
    );
  }

  async function readLocalOwnFingerprint(client: JsonRpcClient): Promise<string | null> {
    try {
      const info = (await client.request('server.pairingInfo', {}, { timeoutMs: 5_000 })) as {
        certFingerprint?: unknown;
      } | null;
      return typeof info?.certFingerprint === 'string' ? normalizedFp(info.certFingerprint) : null;
    } catch {
      return null;
    }
  }

  async function importFromLocalDaemon(
    client: JsonRpcClient,
  ): Promise<{ ok: true; imported: number } | { ok: false }> {
    let importedCount = 0;
    let changed = false;
    try {
      const result = (await client.request(
        'savedHosts.exportSecrets',
        {},
        { timeoutMs: 15_000 },
      )) as {
        hosts?: unknown;
      } | null;
      if (!Array.isArray(result?.hosts)) {
        hasCompletedImport = false;
        return { ok: false };
      }
      const rawHosts = result.hosts as DaemonSavedHostWithToken[];
      if (rawHosts.length === 0) {
        hasCompletedImport = true;
        return { ok: true, imported: 0 };
      }

      const ownFp = await readLocalOwnFingerprint(client);
      const currentList = await deps.store.list();
      importingFromDaemon = true;
      try {
        for (const entry of rawHosts) {
          const label = typeof entry.label === 'string' ? entry.label.trim() : '';
          const host = typeof entry.host === 'string' ? entry.host.trim() : '';
          const tcAddress =
            typeof entry.tcAddress === 'string' && entry.tcAddress.trim().length > 0
              ? entry.tcAddress.trim()
              : undefined;
          const port =
            typeof entry.port === 'number' && Number.isInteger(entry.port) && entry.port > 0
              ? entry.port
              : 0;
          const fingerprint = typeof entry.fingerprint === 'string' ? entry.fingerprint.trim() : '';
          const token = typeof entry.token === 'string' ? entry.token : '';
          if (!label || !port || (!host && !tcAddress) || !token) continue;

          const entryFp = normalizedFp(fingerprint);
          if (ownFp && entryFp && ownFp === entryFp) continue;

          const effectiveHost = host || tcAddress || '';
          const candidateHosts = Array.isArray(entry.hosts)
            ? entry.hosts.filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
            : [];
          const matchHosts =
            candidateHosts.length > 0 ? candidateHosts : effectiveHost ? [effectiveHost] : [];
          const existing =
            (await deps.store.findMatching({
              hosts: matchHosts,
              port,
              fingerprint: fingerprint || null,
            })) ??
            (tcAddress
              ? (currentList.find(
                  (c) => c.id !== LOCAL_CONNECTION_ID && c.tcAddress === tcAddress,
                ) ?? null)
              : null);
          let targetId: string;
          if (existing) {
            if (!incompleteImportIds.has(existing.id)) continue;
            targetId = existing.id;
          } else {
            const added = await deps.store.add({
              label,
              host: effectiveHost,
              port,
              fingerprint,
              token,
              ...(tcAddress ? { tcAddress } : {}),
              ...(typeof entry.detectHosts === 'boolean' ? { detectHosts: entry.detectHosts } : {}),
              ...(isConnectionAccent(entry.accent) ? { accent: entry.accent } : {}),
              ...(isDeviceIconChoice(entry.deviceIcon) ? { deviceIcon: entry.deviceIcon } : {}),
              ...(isDetectedDeviceKind(entry.detectedDeviceKind)
                ? { detectedDeviceKind: entry.detectedDeviceKind }
                : {}),
              ...(isDaemonMode(entry.daemonMode) ? { daemonMode: entry.daemonMode } : {}),
            });
            targetId = added.id;
            incompleteImportIds.add(targetId);
            changed = true;
          }
          if (Array.isArray(entry.hosts)) {
            const validHosts = entry.hosts.filter(
              (h): h is string => typeof h === 'string' && h.trim().length > 0,
            );
            if (validHosts.length > 0) {
              await deps.store.setHosts(targetId, validHosts);
              changed = true;
            }
          }
          if (typeof entry.hostname === 'string' && entry.hostname.trim().length > 0) {
            await deps.store.setHostname(targetId, entry.hostname.trim());
            changed = true;
          }
          incompleteImportIds.delete(targetId);
          importedCount += 1;
        }
      } finally {
        importingFromDaemon = false;
      }

      if (importedCount > 0) {
        deps.logger.info('Imported transferred saved hosts from local intentd', {
          count: importedCount,
        });
        await deps.broadcastConnectionsChanged();
      }
      hasCompletedImport = true;
      return { ok: true, imported: importedCount };
    } catch (error) {
      hasCompletedImport = false;
      if (changed) {
        try {
          await deps.broadcastConnectionsChanged();
        } catch {
          // Best-effort UI sync after partial local import.
        }
      }
      deps.logger.debug('savedHosts import from local intentd failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      return { ok: false };
    }
  }

  async function mirrorToLocalDaemon(client: JsonRpcClient): Promise<void> {
    const records = await deps.store.list();
    const payload: Array<Record<string, unknown>> = [];
    for (const record of records) {
      if (record.id === LOCAL_CONNECTION_ID || record.displayOnly) continue;
      const host = (record.host ?? '').trim();
      const tcAddress = record.tcAddress?.trim() || undefined;
      const port = record.port ?? 0;
      if ((!host && !tcAddress) || port <= 0) continue;
      const token = await deps.store.getDecryptedToken(record.id);
      if (!token) continue;
      payload.push({
        id: record.id,
        label: record.label,
        host,
        hosts: record.hosts && record.hosts.length > 0 ? record.hosts : host ? [host] : [],
        port,
        fingerprint: record.fingerprint ?? '',
        ...(tcAddress ? { tcAddress } : {}),
        ...(record.hostname ? { hostname: record.hostname } : {}),
        detectHosts: record.detectHosts ?? true,
        ...(record.accent ? { accent: record.accent } : {}),
        ...(record.deviceIcon ? { deviceIcon: record.deviceIcon } : {}),
        ...(record.detectedDeviceKind ? { detectedDeviceKind: record.detectedDeviceKind } : {}),
        ...(record.daemonMode ? { daemonMode: record.daemonMode } : {}),
        updatedAt: Date.now(),
        token,
      });
    }
    try {
      await client.request(
        'savedHosts.upsert',
        { hosts: payload, mode: 'sync', replaceAll: true },
        { timeoutMs: 15_000 },
      );
    } catch (error) {
      deps.logger.debug('savedHosts.upsert mirror skipped', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    reconcileWithLocalDaemon(): Promise<void> {
      return enqueue(async () => {
        const client = deps.getLocalClient();
        if (!localSupportsTransfer(client)) return;
        const imported = await importFromLocalDaemon(client);
        if (!imported.ok) return;
        await mirrorToLocalDaemon(client);
      });
    },

    scheduleMirrorToLocalDaemon(): void {
      if (importingFromDaemon) return;
      if (mirrorTimer) return;
      mirrorTimer = setTimeout(() => {
        mirrorTimer = null;
        void enqueue(async () => {
          const client = deps.getLocalClient();
          if (!localSupportsTransfer(client)) return;
          if (!hasCompletedImport) {
            const imported = await importFromLocalDaemon(client);
            if (!imported.ok) return;
          }
          await mirrorToLocalDaemon(client);
        });
      }, 600);
    },

    handleLocalNotification(notification: JsonRpcNotification): void {
      if (!isSavedHostsImportedNotification(notification)) return;
      void enqueue(async () => {
        const client = deps.getLocalClient();
        if (!localSupportsTransfer(client)) return;
        await importFromLocalDaemon(client);
      });
    },
  };
}
