/**
 * Context API for rich input features
 * Provides daemon-backed reads for file search, symbols, and editor integration
 */

import { invoke } from '$lib/electron-bridge';
import { backendRequest } from '$lib/client/live/backend-transport';
import { createLogger } from '$lib/utils/client-logger';

const logger = createLogger('ContextAPI');

export interface FileSearchResult {
  name: string;
  path: string;
  relativePath: string;
  type: 'file' | 'directory';
  size?: number;
  modified?: Date;
}

// Import and re-export Note type from shared types to avoid duplication

/**
 * Context item used in rich input for attaching files, notes, selections, etc.
 */
export interface ContextItem {
  id: string;
  type: 'file' | 'note' | 'selection' | 'workspace' | 'memory' | 'personality' | 'folder';
  label: string;
  description?: string;
  content?: string;
  path?: string; // For file items
  metadata?: Record<string, any>; // For additional data
  file?: File; // For uploaded/pasted files (images, etc.)
  // For base64 image data (e.g., from loaded messages)
  imageData?: string; // Base64 encoded image data
  imageMimeType?: string; // MIME type of the image
  // For placed workspace attachments (file.placeAttachment, PROTOCOL §5.9):
  // the UUID registry key plus the metadata needed to build the
  // attachment-reference file block — no bytes are kept on the item.
  attachmentId?: string; // UUID from the daemon's attachment registry
  attachmentMimeType?: string; // MIME type recorded at placement
  attachmentSize?: number; // Placed byte length
  // Placement lifecycle for non-image attachments. Placement copies from
  // `sourcePath` on the local sidecar and sends base64 bytes via the `data`
  // arm against a remote backend (attachment-placement.ts): `placing` while
  // file.placeAttachment is in flight, `failed` when it errored (no
  // resolvable path, daemon error, stale/missing source). Absent/'placed'
  // means the item is ready to send. Send/create is blocked while any item
  // is placing or failed.
  placementStatus?: 'placing' | 'failed' | 'placed';
  // Chunk-acknowledged upload fraction (0..1) while a chunked remote
  // placement (>25MB, file.attachmentUpload.*) is in flight — drives the
  // uploading pill's percent label. Absent for single-shot placements
  // (indeterminate spinner) and outside the 'placing' state. Transient
  // UI-only state, never persisted.
  placementProgress?: number;
  // Human-readable reason for a failed placement (daemon error detail, e.g.
  // "sourcePath is a directory"), shown in the failed pill tooltip. Absent
  // when no informative detail was available.
  placementError?: string;
  // Absolute host-local source path captured at drop/pick time — what
  // placeAttachment copies from and what a retry re-places from. Also the
  // staging key for pre-workspace surfaces (modal/onboarding), where
  // placement is deferred until workspace.create returns.
  sourcePath?: string;
  // Client-minted `idempotencyKey` (PROTOCOL §5.9) shared by every
  // placement attempt of this item, so a retry after a lost reply replays
  // the committed attachment instead of placing a duplicate. Minted once
  // per item when the daemon supports it; absent against older daemons.
  placementIdempotencyKey?: string;
  // File name requested by a keyed image placement whose attempt failed
  // (in-memory images get a generated name), retained with the key so the
  // retry resends the identical placement the daemon can replay.
  placementFileName?: string;
  // Attachment id an image item's placement produced during a held first
  // send that then failed downstream, retained so the resumed send passes a
  // reference instead of placing the image again. Client-side only: never
  // persisted in a draft, since it is bound to the workspace of that send.
  placementAttachmentId?: string;
}

/** True when any attachment item still blocks sending: placement in flight or failed. */
export function hasBlockingAttachments(items: ContextItem[]): boolean {
  return items.some(
    (item) => item.placementStatus === 'placing' || item.placementStatus === 'failed',
  );
}

export interface SymbolInfo {
  name: string;
  kind: string; // function, class, variable, etc.
  file: string;
  line: number;
  documentation?: string;
}

/**
 * Search for files in a workspace via the daemon (`search.fileNames`, PROTOCOL §5.15).
 * Errors surface as empty results — never fabricated data.
 */
export async function searchFiles(
  workspaceId: string,
  query: string,
  limit: number = 10,
): Promise<FileSearchResult[]> {
  try {
    logger.debug('Searching files', { workspaceId, query, limit });
    const result = await backendRequest<{ files?: string[] }>('search.fileNames', {
      workspaceId,
      pattern: query,
      limit,
    });

    const files = Array.isArray(result?.files) ? result.files : [];
    return files.map((path) => ({
      name: path.split('/').pop() || path,
      path,
      relativePath: path,
      type: 'file' as const,
    }));
  } catch (error) {
    logger.error('Failed to search files', error);
    return [];
  }
}

/** Result of `file.placeAttachment` (PROTOCOL §5.9, plus registry fields). */
export interface PlaceAttachmentResult {
  ok: boolean;
  /** Workspace-relative path under `.intent/attachments/`. */
  path: string;
  /** The collision-safe file name the daemon actually chose. */
  fileName: string;
  /** Placed byte length. */
  size: number;
  /** UUID key of the attachment registry row. */
  attachmentId: string;
  /** MIME type recorded in the registry (when the caller supplied one). */
  mimeType?: string;
  /** ISO timestamp of the registry row. */
  uploadedAt: string;
  /**
   * Presence-detected (keyed placement): the keyed call replayed an earlier placement
   * bound to the same `idempotencyKey` and placed nothing. Absent on a first
   * placement or an unkeyed call.
   */
  replayed?: boolean;
  /**
   * Raw screenshot retention echo (daemons advertising
   * `server.capabilities.rawScreenshotRetention === 1`): present only when this
   * placement was stored as the raw original of `compositeAttachmentId`.
   * `expiresAt` is fixed at the server commit and never renewed.
   */
  rawScreenshot?: RawScreenshotRetention;
}

/** Raw screenshot association and its server-fixed deadline. */
interface RawScreenshotRetention {
  compositeAttachmentId: string;
  expiresAt: string;
  retentionSeconds?: number;
  /** Lookup results only: the deadline has passed. */
  expired?: boolean;
}

/** Optional raw-screenshot association for a keyed image placement. */
export interface RawScreenshotPlacement {
  compositeAttachmentId: string;
}

/**
 * Place a chat attachment into the workspace's `.intent/attachments/`
 * directory via the daemon (`file.placeAttachment`, PROTOCOL §5.9).
 * Exactly one of `data` (base64, `data:` URL prefix tolerated) or
 * `sourcePath` (absolute host-local path the daemon copies directly) must be
 * provided; optional `mimeType` is recorded in the attachment registry.
 * Optional `idempotencyKey` makes a same-key retry replay the bound
 * placement instead of placing a duplicate — only send it to daemons that
 * accept keyed placement. Errors propagate to the caller.
 */
export async function placeAttachment(
  workspaceId: string,
  fileName: string,
  source: {
    data?: string;
    sourcePath?: string;
    mimeType?: string;
    idempotencyKey?: string;
    /** Only for daemons advertising raw retention; requires `idempotencyKey`. */
    rawScreenshot?: RawScreenshotPlacement;
  },
): Promise<PlaceAttachmentResult> {
  logger.debug('Placing attachment', {
    workspaceId,
    fileName,
    viaSourcePath: source.sourcePath !== undefined,
    keyed: source.idempotencyKey !== undefined,
  });
  return await backendRequest<PlaceAttachmentResult>('file.placeAttachment', {
    workspaceId,
    fileName,
    ...(source.data !== undefined ? { data: source.data } : {}),
    ...(source.sourcePath !== undefined ? { sourcePath: source.sourcePath } : {}),
    ...(source.mimeType !== undefined && source.mimeType !== ''
      ? { mimeType: source.mimeType }
      : {}),
    ...(source.idempotencyKey !== undefined ? { idempotencyKey: source.idempotencyKey } : {}),
    ...(source.rawScreenshot !== undefined ? { rawScreenshot: source.rawScreenshot } : {}),
  });
}

/** Result of `file.attachmentUpload.begin` (PROTOCOL §5.9). */
export interface BeginAttachmentUploadResult {
  uploadId: string;
  /** Daemon's decoded-bytes-per-chunk cap (16 MiB). */
  maxChunkBytes: number;
  /**
   * Presence-detected (keyed begin): a same-key begin re-answered a still-live
   * session's `uploadId` (a lost begin reply) instead of opening a second one.
   */
  replayed?: boolean;
}

/**
 * Open a staged chunked attachment upload session on the daemon
 * (`file.attachmentUpload.begin`, PROTOCOL §5.9). The daemon verifies
 * the assembled payload against `sha256` (lowercase hex) at commit. Optional
 * `idempotencyKey` binds the committed attachment to the key so a
 * lost commit reply is recoverable via `getAttachmentInfo`; a key already
 * bound to a committed attachment rejects begin with -32602 ("already
 * committed"). Errors propagate to the caller.
 */
export async function beginAttachmentUpload(
  workspaceId: string,
  fileName: string,
  sizeBytes: number,
  sha256: string,
  options: {
    mimeType?: string;
    idempotencyKey?: string;
    rawScreenshot?: RawScreenshotPlacement;
  } = {},
): Promise<BeginAttachmentUploadResult> {
  return await backendRequest<BeginAttachmentUploadResult>('file.attachmentUpload.begin', {
    workspaceId,
    fileName,
    sizeBytes,
    sha256,
    ...(options.mimeType !== undefined && options.mimeType !== ''
      ? { mimeType: options.mimeType }
      : {}),
    ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
    ...(options.rawScreenshot !== undefined ? { rawScreenshot: options.rawScreenshot } : {}),
  });
}

/**
 * Open a pre-workspace staged upload session (`file.attachmentUpload.begin {
 * purpose: "workspace-create" }`, PROTOCOL §5.1 / §5.9) for attachments too
 * large to ride inline in `workspace.create`. Runs before `workspace.create`;
 * consumed via `uploadId` inside `workspace.create`.
 */
export async function beginWorkspaceCreateAttachmentUpload(
  fileName: string,
  sizeBytes: number,
  sha256: string,
  options: { mimeType?: string } = {},
): Promise<BeginAttachmentUploadResult> {
  return await backendRequest<BeginAttachmentUploadResult>('file.attachmentUpload.begin', {
    purpose: 'workspace-create',
    fileName,
    sizeBytes,
    sha256,
    ...(options.mimeType !== undefined && options.mimeType !== ''
      ? { mimeType: options.mimeType }
      : {}),
  });
}

/**
 * Per-call timeout for chunk sends and commit. A 16 MiB chunk is ~21.3 MiB
 * of base64 on the wire, which blows the transport's flat 30s default on
 * connections below ~6 Mbit/s; 5 minutes tolerates ~0.6 Mbit/s. Commit gets
 * the same bound: the daemon assembles and SHA-256-verifies up to 1 GiB
 * before replying.
 */
const UPLOAD_TRANSFER_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Stage one seq-numbered base64 slice of a chunked upload
 * (`file.attachmentUpload.chunk`, PROTOCOL §5.9). Retrying a seq is
 * idempotent on the daemon side.
 */
export async function sendAttachmentUploadChunk(
  uploadId: string,
  seq: number,
  data: string,
  workspaceId?: string,
): Promise<{ uploadId: string; seq: number; receivedBytes: number }> {
  return await backendRequest(
    'file.attachmentUpload.chunk',
    { uploadId, seq, data, ...(workspaceId !== undefined ? { workspaceId } : {}) },
    { timeoutMs: UPLOAD_TRANSFER_TIMEOUT_MS },
  );
}

/**
 * Verify and place a completed chunked upload
 * (`file.attachmentUpload.commit`, PROTOCOL §5.9). The result is
 * byte-shape-identical to a successful `file.placeAttachment`.
 */
export async function commitAttachmentUpload(
  uploadId: string,
  workspaceId?: string,
): Promise<PlaceAttachmentResult> {
  return await backendRequest<PlaceAttachmentResult>(
    'file.attachmentUpload.commit',
    { uploadId, ...(workspaceId !== undefined ? { workspaceId } : {}) },
    { timeoutMs: UPLOAD_TRANSFER_TIMEOUT_MS },
  );
}

/**
 * Drop a staged chunked upload session and its staging directory
 * (`file.attachmentUpload.abort`, PROTOCOL §5.9). Idempotent.
 */
export async function abortAttachmentUpload(
  uploadId: string,
  workspaceId?: string,
): Promise<{ uploadId: string; aborted: boolean }> {
  return await backendRequest('file.attachmentUpload.abort', {
    uploadId,
    ...(workspaceId !== undefined ? { workspaceId } : {}),
  });
}

/** Result of `file.getAttachmentInfo` (PROTOCOL §5.9). */
export interface AttachmentInfo {
  attachmentId: string;
  fileName: string;
  mimeType?: string;
  size: number;
  uploadedAt: string;
  /** Workspace-relative path under `.intent/attachments/`. */
  path: string;
  /** Whether the file is still on disk at read time (the registry row survives an out-of-band delete). */
  exists: boolean;
  /** On a raw screenshot (retention daemons): its composite and deadline. */
  rawScreenshot?: RawScreenshotRetention & { expired: boolean };
  /** On a composite (retention daemons): its retained raw original. */
  retainedRawScreenshot?: { attachmentId: string; expiresAt: string; expired: boolean };
}

/**
 * `file.getAttachmentInfo` selector: the registry UUID, or (keyed placement) the
 * `{ workspaceId, idempotencyKey }` pair of a keyed placement.
 */
export type AttachmentInfoSelector =
  | string
  | { workspaceId: string; idempotencyKey: string; attachmentId?: never }
  | { workspaceId: string; attachmentId: string; idempotencyKey?: never };

/**
 * Look up an attachment-registry row via the daemon
 * (`file.getAttachmentInfo`, PROTOCOL §5.9) by UUID, or by the
 * `{ workspaceId, idempotencyKey }` a placement was keyed with — the
 * lost-reply recovery arm. Unknown ids/keys reject with -32602; errors
 * propagate to the caller.
 */
export async function getAttachmentInfo(selector: AttachmentInfoSelector): Promise<AttachmentInfo> {
  const params =
    typeof selector === 'string'
      ? { attachmentId: selector }
      : selector.attachmentId !== undefined
        ? { workspaceId: selector.workspaceId, attachmentId: selector.attachmentId }
        : { workspaceId: selector.workspaceId, idempotencyKey: selector.idempotencyKey };
  return await backendRequest<AttachmentInfo>('file.getAttachmentInfo', params);
}

/** `file:download-attachment` result: `canceled` means the user dismissed the save dialog. */
export interface DownloadAttachmentResult {
  success: boolean;
  canceled?: boolean;
  data?: { filePath: string };
  error?: { code: string; message: string };
}

/**
 * Save a non-editor attachment to a user-chosen location (monorepo#2458).
 * The main process owns the native save dialog (default name = `fileName`)
 * and fetches the bytes: a local backend copies from the workspace path on
 * disk; a remote backend loops `file.readChunk` over a per-transfer
 * connection and streams chunks to the chosen path.
 */
export async function downloadAttachment(
  workspaceId: string,
  path: string,
  fileName: string,
): Promise<DownloadAttachmentResult> {
  return await invoke<DownloadAttachmentResult>('file:download-attachment', {
    workspaceId,
    path,
    fileName,
  });
}

/**
 * Search for symbols in the workspace via the daemon (`search.codebase`, PROTOCOL §5.15).
 * Errors surface as empty results — never fabricated data.
 */
export async function searchSymbols(
  workspaceId: string,
  query: string,
  limit: number = 10,
): Promise<SymbolInfo[]> {
  try {
    logger.debug('Searching symbols', { workspaceId, query, limit });
    const result = await backendRequest<{ matches?: any[] }>('search.codebase', {
      workspaceId,
      query,
    });

    const matches = Array.isArray(result?.matches) ? result.matches : [];
    return matches.slice(0, limit).map((match: any) => ({
      name: match.symbol || match.name || '',
      kind: match.kind || 'symbol',
      file: match.file || '',
      line: typeof match.line === 'number' ? match.line : 0,
      documentation: match.preview,
    }));
  } catch (error) {
    logger.error('Failed to search symbols', error);
    return [];
  }
}
