import net from 'node:net';
import tls from 'node:tls';

import { isTcAddress } from '$shared/tc-address';
import type { BackendConnectionConfig } from './backend-connection';

/** One observed per-host certificate-pin mismatch (#1746 race surfacing). */
export interface HostCertMismatch {
  /** Candidate host that presented the mismatching certificate. */
  host: string;
  /** Pinned fingerprint (colon-hex uppercase). */
  expected: string;
  /** Fingerprint the peer actually presented (colon-hex uppercase). */
  actual: string;
}

/**
 * Raised when a `wss` peer presents a certificate whose SHA-256 fingerprint
 * does not match the pinned value (PROTOCOL §1.2). Distinct from a generic
 * connect failure so the switch/UI layer can surface the "certificate changed"
 * failure modal instead of a transient reconnect. When raised by the
 * multi-host race, `mismatches` carries every per-host mismatch observed;
 * `expected`/`actual` mirror the first one so consumers that predate the
 * aggregation keep working unchanged.
 */
export class PinMismatchError extends Error {
  /** Pinned fingerprint (colon-hex uppercase). */
  readonly expected: string;
  /** Fingerprint the peer actually presented (colon-hex uppercase). */
  readonly actual: string;
  /**
   * Every per-host mismatch observed. Empty for single-host errors raised
   * below the race layer (where the host is not known).
   */
  readonly mismatches: HostCertMismatch[];
  constructor(expected: string, actual: string, mismatches: HostCertMismatch[] = []) {
    const hosts = mismatches.map((m) => m.host).join(', ');
    super(
      `certificate fingerprint mismatch: expected ${expected || '(none)'}, got ${actual || '(none)'}${
        hosts ? ` (hosts: ${hosts})` : ''
      }`,
    );
    this.name = 'PinMismatchError';
    this.expected = expected;
    this.actual = actual;
    this.mismatches = mismatches;
  }
}

/**
 * Candidate direct `wss` hosts in preference order, skipping tc addresses and
 * duplicates.
 */
export function candidateWssHosts(config: BackendConnectionConfig): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [config.host ?? '', ...(config.hosts ?? [])]) {
    const host = raw.trim();
    if (!host || isTcAddress(host) || seen.has(host)) continue;
    seen.add(host);
    out.push(host);
  }
  return out;
}

/**
 * Normalize a SHA-256 certificate fingerprint to uppercase colon-separated hex.
 */
export function normalizeFingerprint(fingerprint: string): string {
  const hex = fingerprint.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
  return hex.match(/.{2}/g)?.join(':') ?? '';
}

/**
 * Open a TLS socket that stays corked until the peer certificate's SHA-256
 * fingerprint matches `expected`, destroying it with {@link PinMismatchError}
 * before any application bytes leave the client.
 */
export function pinnedTlsConnect(
  connectOptions: tls.ConnectionOptions,
  expected: string,
): tls.TLSSocket {
  const opts: tls.ConnectionOptions & { host?: string } = { ...connectOptions, path: undefined };
  if (!opts.servername && opts.servername !== '') {
    opts.servername = net.isIP(opts.host ?? '') ? '' : opts.host;
  }
  const socket = tls.connect(opts);
  socket.cork();
  socket.once('secureConnect', () => {
    const actual = normalizeFingerprint(socket.getPeerCertificate()?.fingerprint256 ?? '');
    if (actual !== expected) {
      socket.destroy(new PinMismatchError(expected, actual));
      return;
    }
    socket.uncork();
  });
  return socket;
}
