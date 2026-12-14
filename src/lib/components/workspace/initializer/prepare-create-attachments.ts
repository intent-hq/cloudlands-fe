/**
 * Pre-create attachment preparation for single-RPC `workspace.create`
 * (`workspaceCreateAtomic: 1`, PROTOCOL §5.1 / §5.9).
 *
 * Builds `WorkspaceCreateAttachment[]` from the initializer's staged items
 * BEFORE calling `workspace.create`, so the FE never makes post-create
 * `file.placeAttachment` or `agent.sendMessage` follow-ups:
 * - Local backend (`!isRemoteBackend()`): non-image files pass `sourcePath`
 *   (zero wire bytes, any size up to 1 GiB); images pass inline `data` (or
 *   pre-uploaded `uploadId` if an image itself exceeds the frame budget).
 * - Remote backend / orchestrator (`isRemoteBackend()`): files and images
 *   fitting inside the remaining single-frame budget (24 MiB decoded → ~32 MiB
 *   base64, safely under the 40 MiB JSON-RPC frame cap) ride inline as `data`;
 *   oversized items pre-upload via `file.attachmentUpload.begin { purpose:
 *   "workspace-create" }` → `.chunk` BEFORE `workspace.create` and pass
 *   `uploadId`.
 */
import { invoke } from '$lib/electron-bridge';
import { m } from '$shared/paraglide/messages.js';
import type { WorkspaceCreateAttachment } from '$shared/types';
import {
  assertPlacementCurrent,
  isRemoteBackend,
  MAX_REMOTE_ATTACHMENT_TOTAL_BYTES,
  UPLOAD_CHUNK_BYTES,
} from '$lib/components/chat/input/attachment-placement';
import {
  abortAttachmentUpload,
  beginWorkspaceCreateAttachmentUpload,
  sendAttachmentUploadChunk,
  type ContextItem,
} from '$lib/components/chat/input/context-api';
import { imageAttachmentName } from '$lib/components/chat/input/image-attachment-format';
import { base64DecodedBytes } from '$lib/components/chat/input/image-attachment-placement';
import { store as appStore } from '$store/renderer/store';
import { selectIsOrchestratorBackend } from '$store/renderer/slices/principal/principal-selectors';

/**
 * Total decoded byte budget carried inline across all `data` attachments in a
 * single `workspace.create` frame (24 MiB decoded ≈ 32 MiB base64, comfortably
 * under the 40 MiB JSON-RPC frame cap alongside the rest of the request).
 */
/** @internal */
export const MAX_CREATE_INLINE_BYTES = 24 * 1024 * 1024;

interface FileReadIpcResult {
  success: boolean;
  data?: { content: string };
  error?: { message: string };
}
interface FileReadChunkIpcResult {
  success: boolean;
  data?: { content: string; bytesRead: number; size: number };
  error?: { message: string };
}
interface FileHashIpcResult {
  success: boolean;
  data?: { sha256: string; size: number };
  error?: { message: string };
}

function unwrapIpc<T extends { success: boolean; data?: unknown; error?: { message: string } }>(
  result: T,
  fallback: string,
): NonNullable<T['data']> {
  if (!result || typeof result !== 'object' || !result.success || result.data === undefined) {
    throw new Error(result?.error?.message ?? fallback);
  }
  return result.data as NonNullable<T['data']>;
}

async function readFileBase64(path: string): Promise<string> {
  const result = await invoke<FileReadIpcResult>('file:read', {
    path,
    encoding: 'base64',
    maxSize: MAX_CREATE_INLINE_BYTES,
    truncateIfLarge: false,
  });
  return unwrapIpc(result, 'file:read failed').content;
}

async function readFileChunkBase64(
  path: string,
  offset: number,
  length: number,
): Promise<{ content: string; bytesRead: number; size: number }> {
  const result = await invoke<FileReadChunkIpcResult>('file:read-chunk', { path, offset, length });
  return unwrapIpc(result, 'file:read-chunk failed');
}

async function hashFileSha256(path: string): Promise<string> {
  const result = await invoke<FileHashIpcResult>('file:hash', { path });
  return unwrapIpc(result, 'file:hash failed').sha256;
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export interface PrepareCreateAttachmentsDeps {
  isRemote: typeof isRemoteBackend;
  beginUpload: typeof beginWorkspaceCreateAttachmentUpload;
  sendChunk: typeof sendAttachmentUploadChunk;
  abortUpload: typeof abortAttachmentUpload;
  readFileBase64: typeof readFileBase64;
  readFileChunkBase64: typeof readFileChunkBase64;
  hashFileSha256: typeof hashFileSha256;
}

function mustUploadAttachmentBytes(): boolean {
  return isRemoteBackend() || selectIsOrchestratorBackend.select(appStore.state);
}

const defaultDeps: PrepareCreateAttachmentsDeps = {
  isRemote: mustUploadAttachmentBytes,
  beginUpload: beginWorkspaceCreateAttachmentUpload,
  sendChunk: sendAttachmentUploadChunk,
  abortUpload: abortAttachmentUpload,
  readFileBase64,
  readFileChunkBase64,
  hashFileSha256,
};

export async function abortPreparedCreateAttachments(
  attachments: WorkspaceCreateAttachment[] | undefined,
  abortUpload: typeof abortAttachmentUpload = abortAttachmentUpload,
): Promise<void> {
  if (!attachments?.length) return;
  for (const att of attachments) {
    if (att.uploadId) {
      await abortUpload(att.uploadId).catch(() => {});
    }
  }
}

async function uploadFilePreCreate(
  sourcePath: string,
  fileName: string,
  size: number,
  mimeType: string | undefined,
  deps: PrepareCreateAttachmentsDeps,
  current: () => boolean,
): Promise<string> {
  assertPlacementCurrent(current);
  const sha256 = await deps.hashFileSha256(sourcePath);
  assertPlacementCurrent(current);
  const { uploadId, maxChunkBytes } = await deps.beginUpload(fileName, size, sha256, {
    ...(mimeType ? { mimeType } : {}),
  });
  const chunkBytes = Math.min(UPLOAD_CHUNK_BYTES, maxChunkBytes);
  const totalChunks = Math.ceil(size / chunkBytes);
  try {
    for (let seq = 0; seq < totalChunks; seq++) {
      assertPlacementCurrent(current);
      const { content } = await deps.readFileChunkBase64(sourcePath, seq * chunkBytes, chunkBytes);
      assertPlacementCurrent(current);
      await deps.sendChunk(uploadId, seq, content);
    }
    assertPlacementCurrent(current);
    return uploadId;
  } catch (error) {
    await deps.abortUpload(uploadId).catch(() => {});
    throw error;
  }
}

async function uploadImagePreCreate(
  data: string,
  fileName: string,
  mimeType: string,
  deps: PrepareCreateAttachmentsDeps,
  current: () => boolean,
): Promise<string> {
  assertPlacementCurrent(current);
  const bytes = base64ToBytes(data);
  const sha256 = await sha256Hex(bytes);
  assertPlacementCurrent(current);
  const { uploadId, maxChunkBytes } = await deps.beginUpload(fileName, bytes.byteLength, sha256, {
    mimeType,
  });
  const chunkBytes = Math.min(UPLOAD_CHUNK_BYTES, maxChunkBytes);
  const totalChunks = Math.ceil(bytes.byteLength / chunkBytes);
  try {
    for (let seq = 0; seq < totalChunks; seq++) {
      assertPlacementCurrent(current);
      const slice = bytes.subarray(seq * chunkBytes, (seq + 1) * chunkBytes);
      await deps.sendChunk(uploadId, seq, bytesToBase64(slice));
    }
    assertPlacementCurrent(current);
    return uploadId;
  } catch (error) {
    await deps.abortUpload(uploadId).catch(() => {});
    throw error;
  }
}

/**
 * Prepare every staged file and image item into `WorkspaceCreateAttachment[]`
 * for a single `workspace.create` RPC call. If preparation fails or is
 * cancelled mid-way, any pre-uploaded sessions opened by this call are aborted
 * best-effort.
 */
export async function prepareWorkspaceCreateAttachments(
  items: readonly ContextItem[],
  current: () => boolean = () => true,
  depsOverride?: Partial<PrepareCreateAttachmentsDeps>,
): Promise<WorkspaceCreateAttachment[]> {
  const deps: PrepareCreateAttachmentsDeps = depsOverride
    ? { ...defaultDeps, ...depsOverride }
    : defaultDeps;
  const attachments: WorkspaceCreateAttachment[] = [];
  const openedUploads: string[] = [];
  let inlineBytesRemaining = MAX_CREATE_INLINE_BYTES;
  let imageIndex = 0;
  const remote = deps.isRemote();

  try {
    for (const item of items) {
      assertPlacementCurrent(current);
      if (item.imageData && item.imageMimeType) {
        const fileName =
          item.placementFileName ??
          imageAttachmentName(item.imageMimeType, `image-${Date.now()}-${imageIndex + 1}`);
        imageIndex++;
        const decodedBytes = base64DecodedBytes(item.imageData);
        if (decodedBytes <= inlineBytesRemaining) {
          inlineBytesRemaining -= decodedBytes;
          attachments.push({
            kind: 'image',
            fileName,
            mimeType: item.imageMimeType,
            data: item.imageData,
          });
        } else {
          const uploadId = await uploadImagePreCreate(
            item.imageData,
            fileName,
            item.imageMimeType,
            deps,
            current,
          );
          openedUploads.push(uploadId);
          attachments.push({
            kind: 'image',
            fileName,
            mimeType: item.imageMimeType,
            uploadId,
          });
        }
        continue;
      }

      if (item.type !== 'file' || item.attachmentId) continue;

      if (!item.sourcePath) {
        throw new Error(m.workspace_compactInitializer_attachmentPlacementFailed_error());
      }

      if (!remote) {
        attachments.push({
          kind: 'file',
          fileName: item.label,
          ...(item.attachmentMimeType ? { mimeType: item.attachmentMimeType } : {}),
          sourcePath: item.sourcePath,
        });
        continue;
      }

      const { size } = await deps.readFileChunkBase64(item.sourcePath, 0, 1);
      assertPlacementCurrent(current);
      if (size > MAX_REMOTE_ATTACHMENT_TOTAL_BYTES) {
        throw new Error(
          m.chat_attachmentPlacement_tooLargeRemote_error({
            name: item.label,
            maxGb: Math.round(MAX_REMOTE_ATTACHMENT_TOTAL_BYTES / (1024 * 1024 * 1024)),
          }),
        );
      }
      if (size > 0 && size <= inlineBytesRemaining) {
        const data = await deps.readFileBase64(item.sourcePath);
        assertPlacementCurrent(current);
        inlineBytesRemaining -= size;
        attachments.push({
          kind: 'file',
          fileName: item.label,
          ...(item.attachmentMimeType ? { mimeType: item.attachmentMimeType } : {}),
          data,
        });
      } else {
        const uploadId = await uploadFilePreCreate(
          item.sourcePath,
          item.label,
          size,
          item.attachmentMimeType,
          deps,
          current,
        );
        openedUploads.push(uploadId);
        attachments.push({
          kind: 'file',
          fileName: item.label,
          ...(item.attachmentMimeType ? { mimeType: item.attachmentMimeType } : {}),
          uploadId,
        });
      }
    }
    return attachments;
  } catch (error) {
    for (const uploadId of openedUploads) {
      await deps.abortUpload(uploadId).catch(() => {});
    }
    throw error;
  }
}
