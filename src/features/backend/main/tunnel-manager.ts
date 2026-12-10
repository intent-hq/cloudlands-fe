/**
 * TunnelManager — loopback port forwarding over the daemon's `/tunnel`
 * WebSocket (intent-hq/monorepo#2323, tunneling fallback).
 *
 * When hostname rewriting cannot reach a daemon-host port (server bound to
 * `127.0.0.1`, firewall), the embedded browser instead loads
 * `http://127.0.0.1:<localPort>` where `<localPort>` is a client-loopback
 * listener whose accepted sockets are multiplexed as streams over ONE
 * authenticated WebSocket to the daemon's `/tunnel` route. The daemon
 * connects each stream to `127.0.0.1:<remotePort>` on its own loopback
 * (`intent-transport/src/tunnel.rs`).
 *
 * Frame contract (frozen by the landed intentd implementation): each binary
 * WebSocket message is one mux frame `[opcode u8][streamId u32 BE][payload]`
 * — the WebSocket provides message boundaries, so no length prefix.
 *
 * | opcode | name       | payload         | direction       |
 * |--------|------------|-----------------|-----------------|
 * | 0x01   | `OPEN`     | port `u16` BE   | client → daemon |
 * | 0x02   | `OPEN_OK`  | (empty)         | daemon → client |
 * | 0x03   | `OPEN_ERR` | UTF-8 message   | daemon → client |
 * | 0x04   | `DATA`     | raw bytes       | both            |
 * | 0x05   | `EOF`      | (empty)         | both            |
 * | 0x06   | `CLOSE`    | (empty)         | both            |
 * | 0x07   | `CREDIT`   | credit `u32` BE | client → daemon |
 *
 * Per-stream flow control (daemon → client direction, intent-hq/intent#5482):
 * the daemon grants each stream a fixed 1 MiB window at `OPEN_OK` and only
 * reads its loopback peer while credit remains; every `DATA` payload it sends
 * consumes that many bytes. The client replenishes with `CREDIT` once the
 * bytes have been flushed to the local socket — never for bytes still queued
 * in Node's write buffer — coalesced to one frame per 64 KiB or per flushed
 * backlog, whichever comes first. A local socket that never drains therefore
 * grants nothing and stalls only its own stream, not its siblings or the
 * heartbeat. `CREDIT` is sent only when the connected daemon's `client.hello`
 * `protocolVersion` is ≥ {@link CREDIT_MIN_PROTOCOL} (a pre-credit daemon
 * rejects the unknown opcode with 1002); otherwise the client behaves exactly
 * as before — bytes are still tracked, nothing is sent. The version is
 * re-read before granting credit; unknown compatibility retains flushed bytes
 * until hello arrives, including streams already at their window limit.
 * The client → daemon direction is
 * bounded daemon-side.
 *
 * Lifecycle: `ensureTunnel()` lazily opens the single `/tunnel` socket,
 * reusing the active transport's URL/token (and cert pin for `wss`). A `wss`
 * config with direct hosts or a Tailcat address races one socket per candidate
 * — first pin-verified `open` wins, losers are terminated — mirroring the
 * JSON-RPC transport's multi-host connect.
 * `forwardPort(remotePort)` resolves with the ephemeral local port of a
 * `net.createServer` on `127.0.0.1`. Each accepted connection joins bounded fair admission, allocates a
 * streamId, sends `OPEN` when eligible, and relays bytes both ways once `OPEN_OK` arrives
 * (capacity `OPEN_ERR` waits and retries only before `OPEN_OK`; other rejections destroy the local socket; a definitively connection-refused
 * `OPEN_ERR` additionally drops the whole forward — the daemon-side server is
 * gone — so the next `forwardPort()` recreates it fresh). Backpressure pauses
 * local sockets against `ws.bufferedAmount`; forwards live until explicitly
 * closed (`closeForward`), the backend switches (`dispose()`), or the app
 * quits — there is no idle sweep. A tunnel drop destroys in-flight streams
 * but keeps every forward's local listener (and its local port) open; the
 * next accepted connection reconnects the tunnel lazily and relays through
 * the fresh socket.
 */
import net from 'node:net';
import { createRequire } from 'node:module';
import type { IncomingMessage } from 'node:http';
import tls from 'node:tls';

import { Logger } from '$shared/logger';
import { isTcAddress } from '$shared/tc-address';
import {
  AuthRejectedError,
  candidateWssHosts,
  normalizeFingerprint,
  pinnedTlsConnect,
  PinMismatchError,
  type BackendConnectionConfig,
} from './backend-connection';
import { protocolVersionAtLeast, type ProtocolVersion } from '$shared/protocol-version';
import { createTailcatTunnel, resolveTailcatBinaryPath, type TailcatSpawn } from './tailcat-tunnel';

const logger = new Logger('TunnelManager');

// The `ws` package is CJS and the vitest suite aliases the ESM import to a
// browser-safe stub (see `vitest.config.ts`); `createRequire` sidesteps both.
const nodeRequire = createRequire(import.meta.url);
const { WebSocket: NodeWebSocket } = nodeRequire('ws') as {
  WebSocket: typeof import('ws').WebSocket;
};

/** `OPEN` — ask the daemon to connect `127.0.0.1:<port>` (payload: port u16 BE). */
const OP_OPEN = 0x01;
/** `OPEN_OK` — the daemon-side TCP connect succeeded (no payload). */
const OP_OPEN_OK = 0x02;
/** `OPEN_ERR` — the connect failed / was refused (payload: UTF-8 message). */
const OP_OPEN_ERR = 0x03;
/** `DATA` — raw stream bytes (payload may be empty). */
export const OP_DATA = 0x04;
/** `EOF` — half-close: no more data in the sender's direction (no payload). */
const OP_EOF = 0x05;
/** `CLOSE` — full stream teardown (no payload). */
const OP_CLOSE = 0x06;
/** `CREDIT` — grant the daemon more daemon→client `DATA` bytes (payload: credit u32 BE, > 0). */
export const OP_CREDIT = 0x07;

/** Frame header length: opcode (1 byte) + streamId (4 bytes, big-endian). */
export const HEADER_LEN = 5;

/**
 * Flushed-but-ungranted bytes per stream at which a `CREDIT` is sent even
 * while more bytes are still queued on the local socket; a fully flushed
 * backlog sends whatever is pending regardless of size.
 */
const CREDIT_COALESCE_BYTES = 64 * 1024;
/** Retry a late backend hello even when the daemon has exhausted its window. */
const CREDIT_NEGOTIATION_RETRY_MS = 100;
/** First daemon protocol version whose `/tunnel` decoder accepts `CREDIT`. */
const CREDIT_MIN_PROTOCOL = { major: 10, minor: 4 } as const;

/**
 * Largest `DATA` payload the daemon accepts per frame
 * (`intent-transport::tunnel::MAX_DATA_PAYLOAD_BYTES`); larger local reads
 * are split across multiple frames.
 */
export const MAX_DATA_PAYLOAD_BYTES = 1024 * 1024;

/** One decoded mux frame (`[opcode u8][streamId u32 BE][payload]`). */
export type TunnelFrame =
  | { type: 'open'; streamId: number; port: number }
  | { type: 'openOk'; streamId: number }
  | { type: 'openErr'; streamId: number; message: string }
  | { type: 'data'; streamId: number; payload: Buffer }
  | { type: 'eof'; streamId: number }
  | { type: 'close'; streamId: number }
  | { type: 'credit'; streamId: number; credit: number };

/** Encode a frame into its `[opcode u8][streamId u32 BE][payload]` wire form. */
export function encodeFrame(frame: TunnelFrame): Buffer {
  const build = (opcode: number, streamId: number, payload: Buffer): Buffer => {
    const header = Buffer.allocUnsafe(HEADER_LEN);
    header.writeUInt8(opcode, 0);
    header.writeUInt32BE(streamId >>> 0, 1);
    return payload.length > 0 ? Buffer.concat([header, payload]) : header;
  };
  switch (frame.type) {
    case 'open': {
      const port = Buffer.allocUnsafe(2);
      port.writeUInt16BE(frame.port, 0);
      return build(OP_OPEN, frame.streamId, port);
    }
    case 'openOk':
      return build(OP_OPEN_OK, frame.streamId, Buffer.alloc(0));
    case 'openErr':
      return build(OP_OPEN_ERR, frame.streamId, Buffer.from(frame.message, 'utf8'));
    case 'data':
      return build(OP_DATA, frame.streamId, frame.payload);
    case 'eof':
      return build(OP_EOF, frame.streamId, Buffer.alloc(0));
    case 'close':
      return build(OP_CLOSE, frame.streamId, Buffer.alloc(0));
    case 'credit': {
      const credit = Buffer.allocUnsafe(4);
      credit.writeUInt32BE(frame.credit, 0);
      return build(OP_CREDIT, frame.streamId, credit);
    }
  }
}

/** Raised by [[decodeFrame]] on a malformed wire frame. */
export class FrameDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FrameDecodeError';
  }
}

/**
 * Decode one wire frame. Rejects short buffers, unknown opcodes, wrong `OPEN`
 * / `CREDIT` payload sizes, a zero `CREDIT` grant, and payloads on
 * payload-less opcodes — mirroring the daemon codec's `FrameError` cases.
 */
export function decodeFrame(bytes: Buffer): TunnelFrame {
  if (bytes.length < HEADER_LEN) {
    throw new FrameDecodeError(`frame shorter than the ${HEADER_LEN}-byte header`);
  }
  const opcode = bytes.readUInt8(0);
  const streamId = bytes.readUInt32BE(1);
  const payload = bytes.subarray(HEADER_LEN);
  switch (opcode) {
    case OP_OPEN:
      if (payload.length !== 2) {
        throw new FrameDecodeError('OPEN payload must be exactly 2 bytes (port)');
      }
      return { type: 'open', streamId, port: payload.readUInt16BE(0) };
    case OP_OPEN_OK:
      if (payload.length > 0) throw new FrameDecodeError('OPEN_OK must not carry a payload');
      return { type: 'openOk', streamId };
    case OP_OPEN_ERR:
      return { type: 'openErr', streamId, message: payload.toString('utf8') };
    case OP_DATA:
      return { type: 'data', streamId, payload: Buffer.from(payload) };
    case OP_EOF:
      if (payload.length > 0) throw new FrameDecodeError('EOF must not carry a payload');
      return { type: 'eof', streamId };
    case OP_CLOSE:
      if (payload.length > 0) throw new FrameDecodeError('CLOSE must not carry a payload');
      return { type: 'close', streamId };
    case OP_CREDIT: {
      if (payload.length !== 4) {
        throw new FrameDecodeError('CREDIT payload must be exactly 4 bytes (credit)');
      }
      const credit = payload.readUInt32BE(0);
      if (credit === 0) throw new FrameDecodeError('CREDIT must grant at least one byte');
      return { type: 'credit', streamId, credit };
    }
    default:
      throw new FrameDecodeError(`unknown opcode 0x${opcode.toString(16).padStart(2, '0')}`);
  }
}

/**
 * True when an `OPEN_ERR` message definitively reports a refused connect —
 * i.e. nothing is listening on the daemon-side port anymore. The daemon
 * formats the payload as `connect 127.0.0.1:<port>: <io error>`
 * (`intent-transport/src/tunnel.rs`), where the io error renders as
 * `Connection refused (os error 111)` on Linux / `(os error 61)` on macOS /
 * `(os error 10061)` on Windows — the text may be OS-localized, the code is
 * not. The numeric fallback (for localized text) only matches inside that
 * `connect …` format: errno values are per-OS (61 is ECONNREFUSED on
 * macOS/BSD but ENODATA on Linux) and we don't know the daemon's OS, but in
 * a `connect(2)` failure context the ambiguous codes can only mean refused —
 * connect never fails with ENODATA. Deliberately conservative: timeouts
 * (`timed out after …`) and every other transient error do NOT match and
 * stay per-stream.
 */
export function isConnectionRefusedOpenErr(message: string): boolean {
  return (
    /connection refused|econnrefused/i.test(message) ||
    /^connect .*\(os error (?:111|61|10061)\)/.test(message)
  );
}

/**
 * The guest service preview refused a port: no running service script of the
 * tunnel's workspace serves it (`OPEN_ERR` message `not-shared`,
 * docs/protocol/01-transport.md → "Guest service preview tunnel").
 * @internal Exported as a test seam.
 */
export function isNotSharedOpenErr(message: string): boolean {
  return message === 'not-shared';
}

/**
 * Exact integer `server.capabilities.guestServicePreview: 1` in a
 * `client.hello` (or `system.capabilities`) result. Anything else — absent,
 * malformed or a different version — means a guest must not send
 * `workspaceId` on `/tunnel`.
 */
export function supportsGuestServicePreview(hello: unknown): boolean {
  if (!hello || typeof hello !== 'object') return false;
  const server = (hello as { server?: unknown }).server;
  const capabilities =
    server && typeof server === 'object'
      ? (server as { capabilities?: unknown }).capabilities
      : (hello as { capabilities?: unknown }).capabilities;
  if (!capabilities || typeof capabilities !== 'object') return false;
  return (capabilities as { guestServicePreview?: unknown }).guestServicePreview === 1;
}

/** `ws.WebSocket.OPEN` without importing the class into the type surface. */
const WS_OPEN = 1;

/**
 * Minimal surface of the `/tunnel` WebSocket the manager drives. The real
 * `ws.WebSocket` satisfies it; unit tests inject a scripted fake.
 */
export interface TunnelSocketLike {
  readonly readyState: number;
  /** Bytes queued but not yet handed to the OS — the backpressure signal. */
  readonly bufferedAmount: number;
  send(data: Buffer): void;
  ping(): void;
  terminate(): void;
  on(event: 'open' | 'close', listener: () => void): unknown;
  on(event: 'pong', listener: () => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'message', listener: (data: unknown, isBinary: boolean) => void): unknown;
}

/** Options for [[TunnelManager]]. */
export interface TunnelManagerOptions {
  /**
   * Active transport target the tunnel reuses (URL/token/cert pin). Read on
   * every (re)connect so a backend switch is picked up lazily.
   */
  getConfig: () => BackendConnectionConfig | null;
  /**
   * The connected daemon's `client.hello` `protocolVersion` (`null` when
   * unknown). Read before granting credit; pending flushed bytes are retried
   * while hello is unknown so an independently reconnecting tunnel cannot
   * permanently disable CREDIT by opening before the backend handshake.
   */
  getProtocolVersion: () => ProtocolVersion | null;
  /**
   * Guest service preview: the workspace this tunnel is bound to. Set only for
   * a workspace guest on a daemon advertising exact
   * `server.capabilities.guestServicePreview: 1`; the upgrade then carries
   * `?workspaceId=<id>` and every new forward is checked with one `OPEN`
   * first, so a port no running service serves fails with
   * {@link TunnelNotSharedError} instead of a dead local listener.
   */
  workspaceId?: string;
  /** Socket factory seam for tests; defaults to [[createTunnelSocket]]. */
  socketFactory?: (
    config: BackendConnectionConfig,
    options: TunnelSocketOptions,
  ) => TunnelSocketLike | Promise<TunnelSocketLike>;
  /** Tailcat process seam for network tests; production uses the bundled client. */
  tailcatSpawn?: TailcatSpawn;
  /** Deadline for the `/tunnel` WebSocket to reach `open`. Default 10s. */
  connectTimeoutMs?: number;
  /** Deadline for `OPEN` → `OPEN_OK`/`OPEN_ERR` per stream. Default 15s. */
  openTimeoutMs?: number;
  /** Pause local sockets when `ws.bufferedAmount` exceeds this. Default 1 MiB. */
  backpressureHighWaterMark?: number;
  /** Cadence of the `bufferedAmount` drain poll while paused. Default 20ms. */
  backpressurePollMs?: number;
  /** Match daemon admission budgets; independently bounded on older daemons. */
  maxStreams?: number;
  maxStreamsPerPort?: number;
  maxPendingStreams?: number;
  maxPendingStreamsPerPort?: number;
  admissionTimeoutMs?: number;
  admissionRetryMs?: number;
  /** Client-side WebSocket ping cadence. `0` disables it. Default 30s. */
  heartbeatIntervalMs?: number;
  /** Deadline for the pong answering a client heartbeat. Default 10s. */
  heartbeatTimeoutMs?: number;
}

const DEFAULT_MAX_STREAMS = 256;
const DEFAULT_MAX_STREAMS_PER_PORT = 32;
const DEFAULT_MAX_PENDING_STREAMS = 256;
const DEFAULT_MAX_PENDING_PER_PORT = 64;
const LOCAL_READ_BUFFER_BYTES = 64 * 1024;
const MAX_LOCAL_WRITE_BUFFER_BYTES = 1024 * 1024;

/** Result of one guest preflight `OPEN`. */
type ProbeOutcome =
  { type: 'ok' } | { type: 'err'; message: string } | { type: 'timeout' } | { type: 'dropped' };

/** Only a capacity rejection can safely wait and retry; never retry an opened stream. */
function isCapacityOpenErr(message: string): boolean {
  return /^too many concurrent streams(?: for port \d+)? \(max \d+\)$/.test(message);
}

const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_OPEN_TIMEOUT_MS = 15_000;
const DEFAULT_BACKPRESSURE_HIGH_WATER = 1024 * 1024;
const DEFAULT_BACKPRESSURE_POLL_MS = 20;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;
const DEFAULT_HEARTBEAT_TIMEOUT_MS = 10_000;

/** One local forwarded port: an ephemeral loopback listener bound to a remote port. */
interface ForwardState {
  remotePort: number;
  localPort: number;
  server: net.Server;
  streams: Set<StreamState>;
}

/** One accepted local connection mapped to a mux stream. */
interface StreamState {
  streamId: number;
  socket: net.Socket;
  forward: ForwardState;
  /** `OPEN_OK` received; data may flow. */
  opened: boolean;
  pendingData: Buffer[];
  pendingBytes: number;
  /** Daemon→client `DATA` bytes written to the local socket but not yet flushed. */
  unflushedBytes: number;
  /** Flushed bytes not yet returned to the daemon as `CREDIT`. */
  ungrantedBytes: number;
  localEnded: boolean;
  /** The daemon already ended this stream (`OPEN_ERR`/`CLOSE`) — send no `CLOSE` back. */
  remoteClosed: boolean;
  openTimer: NodeJS.Timeout | null;
  admissionTimer: NodeJS.Timeout | null;
  admitted: boolean;
  retryAtMs: number;
  retries: number;
  createdAtMs: number;
}

/**
 * The daemon refused the `/tunnel` upgrade with HTTP 403 for this credential:
 * port forwarding requires host access. The manager latches on the
 * first 403 and fails every later `ensureTunnel()` / `forwardPort()` fast
 * with this error instead of re-dialing a refusal that cannot change until
 * the client reconnects under a different credential.
 */
export class TunnelForbiddenError extends Error {
  constructor() {
    // i18n-ignore (main-process error surfaced verbatim to agents/logs, not renderer copy)
    super('Port forwarding requires access as the host owner or a host member');
    this.name = 'TunnelForbiddenError';
  }
}

/**
 * The guest service preview refused the port (`OPEN_ERR` `not-shared`): no
 * running service script of this workspace serves it. Not latched — starting
 * the server as a service script makes the next attempt succeed.
 */
export class TunnelNotSharedError extends Error {
  readonly remotePort: number;
  constructor(remotePort: number) {
    // i18n-ignore (main-process error surfaced verbatim to agents/logs, not renderer copy)
    super(`Port ${remotePort} is not served by a running service script in this workspace`);
    this.name = 'TunnelNotSharedError';
    this.remotePort = remotePort;
  }
}

/**
 * Per-socket options the manager passes to its socket factory.
 * @internal Exported for test socket factories.
 */
export interface TunnelSocketOptions {
  /** Guest service preview binding, sent as `?workspaceId=` on the upgrade. */
  workspaceId?: string;
}

/** Read-only lifecycle state for support diagnostics and focused health checks. */
export interface TunnelDiagnostics {
  state: 'connecting' | 'connected' | 'disconnected' | 'disposed';
  generation: number;
  forwards: Array<{ remotePort: number; localPort: number; streams: number }>;
  streams: Array<{
    streamId: number;
    remotePort: number;
    state: 'queued' | 'opening' | 'open';
    ageMs: number;
  }>;
  admission: {
    active: number;
    pending: number;
    maxStreams: number;
    maxStreamsPerPort: number;
    maxPendingStreams: number;
    lastFailure: { remotePort: number; reason: string; waitMs: number; generation: number } | null;
  };
  heartbeat: {
    enabled: boolean;
    awaitingPong: boolean;
    lastPongAtMs: number | null;
  };
}

/**
 * Build the `/tunnel` WebSocket for the active transport config, mirroring
 * the JSON-RPC socket's auth posture: plain `ws` reuses the configured URL
 * with the `/tunnel` path; pinned `wss` sends the bearer token on the upgrade
 * (header + `?token=` fallback) and verifies the presented cert's fingerprint
 * against the pin at the TLS HANDSHAKE via {@link pinnedTlsConnect} — the
 * upgrade request (carrying the token) stays corked until the pin matches,
 * and a mismatch destroys the socket with a {@link PinMismatchError} before a
 * single application byte reaches the wire (monorepo#4072: the tunnel arm of
 * the token-before-trust leak). HTTP 401/403 → {@link AuthRejectedError}; the
 * `upgrade`/`unexpected-response` pin checks are kept as defense-in-depth
 * behind the handshake-level pin. UDS/TCP transports are local — a tunnel is
 * meaningless there — and are rejected.
 */
function createTunnelSocket(
  config: BackendConnectionConfig,
  options: TunnelSocketOptions,
  tailcatSpawn?: TailcatSpawn,
): TunnelSocketLike | Promise<TunnelSocketLike> {
  const host = config.host;
  if (config.transport !== 'wss' || !host || !isTcAddress(host)) {
    return createDirectTunnelSocket(config, options);
  }
  const binaryPath = resolveTailcatBinaryPath();
  if (!binaryPath)
    throw new Error('Tailcat is unavailable; cannot forward ports through this connection');
  if (!config.port) throw new Error('WSS transport requires a port');
  return createTailcatTunnel({
    tcAddress: host.trim(),
    remotePort: config.port,
    binaryPath,
    spawn: tailcatSpawn,
  }).then((tunnel) => {
    try {
      const ws = createDirectTunnelSocket(
        { ...config, host: '127.0.0.1', port: tunnel.localPort },
        options,
      );
      ws.on('close', () => tunnel.close());
      return ws;
    } catch (error) {
      tunnel.close();
      throw error;
    }
  });
}

/**
 * `/tunnel` upgrade URL: the configured base plus the guest workspace binding.
 * @internal Exported as a test seam.
 */
export function tunnelUpgradeUrl(base: URL, options: TunnelSocketOptions): URL {
  const url = new URL(base);
  url.pathname = '/tunnel';
  if (options.workspaceId) url.searchParams.set('workspaceId', options.workspaceId);
  return url;
}

function createDirectTunnelSocket(
  config: BackendConnectionConfig,
  options: TunnelSocketOptions,
): TunnelSocketLike {
  if (config.transport === 'ws') {
    if (!config.wsUrl) throw new Error('WS transport requires a wsUrl');
    const url = tunnelUpgradeUrl(new URL(config.wsUrl), options);
    return new NodeWebSocket(url.toString());
  }
  if (config.transport !== 'wss') {
    throw new Error(`tunnel requires a WebSocket transport (got ${config.transport})`);
  }
  const { host, port, token, fingerprint } = config;
  if (!host || !port) throw new Error('WSS transport requires host and port');
  if (!token) throw new Error('WSS transport requires a token');
  if (!fingerprint) throw new Error('WSS transport requires a pinned fingerprint');
  const expected = normalizeFingerprint(fingerprint);
  const authority = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  const url = tunnelUpgradeUrl(new URL(`wss://${authority}:${port}`), options);
  url.searchParams.set('token', token);
  const ws = new NodeWebSocket(url.toString(), {
    rejectUnauthorized: false,
    headers: { Authorization: `Bearer ${token}` },
    // ws types createConnection as `typeof net.createConnection` but always
    // invokes it with a single options object (websocket.js `initAsClient`),
    // which is what pinnedTlsConnect consumes.
    createConnection: ((connectOptions: tls.ConnectionOptions) =>
      pinnedTlsConnect(connectOptions, expected)) as unknown as typeof net.createConnection,
  });
  const peerFingerprint = (response: IncomingMessage): string => {
    const socket = response.socket as tls.TLSSocket;
    const cert = socket.getPeerCertificate?.();
    return normalizeFingerprint(cert?.fingerprint256 ?? '');
  };
  const fail = (error: Error): void => {
    ws.emit('error', error);
    ws.terminate();
  };
  ws.on('upgrade', (response: IncomingMessage) => {
    const actual = peerFingerprint(response);
    if (actual !== expected) fail(new PinMismatchError(expected, actual));
  });
  ws.on('unexpected-response', (_req, response: IncomingMessage) => {
    // Pin first: a changed endpoint can also answer 401/403, and classifying
    // that as auth rejection would be trusting an unverified certificate.
    const actual = peerFingerprint(response);
    if (actual !== expected) {
      fail(new PinMismatchError(expected, actual));
      return;
    }
    const statusCode = response.statusCode ?? 0;
    if (statusCode === 401 || statusCode === 403) {
      fail(new AuthRejectedError(statusCode));
      return;
    }
    fail(new Error(`Unexpected server response: ${statusCode}`));
  });
  return ws;
}

/**
 * Client side of the `/tunnel` mux: one lazily-opened WebSocket, one local
 * `net.Server` per forwarded remote port, one mux stream per accepted socket.
 */
export class TunnelManager {
  /** Backend discriminator echoed in tunnel action results. */
  readonly backend = 'tunnel' as const;

  /**
   * Invoked with the remote port whenever a forward is dropped by the
   * manager itself (definitively refused `OPEN`) or via [[closeForward]],
   * so callers tracking forwards (the ownership registry) stay in sync.
   */
  onForwardDropped: ((remotePort: number) => void) | null = null;

  private readonly getConfig: () => BackendConnectionConfig | null;
  private readonly getProtocolVersion: () => ProtocolVersion | null;
  /** Guest service preview binding; see {@link TunnelManagerOptions.workspaceId}. */
  readonly workspaceId: string | undefined;
  private readonly socketFactory: NonNullable<TunnelManagerOptions['socketFactory']>;
  private readonly connectTimeoutMs: number;
  private readonly openTimeoutMs: number;
  private readonly backpressureHighWaterMark: number;
  private readonly backpressurePollMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly heartbeatTimeoutMs: number;

  private readonly maxStreams: number;
  private readonly maxStreamsPerPort: number;
  private readonly maxPendingStreams: number;
  private readonly maxPendingStreamsPerPort: number;
  private readonly admissionTimeoutMs: number;
  private readonly admissionRetryMs: number;
  private readonly pendingStreams = new Map<number, StreamState[]>();
  private admissionPoll: NodeJS.Timeout | null = null;
  private lastAdmissionFailure: TunnelDiagnostics['admission']['lastFailure'] = null;
  private drainingAdmission = false;
  private ws: TunnelSocketLike | null = null;
  private connectPromise: Promise<void> | null = null;
  private cancelConnect: (() => void) | null = null;
  /** Sockets still connecting, so a `dispose()` mid-connect can terminate them. */
  private readonly connectingSockets = new Set<TunnelSocketLike>();
  private readonly forwards = new Map<number, ForwardState>();
  private readonly pendingForwards = new Map<number, Promise<number>>();
  private readonly streams = new Map<number, StreamState>();
  private readonly pausedForBackpressure = new Set<net.Socket>();
  private backpressureTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private heartbeatDeadlineTimer: NodeJS.Timeout | null = null;
  private heartbeatSentAtMs: number | null = null;
  private lastPongAtMs: number | null = null;
  private tunnelGeneration = 0;
  private creditRetryTimer: NodeJS.Timeout | null = null;
  private nextStreamId = 1;
  private disposed = false;
  /** Latched by a 403 upgrade rejection; see {@link TunnelForbiddenError}. */
  private forwardingForbidden = false;
  /** Guest preflight `OPEN`s awaiting `OPEN_OK`/`OPEN_ERR`, keyed by stream id. */
  private readonly probes = new Map<number, (outcome: ProbeOutcome) => void>();

  constructor(options: TunnelManagerOptions) {
    const positive = (value: number, name: string): number => {
      if (!Number.isSafeInteger(value) || value < 1)
        throw new Error(`${name} must be a positive integer`);
      return value;
    };
    this.maxStreams = positive(options.maxStreams ?? DEFAULT_MAX_STREAMS, 'maxStreams');
    this.maxStreamsPerPort = positive(
      options.maxStreamsPerPort ?? DEFAULT_MAX_STREAMS_PER_PORT,
      'maxStreamsPerPort',
    );
    this.maxPendingStreams = positive(
      options.maxPendingStreams ?? DEFAULT_MAX_PENDING_STREAMS,
      'maxPendingStreams',
    );
    this.maxPendingStreamsPerPort = positive(
      options.maxPendingStreamsPerPort ?? DEFAULT_MAX_PENDING_PER_PORT,
      'maxPendingStreamsPerPort',
    );
    this.admissionTimeoutMs = positive(options.admissionTimeoutMs ?? 30_000, 'admissionTimeoutMs');
    this.admissionRetryMs = positive(options.admissionRetryMs ?? 100, 'admissionRetryMs');
    this.getConfig = options.getConfig;
    this.getProtocolVersion = options.getProtocolVersion;
    this.workspaceId = options.workspaceId || undefined;
    this.socketFactory =
      options.socketFactory ??
      ((config, socketOptions) => createTunnelSocket(config, socketOptions, options.tailcatSpawn));
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.openTimeoutMs = options.openTimeoutMs ?? DEFAULT_OPEN_TIMEOUT_MS;
    this.backpressureHighWaterMark =
      options.backpressureHighWaterMark ?? DEFAULT_BACKPRESSURE_HIGH_WATER;
    this.backpressurePollMs = options.backpressurePollMs ?? DEFAULT_BACKPRESSURE_POLL_MS;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS;
  }

  /**
   * Lazily open (or reuse) the single `/tunnel` WebSocket. Concurrent callers
   * share one connect attempt; after a tunnel drop the next call reconnects.
   * A `wss` config with direct hosts or a Tailcat address races one socket per
   * candidate — first `open` wins, losers are terminated — mirroring
   * `raceDuplexSockets` on the JSON-RPC transport.
   */
  ensureTunnel(): Promise<void> {
    if (this.disposed) return Promise.reject(new Error('TunnelManager disposed'));
    if (this.forwardingForbidden) return Promise.reject(new TunnelForbiddenError());
    if (this.ws && this.ws.readyState === WS_OPEN) return Promise.resolve();
    if (this.connectPromise) return this.connectPromise;
    if (this.ws) {
      // The old socket is CLOSING/CLOSED but its 'close' event has not fired
      // yet: drop it now. Waiting would let a replacement be adopted first,
      // making the late close callback skip handleTunnelDrop (this.ws no
      // longer matches) and leak the old streams' frames onto the new socket.
      this.handleTunnelDrop('replaced non-open socket');
    }
    const config = this.getConfig();
    if (!config) {
      return Promise.reject(new Error('no active backend config for the tunnel'));
    }
    const hosts = config.transport === 'wss' ? candidateWssHosts(config) : [];
    const tcAddress =
      config.transport === 'wss'
        ? config.tcAddress?.trim() ||
          (isTcAddress(config.host ?? '') ? config.host?.trim() : undefined)
        : undefined;
    const candidates: BackendConnectionConfig[] =
      config.transport === 'wss'
        ? [
            ...hosts.map((host) => ({ ...config, host })),
            ...(tcAddress ? [{ ...config, host: tcAddress }] : []),
          ]
        : [config];
    if (candidates.length === 0) {
      return Promise.reject(new Error('No remote address is available for port forwarding'));
    }
    const attempt = new Promise<void>((resolve, reject) => {
      let settled = false;
      let pendingCount = candidates.length;
      let lastError: Error | null = null;
      const sockets: TunnelSocketLike[] = [];
      const terminateQuietly = (socket: TunnelSocketLike): void => {
        this.connectingSockets.delete(socket);
        try {
          socket.terminate();
        } catch {
          // ignore teardown errors
        }
      };
      // One candidate failing (error/close/factory throw) only rejects the
      // attempt once EVERY candidate has failed; the last failure wins.
      const failCandidate = (error: Error): void => {
        lastError = error;
        pendingCount -= 1;
        if (!settled && pendingCount === 0) {
          settled = true;
          clearTimeout(timer);
          reject(lastError);
        }
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        for (const socket of sockets) terminateQuietly(socket);
        reject(new Error(`tunnel connect timed out after ${this.connectTimeoutMs}ms`));
      }, this.connectTimeoutMs);
      timer.unref?.();
      this.cancelConnect = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        for (const socket of sockets) terminateQuietly(socket);
        reject(new Error('TunnelManager disposed'));
      };
      const attach = (ws: TunnelSocketLike): void => {
        if (settled || this.disposed) {
          ws.on('error', () => {});
          terminateQuietly(ws);
          return;
        }
        sockets.push(ws);
        this.connectingSockets.add(ws);
        // Guards against double-counting a candidate whose 'error' is
        // followed by 'close'.
        let done = false;
        ws.on('open', () => {
          this.connectingSockets.delete(ws);
          if (done) return;
          done = true;
          if (settled || this.disposed) {
            // A raced sibling already won, the timeout fired, or dispose()
            // ran mid-connect — never adopt this socket.
            terminateQuietly(ws);
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              reject(new Error('TunnelManager disposed'));
            }
            return;
          }
          settled = true;
          clearTimeout(timer);
          for (const other of sockets) {
            if (other !== ws) terminateQuietly(other);
          }
          this.ws = ws;
          this.tunnelGeneration += 1;
          const protocolVersion = this.getProtocolVersion();
          const creditEnabled = protocolVersionAtLeast(
            protocolVersion,
            CREDIT_MIN_PROTOCOL.major,
            CREDIT_MIN_PROTOCOL.minor,
          );
          this.startHeartbeat(ws);
          logger.info('tunnel connected', {
            generation: this.tunnelGeneration,
            guestServicePreview: this.workspaceId !== undefined,
            candidates: candidates.length,
            reconnect: this.tunnelGeneration > 1,
            protocolVersion,
            creditEnabled,
          });
          resolve();
        });
        ws.on('error', (error: Error) => {
          if (done || settled) return;
          done = true;
          this.connectingSockets.delete(ws);
          if (error instanceof AuthRejectedError && error.statusCode === 403) {
            // A 403 comes from the real daemon after a pin-verified upgrade,
            // so it is authoritative for every candidate: stop racing, latch
            // the refusal, and fail fast from now on.
            this.forwardingForbidden = true;
            settled = true;
            clearTimeout(timer);
            for (const socket of sockets) terminateQuietly(socket);
            logger.warn('tunnel refused: this credential cannot forward ports');
            reject(new TunnelForbiddenError());
            return;
          }
          failCandidate(error);
        });
        ws.on('close', () => {
          this.connectingSockets.delete(ws);
          if (!done && !settled) {
            done = true;
            failCandidate(new Error('tunnel closed before opening'));
          }
          if (this.ws === ws) this.handleTunnelDrop('socket closed');
        });
        ws.on('message', (data: unknown, isBinary: boolean) => {
          if (this.ws === ws) this.handleMessage(data, isBinary);
        });
        ws.on('pong', () => {
          if (this.ws === ws) this.handleHeartbeatPong();
        });
      };
      for (const candidate of candidates) {
        try {
          const socket = this.socketFactory(
            candidate,
            this.workspaceId ? { workspaceId: this.workspaceId } : {},
          );
          if (socket instanceof Promise) {
            void socket.then(attach, (error: unknown) => {
              failCandidate(error instanceof Error ? error : new Error(String(error)));
            });
          } else {
            attach(socket);
          }
        } catch (error) {
          failCandidate(error instanceof Error ? error : new Error(String(error)));
        }
      }
    });
    this.connectPromise = attempt;
    const clear = (): void => {
      if (this.connectPromise === attempt) {
        this.connectPromise = null;
        this.cancelConnect = null;
      }
    };
    attempt.then(clear, clear);
    return attempt;
  }

  /**
   * Forward daemon-loopback `remotePort` to a client-loopback ephemeral port;
   * resolves with the local port. Repeated calls for the same remote port
   * reuse the existing forward.
   */
  forwardPort(remotePort: number): Promise<number> {
    if (this.disposed) return Promise.reject(new Error('TunnelManager disposed'));
    if (this.forwardingForbidden) return Promise.reject(new TunnelForbiddenError());
    if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
      return Promise.reject(new Error(`invalid remote port: ${remotePort}`));
    }
    const existing = this.forwards.get(remotePort);
    if (existing) return Promise.resolve(existing.localPort);
    const pending = this.pendingForwards.get(remotePort);
    if (pending) return pending;
    const promise = this.createForward(remotePort);
    this.pendingForwards.set(remotePort, promise);
    const clear = (): void => {
      this.pendingForwards.delete(remotePort);
    };
    promise.then(clear, clear);
    return promise;
  }

  /** Active forwards, for diagnostics and result echoes. */
  activeForwards(): Array<{ remotePort: number; localPort: number }> {
    return [...this.forwards.values()].map(({ remotePort, localPort }) => ({
      remotePort,
      localPort,
    }));
  }

  /** Snapshot connection, heartbeat, forward, and per-stream lifecycle state. */
  getDiagnostics(): TunnelDiagnostics {
    const now = Date.now();
    const state = this.disposed
      ? 'disposed'
      : this.ws?.readyState === WS_OPEN
        ? 'connected'
        : this.connectPromise
          ? 'connecting'
          : 'disconnected';
    return {
      state,
      generation: this.tunnelGeneration,
      forwards: [...this.forwards.values()].map((forward) => ({
        remotePort: forward.remotePort,
        localPort: forward.localPort,
        streams: forward.streams.size,
      })),
      streams: [...this.streams.values()].map((stream) => ({
        streamId: stream.streamId,
        remotePort: stream.forward.remotePort,
        state: stream.opened ? 'open' : stream.admitted ? 'opening' : 'queued',
        ageMs: Math.max(0, now - stream.createdAtMs),
      })),
      admission: {
        active: this.activeStreamCount(),
        pending: this.streams.size - this.activeStreamCount(),
        maxStreams: this.maxStreams,
        maxStreamsPerPort: this.maxStreamsPerPort,
        maxPendingStreams: this.maxPendingStreams,
        lastFailure: this.lastAdmissionFailure,
      },
      heartbeat: {
        enabled: this.heartbeatIntervalMs > 0,
        awaitingPong: this.heartbeatDeadlineTimer !== null,
        lastPongAtMs: this.lastPongAtMs,
      },
    };
  }

  /**
   * Close the forward for `remotePort` on request (its local listener and any
   * remaining streams). Returns true when a forward existed, false otherwise.
   */
  closeForward(remotePort: number): boolean {
    const forward = this.forwards.get(remotePort);
    if (!forward) return false;
    this.dropForward(forward, 'closed on request');
    return true;
  }

  /** Tear down every forward and the tunnel socket. The manager is unusable after. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelConnect?.();
    this.cancelConnect = null;
    const ws = this.ws;
    this.teardownForwards();
    this.ws = null;
    // Sockets still connecting are not yet `this.ws` — terminate them too so
    // an in-flight `ensureTunnel()` cannot open against the old backend.
    for (const pending of this.connectingSockets) {
      try {
        pending.terminate();
      } catch {
        // ignore teardown errors
      }
    }
    this.connectingSockets.clear();
    if (ws) {
      try {
        ws.terminate();
      } catch {
        // ignore teardown errors
      }
    }
  }

  private async createForward(remotePort: number): Promise<number> {
    await this.ensureTunnel();
    if (this.workspaceId !== undefined) await this.checkGuestPort(remotePort);
    // allowHalfOpen: a client FIN (mapped to mux EOF) must not kill the write
    // side — the remote's response still flows back until its own EOF/CLOSE.
    const server = net.createServer({
      allowHalfOpen: true,
      pauseOnConnect: true,
      highWaterMark: LOCAL_READ_BUFFER_BYTES,
    });
    const localPort = await new Promise<number>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (address && typeof address === 'object') {
          resolve(address.port);
        } else {
          reject(new Error('local forward listener has no address'));
        }
      });
    });
    const forward: ForwardState = {
      remotePort,
      localPort,
      server,
      streams: new Set(),
    };
    server.on('connection', (socket) => this.handleLocalConnection(forward, socket));
    // A disposal/tunnel-drop that raced the listen setup wins.
    if (this.disposed || !this.ws || this.ws.readyState !== WS_OPEN) {
      server.close();
      throw new Error('tunnel dropped while creating the forward');
    }
    this.forwards.set(remotePort, forward);
    logger.info('forward opened', { remotePort, localPort });
    return localPort;
  }

  /**
   * Guest service preview: the daemon decides per `OPEN` whether a running
   * service of this workspace serves `remotePort`. Ask once before handing out
   * a local listener so a refused port surfaces as {@link TunnelNotSharedError}
   * to the caller (and its localized message) rather than as a dead page. Only
   * `not-shared` is a verdict; any other outcome lets the forward through and
   * the real streams report their own failures.
   */
  private async checkGuestPort(remotePort: number): Promise<void> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WS_OPEN) throw new Error('tunnel dropped before the port check');
    const streamId = this.allocStreamId();
    const outcome = await new Promise<ProbeOutcome>((resolve) => {
      const timer = setTimeout(() => {
        this.probes.delete(streamId);
        this.sendFrame({ type: 'close', streamId });
        resolve({ type: 'timeout' });
      }, this.openTimeoutMs);
      timer.unref?.();
      this.probes.set(streamId, (result) => {
        clearTimeout(timer);
        this.probes.delete(streamId);
        resolve(result);
      });
      this.sendFrame({ type: 'open', streamId, port: remotePort });
    });
    switch (outcome.type) {
      case 'ok':
        this.sendFrame({ type: 'close', streamId });
        return;
      case 'err':
        if (isNotSharedOpenErr(outcome.message)) {
          logger.info('guest port is not served by a running service', { remotePort });
          throw new TunnelNotSharedError(remotePort);
        }
        logger.warn('guest port check failed; forwarding anyway', {
          remotePort,
          message: outcome.message,
        });
        return;
      case 'timeout':
        logger.warn('guest port check timed out; forwarding anyway', { remotePort });
        return;
      case 'dropped':
        throw new Error('tunnel dropped during the port check');
    }
  }

  /** Settle every pending guest port check (tunnel drop or dispose). */
  private settleProbes(): void {
    for (const settle of [...this.probes.values()]) settle({ type: 'dropped' });
    this.probes.clear();
  }

  private handleLocalConnection(forward: ForwardState, socket: net.Socket): void {
    socket.on('error', () => {});
    socket.pause();
    // Retire the old incarnation before registering this new socket. Otherwise
    // ensureTunnel's CLOSING cleanup would also destroy the fresh queued work.
    if (this.ws && this.ws.readyState !== WS_OPEN) {
      this.handleTunnelDrop('replaced non-open socket');
    }
    if (this.disposed || this.forwards.get(forward.remotePort) !== forward) {
      socket.destroy();
      return;
    }
    const pending = this.streams.size - this.activeStreamCount();
    if (
      pending >= this.maxPendingStreams ||
      (this.pendingStreams.get(forward.remotePort)?.length ?? 0) >= this.maxPendingStreamsPerPort
    ) {
      this.recordAdmissionFailure(forward.remotePort, 'admission queue full', 0);
      socket.destroy();
      return;
    }
    this.attachStream(forward, socket);
    if (!this.ws || this.ws.readyState !== WS_OPEN) {
      void this.ensureTunnel().then(
        () => this.drainAdmission(),
        () => {
          for (const stream of [...forward.streams]) {
            if (!stream.admitted) this.endStream(stream, { sendClose: false });
          }
        },
      );
    }
  }

  private activeStreamCount(port?: number): number {
    let count = 0;
    for (const stream of this.streams.values()) {
      if (stream.admitted && (port === undefined || stream.forward.remotePort === port)) count++;
    }
    return count;
  }

  private recordAdmissionFailure(remotePort: number, reason: string, waitMs: number): void {
    this.lastAdmissionFailure = { remotePort, reason, waitMs, generation: this.tunnelGeneration };
    logger.warn('tunnel admission failed', {
      ...this.lastAdmissionFailure,
      active: this.activeStreamCount(),
      pending: this.streams.size - this.activeStreamCount(),
      maxStreams: this.maxStreams,
      maxStreamsPerPort: this.maxStreamsPerPort,
    });
  }

  private queueStream(stream: StreamState): void {
    const port = stream.forward.remotePort;
    const queue = this.pendingStreams.get(port) ?? [];
    queue.push(stream);
    this.pendingStreams.set(port, queue);
    if (!this.admissionPoll) {
      // Poll often enough to honor retryAtMs even with a large configured backoff.
      this.admissionPoll = setInterval(
        () => this.drainAdmission(),
        Math.min(100, this.admissionRetryMs),
      );
      this.admissionPoll.unref?.();
    }
    this.drainAdmission();
  }

  /** One admission per port per round; a full port never parks unrelated ports. */
  private drainAdmission(): void {
    if (this.drainingAdmission || this.disposed || this.ws?.readyState !== WS_OPEN) return;
    this.drainingAdmission = true;
    try {
      let progress = true;
      while (progress && this.activeStreamCount() < this.maxStreams) {
        progress = false;
        for (const [port, queue] of [...this.pendingStreams]) {
          if (this.activeStreamCount() >= this.maxStreams) break;
          const stream = queue[0];
          if (
            !stream ||
            stream.retryAtMs > Date.now() ||
            this.activeStreamCount(port) >= this.maxStreamsPerPort
          )
            continue;
          queue.shift();
          this.pendingStreams.delete(port);
          if (queue.length) this.pendingStreams.set(port, queue);
          if (stream.socket.destroyed || this.forwards.get(port) !== stream.forward) {
            this.endStream(stream, { sendClose: false });
            continue;
          }
          stream.admitted = true;
          stream.remoteClosed = false;
          stream.openTimer = setTimeout(() => {
            if (!stream.opened) {
              this.recordAdmissionFailure(
                port,
                'remote open timed out',
                Date.now() - stream.createdAtMs,
              );
              this.endStream(stream, { sendClose: true });
            }
          }, this.openTimeoutMs);
          stream.openTimer.unref?.();
          this.sendFrame({ type: 'open', streamId: stream.streamId, port });
          progress = true;
        }
      }
    } finally {
      this.drainingAdmission = false;
      if (!this.pendingStreams.size && this.admissionPoll) {
        clearInterval(this.admissionPoll);
        this.admissionPoll = null;
      }
    }
  }

  /** Map an accepted local socket to a mux stream and queue its `OPEN`. */
  private attachStream(forward: ForwardState, socket: net.Socket): void {
    const streamId = this.allocStreamId();
    const stream: StreamState = {
      streamId,
      socket,
      forward,
      opened: false,
      pendingData: [],
      pendingBytes: 0,
      unflushedBytes: 0,
      ungrantedBytes: 0,
      localEnded: false,
      remoteClosed: false,
      openTimer: null,
      admissionTimer: null,
      admitted: false,
      retryAtMs: 0,
      retries: 0,
      createdAtMs: Date.now(),
    };
    this.streams.set(streamId, stream);
    forward.streams.add(stream);
    logger.debug('stream opening', {
      generation: this.tunnelGeneration,
      streamId,
      remotePort: forward.remotePort,
      activeStreams: this.streams.size,
    });
    socket.setNoDelay(true);
    // Read while awaiting admission so TCP resets are observed. Application
    // bytes stay in a bounded buffer until the daemon confirms the connect.
    socket.pause();
    stream.admissionTimer = setTimeout(() => {
      if (!stream.opened) {
        this.recordAdmissionFailure(
          forward.remotePort,
          'admission deadline exceeded',
          Date.now() - stream.createdAtMs,
        );
        this.endStream(stream, { sendClose: stream.admitted });
      }
    }, this.admissionTimeoutMs);
    stream.admissionTimer.unref?.();

    socket.on('data', (chunk: Buffer) => {
      if (!stream.opened) {
        stream.pendingData.push(chunk);
        stream.pendingBytes += chunk.length;
        // Bound buffering without rejecting valid uploads while OPEN is pending.
        // Reads are capped by the socket highWaterMark; pause at the threshold
        // and flush/resume on OPEN_OK. Idle queued clients still observe resets.
        if (stream.pendingBytes >= LOCAL_READ_BUFFER_BYTES) socket.pause();
        return;
      }
      // Respect the daemon's per-frame DATA cap by splitting large reads.
      for (let offset = 0; offset < chunk.length; offset += MAX_DATA_PAYLOAD_BYTES) {
        const payload = chunk.subarray(offset, offset + MAX_DATA_PAYLOAD_BYTES);
        this.sendFrame({ type: 'data', streamId, payload: Buffer.from(payload) });
      }
      this.applyBackpressure(socket);
    });
    socket.on('end', () => {
      // Local half-close: no more client → daemon bytes on this stream.
      stream.localEnded = true;
      if (stream.opened && !stream.remoteClosed) this.sendFrame({ type: 'eof', streamId });
    });
    socket.on('error', () => {
      // 'close' follows and owns the teardown.
    });
    socket.on('close', () => {
      if (!this.streams.has(streamId)) return;
      this.endStream(stream, { sendClose: !stream.remoteClosed });
    });

    this.queueStream(stream);
    if (!socket.destroyed && !this.pausedForBackpressure.has(socket)) socket.resume();
  }

  private handleMessage(data: unknown, isBinary: boolean): void {
    if (!isBinary) return;
    const bytes = Array.isArray(data)
      ? Buffer.concat(data as Buffer[])
      : Buffer.isBuffer(data)
        ? data
        : data instanceof ArrayBuffer
          ? Buffer.from(data)
          : null;
    if (!bytes) return;
    let frame: TunnelFrame;
    try {
      frame = decodeFrame(bytes);
    } catch (error) {
      logger.warn('dropping malformed tunnel frame', {
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    const probe = this.probes.get(frame.streamId);
    if (probe) {
      if (frame.type === 'openOk') probe({ type: 'ok' });
      else if (frame.type === 'openErr') probe({ type: 'err', message: frame.message });
      else if (frame.type === 'close') probe({ type: 'err', message: 'closed' });
      return;
    }
    // Frames for unknown stream ids are ordinary races with a local teardown
    // already in flight — ignore them (mirrors the daemon's tolerance).
    const stream = this.streams.get(frame.streamId);
    if (!stream) return;
    switch (frame.type) {
      case 'openOk':
        if (!stream.admitted || stream.opened) break;
        if (stream.admissionTimer) clearTimeout(stream.admissionTimer);
        stream.admissionTimer = null;
        stream.opened = true;
        if (stream.openTimer) clearTimeout(stream.openTimer);
        stream.openTimer = null;
        logger.debug('stream opened', {
          generation: this.tunnelGeneration,
          streamId: frame.streamId,
          remotePort: stream.forward.remotePort,
          openLatencyMs: Date.now() - stream.createdAtMs,
        });
        for (const payload of stream.pendingData) {
          this.sendFrame({ type: 'data', streamId: stream.streamId, payload });
        }
        stream.pendingData = [];
        stream.pendingBytes = 0;
        if (stream.localEnded) this.sendFrame({ type: 'eof', streamId: stream.streamId });
        this.applyBackpressure(stream.socket);
        if (!stream.socket.destroyed && !this.pausedForBackpressure.has(stream.socket)) {
          stream.socket.resume();
        }
        break;
      case 'openErr': {
        if (!stream.opened && stream.admitted && isCapacityOpenErr(frame.message)) {
          if (stream.openTimer) clearTimeout(stream.openTimer);
          stream.openTimer = null;
          stream.admitted = false;
          stream.remoteClosed = true;
          stream.retries++;
          stream.retryAtMs =
            Date.now() +
            Math.min(1000, this.admissionRetryMs * 2 ** Math.min(stream.retries - 1, 4));
          this.recordAdmissionFailure(
            stream.forward.remotePort,
            frame.message,
            Date.now() - stream.createdAtMs,
          );
          if (
            this.streams.size - this.activeStreamCount() > this.maxPendingStreams ||
            (this.pendingStreams.get(stream.forward.remotePort)?.length ?? 0) >=
              this.maxPendingStreamsPerPort
          ) {
            this.endStream(stream, { sendClose: false });
          } else this.queueStream(stream);
          break;
        }
        // Terminal for a stream that never opened — no CLOSE follows.
        logger.warn('remote open failed', {
          streamId: frame.streamId,
          remotePort: stream.forward.remotePort,
          message: frame.message,
        });
        const forward = stream.forward;
        stream.remoteClosed = true;
        this.endStream(stream, { sendClose: false });
        // A definitively refused connect means the daemon-side server is
        // gone: drop the whole forward so it leaves activeForwards() now and
        // the next forwardPort() recreates it fresh. Timeouts and other
        // transient errors stay per-stream. A guest's `not-shared` likewise
        // means no service serves the port any more; dropping the forward
        // makes the next forwardPort() check it again and report why.
        if (isConnectionRefusedOpenErr(frame.message) || isNotSharedOpenErr(frame.message)) {
          this.dropForward(forward, 'daemon-side port refused the connect');
        }
        break;
      }
      case 'data': {
        // `write()`'s return value is deliberately ignored: pausing the shared
        // WebSocket would stall every stream. Flow control is per stream —
        // the daemon only sends within the credit this side has granted, and
        // credit is replenished from the write callback (bytes flushed), so a
        // slow reader stalls only its own stream. The local write-buffer
        // bound stays as the last resort against a daemon ignoring credit.
        if (!stream.opened) {
          this.endStream(stream, { sendClose: stream.admitted });
          break;
        }
        const length = frame.payload.length;
        if (stream.socket.writableLength + length > MAX_LOCAL_WRITE_BUFFER_BYTES) {
          this.recordAdmissionFailure(
            stream.forward.remotePort,
            'local reader byte budget exceeded',
            Date.now() - stream.createdAtMs,
          );
          this.endStream(stream, { sendClose: true });
        } else if (!stream.socket.destroyed) {
          stream.unflushedBytes += length;
          stream.socket.write(frame.payload, (error) =>
            this.handleLocalFlush(stream, length, error),
          );
        }
        break;
      }
      case 'eof':
        // Remote half-close: finish the local write side, keep reading.
        if (!stream.socket.destroyed) stream.socket.end();
        break;
      case 'close':
        stream.remoteClosed = true;
        this.endStream(stream, { sendClose: false });
        break;
      case 'open':
        logger.warn('unexpected client-only OPEN frame from daemon', {
          streamId: frame.streamId,
        });
        break;
      case 'credit':
        logger.warn('unexpected client-only CREDIT frame from daemon', {
          streamId: frame.streamId,
        });
        break;
    }
  }

  /**
   * Write callback for one daemon→client `DATA` payload: the bytes have left
   * Node's write buffer for the kernel (or the write failed — a destroyed
   * socket owes the daemon nothing). Return them as `CREDIT`, coalesced to one
   * frame per {@link CREDIT_COALESCE_BYTES} or per fully flushed backlog —
   * unless the daemon predates `CREDIT`, in which case nothing is sent.
   */
  private handleLocalFlush(stream: StreamState, length: number, error?: Error | null): void {
    if (error || this.streams.get(stream.streamId) !== stream) return;
    stream.unflushedBytes -= length;
    stream.ungrantedBytes += length;
    this.grantFlushedCredit(stream);
  }

  private grantFlushedCredit(stream: StreamState): void {
    if (stream.ungrantedBytes === 0) return;
    if (stream.ungrantedBytes < CREDIT_COALESCE_BYTES && stream.unflushedBytes > 0) return;
    const protocolVersion = this.getProtocolVersion();
    if (protocolVersion === null) {
      // The RPC hello and tunnel reconnect independently. Keep these bytes:
      // waiting for another DATA frame cannot recover an exhausted window.
      if (!this.creditRetryTimer) {
        this.creditRetryTimer = setTimeout(() => {
          this.creditRetryTimer = null;
          for (const pending of this.streams.values()) this.grantFlushedCredit(pending);
        }, CREDIT_NEGOTIATION_RETRY_MS);
        this.creditRetryTimer.unref?.();
      }
      return;
    }
    const credit = stream.ungrantedBytes;
    stream.ungrantedBytes = 0;
    if (
      !protocolVersionAtLeast(protocolVersion, CREDIT_MIN_PROTOCOL.major, CREDIT_MIN_PROTOCOL.minor)
    )
      return;
    this.sendFrame({ type: 'credit', streamId: stream.streamId, credit });
  }

  /**
   * Close a forward's local listener and remaining streams and deregister it,
   * so the next `forwardPort(remotePort)` recreates it fresh. Used when a
   * refused `OPEN` shows the daemon-side port is closed and by the explicit
   * [[closeForward]].
   */
  private dropForward(forward: ForwardState, reason: string): void {
    if (this.forwards.get(forward.remotePort) !== forward) return;
    this.forwards.delete(forward.remotePort);
    forward.server.close();
    for (const stream of [...forward.streams]) {
      this.endStream(stream, { sendClose: !stream.remoteClosed });
    }
    logger.info('forward dropped', {
      reason,
      remotePort: forward.remotePort,
      localPort: forward.localPort,
    });
    this.onForwardDropped?.(forward.remotePort);
  }

  /** Deregister a stream and destroy its socket (optionally telling the daemon). */
  private endStream(stream: StreamState, options: { sendClose: boolean }): void {
    if (!this.streams.delete(stream.streamId)) return;
    stream.forward.streams.delete(stream);
    stream.pendingData = [];
    stream.pendingBytes = 0;
    const queued = this.pendingStreams.get(stream.forward.remotePort);
    if (queued) {
      const remaining = queued.filter((entry) => entry !== stream);
      if (remaining.length) this.pendingStreams.set(stream.forward.remotePort, remaining);
      else this.pendingStreams.delete(stream.forward.remotePort);
    }
    if (stream.admissionTimer) clearTimeout(stream.admissionTimer);
    stream.admissionTimer = null;
    if (stream.openTimer) clearTimeout(stream.openTimer);
    stream.openTimer = null;
    this.pausedForBackpressure.delete(stream.socket);
    logger.debug('stream ended', {
      generation: this.tunnelGeneration,
      streamId: stream.streamId,
      remotePort: stream.forward.remotePort,
      opened: stream.opened,
      lifetimeMs: Date.now() - stream.createdAtMs,
      remainingStreams: this.streams.size,
    });
    if (options.sendClose && stream.admitted)
      this.sendFrame({ type: 'close', streamId: stream.streamId });
    if (!stream.socket.destroyed) stream.socket.destroy();
    this.drainAdmission();
  }

  private sendFrame(frame: TunnelFrame): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WS_OPEN) return;
    try {
      ws.send(encodeFrame(frame));
    } catch (error) {
      logger.warn('tunnel send failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Pause the local socket while the WebSocket's send buffer is over the mark. */
  private applyBackpressure(socket: net.Socket): void {
    const ws = this.ws;
    if (!ws || ws.bufferedAmount <= this.backpressureHighWaterMark) return;
    if (socket.destroyed || this.pausedForBackpressure.has(socket)) return;
    socket.pause();
    this.pausedForBackpressure.add(socket);
    if (this.backpressureTimer) return;
    this.backpressureTimer = setInterval(() => {
      const current = this.ws;
      const drained = !current || current.bufferedAmount <= this.backpressureHighWaterMark;
      if (!drained) return;
      for (const paused of this.pausedForBackpressure) {
        if (!paused.destroyed) paused.resume();
      }
      this.pausedForBackpressure.clear();
      if (this.backpressureTimer) clearInterval(this.backpressureTimer);
      this.backpressureTimer = null;
    }, this.backpressurePollMs);
    this.backpressureTimer.unref?.();
  }

  private startHeartbeat(ws: TunnelSocketLike): void {
    this.stopHeartbeat();
    this.lastPongAtMs = null;
    if (this.heartbeatIntervalMs <= 0) return;
    this.heartbeatTimer = setInterval(() => {
      if (this.ws !== ws || ws.readyState !== WS_OPEN || this.heartbeatDeadlineTimer) return;
      this.heartbeatSentAtMs = Date.now();
      this.heartbeatDeadlineTimer = setTimeout(() => {
        if (this.ws !== ws) return;
        logger.warn('tunnel heartbeat timed out; resetting shared transport', {
          generation: this.tunnelGeneration,
          timeoutMs: this.heartbeatTimeoutMs,
          forwards: this.forwards.size,
          streams: this.streams.size,
        });
        this.resetUnhealthyTunnel(ws, 'heartbeat timeout');
      }, this.heartbeatTimeoutMs);
      this.heartbeatDeadlineTimer.unref?.();
      try {
        ws.ping();
      } catch (error) {
        logger.warn('tunnel heartbeat ping failed', {
          generation: this.tunnelGeneration,
          error: error instanceof Error ? error.message : String(error),
        });
        this.resetUnhealthyTunnel(ws, 'heartbeat ping failed');
      }
    }, this.heartbeatIntervalMs);
    this.heartbeatTimer.unref?.();
  }

  private handleHeartbeatPong(): void {
    const now = Date.now();
    const latencyMs = this.heartbeatSentAtMs === null ? null : now - this.heartbeatSentAtMs;
    this.lastPongAtMs = now;
    if (this.heartbeatDeadlineTimer) clearTimeout(this.heartbeatDeadlineTimer);
    this.heartbeatDeadlineTimer = null;
    this.heartbeatSentAtMs = null;
    logger.debug('tunnel heartbeat healthy', {
      generation: this.tunnelGeneration,
      latencyMs,
      forwards: this.forwards.size,
      streams: this.streams.size,
    });
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.heartbeatDeadlineTimer) clearTimeout(this.heartbeatDeadlineTimer);
    this.heartbeatTimer = null;
    this.heartbeatDeadlineTimer = null;
    this.heartbeatSentAtMs = null;
  }

  private resetUnhealthyTunnel(ws: TunnelSocketLike, reason: string): void {
    if (this.ws !== ws) return;
    this.handleTunnelDrop(reason);
    try {
      ws.terminate();
    } catch {
      // The manager state was already reset; ignore transport teardown errors.
    }
    // A browser navigation whose TCP stream was destroyed may retry with a new
    // connection immediately. Warm the replacement now so that retry does not
    // have to discover and establish the tunnel itself. This cannot replay a
    // partially completed HTTP request; browser-level reload remains separate.
    if (!this.disposed && this.forwards.size > 0) {
      void this.ensureTunnel().catch((error: unknown) => {
        logger.warn('eager tunnel reconnect failed', {
          reason,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
  }

  /**
   * The tunnel socket closed: destroy in-flight streams but keep every
   * forward (and its local listener/port) registered — the next accepted
   * local connection reconnects the tunnel lazily.
   */
  private handleTunnelDrop(reason: string): void {
    logger.warn('tunnel dropped; destroying in-flight streams, keeping forwards', {
      reason,
      generation: this.tunnelGeneration,
      forwards: this.forwards.size,
      streams: this.streams.size,
    });
    this.stopHeartbeat();
    this.settleProbes();
    if (this.creditRetryTimer) clearTimeout(this.creditRetryTimer);
    this.creditRetryTimer = null;
    if (this.admissionPoll) clearInterval(this.admissionPoll);
    this.admissionPoll = null;
    this.ws = null;
    for (const stream of [...this.streams.values()]) {
      this.endStream(stream, { sendClose: false });
    }
    this.pausedForBackpressure.clear();
    if (this.backpressureTimer) clearInterval(this.backpressureTimer);
    this.backpressureTimer = null;
  }

  private teardownForwards(): void {
    this.stopHeartbeat();
    this.settleProbes();
    if (this.creditRetryTimer) clearTimeout(this.creditRetryTimer);
    this.creditRetryTimer = null;
    if (this.admissionPoll) clearInterval(this.admissionPoll);
    this.admissionPoll = null;
    this.pendingStreams.clear();
    for (const stream of this.streams.values()) {
      if (stream.admissionTimer) clearTimeout(stream.admissionTimer);
      if (stream.openTimer) clearTimeout(stream.openTimer);
      stream.openTimer = null;
      if (!stream.socket.destroyed) stream.socket.destroy();
    }
    this.streams.clear();
    for (const forward of this.forwards.values()) {
      forward.streams.clear();
      forward.server.close();
    }
    this.forwards.clear();
    this.pausedForBackpressure.clear();
    if (this.backpressureTimer) clearInterval(this.backpressureTimer);
    this.backpressureTimer = null;
  }

  private allocStreamId(): number {
    // u32 wrap; skip ids still in use (paranoia at 4B streams).
    do {
      this.nextStreamId = (this.nextStreamId + 1) >>> 0 || 1;
    } while (this.streams.has(this.nextStreamId) || this.probes.has(this.nextStreamId));
    return this.nextStreamId;
  }
}
