/**
 * Native binary HTTP `Range` media streaming client (PROTOCOL §1.5, §2.8, §5.9).
 *
 * Mints short-lived HMAC-signed tickets over `media.mintTicket` and streams
 * raw media bytes from `GET` / `HEAD /media/<ticket>` across every daemon
 * transport (local UDS / Windows named pipe, dev `ws://`, pinned LAN/Tailscale
 * `wss://`, tailcat tunnel, and CA-verified cloud `wss://`) without base64
 * inflation or JSON-RPC framing overhead.
 */
import http from 'node:http';
import https from 'node:https';
import type tls from 'node:tls';

import { isTcAddress } from '$shared/tc-address';
import type { BackendConnectionConfig, ConnectedVia } from './backend-connection';
import { candidateWssHosts, normalizeFingerprint, pinnedTlsConnect } from './pinned-tls';
import type { JsonRpcClient } from './json-rpc-client';
import {
  createTailcatTunnel,
  resolveTailcatBinaryPath,
  type TailcatTunnel,
} from './tailcat-tunnel';

export type MediaTicketSource =
  { kind: 'file'; path: string; gitRootId?: string } | { kind: 'asset'; assetId: string };

export interface MintedMediaTicket {
  ticket: string;
  path: string;
  mimeType: string;
  size: number;
  etag: string;
  expiresAt: string;
}

export interface MediaStreamRequest {
  method: 'GET' | 'HEAD';
  range?: string | null;
  ifRange?: string | null;
  ifNoneMatch?: string | null;
  signal?: AbortSignal;
}

export interface MediaStreamBackend {
  backendId: string;
  config: BackendConnectionConfig;
  mintTicket: (workspaceId: string, source: MediaTicketSource) => Promise<MintedMediaTicket>;
  connectedHost?: string | null;
  connectedVia?: ConnectedVia | null;
}

export interface OpenedMediaHttpStream {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  stream: http.IncomingMessage;
  /** Release listeners after normal completion without destroying a reusable keep-alive socket. */
  release: () => void;
  /** Abort/destroy the underlying HTTP stream and request (for errors, aborts, or cancellation). */
  cleanup: () => void;
}

const TICKET_SAFETY_MARGIN_MS = 60_000;
const MAX_CACHED_TICKETS = 256;
const MEDIA_CONNECT_TIMEOUT_MS = 15_000;

const FORWARDED_RESPONSE_HEADERS = [
  'content-type',
  'content-length',
  'content-range',
  'etag',
  'accept-ranges',
  'cache-control',
  'x-content-type-options',
  'content-security-policy',
  'referrer-policy',
] as const;

interface CachedTicket {
  backendId: string;
  ticket: MintedMediaTicket;
  expiresAtMs: number;
}

interface CachedPinnedAgent {
  backendId: string;
  fingerprint: string;
  agent: https.Agent;
}

const ticketCache = new Map<string, CachedTicket>();
const pinnedAgentCache = new Map<string, CachedPinnedAgent>();

function getPinnedHttpsAgent(backendId: string, expectedFingerprint: string): https.Agent {
  const existing = pinnedAgentCache.get(backendId);
  if (existing && existing.fingerprint === expectedFingerprint) {
    return existing.agent;
  }
  if (existing) {
    existing.agent.destroy();
    pinnedAgentCache.delete(backendId);
  }
  class PinnedHttpsAgent extends https.Agent {
    override createConnection(options: tls.ConnectionOptions): tls.TLSSocket {
      return pinnedTlsConnect({ ...options, rejectUnauthorized: false }, expectedFingerprint);
    }
  }
  const agent = new PinnedHttpsAgent({ keepAlive: true, maxSockets: 8 });
  pinnedAgentCache.set(backendId, { backendId, fingerprint: expectedFingerprint, agent });
  return agent;
}

function ticketCacheKey(backendId: string, workspaceId: string, source: MediaTicketSource): string {
  return JSON.stringify(
    source.kind === 'asset'
      ? [backendId, workspaceId, 'asset', source.assetId]
      : [backendId, workspaceId, 'file', source.path, source.gitRootId ?? ''],
  );
}

/** Evict cached media tickets and pooled pinned HTTPS agents (all backends or a single backend id). */
export function clearMediaTicketCache(backendId?: string): void {
  if (!backendId) {
    ticketCache.clear();
    for (const entry of pinnedAgentCache.values()) entry.agent.destroy();
    pinnedAgentCache.clear();
    return;
  }
  for (const [key, entry] of ticketCache) {
    if (entry.backendId === backendId) ticketCache.delete(key);
  }
  const agentEntry = pinnedAgentCache.get(backendId);
  if (agentEntry) {
    agentEntry.agent.destroy();
    pinnedAgentCache.delete(backendId);
  }
}

async function resolveTicket(
  backend: MediaStreamBackend,
  workspaceId: string,
  source: MediaTicketSource,
  forceRefresh: boolean,
): Promise<MintedMediaTicket> {
  const key = ticketCacheKey(backend.backendId, workspaceId, source);
  const now = Date.now();
  if (!forceRefresh) {
    const cached = ticketCache.get(key);
    if (cached && now < cached.expiresAtMs - TICKET_SAFETY_MARGIN_MS) {
      return cached.ticket;
    }
  }
  ticketCache.delete(key);
  const minted = await backend.mintTicket(workspaceId, source);
  const parsedExp = Date.parse(minted.expiresAt);
  const expiresAtMs = Number.isFinite(parsedExp) ? parsedExp : now + 15 * 60_000;
  if (ticketCache.size >= MAX_CACHED_TICKETS) {
    const oldest = ticketCache.keys().next().value;
    if (oldest !== undefined) ticketCache.delete(oldest);
  }
  ticketCache.set(key, { backendId: backend.backendId, ticket: minted, expiresAtMs });
  return minted;
}

function buildRequestHeaders(req: MediaStreamRequest): Record<string, string> {
  const headers: Record<string, string> = {};
  if (req.range) headers.Range = req.range;
  if (req.ifRange) headers['If-Range'] = req.ifRange;
  if (req.ifNoneMatch) headers['If-None-Match'] = req.ifNoneMatch;
  return headers;
}

function sendHttpRequest(
  dial: (onResponse: (res: http.IncomingMessage) => void) => {
    req: http.ClientRequest;
    teardown?: () => void;
  },
  signal?: AbortSignal,
): Promise<OpenedMediaHttpStream> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Media request aborted'));
      return;
    }
    let settled = false;
    let cleaned = false;
    let clientReq: http.ClientRequest | null = null;
    let responseStream: http.IncomingMessage | null = null;
    let extraTeardown: (() => void) | undefined;

    const release = () => {
      if (cleaned) return;
      cleaned = true;
      signal?.removeEventListener('abort', onAbort);
      extraTeardown?.();
    };

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      signal?.removeEventListener('abort', onAbort);
      if (responseStream && !responseStream.destroyed) responseStream.destroy();
      if (clientReq && !clientReq.destroyed) clientReq.destroy();
      extraTeardown?.();
    };

    const onAbort = () => {
      const err =
        signal?.reason instanceof Error ? signal.reason : new Error('Media request aborted');
      cleanup();
      if (!settled) {
        settled = true;
        reject(err);
      }
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const started = dial((res) => {
        // Clear the connect/response-header timeout once headers arrive so a
        // paused video stream is never killed by an idle socket timeout.
        clientReq?.setTimeout(0);
        if (settled) {
          res.destroy();
          return;
        }
        settled = true;
        responseStream = res;
        res.once('close', () => {
          signal?.removeEventListener('abort', onAbort);
          extraTeardown?.();
        });
        resolve({
          statusCode: res.statusCode ?? 502,
          headers: res.headers,
          stream: res,
          release,
          cleanup,
        });
      });
      clientReq = started.req;
      extraTeardown = started.teardown;
      clientReq.setTimeout(MEDIA_CONNECT_TIMEOUT_MS, () => {
        if (settled) return;
        const timeoutErr = new Error('Media HTTP request timed out');
        settled = true;
        cleanup();
        reject(timeoutErr);
      });
      clientReq.once('error', (error) => {
        if (!settled) {
          settled = true;
          cleanup();
          reject(error);
        }
      });
      clientReq.end();
    } catch (error) {
      if (!settled) {
        settled = true;
        cleanup();
        reject(error);
      }
    }
  });
}

async function openOverTransport(
  backend: MediaStreamBackend,
  mediaPath: string,
  req: MediaStreamRequest,
): Promise<OpenedMediaHttpStream> {
  const { config } = backend;
  const headers = buildRequestHeaders(req);

  if (config.transport === 'uds') {
    if (!config.socketPath) throw new Error('UDS transport requires socketPath');
    return sendHttpRequest(
      (onResponse) => ({
        req: http.request(
          {
            socketPath: config.socketPath,
            method: req.method,
            path: mediaPath,
            headers,
          },
          onResponse,
        ),
      }),
      req.signal,
    );
  }

  if (config.transport === 'ws') {
    if (!config.wsUrl) throw new Error('WS transport requires wsUrl');
    const parsed = new URL(config.wsUrl);
    const useHttps = parsed.protocol === 'wss:';
    const port = parsed.port ? Number(parsed.port) : useHttps ? 443 : 80;
    const mod = useHttps ? https : http;
    return sendHttpRequest(
      (onResponse) => ({
        req: mod.request(
          {
            hostname: parsed.hostname,
            port,
            method: req.method,
            path: mediaPath,
            headers,
          },
          onResponse,
        ),
      }),
      req.signal,
    );
  }

  if (config.transport === 'wss' && config.cloud) {
    if (!config.host || !config.port) throw new Error('Cloud transport requires host and port');
    return sendHttpRequest(
      (onResponse) => ({
        req: https.request(
          {
            host: config.host,
            port: config.port,
            servername: config.host,
            method: req.method,
            path: mediaPath,
            headers,
            rejectUnauthorized: true,
            ...(config.cloud?.ca ? { ca: config.cloud.ca } : {}),
          },
          onResponse,
        ),
      }),
      req.signal,
    );
  }

  if (config.transport === 'wss') {
    if (!config.port) throw new Error('WSS transport requires port');
    if (!config.fingerprint) throw new Error('WSS transport requires fingerprint');
    const expected = normalizeFingerprint(config.fingerprint);
    const port = config.port;

    const directHosts = candidateWssHosts(config);
    const orderedHosts =
      backend.connectedHost && directHosts.includes(backend.connectedHost)
        ? [backend.connectedHost, ...directHosts.filter((h) => h !== backend.connectedHost)]
        : directHosts;

    const dialDirect = (host: string) =>
      sendHttpRequest(
        (onResponse) => ({
          req: https.request(
            {
              host,
              port,
              method: req.method,
              path: mediaPath,
              headers,
              agent: getPinnedHttpsAgent(backend.backendId, expected),
            },
            onResponse,
          ),
        }),
        req.signal,
      );

    const dialTunnel = async () => {
      const tcAddress =
        config.tcAddress?.trim() || (isTcAddress(config.host ?? '') ? config.host?.trim() : '');
      const binaryPath =
        config.tailcatBinary === undefined ? resolveTailcatBinaryPath() : config.tailcatBinary;
      if (!tcAddress || !binaryPath) {
        throw new Error('tailcat tunnel unavailable for media streaming');
      }
      const tunnel: TailcatTunnel = await createTailcatTunnel({
        tcAddress,
        remotePort: port,
        binaryPath,
      });
      class PinnedTunnelHttpsAgent extends https.Agent {
        override createConnection(options: tls.ConnectionOptions): tls.TLSSocket {
          return pinnedTlsConnect({ ...options, rejectUnauthorized: false }, expected);
        }
      }
      const tunnelAgent = new PinnedTunnelHttpsAgent({ keepAlive: false });
      try {
        return await sendHttpRequest(
          (onResponse) => ({
            req: https.request(
              {
                host: '127.0.0.1',
                port: tunnel.localPort,
                method: req.method,
                path: mediaPath,
                headers,
                agent: tunnelAgent,
              },
              onResponse,
            ),
            teardown: () => {
              tunnelAgent.destroy();
              tunnel.close();
            },
          }),
          req.signal,
        );
      } catch (error) {
        tunnelAgent.destroy();
        tunnel.close();
        throw error;
      }
    };

    const attempts: Array<() => Promise<OpenedMediaHttpStream>> = [];
    const preferTunnel = backend.connectedVia === 'tunnel';
    const hasTunnel = Boolean(
      (config.tcAddress?.trim() || isTcAddress(config.host ?? '')) &&
      (config.tailcatBinary === undefined ? resolveTailcatBinaryPath() : config.tailcatBinary),
    );
    if (preferTunnel && hasTunnel) attempts.push(dialTunnel);
    for (const host of orderedHosts) attempts.push(() => dialDirect(host));
    if (!preferTunnel && hasTunnel) attempts.push(dialTunnel);

    let lastError: unknown = new Error('No reachable host for media streaming');
    for (const attempt of attempts) {
      if (req.signal?.aborted) throw req.signal.reason ?? new Error('Media request aborted');
      try {
        return await attempt();
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError;
  }

  throw new Error(`Unsupported media streaming transport: ${config.transport}`);
}

/**
 * Open a streaming HTTP response from `intentd`'s `/media/<ticket>` endpoint,
 * automatically refreshing an expired/rotated ticket once on HTTP `401`.
 */
export async function openMediaHttpStream(
  backend: MediaStreamBackend,
  workspaceId: string,
  source: MediaTicketSource,
  req: MediaStreamRequest,
): Promise<OpenedMediaHttpStream> {
  const firstTicket = await resolveTicket(backend, workspaceId, source, false);
  const first = await openOverTransport(backend, firstTicket.path, req);
  if (first.statusCode !== 401) {
    return first;
  }
  first.cleanup();
  const refreshed = await resolveTicket(backend, workspaceId, source, true);
  return openOverTransport(backend, refreshed.path, req);
}

/** Pick safe response headers forwarded from `/media/<ticket>` to clients. */
export function pickMediaResponseHeaders(
  upstream: http.IncomingHttpHeaders,
  extraHeaders?: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = { ...extraHeaders };
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const raw = upstream[name];
    if (raw === undefined) continue;
    const value = Array.isArray(raw) ? raw.join(', ') : raw;
    if (value) out[name] = value;
  }
  return out;
}

/**
 * Fetch a media resource over `/media/<ticket>` and wrap it in a Web `Response`
 * backed by a backpressured `ReadableStream<Uint8Array>`.
 */
export async function fetchMediaResponse(
  backend: MediaStreamBackend,
  workspaceId: string,
  source: MediaTicketSource,
  req: MediaStreamRequest,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  const opened = await openMediaHttpStream(backend, workspaceId, source, req);
  const headers = pickMediaResponseHeaders(opened.headers, extraHeaders);
  const noBody = req.method === 'HEAD' || opened.statusCode === 204 || opened.statusCode === 304;
  if (noBody) {
    opened.stream.resume();
    opened.release();
    return new Response(null, { status: opened.statusCode, headers });
  }

  let closed = false;
  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        opened.stream.on('data', (chunk: Buffer) => {
          if (closed) return;
          controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
          if (controller.desiredSize !== null && controller.desiredSize <= 0) {
            opened.stream.pause();
          }
        });
        opened.stream.once('end', () => {
          if (closed) return;
          closed = true;
          controller.close();
          opened.release();
        });
        opened.stream.once('error', (error) => {
          if (closed) return;
          closed = true;
          controller.error(error);
          opened.cleanup();
        });
        opened.stream.once('close', () => {
          if (closed) return;
          closed = true;
          controller.error(new Error('Media stream closed prematurely'));
          opened.cleanup();
        });
      },
      pull() {
        if (!closed) opened.stream.resume();
      },
      cancel() {
        closed = true;
        opened.cleanup();
      },
    },
    { highWaterMark: 4 },
  );

  return new Response(body, { status: opened.statusCode, headers });
}

/** Build a {@link MediaStreamBackend} backed by a live {@link JsonRpcClient}. */
export function createJsonRpcMediaBackend(
  client: JsonRpcClient,
  backendId: string,
): MediaStreamBackend {
  return {
    backendId,
    config: client.getConfig(),
    connectedHost: client.getConnectedHost(),
    connectedVia: client.getConnectedVia(),
    mintTicket: (workspaceId, source) =>
      client.request<MintedMediaTicket>('media.mintTicket', { workspaceId, source }),
  };
}
