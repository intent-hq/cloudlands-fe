import { LOCAL_CONNECTION_ID, type ConnectionRecord } from './types/connections';

/**
 * Normalized fingerprint comparison key, or null when unusable — mirrors
 * `backend-connection.ts` (`AA:BB:...` colon-separated uppercase hex byte
 * pairs) for hex fingerprints with any case or delimiters, falling back to
 * trimmed uppercase for non-hex strings.
 */
export function normalizeFingerprint(fingerprint: string | undefined | null): string | null {
  const trimmed = (fingerprint ?? '').trim();
  if (trimmed === '') return null;
  if (/^[0-9a-fA-F:\-\s]+$/.test(trimmed)) {
    const hex = trimmed.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
    if (hex.length === 0) return null;
    if (hex.length >= 2 && hex.length % 2 === 0) {
      return hex.match(/.{2}/g)?.join(':') ?? null;
    }
  }
  return trimmed.toUpperCase();
}

/** The Keychain machine identity (docs/protocol/backend-keychain.md). */
export function backendIdentity(backend: {
  host: string;
  port: number;
  fingerprint?: string | null;
  tcAddress?: string | null;
}): string {
  const fingerprint = normalizeFingerprint(backend.fingerprint);
  if (fingerprint) return `fp:${fingerprint}`;
  const host = backend.host.trim().toLowerCase();
  if (host) return `addr:${host}:${backend.port}`;
  return `tc:${backend.tcAddress?.trim() ?? ''}`;
}

/**
 * The `backendId` that the local Assistant passes to `backends.relayCall` for a
 * saved machine. Null when this app does not report the machine: the local
 * machine itself, a display-only row, or a record without an address.
 */
export function assistantBackendId(record: ConnectionRecord): string | null {
  if (record.id === LOCAL_CONNECTION_ID || record.displayOnly) return null;
  if (!record.host && !record.tcAddress) return null;
  return backendIdentity({
    host: record.host ?? '',
    port: record.port ?? 0,
    fingerprint: record.fingerprint,
    tcAddress: record.tcAddress,
  });
}
