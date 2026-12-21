/**
 * Where the backend layer reads cloud tenants (Labs: Intent account).
 *
 * The cloud-account feature registers a provider at start
 * (`cloud-account.ipc.ts`); until then, and in tests that do not register
 * one, there are no cloud tenants. Keeping this module free of Electron
 * imports lets the backend layer depend on it without pulling in the
 * account session.
 */
import type { ConnectionRecord } from '$shared/types/connections';
import type { CloudTenantDial } from './cloud-tenant-socket';

/** What a `1008` revocation led to (see `cloud-tenants.ts`). */
export type CloudRevocationOutcome =
  'removed' | 'reconnect' | 'signed-out' | 'unavailable' | 'access-removed';

export interface CloudTenantsChangeEvent {
  /** Connection ids that left the list. */
  removed: string[];
  /** Connection ids that may connect again. */
  reconnect: string[];
  /** Names of tenants whose access ended (the user is told once). */
  accessEnded?: string[];
}

export interface CloudTenantDialTarget {
  host: string;
  port: number;
  dial: CloudTenantDial;
  record: ConnectionRecord;
}

export interface CloudTenantProvider {
  /** Token-free records; `[]` while the Labs switch is off. */
  list(): Promise<ConnectionRecord[]>;
  /** Dial details for a `cloud:` id; `null` when it is not a listed tenant. */
  resolve(connectionId: string): Promise<CloudTenantDialTarget | null>;
  /** A socket closed with `1008`; `null` when the switch is off. */
  revoked(connectionId: string): Promise<CloudRevocationOutcome | null>;
  /** The user asked to connect to `connectionId`: clear a stop after repeated revocations. */
  retry(connectionId: string): void;
}

let provider: CloudTenantProvider | null = null;
const listeners = new Set<(change: CloudTenantsChangeEvent) => void>();

export function setCloudTenantProvider(next: CloudTenantProvider | null): void {
  provider = next;
}

export function listCloudTenantRecords(): Promise<ConnectionRecord[]> {
  return provider ? provider.list() : Promise.resolve([]);
}

export function resolveCloudTenantDial(
  connectionId: string,
): Promise<CloudTenantDialTarget | null> {
  return provider ? provider.resolve(connectionId) : Promise.resolve(null);
}

export function cloudTenantRevoked(connectionId: string): Promise<CloudRevocationOutcome | null> {
  return provider ? provider.revoked(connectionId) : Promise.resolve(null);
}

export function retryCloudTenant(connectionId: string): void {
  provider?.retry(connectionId);
}

export function emitCloudTenantsChanged(change: CloudTenantsChangeEvent): void {
  for (const listener of listeners) listener(change);
}

export function onCloudTenantsChanged(
  listener: (change: CloudTenantsChangeEvent) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
