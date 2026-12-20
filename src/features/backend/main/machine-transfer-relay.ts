/**
 * Machine transfer relay (main process) — copy-only transfer of a host's
 * runners (exposed machines, invite-only nodes, cloud entries, runner order
 * and strategy) and this app's saved hosts to another connected host.
 *
 * All secrets (delegated `intent://node` URIs, cloud `apiKey`s, and saved-host
 * bearer tokens) stay strictly inside main-process local variables and are
 * never logged, persisted to renderer storage, or returned over IPC.
 */

import { LOCAL_CONNECTION_ID, type ConnectionRecord } from '$shared/types/connections';
import type {
  MachineStrategy,
  MachineTransferCloudOutcome,
  MachineTransferFailureCode,
  MachineTransferHostOutcome,
  MachineTransferItemStatus,
  MachineTransferPreviewCloud,
  MachineTransferPreviewHost,
  MachineTransferPreviewResult,
  MachineTransferPreviewRunner,
  MachineTransferRequest,
  MachineTransferRunnerOutcome,
  MachineTransferRunResult,
} from '$shared/types/remote-machines';
import { normalizeFingerprint } from './backend-connection';
import { relayErrorMessage } from './json-rpc-errors';
import type {
  RemoteMachineBackend,
  RemoteMachineRelay,
  RemoteMachineRpcClient,
} from './remote-machine-relay';

export interface MachineTransferEndpoint {
  connectionId: string;
  client: RemoteMachineRpcClient;
  supportsMachineTransfer: boolean;
  supportsRemoteMachines: boolean;
}

export interface MachineTransferRelayDeps {
  localConnectionId: string;
  listConnections(): Promise<ConnectionRecord[]>;
  getDecryptedToken(id: string): Promise<string | null>;
  isOwnerConnection(id: string): Promise<boolean>;
  ensureTargetEndpoint(connectionId: string): Promise<MachineTransferEndpoint | null>;
  ensureOwnerMachineConnected(connectionId: string): Promise<boolean>;
  getRemoteMachineRelay(): RemoteMachineRelay;
  logger: {
    info(msg: string, meta?: Record<string, unknown>): void;
    warn(msg: string, meta?: Record<string, unknown>): void;
  };
}

export interface MachineTransferRelay {
  preview(
    params: MachineTransferRequest,
    source: MachineTransferEndpoint,
  ): Promise<MachineTransferPreviewResult>;
  run(
    params: MachineTransferRequest,
    source: MachineTransferEndpoint,
  ): Promise<MachineTransferRunResult>;
}

const EXPORT_TIMEOUT_MS = 120_000;
const IMPORT_TIMEOUT_MS = 180_000;
const INFO_TIMEOUT_MS = 15_000;

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

function normalizedFp(fp: string | null | undefined): string | null {
  const key = normalizeFingerprint(fp ?? '');
  return key === '' ? null : key;
}

function fail(
  code: MachineTransferFailureCode,
  message?: string,
): { success: false; code: MachineTransferFailureCode; message?: string } {
  return { success: false, code, ...(message ? { message } : {}) };
}

function parseStatus(value: unknown): MachineTransferItemStatus {
  switch (value) {
    case 'copied':
    case 'already-present':
    case 'skipped-self':
    case 'update-required':
    case 'unreachable':
    case 'revoked':
      return value;
    default:
      return 'failed';
  }
}

interface BackendInfo {
  backendId: string;
  backendName: string;
  fingerprint: string | null;
}

async function readBackendInfo(client: RemoteMachineRpcClient): Promise<BackendInfo> {
  const res = (await client.request(
    'remoteMachines.backendInfo',
    {},
    { timeoutMs: INFO_TIMEOUT_MS },
  )) as Record<string, unknown> | undefined;
  return {
    backendId: text(res?.backendId) ? res.backendId : '',
    backendName: text(res?.backendName) ? res.backendName : '',
    fingerprint: text(res?.fingerprint) ? normalizedFp(res.fingerprint) : null,
  };
}

function filterTransferableHosts(
  connections: readonly ConnectionRecord[],
  targetConnectionId: string,
  targetFingerprint: string | null,
): ConnectionRecord[] {
  return connections.filter((conn) => {
    if (conn.id === LOCAL_CONNECTION_ID || conn.displayOnly) return false;
    if (conn.id === targetConnectionId) return false;
    const host = (conn.host ?? '').trim();
    const tc = conn.tcAddress?.trim() ?? '';
    if ((!host && !tc) || !conn.port || conn.port <= 0) return false;
    const fp = normalizedFp(conn.fingerprint);
    if (targetFingerprint && fp && fp === targetFingerprint) return false;
    return true;
  });
}

export function createMachineTransferRelay(deps: MachineTransferRelayDeps): MachineTransferRelay {
  async function resolveEndpoints(
    params: MachineTransferRequest,
    source: MachineTransferEndpoint,
  ): Promise<
    | {
        ok: true;
        target: MachineTransferEndpoint;
        targetInfo: BackendInfo;
        sourceInfo: BackendInfo;
        targetLabel: string;
        connections: ConnectionRecord[];
      }
    | { ok: false; failure: { success: false; code: MachineTransferFailureCode; message?: string } }
  > {
    if (params.targetConnectionId === source.connectionId) {
      return { ok: false, failure: fail('same-machine') };
    }
    if (!(await deps.isOwnerConnection(source.connectionId))) {
      return { ok: false, failure: fail('not-owner') };
    }
    if (!(await deps.isOwnerConnection(params.targetConnectionId))) {
      return { ok: false, failure: fail('not-owner') };
    }
    if (!source.supportsMachineTransfer) {
      return { ok: false, failure: fail('unsupported-source') };
    }
    const target = await deps.ensureTargetEndpoint(params.targetConnectionId);
    if (!target) {
      return { ok: false, failure: fail('target-not-connected') };
    }
    if (!target.supportsMachineTransfer) {
      return { ok: false, failure: fail('unsupported-target') };
    }
    const connections = await deps.listConnections();
    const targetRecord = connections.find((c) => c.id === params.targetConnectionId);
    const [sourceInfo, targetInfo] = await Promise.all([
      readBackendInfo(source.client),
      readBackendInfo(target.client),
    ]);
    return {
      ok: true,
      target,
      sourceInfo,
      targetInfo,
      targetLabel: targetRecord?.label || targetInfo.backendName || 'Target',
      connections,
    };
  }

  return {
    async preview(params, source): Promise<MachineTransferPreviewResult> {
      try {
        const resolved = await resolveEndpoints(params, source);
        if (!resolved.ok) return resolved.failure;
        const { sourceInfo, targetInfo, targetLabel, connections } = resolved;
        const includeRunners = params.includeRunners !== false;
        const includeHosts = params.includeHosts !== false;

        let runners: MachineTransferPreviewRunner[] = [];
        let cloudEntries: MachineTransferPreviewCloud[] = [];
        let strategy: MachineStrategy = 'order';
        let hasOrder = false;

        if (includeRunners) {
          const exported = (await source.client.request(
            'remoteMachines.transferExport',
            {
              targetBackendId: targetInfo.backendId,
              targetBackendName: targetLabel,
              includeInvites: false,
            },
            { timeoutMs: INFO_TIMEOUT_MS },
          )) as Record<string, unknown>;

          if (Array.isArray(exported?.runners)) {
            runners = exported.runners.flatMap((entry): MachineTransferPreviewRunner[] => {
              if (!record(entry) || !text(entry.id) || !text(entry.name)) return [];
              const status =
                entry.status === 'skipped-self' || entry.status === 'revoked'
                  ? entry.status
                  : 'preview';
              return [{ id: entry.id, name: entry.name, status }];
            });
          }
          if (Array.isArray(exported?.cloudEntries)) {
            cloudEntries = exported.cloudEntries.flatMap((entry): MachineTransferPreviewCloud[] => {
              if (!record(entry) || !text(entry.id) || !text(entry.name) || !text(entry.provider))
                return [];
              return [{ id: entry.id, name: entry.name, provider: entry.provider }];
            });
          }
          if (exported?.strategy === 'leastBusy') strategy = 'leastBusy';
          hasOrder = Array.isArray(exported?.order) && exported.order.length > 0;
        }

        const savedHosts: MachineTransferPreviewHost[] = includeHosts
          ? filterTransferableHosts(
              connections,
              params.targetConnectionId,
              targetInfo.fingerprint,
            ).map((conn) => ({
              id: conn.id,
              label: conn.label,
              host: conn.host ?? '',
              port: conn.port ?? 0,
              ...(conn.tcAddress ? { tcAddress: conn.tcAddress } : {}),
              ...(conn.daemonMode ? { daemonMode: conn.daemonMode } : {}),
            }))
          : [];

        return {
          success: true,
          sourceName: sourceInfo.backendName,
          targetName: targetLabel,
          runners,
          cloudEntries,
          savedHosts,
          strategy,
          hasOrder,
        };
      } catch (error) {
        return fail('failed', relayErrorMessage(error));
      }
    },

    async run(params, source): Promise<MachineTransferRunResult> {
      try {
        const resolved = await resolveEndpoints(params, source);
        if (!resolved.ok) return resolved.failure;
        const { target, targetInfo, targetLabel, connections } = resolved;
        const includeRunners = params.includeRunners !== false;
        const includeHosts = params.includeHosts !== false;

        const preRunnerOutcomes: MachineTransferRunnerOutcome[] = [];
        const readyRunners: Array<{ id: string; name: string; inviteUri: string }> = [];
        let exportedCloud: unknown[] = [];
        let exportedOrder: unknown = undefined;
        let exportedStrategy: unknown = undefined;
        let exportedRoles: unknown = undefined;

        if (includeRunners) {
          const exported = (await source.client.request(
            'remoteMachines.transferExport',
            {
              targetBackendId: targetInfo.backendId,
              targetBackendName: targetLabel,
              includeInvites: true,
            },
            { timeoutMs: EXPORT_TIMEOUT_MS },
          )) as Record<string, unknown>;

          const ownerByFp = new Map<string, string>();
          for (const conn of connections) {
            if (conn.id === LOCAL_CONNECTION_ID || conn.displayOnly) continue;
            const fp = normalizedFp(conn.fingerprint);
            if (fp) ownerByFp.set(fp, conn.id);
          }

          const targetBackend: RemoteMachineBackend = {
            connectionId: target.connectionId,
            client: target.client,
            supportsRemoteMachines: target.supportsRemoteMachines,
          };

          if (Array.isArray(exported?.runners)) {
            for (const raw of exported.runners) {
              if (!record(raw) || !text(raw.id) || !text(raw.name)) continue;
              if (raw.status === 'ready' && text(raw.inviteUri)) {
                readyRunners.push({ id: raw.id, name: raw.name, inviteUri: raw.inviteUri });
                continue;
              }
              // Fallback for runners on older intentd (< nodeProtocol 25): if this app
              // holds an owner connection to the runner, expose it directly to Target.
              if (raw.status === 'update-required' && text(raw.fingerprint)) {
                const ownerConnId = ownerByFp.get(normalizedFp(raw.fingerprint) ?? '');
                if (ownerConnId && (await deps.ensureOwnerMachineConnected(ownerConnId))) {
                  const exposeRes = await deps
                    .getRemoteMachineRelay()
                    .expose({ machineConnectionId: ownerConnId }, targetBackend);
                  if (exposeRes.success) {
                    preRunnerOutcomes.push({ id: raw.id, name: raw.name, status: 'copied' });
                    continue;
                  }
                }
              }
              preRunnerOutcomes.push({
                id: raw.id,
                name: raw.name,
                status: parseStatus(raw.status),
                ...(text(raw.error) ? { error: raw.error } : {}),
              });
            }
          }

          if (Array.isArray(exported?.cloudEntries)) exportedCloud = exported.cloudEntries;
          if (Array.isArray(exported?.order)) exportedOrder = exported.order;
          if (typeof exported?.strategy === 'string') exportedStrategy = exported.strategy;
          if (Array.isArray(exported?.roles)) exportedRoles = exported.roles;
        }

        const savedHostsPayload: Array<Record<string, unknown>> = [];
        if (includeHosts) {
          const hostsToSend = filterTransferableHosts(
            connections,
            params.targetConnectionId,
            targetInfo.fingerprint,
          );
          for (const conn of hostsToSend) {
            const token = await deps.getDecryptedToken(conn.id);
            if (!token) continue;
            const host = (conn.host ?? '').trim();
            const tcAddress = conn.tcAddress?.trim() || undefined;
            savedHostsPayload.push({
              id: conn.id,
              label: conn.label,
              host,
              hosts: conn.hosts && conn.hosts.length > 0 ? conn.hosts : host ? [host] : [],
              port: conn.port ?? 0,
              fingerprint: conn.fingerprint ?? '',
              ...(tcAddress ? { tcAddress } : {}),
              ...(conn.hostname ? { hostname: conn.hostname } : {}),
              detectHosts: conn.detectHosts ?? true,
              ...(conn.accent ? { accent: conn.accent } : {}),
              ...(conn.deviceIcon ? { deviceIcon: conn.deviceIcon } : {}),
              ...(conn.detectedDeviceKind ? { detectedDeviceKind: conn.detectedDeviceKind } : {}),
              ...(conn.daemonMode ? { daemonMode: conn.daemonMode } : {}),
              updatedAt: Date.now(),
              token,
            });
          }
        }

        const importParams: Record<string, unknown> = {};
        if (includeRunners) {
          importParams.runners = readyRunners;
          importParams.cloudEntries = exportedCloud;
          if (exportedOrder !== undefined) importParams.order = exportedOrder;
          if (exportedStrategy !== undefined) importParams.strategy = exportedStrategy;
          if (exportedRoles !== undefined) importParams.roles = exportedRoles;
        }
        if (includeHosts) {
          importParams.savedHosts = savedHostsPayload;
        }

        const imported = (await target.client.request(
          'remoteMachines.transferImport',
          importParams,
          { timeoutMs: IMPORT_TIMEOUT_MS },
        )) as Record<string, unknown>;

        const importedRunners: MachineTransferRunnerOutcome[] = Array.isArray(imported?.runners)
          ? imported.runners.flatMap((raw): MachineTransferRunnerOutcome[] => {
              if (!record(raw) || !text(raw.id) || !text(raw.name)) return [];
              return [
                {
                  id: raw.id,
                  name: raw.name,
                  status: parseStatus(raw.status),
                  ...(text(raw.error) ? { error: raw.error } : {}),
                },
              ];
            })
          : [];

        const cloudEntries: MachineTransferCloudOutcome[] = Array.isArray(imported?.cloudEntries)
          ? imported.cloudEntries.flatMap((raw): MachineTransferCloudOutcome[] => {
              if (!record(raw) || !text(raw.name)) return [];
              return [
                {
                  id: text(raw.id) ? raw.id : '',
                  name: raw.name,
                  provider: text(raw.provider) ? raw.provider : 'e2b',
                  status: parseStatus(raw.status),
                  ...(text(raw.error) ? { error: raw.error } : {}),
                },
              ];
            })
          : [];

        const savedHostItems = record(imported?.savedHosts) ? imported.savedHosts.items : undefined;
        const savedHosts: MachineTransferHostOutcome[] = Array.isArray(savedHostItems)
          ? savedHostItems.flatMap((raw): MachineTransferHostOutcome[] => {
              if (!record(raw)) return [];
              return [
                {
                  identity: text(raw.identity) ? raw.identity : '',
                  label: text(raw.label) ? raw.label : '',
                  status: parseStatus(raw.status),
                  ...(text(raw.error) ? { error: raw.error } : {}),
                },
              ];
            })
          : [];

        deps.logger.info('Completed machine transfer', {
          target: target.connectionId,
          runners: preRunnerOutcomes.length + importedRunners.length,
          cloudEntries: cloudEntries.length,
          savedHosts: savedHosts.length,
        });

        return {
          success: true,
          targetName: targetLabel,
          runners: [...preRunnerOutcomes, ...importedRunners],
          cloudEntries,
          orderApplied: imported?.orderApplied === true,
          strategyApplied: imported?.strategyApplied === true,
          savedHosts,
        };
      } catch (error) {
        return fail('failed', relayErrorMessage(error));
      }
    },
  };
}
