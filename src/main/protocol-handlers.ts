import { app, BrowserWindow, protocol, session, webContents } from 'electron';
import { decodeUrlPath } from './utils/decode-url-path';
import { logger } from '../shared/logger';
import path from 'path';
import * as fs from 'fs';
import { safeResolvePath } from './utils/safe-resolve-path';
import {
  parseWorkspaceFileRequest,
  parseWorkspaceMediaBackendHint,
  withWorkspaceMediaBackendHint,
  withoutWorkspaceMediaBackendHint,
} from './utils/workspace-file-url';
import { isTrustedRendererUrl } from './ipc-authorization';
import {
  createWorkspaceOwnershipProber,
  resolveWorkspaceBackendClientWithRetry,
  type WorkspaceOwnershipProber,
} from './utils/workspace-backend-client';
import { getBackendIdForWebContents } from './window-backend';
import { ANY_HOST } from '../features/system/main/window-workspace-tracking';
import { LOCAL_CONNECTION_ID } from '../shared/types/connections';
import { JsonRpcError } from '../features/backend/main/json-rpc-errors';
import type { JsonRpcClient } from '../features/backend/main/json-rpc-client';
import {
  openTransferStream,
  requestRouted,
  shouldUseTransferConnection,
  withTransferConnection,
  type TransferStream,
} from '../features/backend/main/transfer-connections';
import {
  createJsonRpcMediaBackend,
  fetchMediaResponse,
  type MediaTicketSource,
} from '../features/backend/main/media-stream-client';
import { getWorkspaceRootPath } from '../shared/workspace-root-path';
import { createVideoPreview } from './utils/video-preview';
import { WorkspaceMediaCache, type WorkspaceMediaCacheKey } from './utils/workspace-media-cache';

let mediaCache: WorkspaceMediaCache | null = null;
let customMediaCache: WorkspaceMediaCache | null | undefined = undefined;

/** @internal Test seam: inject an isolated disk cache or disable caching (`null`). */
export function setWorkspaceMediaCacheForTests(
  cache: WorkspaceMediaCache | null | undefined,
): void {
  customMediaCache = cache;
  mediaCache = null;
}

function getWorkspaceMediaCache(): WorkspaceMediaCache | null {
  if (customMediaCache !== undefined) return customMediaCache;
  if (mediaCache) return mediaCache;
  if (typeof app?.getPath !== 'function') return null;
  try {
    mediaCache = new WorkspaceMediaCache({
      dir: path.join(app.getPath('userData'), 'cache', 'workspace-media'),
    });
    return mediaCache;
  } catch {
    return null;
  }
}

/**
 * Bounded retry while no hosting window is known yet: the window→workspace
 * maps are populated by un-awaited renderer IPCs after navigation, so a
 * cached image can fetch before the main process has recorded the workspace
 * (monorepo#3501); <img> never retries a 404.
 */
const WORKSPACE_BACKEND_RESOLUTION_ATTEMPTS = 5;
const WORKSPACE_BACKEND_RESOLUTION_RETRY_MS = 200;

/**
 * Resolve the backend client that owns `workspaceId` (monorepo#3501).
 * `protocol.handle` does not expose the initiating webContents, so the
 * requesting window's backend arrives as a URL hint stamped by
 * `setupWorkspaceMediaBackendHinting`. A hinted request is served by that
 * backend only: live pooled client, or the primary compatibility client for
 * the implicit local backend, else fail closed — never another backend and
 * never an ownership probe. An unhinted (legacy) request keeps the
 * window-map resolution: primary fallback when no hosting window is found
 * (after a short retry) or when the stamped backend is the implicit local
 * one; a stamped named backend without a live pooled client fails closed.
 * See `./utils/workspace-backend-client`.
 */
let backendDepsPromise: Promise<
  [
    typeof import('../features/backend/main/backend.ipc'),
    typeof import('../features/system/main/system.ipc'),
  ]
> | null = null;

function loadBackendDeps() {
  if (!backendDepsPromise) {
    backendDepsPromise = Promise.all([
      import('../features/backend/main/backend.ipc'),
      import('../features/system/main/system.ipc'),
    ]);
  }
  return backendDepsPromise;
}

async function backendClientForWorkspace(workspaceId: string, backendIdHint: string | null) {
  const [
    { getBackendClient, getBackendClientForConnection },
    { getBackendIdForRendererKey, getRendererKeysForWorkspace },
  ] = await loadBackendDeps();
  const resolution = await resolveWorkspaceBackendClientWithRetry(
    workspaceId,
    {
      // ANY_HOST: this resolver's job is to find the host from the renderers
      // (and to report renderers on different hosts as ambiguous). A window
      // with a machine rail hosts one renderer per machine.
      getWindowIdsForWorkspace: (id) => getRendererKeysForWorkspace(id, ANY_HOST),
      getBackendIdForWindowId: getBackendIdForRendererKey,
      getClientForBackend: getBackendClientForConnection,
      getPrimaryClient: getBackendClient,
      // The local pooled client and the compatibility client coincide at
      // startup, so the primary fallback cannot retarget another daemon here;
      // named/remote backends fail closed instead (wrong-backend bytes risk).
      isPrimaryFallbackAllowed: (backendId) => backendId === LOCAL_CONNECTION_ID,
      onAmbiguousHosting: (ambiguousWorkspaceId, hostingBackendIds) => {
        logger.warn('workspace hosted by windows on multiple backends — unhinted request', {
          workspaceId: ambiguousWorkspaceId,
          hostingBackendIds,
        });
      },
    },
    {
      attempts: WORKSPACE_BACKEND_RESOLUTION_ATTEMPTS,
      delayMs: WORKSPACE_BACKEND_RESOLUTION_RETRY_MS,
    },
    { backendIdHint },
  );
  if (
    backendIdHint !== null ||
    (resolution.fallback !== 'no-hosting-window' && resolution.fallback !== 'backend-disconnected')
  ) {
    return resolution;
  }
  // The window map could not name a live owning backend: find the owner by
  // positive confirmation instead of blindly trusting the local fallback
  // (v2.123.1 remote-backend broken-images regression). No confirmed owner
  // keeps the previous semantics: primary-client guess or fail closed.
  const owner = await (await workspaceOwnershipProber()).probeOwner(workspaceId);
  if (!owner) return resolution;
  logger.info('workspace backend resolved by ownership probe', {
    workspaceId,
    rescuedBackendId: owner.backendId,
    originalFallback: resolution.fallback,
    originalBackendId: resolution.backendId,
  });
  return { client: owner.client, backendId: owner.backendId, fallback: 'ownership-probe' as const };
}

/**
 * Shared ownership prober for the workspace protocol handlers: confirms which
 * live pooled backend owns a workspace via a cheap `workspace.get` (-32602 if
 * unknown; any rejection means "not the owner"). Lazily created because the
 * backend client pool is behind a dynamic import like the resolvers above.
 */
let ownershipProber: WorkspaceOwnershipProber<JsonRpcClient> | null = null;

async function workspaceOwnershipProber(): Promise<WorkspaceOwnershipProber<JsonRpcClient>> {
  if (!ownershipProber) {
    const { getLiveBackendIds, getBackendClientForConnection } =
      await import('../features/backend/main/backend.ipc');
    ownershipProber = createWorkspaceOwnershipProber<JsonRpcClient>({
      getLiveBackendIds,
      getClientForBackend: getBackendClientForConnection,
      confirmOwnership: async (client, workspaceId) => {
        await client.request('workspace.get', { workspaceId });
        return true;
      },
      onAmbiguousOwnership: (workspaceId, confirmingBackendIds) => {
        logger.warn('workspace ownership probe ambiguous — failing closed', {
          workspaceId,
          confirmingBackendIds,
        });
      },
    });
  }
  return ownershipProber;
}

/**
 * Heal a wrong-stamp read: when the resolved backend refuses a read because
 * the workspace is unknown to it, re-probe ownership and hand back the
 * confirmed owner so the caller can retry once. The daemon surfaces an
 * unknown workspace as -32602 (invalid params, e.g. workspace.get) or -32603
 * (internal error — file.readChunk fails root resolution, note.readAsset
 * fails the asset read); both trigger the probe, which fails closed, and a
 * genuine local error on the confirmed owner still 404s because same-backend
 * confirmation rethrows — a primary-fallback failure carries a null
 * backendId, which is treated as the local backend for this comparison (the
 * primary client is the local daemon). Null when the error is not a JSON-RPC
 * refusal, no live backend confirms ownership, or the confirmed owner is the
 * backend that already failed — the caller then rethrows and fails with 404
 * as before (never serve unconfirmed bytes).
 */
async function rescueBackendAfterWorkspaceUnknown(
  workspaceId: string,
  failedBackendId: string | null,
  error: unknown,
): Promise<{ client: JsonRpcClient; backendId: string } | null> {
  if (!(error instanceof JsonRpcError)) return null;
  if (error.rpcCode !== -32602 && error.rpcCode !== -32603) return null;
  const prober = await workspaceOwnershipProber();
  prober.invalidate(workspaceId);
  const owner = await prober.probeOwner(workspaceId);
  if (!owner || owner.backendId === (failedBackendId ?? LOCAL_CONNECTION_ID)) return null;
  logger.info('workspace read rescued by ownership probe', {
    workspaceId,
    rescuedBackendId: owner.backendId,
    failedBackendId,
  });
  return owner;
}

function isUnsupportedMediaTypeRpcError(error: unknown): boolean {
  if (!(error instanceof JsonRpcError) || error.rpcCode !== -32602) return false;
  return (
    typeof error.data === 'object' &&
    error.data !== null &&
    (error.data as { code?: unknown }).code === 'unsupported-media-type'
  );
}

/**
 * Attempt to serve a workspace asset or file over the daemon's native binary
 * HTTP `Range` endpoint (`mediaStream: 1`, PROTOCOL §1.5). Returns `null` when
 * the daemon does not advertise `mediaStream: 1` (or refuses `media.mintTicket`
 * with `-32601`), letting the caller fall back to legacy JSON-RPC chunks.
 */
async function tryServeNativeMediaStream(
  client: JsonRpcClient,
  backendId: string | null,
  backendIdHint: string | null,
  workspaceId: string,
  source: MediaTicketSource,
  request: Request,
  corsHeaders: Record<string, string>,
): Promise<Response | null> {
  if (typeof client.supportsMediaStream !== 'function' || !client.supportsMediaStream()) {
    return null;
  }
  const method = request.method === 'HEAD' ? 'HEAD' : 'GET';
  const reqParams = {
    method: method as 'GET' | 'HEAD',
    range: request.headers.get('range'),
    ifRange: request.headers.get('if-range'),
    ifNoneMatch: request.headers.get('if-none-match'),
    signal: request.signal,
  };
  const effectiveBackendId = backendId ?? LOCAL_CONNECTION_ID;
  try {
    return await fetchMediaResponse(
      createJsonRpcMediaBackend(client, effectiveBackendId),
      workspaceId,
      source,
      reqParams,
      corsHeaders,
    );
  } catch (error) {
    if (error instanceof JsonRpcError && error.rpcCode === -32601) {
      return null;
    }
    if (isUnsupportedMediaTypeRpcError(error)) {
      // i18n-ignore (internal protocol response body)
      return new Response('Unsupported media type', {
        status: 415,
        headers: {
          ...corsHeaders,
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    if (backendIdHint === null) {
      const rescued = await rescueBackendAfterWorkspaceUnknown(workspaceId, backendId, error);
      if (rescued) {
        if (
          typeof rescued.client.supportsMediaStream === 'function' &&
          rescued.client.supportsMediaStream()
        ) {
          try {
            return await fetchMediaResponse(
              createJsonRpcMediaBackend(rescued.client, rescued.backendId),
              workspaceId,
              source,
              reqParams,
              corsHeaders,
            );
          } catch (retryError) {
            if (isUnsupportedMediaTypeRpcError(retryError)) {
              // i18n-ignore (internal protocol response body)
              return new Response('Unsupported media type', {
                status: 415,
                headers: {
                  ...corsHeaders,
                  'X-Content-Type-Options': 'nosniff',
                },
              });
            }
            throw retryError;
          }
        }
        return null;
      }
    }
    throw error;
  }
}

/** Diagnostic fields for a failed daemon read: JSON-RPC code + data when available. */
function describeReadError(error: unknown) {
  if (error instanceof JsonRpcError) {
    return { error: error.message, rpcCode: error.rpcCode, data: error.data };
  }
  return { error: error instanceof Error ? error.message : String(error) };
}

// ---- Shared Helpers ----

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.mjs': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

/**
 * Read a file from disk and return it as a Response with the correct MIME type.
 * Returns 404 for missing files (ENOENT), 500 for other I/O errors.
 */
async function serveFile(
  filePath: string,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  try {
    const content = await fs.promises.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const mimeType = MIME_TYPES[ext] || 'application/octet-stream';
    return new Response(new Uint8Array(content), {
      status: 200,
      headers: { 'Content-Type': mimeType, ...extraHeaders },
    });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      logger.error('File not found:', filePath);
      // i18n-ignore (internal protocol response body)
      return new Response('File not found', { status: 404 });
    }
    logger.error('Failed to serve file:', error);
    // i18n-ignore (internal protocol response body)
    return new Response('Failed to serve file', { status: 500 });
  }
}

// ---- Protocol Handlers ----

export function setupAppProtocolHandler() {
  protocol.handle('app', async (request) => {
    const url = new URL(request.url);
    const decodedPath = decodeUrlPath(url.pathname);
    if (decodedPath === null) {
      logger.warn('Rejected protocol request with invalid path encoding', {
        originalPath: url.pathname,
      });
      // i18n-ignore (internal protocol response body)
      return new Response('Invalid path', { status: 400 });
    }

    const normalizedPath = decodedPath.replace(/\\/g, '/');
    // Remove all leading slashes for proper path joining
    const filePath = normalizedPath.replace(/^\/+/, '');

    // Get the unpacked path
    const appPath = app.getAppPath();
    const unpackedPath = appPath.replace('app.asar', 'app.asar.unpacked');
    const rendererRoot = path.join(unpackedPath, 'dist', 'renderer');

    logger.info('Protocol handler requested:', {
      originalPath: url.pathname,
      processedPath: filePath,
      isIndexHtml: filePath === 'index.html',
      isEmpty: filePath === '',
      hasNoExtension: !filePath.includes('.'),
    });

    // Special handling for SvelteKit routes
    // If it's /index.html or any route without an extension, serve index.html
    // This allows SvelteKit's client-side router to handle navigation
    if (
      filePath === 'index.html' ||
      filePath === '' ||
      (!filePath.includes('.') && !filePath.startsWith('app/') && !filePath.startsWith('_app/'))
    ) {
      logger.info('Serving index.html for route:', filePath);
      return serveFile(path.join(rendererRoot, 'index.html'), {
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        Pragma: 'no-cache',
        Expires: '0',
      });
    }

    // Reject .ts requests in production
    if (filePath.endsWith('.ts')) {
      logger.warn('TypeScript file requested in production:', filePath);
      // i18n-ignore (internal protocol response body)
      return new Response('TypeScript files should not be loaded in production', {
        status: 404,
        headers: { 'Content-Type': 'text/plain' },
      });
    }

    // Try multiple paths for resources
    let fullPath: string | null = null;

    if (filePath.startsWith('resources/')) {
      const resourceRoots = [
        unpackedPath,
        path.join(unpackedPath, 'src'),
        path.join(unpackedPath, 'dist'),
      ];
      for (const resourceRoot of resourceRoots) {
        const candidate = safeResolvePath(resourceRoot, filePath);
        if (candidate && fs.existsSync(candidate)) {
          fullPath = candidate;
          logger.info('Found resource:', { filePath, fullPath: candidate, root: resourceRoot });
          break;
        }
      }
      if (!fullPath) {
        logger.warn('Resource not found in any location:', {
          requested: filePath,
          tried: resourceRoots,
        });
      }
    }

    if (!fullPath) {
      fullPath = safeResolvePath(rendererRoot, filePath);
    }

    if (!fullPath) {
      logger.warn('Rejected protocol request with unsafe path', { filePath });
      // i18n-ignore (internal protocol response body)
      return new Response('Invalid path', { status: 400 });
    }

    // File exists — serve it
    if (fs.existsSync(fullPath)) {
      return serveFile(fullPath);
    }

    // File not found — fall back to index.html for navigation requests (client-side routing)
    const ext = path.extname(filePath).toLowerCase();
    if (!ext || ext === '.html') {
      return serveFile(path.join(rendererRoot, 'index.html'));
    }

    logger.error('File not found:', { filePath, fullPath });
    // i18n-ignore (internal protocol response body)
    return new Response('File not found', {
      status: 404,
      headers: { 'Content-Type': 'text/plain' },
    });
  });
}

/**
 * Stamp the requesting window's backend id onto `workspace-file://` and
 * `workspace-asset://` requests. `protocol.handle` cannot see the initiating
 * webContents, but `webRequest.onBeforeRequest` can: an unhinted request from
 * a BrowserWindow is redirected to the same URL with `?backend={id}`, which
 * the handlers then honor (hinted backend only, fail closed if it is down).
 * A URL already hinted with another backend (e.g. authored in markdown) is
 * redirected with the hint overwritten to the requester's backend. Requests
 * without a window (no webContentsId, or a webContents that is not a
 * BrowserWindow) have any existing hint stripped instead, so the stamp here
 * is the only source of a hint the handlers accept; unhinted ones and URLs
 * hinted with the requester's own backend pass through untouched.
 */
export function setupWorkspaceMediaBackendHinting() {
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['workspace-file://*/*', 'workspace-asset://*/*'] },
    (details, callback) => {
      callback(workspaceMediaBackendRedirect(details.url, details.webContentsId));
    },
  );
}

/** The `onBeforeRequest` decision for one workspace media request. */
export function workspaceMediaBackendRedirect(
  url: string,
  webContentsId: number | undefined,
): { redirectURL?: string } {
  const contents = webContentsId === undefined ? null : webContents.fromId(webContentsId);
  const window =
    contents && !contents.isDestroyed() ? BrowserWindow.fromWebContents(contents) : null;
  // The requesting renderer's own binding: a machine view inside the window
  // reads its machine's files, not the window's home machine's.
  const redirectURL =
    window && contents
      ? withWorkspaceMediaBackendHint(url, getBackendIdForWebContents(contents))
      : withoutWorkspaceMediaBackendHint(url);
  return redirectURL ? { redirectURL } : {};
}

// Serves saved images and videos via workspace-asset://{workspaceId}/{assetId}.
export function setupWorkspaceAssetProtocolHandler() {
  protocol.handle('workspace-asset', async (request) => {
    const authorization = authorizeWorkspaceFileRequest(request);
    if (!authorization.ok) {
      return new Response('Forbidden', { status: 403, headers: { Vary: 'Origin' } });
    }
    const { corsHeaders } = authorization;
    const url = new URL(request.url);
    const workspaceId = url.hostname;
    const hint = parseWorkspaceMediaBackendHint(url.search);
    if (!hint.ok) {
      logger.warn('Rejected workspace-asset request', { url: request.url, reason: hint.reason });
      // i18n-ignore (internal protocol response body)
      return new Response('Invalid asset URL', { status: 400 });
    }
    const backendIdHint = hint.backendId;
    const decodedPath = decodeUrlPath(url.pathname);
    if (decodedPath === null) {
      logger.warn('Rejected workspace-asset request with invalid path encoding', {
        originalPath: url.pathname,
      });
      // i18n-ignore (internal protocol response body)
      return new Response('Invalid asset URL', { status: 400 });
    }

    const assetId = decodedPath.replace(/^\/+/, '');

    if (!workspaceId || !assetId) {
      logger.warn('Invalid workspace-asset URL:', request.url);
      // i18n-ignore (internal protocol response body)
      return new Response('Invalid asset URL', { status: 400 });
    }

    if (assetId.includes('/') || assetId.includes('\\')) {
      logger.warn('Rejected workspace-asset request with path separators', {
        workspaceId,
        assetId,
      });
      // i18n-ignore (internal protocol response body)
      return new Response('Invalid asset URL', { status: 400 });
    }

    // Assets are served by the daemon via `note.readAsset` (PROTOCOL §5.2),
    // issued on the backend that owns the workspace (monorepo#3501).
    // The legacy local-assets fallback was retired in D6.
    let backendId: string | null = null;
    let fallback: string | null = null;
    try {
      const resolved = await backendClientForWorkspace(workspaceId, backendIdHint);
      backendId = resolved.backendId;
      fallback = resolved.fallback;
      if (resolved.client === null) {
        // Fail closed: the workspace's stamped backend is disconnected —
        // retargeting the primary client could serve wrong-backend bytes.
        logger.warn('workspace-asset backend disconnected', {
          workspaceId,
          assetId,
          backendId,
          backendIdHint,
          attemptedBackendIds: resolved.attemptedBackendIds,
        });
        // i18n-ignore (internal protocol response body)
        return new Response('Asset not found', { status: 404 });
      }
      let client = resolved.client;
      const cache = getWorkspaceMediaCache();
      const isVideoAssetId = /\.(mp4|webm)$/i.test(assetId);
      if (isVideoAssetId) {
        const streamed = await tryServeNativeMediaStream(
          client,
          backendId,
          backendIdHint,
          workspaceId,
          { kind: 'asset', assetId },
          request,
          corsHeaders,
        );
        if (streamed) return streamed;
      }
      const buildAssetHeaders = (mimeType: string, isVideo: boolean, size: number) => ({
        ...corsHeaders,
        'Content-Type': mimeType,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cache-Control': 'max-age=31536000, immutable', // Immutable saved asset bytes.
        ...(isVideo ? { 'Accept-Ranges': 'bytes', 'Content-Length': String(size) } : {}),
      });
      const readWindowFor =
        (targetClient: JsonRpcClient, targetBackendId: string) =>
        (offset: number, length: number) =>
          requestRouted<WorkspaceFileChunk & { mimeType: string }>(
            targetClient,
            'note.readAssetChunk',
            { workspaceId, asset: assetId, offset, length },
            undefined,
            targetBackendId,
          );
      const loadAssetForBackend = async (targetClient: JsonRpcClient, targetBackendId: string) => {
        const cacheKey: WorkspaceMediaCacheKey | null =
          cache && !isVideoAssetId
            ? { backendId: targetBackendId, workspaceId, itemKey: assetId }
            : null;
        const fetchFromSingleBackend = async () => {
          if (cache && cacheKey) {
            const hit = await cache.get(cacheKey);
            if (hit) {
              if (ALLOWED_WORKSPACE_ASSET_IMAGE_MIME_TYPES.has(hit.mimeType)) {
                return {
                  unsupported: false as const,
                  normalizedMime: hit.mimeType,
                  isVideo: false,
                  bytes: hit.bytes,
                  size: hit.bytes.byteLength,
                };
              }
              await cache.delete(cacheKey);
            }
          }
          let result: (WorkspaceFileChunk & { mimeType: string }) | ReadAssetResult;
          if (isVideoAssetId) {
            try {
              request.signal.throwIfAborted();
              result = await readWindowFor(targetClient, targetBackendId)(0, 1);
            } catch (error) {
              if (!(error instanceof JsonRpcError) || error.rpcCode !== -32601) throw error;
              result = (await targetClient.request('note.readAsset', {
                workspaceId,
                asset: assetId,
                maxBytes: ASSET_READ_MAX_BYTES,
              })) as ReadAssetResult;
            }
          } else {
            result = (await targetClient.request('note.readAsset', {
              workspaceId,
              asset: assetId,
              maxBytes: ASSET_READ_MAX_BYTES,
            })) as ReadAssetResult;
          }
          // Only safe raster images and browser-safe video formats may be served
          // over `workspace-asset://`; PDFs, HTML, SVG, text, and binary downloads
          // are read through `note.readAssetChunk` RPC so active documents never
          // execute on a privileged protocol.
          const normalizedMime =
            typeof result.mimeType === 'string' ? result.mimeType.trim().toLowerCase() : '';
          if (!ALLOWED_WORKSPACE_ASSET_MIME_TYPES.has(normalizedMime)) {
            return { unsupported: true as const };
          }
          const isVideo = normalizedMime === 'video/mp4' || normalizedMime === 'video/webm';
          if ('size' in result && !isVideo)
            return { unsupported: true as const, emptyBody: true as const };
          const bytes =
            'size' in result
              ? null
              : result.truncated === true
                ? await readAssetChunks(targetClient, workspaceId, assetId, targetBackendId)
                : new Uint8Array(Buffer.from(result.data, 'base64'));
          const size = 'size' in result ? result.size : bytes!.length;
          if (!Number.isSafeInteger(size) || size < 0) throw new Error('Invalid asset size');
          if (
            cache &&
            cacheKey &&
            bytes &&
            ALLOWED_WORKSPACE_ASSET_IMAGE_MIME_TYPES.has(normalizedMime)
          ) {
            await cache.set(cacheKey, { mimeType: normalizedMime, bytes });
          }
          return { unsupported: false as const, normalizedMime, isVideo, bytes, size };
        };
        return cache && cacheKey
          ? cache.dedupe(cacheKey, fetchFromSingleBackend, request.signal)
          : fetchFromSingleBackend();
      };
      let fetched: Awaited<ReturnType<typeof loadAssetForBackend>>;
      try {
        fetched = await loadAssetForBackend(client, backendId ?? LOCAL_CONNECTION_ID);
      } catch (error) {
        // Wrong-stamp heal: the resolved backend does not know the workspace —
        // retry once from the positively confirmed owner (or rethrow → 404).
        // Kept strictly outside `cache.dedupe` so hinted and unhinted requests
        // never share a cross-backend rescue and rescued reads still hit cache.
        if (backendIdHint !== null) throw error;
        const rescued = await rescueBackendAfterWorkspaceUnknown(workspaceId, backendId, error);
        if (!rescued) throw error;
        backendId = rescued.backendId;
        fallback = 'ownership-probe';
        client = rescued.client;
        fetched = await loadAssetForBackend(client, backendId);
      }
      if (fetched.unsupported) {
        if (fetched.emptyBody) return new Response(null, { status: 415 });
        // i18n-ignore (internal protocol response body)
        return new Response('Unsupported media type', {
          status: 415,
          headers: {
            ...corsHeaders,
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }
      const { normalizedMime, isVideo, bytes, size } = fetched;
      const readWindow = readWindowFor(client, backendId ?? LOCAL_CONNECTION_ID);
      const body = (start: number, end: number) =>
        bytes
          ? bytes.subarray(start, end)
          : streamVideo(readWindow, request.signal, size, start, end);
      const headers = buildAssetHeaders(normalizedMime, isVideo, size);
      if (request.method === 'HEAD') return new Response(null, { headers });
      const rangeHeader = isVideo ? request.headers.get('range') : null;
      if (rangeHeader !== null) {
        const range = parseByteRangeHeader(rangeHeader);
        const start = range?.kind === 'suffix' ? Math.max(size - range.length, 0) : range?.start;
        if (!range || start === undefined || start >= size) {
          return new Response(null, {
            status: 416,
            headers: {
              ...corsHeaders,
              'Accept-Ranges': 'bytes',
              'Content-Range': `bytes */${size}`,
            },
          });
        }
        const end = range.kind === 'suffix' ? size : Math.min((range.end ?? size - 1) + 1, size);
        return new Response(body(start, end), {
          status: 206,
          headers: {
            ...headers,
            'Content-Length': String(end - start),
            'Content-Range': `bytes ${start}-${end - 1}/${size}`,
          },
        });
      }
      return new Response(body(0, size), {
        status: 200,
        headers,
      });
    } catch (error) {
      logger.warn('Daemon note.readAsset failed', {
        workspaceId,
        assetId,
        backendId,
        backendIdHint,
        fallback,
        ...describeReadError(error),
      });
      // i18n-ignore (internal protocol response body)
      return new Response('Asset not found', { status: 404 });
    }
  });
}

/** Decoded bytes requested per daemon `file.readChunk` call (the daemon's 16 MiB cap). */
export const WORKSPACE_FILE_CHUNK_BYTES = 16 * 1024 * 1024;

/** Chunk size for ranged video streaming over RPC or local disk. */
const VIDEO_STREAM_CHUNK_BYTES = 512 * 1024;

/** `maxBytes` for `note.readAsset`: the daemon's bounded object reply cap. */
const ASSET_READ_MAX_BYTES = 480_000;

/**
 * MIME allowlist for `workspace-asset://` protocol responses. Matches
 * `workspace-file://` so active formats (`text/html`, `image/svg+xml`,
 * `application/xhtml+xml`) are never served directly on the scheme.
 */
const ALLOWED_WORKSPACE_ASSET_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);

const ALLOWED_WORKSPACE_ASSET_MIME_TYPES = new Set([
  ...ALLOWED_WORKSPACE_ASSET_IMAGE_MIME_TYPES,
  'video/mp4',
  'video/webm',
]);

type ReadAssetResult = {
  assetId: string;
  mimeType: string;
  data: string;
  sizeKb: number;
  truncated?: boolean;
  totalBytes?: number;
};

function streamVideo(
  read: (offset: number, length: number) => Promise<WorkspaceFileChunk>,
  signal: AbortSignal,
  size: number,
  start: number,
  end: number,
  onSettled: () => void = () => {},
) {
  let offset = start;
  let cancelled = false;
  let settled = false;
  const settle = () => {
    if (settled) return;
    settled = true;
    signal.removeEventListener('abort', onAbort);
    onSettled();
  };
  const onAbort = () => {
    settle();
  };
  if (signal.aborted) {
    settle();
  } else {
    signal.addEventListener('abort', onAbort, { once: true });
  }
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          signal.throwIfAborted();
          if (offset < end) {
            const length = Math.min(VIDEO_STREAM_CHUNK_BYTES, end - offset);
            const chunk = await read(offset, length);
            signal.throwIfAborted();
            if (cancelled) {
              settle();
              return;
            }
            const bytes = Buffer.from(chunk.content, 'base64');
            if (chunk.size !== size || chunk.bytesRead !== length || bytes.length !== length) {
              throw new Error('Invalid video chunk');
            }
            controller.enqueue(bytes);
            offset += length;
          }
          if (offset < end) return;
          settle();
          controller.close();
        } catch (error) {
          settle();
          // A consumer cancel() can reject an in-flight read after cancel already
          // settled the stream; an AbortSignal abort must still reject pull().
          if (!cancelled) {
            signal.throwIfAborted();
            throw error;
          }
        }
      },
      cancel() {
        cancelled = true;
        settle();
      },
    },
    { highWaterMark: 0 },
  );
}

function streamLocalFileHandle(
  handle: fs.promises.FileHandle,
  signal: AbortSignal,
  start: number,
  end: number,
) {
  let offset = start;
  let cancelled = false;
  let closed = false;
  const closeHandle = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', onAbort);
    void handle.close().catch(() => {});
  };
  const onAbort = () => {
    closeHandle();
  };
  if (signal.aborted) {
    closeHandle();
  } else {
    signal.addEventListener('abort', onAbort, { once: true });
  }
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          signal.throwIfAborted();
          if (offset < end) {
            const length = Math.min(VIDEO_STREAM_CHUNK_BYTES, end - offset);
            const buffer = Buffer.allocUnsafe(length);
            const { bytesRead } = await handle.read(buffer, 0, length, offset);
            signal.throwIfAborted();
            if (cancelled) {
              closeHandle();
              return;
            }
            if (bytesRead !== length) {
              throw new Error('Workspace video file truncated during read');
            }
            controller.enqueue(new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead));
            offset += bytesRead;
          }
          if (offset < end) return;
          closeHandle();
          controller.close();
        } catch (error) {
          closeHandle();
          if (!cancelled) {
            signal.throwIfAborted();
            throw error;
          }
        }
      },
      cancel() {
        cancelled = true;
        closeHandle();
      },
    },
    { highWaterMark: 0 },
  );
}

type LocalWorkspaceGetResponse = {
  workspace?: {
    path?: unknown;
    worktreePath?: unknown;
    repositoryPath?: unknown;
    isRemote?: unknown;
    environmentConfig?: { type?: unknown } | null;
    home?: { nodeId?: unknown; cloudMachineId?: unknown } | null;
  };
};

function hasNonEmptyString(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

function isLocalDiskWorkspace(
  workspace: LocalWorkspaceGetResponse['workspace'] | null | undefined,
): workspace is NonNullable<LocalWorkspaceGetResponse['workspace']> {
  if (!workspace) return false;
  if (workspace.isRemote === true) return false;
  if (workspace.environmentConfig?.type === 'remote') return false;
  if (hasNonEmptyString(workspace.home?.nodeId)) return false;
  if (hasNonEmptyString(workspace.home?.cloudMachineId)) return false;
  return true;
}

/** Every byte of a note asset, read with `note.readAssetChunk` windows. */
async function readAssetChunks(
  client: JsonRpcClient,
  workspaceId: string,
  assetId: string,
  backendId: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const readAll = async (
    requestChunk: (offset: number) => Promise<WorkspaceFileChunk>,
  ): Promise<Uint8Array<ArrayBuffer>> => {
    const parts: Buffer[] = [];
    let offset = 0;
    for (;;) {
      const chunk = await requestChunk(offset);
      const buffer = Buffer.from(chunk.content, 'base64');
      if (buffer.length !== chunk.bytesRead) {
        throw new Error(
          `note.readAssetChunk content/bytesRead mismatch (${buffer.length} vs ${chunk.bytesRead})`,
        );
      }
      if (chunk.size > WORKSPACE_FILE_MAX_BYTES) throw new Error('Asset too large');
      parts.push(buffer);
      offset += buffer.length;
      if (buffer.length < WORKSPACE_FILE_CHUNK_BYTES || offset >= chunk.size) break;
    }
    return new Uint8Array(Buffer.concat(parts));
  };

  const config = client.getConfig();
  if (shouldUseTransferConnection('note.readAssetChunk', config)) {
    return withTransferConnection(
      config,
      (connection) =>
        readAll((offset) =>
          connection.request<WorkspaceFileChunk>('note.readAssetChunk', {
            workspaceId,
            asset: assetId,
            offset,
            length: WORKSPACE_FILE_CHUNK_BYTES,
          }),
        ),
      backendId,
    );
  }
  return readAll((offset) =>
    client.request<WorkspaceFileChunk>('note.readAssetChunk', {
      workspaceId,
      asset: assetId,
      offset,
      length: WORKSPACE_FILE_CHUNK_BYTES,
    }),
  );
}

/** Refuse workspace media beyond this size, including ranged video requests. */
export const WORKSPACE_FILE_MAX_BYTES = 128 * 1024 * 1024;

type WorkspaceFileChunk = { content: string; bytesRead: number; size: number };

type ParsedByteRange =
  { kind: 'closed'; start: number; end: number | null } | { kind: 'suffix'; length: number };

type WorkspaceFileRequestAuthorization =
  { ok: true; corsHeaders: Record<string, string> } | { ok: false; reason: string };

function trustedRendererOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (!isTrustedRendererUrl(value) || url.search || url.hash) return null;

    if (url.protocol === 'app:') {
      return url.pathname === '' || url.pathname === '/' ? 'app://workspaces' : null;
    }

    return url.pathname === '/' ? url.origin : null;
  } catch {
    return null;
  }
}

function authorizeWorkspaceFileRequest(request: Request): WorkspaceFileRequestAuthorization {
  const origin = request.headers.get('origin');
  if (origin === null) return { ok: true, corsHeaders: { Vary: 'Origin' } };

  const trustedOrigin = trustedRendererOrigin(origin);
  if (!trustedOrigin) return { ok: false, reason: 'untrusted origin' };

  return {
    ok: true,
    corsHeaders: {
      'Access-Control-Allow-Origin': trustedOrigin,
      Vary: 'Origin',
    },
  };
}

function parseByteRangeHeader(value: string): ParsedByteRange | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const length = Number(match[2]);
    return Number.isSafeInteger(length) && length > 0 ? { kind: 'suffix', length } : null;
  }

  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : null;
  if (!Number.isSafeInteger(start) || start < 0) return null;
  if (end !== null && (!Number.isSafeInteger(end) || end < start)) return null;
  return { kind: 'closed', start, end };
}

class WorkspaceFileReadError extends Error {
  constructor(
    readonly status: 404 | 413,
    message: string,
  ) {
    super(message);
  }
}

// Serves workspace file images and narrowly allowlisted videos via
// workspace-file://{workspaceId}/{percent-encoded-path},
// backed by the daemon's `file.readChunk` (PROTOCOL §5.9) so reads stay contained
// within the workspace root. SVG and active/arbitrary formats remain excluded.
export function setupWorkspaceFileProtocolHandler() {
  protocol.handle('workspace-file', async (request) => {
    const authorization = authorizeWorkspaceFileRequest(request);
    if (!authorization.ok) {
      logger.warn('Rejected workspace-file request authorization', {
        reason: authorization.reason,
      });
      // i18n-ignore (internal protocol response body)
      return new Response('Forbidden', { status: 403, headers: { Vary: 'Origin' } });
    }

    const { corsHeaders } = authorization;
    const parsed = parseWorkspaceFileRequest(request.url);
    if (!parsed.ok) {
      logger.warn('Rejected workspace-file request', {
        url: request.url,
        status: parsed.status,
        reason: parsed.reason,
      });
      // i18n-ignore (internal protocol response body)
      return new Response('Invalid workspace file URL', {
        status: parsed.status,
        headers: corsHeaders,
      });
    }

    const { workspaceId, filePath, mimeType, backendId: backendIdHint, preview } = parsed;
    // Preview conversion is an explicit full-file fetch, never a ranged/original download.
    if (
      preview &&
      (process.platform !== 'darwin' || request.method !== 'GET' || request.headers.has('range'))
    ) {
      return new Response(null, { status: 415, headers: corsHeaders });
    }
    // Bytes come from the backend that owns the workspace (monorepo#3501).
    let backendId: string | null = null;
    let fallback: string | null = null;
    const isVideo = mimeType.startsWith('video/');
    let videoReads: TransferStream | null = null;
    let streaming = false;
    try {
      const rangeHeader = request.headers.get('range');
      const requestedRange = rangeHeader ? parseByteRangeHeader(rangeHeader) : undefined;
      if (rangeHeader && !requestedRange) {
        return new Response('Invalid range', {
          status: 416,
          headers: {
            ...corsHeaders,
            'Accept-Ranges': 'bytes',
            'Content-Range': 'bytes */*',
          },
        });
      }

      const resolved = await backendClientForWorkspace(workspaceId, backendIdHint);
      backendId = resolved.backendId;
      fallback = resolved.fallback;
      if (resolved.client === null) {
        // Fail closed: the workspace's stamped backend is disconnected —
        // retargeting the primary client could serve wrong-backend bytes.
        logger.warn('workspace-file backend disconnected', {
          workspaceId,
          filePath,
          backendId,
          backendIdHint,
          attemptedBackendIds: resolved.attemptedBackendIds,
        });
        // i18n-ignore (internal protocol response body)
        return new Response('File not found', { status: 404 });
      }
      let client = resolved.client;
      if (!preview) {
        const streamed = await tryServeNativeMediaStream(
          client,
          backendId,
          backendIdHint,
          workspaceId,
          { kind: 'file', path: filePath },
          request,
          corsHeaders,
        );
        if (streamed) return streamed;
      }
      let rescueAttempted = false;
      let readSucceeded = false;
      const chunks: Buffer[] = [];

      // Every window rides a transfer connection on a remote backend: even a
      // window under the read budget grows by a third as base64, so none may
      // share the main connection. Video leaves it on the local socket too,
      // where images still share it (intent-hq/intent#12029).
      function requestFileChunk(
        from: JsonRpcClient,
        workspaceId: string,
        path: string,
        offset: number,
        length: number,
      ): Promise<WorkspaceFileChunk> {
        const params = { workspaceId, path, offset, length };
        if (isVideo) {
          videoReads ??= openTransferStream(from, backendId ?? LOCAL_CONNECTION_ID);
          return videoReads.request<WorkspaceFileChunk>('file.readChunk', params);
        }
        return requestRouted<WorkspaceFileChunk>(
          from,
          'file.readChunk',
          params,
          undefined,
          backendId ?? LOCAL_CONNECTION_ID,
        );
      }

      async function readChunk(offset: number, length: number): Promise<WorkspaceFileChunk> {
        request.signal.throwIfAborted();
        let chunk: WorkspaceFileChunk;
        try {
          chunk = await requestFileChunk(client, workspaceId, filePath, offset, length);
        } catch (error) {
          // Wrong-stamp heal: the resolved backend does not know the workspace
          // — retry once from the positively confirmed owner (or rethrow → 404).
          // Only before any bytes are assembled: a mid-file rescue would splice
          // chunks from two daemons into one body, and in a workspace-id
          // collision a same-size file on the other daemon would pass the
          // size check silently. A hinted request names its backend
          // authoritatively: no probe.
          if (backendIdHint !== null || rescueAttempted || readSucceeded) throw error;
          rescueAttempted = true;
          const rescued = await rescueBackendAfterWorkspaceUnknown(workspaceId, backendId, error);
          if (!rescued) throw error;
          backendId = rescued.backendId;
          fallback = 'ownership-probe';
          client = rescued.client;
          videoReads?.close();
          videoReads = null;
          chunk = await requestFileChunk(client, workspaceId, filePath, offset, length);
        }
        if (
          !Number.isSafeInteger(chunk.size) ||
          chunk.size < 0 ||
          !Number.isSafeInteger(chunk.bytesRead) ||
          chunk.bytesRead < 0 ||
          chunk.bytesRead > length ||
          offset + chunk.bytesRead > chunk.size ||
          typeof chunk.content !== 'string'
        ) {
          throw new WorkspaceFileReadError(404, 'invalid file.readChunk response');
        }
        if (chunk.size > WORKSPACE_FILE_MAX_BYTES) {
          throw new WorkspaceFileReadError(413, 'File too large');
        }
        readSucceeded = true;
        return chunk;
      }

      const buildVideoResponse = (
        size: number,
        bodyForRange: (rangeStart: number, rangeEnd: number) => BodyInit,
      ): Response => {
        const baseHeaders = {
          ...corsHeaders,
          'Content-Type': mimeType,
          'Cache-Control': 'no-cache',
          'Accept-Ranges': 'bytes',
        };
        if (requestedRange) {
          if (size === 0) {
            return new Response(request.method === 'HEAD' ? null : 'Range not satisfiable', {
              status: 416,
              headers: {
                ...corsHeaders,
                'Accept-Ranges': 'bytes',
                'Content-Range': 'bytes */0',
              },
            });
          }
          const rangeStart =
            requestedRange.kind === 'suffix'
              ? Math.max(size - requestedRange.length, 0)
              : requestedRange.start;
          if (rangeStart >= size) {
            return new Response(request.method === 'HEAD' ? null : 'Range not satisfiable', {
              status: 416,
              headers: {
                ...corsHeaders,
                'Accept-Ranges': 'bytes',
                'Content-Range': `bytes */${size}`,
              },
            });
          }
          const rangeEnd =
            requestedRange.kind === 'suffix'
              ? size
              : Math.min((requestedRange.end ?? size - 1) + 1, size);
          const headers = {
            ...baseHeaders,
            'Content-Length': String(rangeEnd - rangeStart),
            'Content-Range': `bytes ${rangeStart}-${rangeEnd - 1}/${size}`,
          };
          if (request.method === 'HEAD') {
            return new Response(null, { status: 206, headers });
          }
          return new Response(bodyForRange(rangeStart, rangeEnd), {
            status: 206,
            headers,
          });
        }
        const headers = { ...baseHeaders, 'Content-Length': String(size) };
        if (request.method === 'HEAD') {
          return new Response(null, { status: 200, headers });
        }
        if (size === 0) {
          return new Response(new Uint8Array(0), { status: 200, headers });
        }
        return new Response(bodyForRange(0, size), { status: 200, headers });
      };

      if (isVideo && !preview) {
        if (client.getConfig().transport === 'uds') {
          let wsResponse: LocalWorkspaceGetResponse | null = null;
          try {
            request.signal.throwIfAborted();
            wsResponse = (await client.request('workspace.get', {
              workspaceId,
            })) as LocalWorkspaceGetResponse | null;
          } catch (error) {
            if (request.signal.aborted) throw error;
            if (backendIdHint === null && !rescueAttempted) {
              const rescued = await rescueBackendAfterWorkspaceUnknown(
                workspaceId,
                backendId,
                error,
              );
              if (rescued) {
                rescueAttempted = true;
                backendId = rescued.backendId;
                fallback = 'ownership-probe';
                client = rescued.client;
              } else if (
                error instanceof JsonRpcError &&
                (error.rpcCode === -32602 || error.rpcCode === -32603)
              ) {
                throw error;
              }
            } else if (
              error instanceof JsonRpcError &&
              (error.rpcCode === -32602 || error.rpcCode === -32603)
            ) {
              throw error;
            }
          }
          const ws = wsResponse?.workspace;
          const workspaceRoot =
            client.getConfig().transport === 'uds' && isLocalDiskWorkspace(ws)
              ? getWorkspaceRootPath(ws)
              : undefined;
          if (workspaceRoot) {
            const root = path.resolve(workspaceRoot);
            const resolvedPath = safeResolvePath(root, filePath);
            if (!resolvedPath || resolvedPath === root) {
              throw new WorkspaceFileReadError(404, 'workspace file escapes root');
            }
            let realRoot: string | null = null;
            try {
              realRoot = await fs.promises.realpath(root);
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            }
            if (realRoot !== null) {
              const realRootPrefix = realRoot.endsWith(path.sep)
                ? realRoot
                : `${realRoot}${path.sep}`;
              const realTarget = await fs.promises.realpath(resolvedPath);
              if (realTarget === realRoot || !realTarget.startsWith(realRootPrefix)) {
                throw new WorkspaceFileReadError(404, 'workspace file symlink escapes root');
              }
              const preStat = await fs.promises.stat(realTarget);
              if (!preStat.isFile()) {
                throw new WorkspaceFileReadError(404, 'workspace file is not a regular file');
              }
              request.signal.throwIfAborted();
              const fh = await fs.promises.open(realTarget, 'r');
              let handleTransferred = false;
              try {
                const stat = await fh.stat();
                if (!stat.isFile()) {
                  throw new WorkspaceFileReadError(404, 'workspace file is not a regular file');
                }
                if (stat.size > WORKSPACE_FILE_MAX_BYTES) {
                  throw new WorkspaceFileReadError(413, 'File too large');
                }
                request.signal.throwIfAborted();
                return buildVideoResponse(stat.size, (rangeStart, rangeEnd) => {
                  handleTransferred = true;
                  return streamLocalFileHandle(fh, request.signal, rangeStart, rangeEnd);
                });
              } finally {
                if (!handleTransferred) await fh.close().catch(() => {});
              }
            }
          }
        }

        const probe = await readChunk(0, 1);
        return buildVideoResponse(probe.size, (rangeStart, rangeEnd) => {
          streaming = true;
          return streamVideo(readChunk, request.signal, probe.size, rangeStart, rangeEnd, () =>
            videoReads?.close(),
          );
        });
      }

      let expectedSize: number | undefined;
      let start = 0;
      let endExclusive: number | undefined;
      if (requestedRange) {
        const probe = await readChunk(0, 1);
        expectedSize = probe.size;
        if (expectedSize === 0) {
          return new Response('Range not satisfiable', {
            status: 416,
            headers: {
              ...corsHeaders,
              'Accept-Ranges': 'bytes',
              'Content-Range': 'bytes */0',
            },
          });
        }
        if (requestedRange.kind === 'suffix') {
          start = Math.max(expectedSize - requestedRange.length, 0);
          endExclusive = expectedSize;
        } else {
          start = requestedRange.start;
          if (start >= expectedSize) {
            return new Response('Range not satisfiable', {
              status: 416,
              headers: {
                ...corsHeaders,
                'Accept-Ranges': 'bytes',
                'Content-Range': `bytes */${expectedSize}`,
              },
            });
          }
          endExclusive = Math.min((requestedRange.end ?? expectedSize - 1) + 1, expectedSize);
        }
      }

      let offset = start;
      for (;;) {
        const remaining =
          endExclusive === undefined ? WORKSPACE_FILE_CHUNK_BYTES : endExclusive - offset;
        if (remaining <= 0) break;
        const chunk = await readChunk(offset, Math.min(WORKSPACE_FILE_CHUNK_BYTES, remaining));
        if (expectedSize !== undefined && chunk.size !== expectedSize) {
          throw new WorkspaceFileReadError(404, 'file size changed during read');
        }
        expectedSize = chunk.size;
        if (chunk.bytesRead > 0) {
          const decoded = Buffer.from(chunk.content, 'base64');
          if (decoded.byteLength !== chunk.bytesRead) {
            throw new WorkspaceFileReadError(404, 'workspace-file chunk length mismatch');
          }
          chunks.push(decoded);
          offset += decoded.byteLength;
        }
        const targetEnd = endExclusive ?? chunk.size;
        if (offset >= targetEnd) break;
        if (chunk.bytesRead === 0) {
          throw new WorkspaceFileReadError(404, 'unexpected end of workspace file');
        }
      }

      let body = Buffer.concat(chunks);
      if (preview) {
        try {
          body = await createVideoPreview(
            body,
            JSON.stringify([backendId, workspaceId, filePath]),
            request.signal,
          );
        } catch {
          return new Response(null, { status: 415, headers: corsHeaders });
        }
      }
      const responseBody = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
      const commonHeaders = {
        ...corsHeaders,
        'Content-Type': mimeType,
        'Cache-Control': 'no-cache',
        'Accept-Ranges': 'bytes',
        'Content-Length': String(body.byteLength),
      };
      if (requestedRange && expectedSize !== undefined) {
        return new Response(responseBody, {
          status: 206,
          headers: {
            ...commonHeaders,
            'Content-Range': `bytes ${start}-${start + body.byteLength - 1}/${expectedSize}`,
          },
        });
      }

      return new Response(responseBody, {
        status: 200,
        headers: commonHeaders,
      });
    } catch (error) {
      logger.warn('Daemon file.readChunk failed', {
        workspaceId,
        filePath,
        backendId,
        backendIdHint,
        fallback,
        ...describeReadError(error),
      });
      // i18n-ignore (internal protocol response body)
      if (error instanceof WorkspaceFileReadError && error.status === 413) {
        return new Response('File too large', { status: 413, headers: corsHeaders });
      }
      return new Response('File not found', { status: 404, headers: corsHeaders });
    } finally {
      if (!streaming) (videoReads as TransferStream | null)?.close();
    }
  });
}
