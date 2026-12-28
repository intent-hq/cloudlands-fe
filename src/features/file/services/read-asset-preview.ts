import { backendRequest } from '$lib/client/live/backend-transport';
import { isTextPreviewableMime } from '../utils/workspace-file-path';

const MAX_ASSET_TEXT_PREVIEW_BYTES = 5 * 1024 * 1024;
const ASSET_CHUNK_BYTES = 1024 * 1024;

interface WorkspaceAssetPreviewResult {
  originalName: string | null;
  isBinary: boolean;
  textContent: string | null;
}

/** Stream a saved workspace asset via `note.readAssetChunk` and decode UTF-8 text when previewable. */
export async function readWorkspaceAssetPreview(
  workspaceId: string,
  assetId: string,
  isCancelled: () => boolean,
): Promise<WorkspaceAssetPreviewResult | null> {
  let offset = 0;
  let total = 0;
  let originalName: string | null = null;
  let bytes: Uint8Array | undefined;

  do {
    const chunk = await backendRequest<{
      content: string;
      bytesRead: number;
      size: number;
      mimeType?: string;
      originalName?: string;
    }>('note.readAssetChunk', {
      workspaceId,
      asset: assetId,
      offset,
      length: ASSET_CHUNK_BYTES,
    });
    if (isCancelled()) return null;
    if (
      !Number.isInteger(chunk?.size) ||
      chunk.size < 0 ||
      !Number.isInteger(chunk?.bytesRead) ||
      chunk.bytesRead < 0 ||
      typeof chunk?.content !== 'string'
    ) {
      throw new Error('Invalid asset chunk response');
    }
    if (offset === 0) {
      if (typeof chunk.originalName === 'string' && chunk.originalName.trim()) {
        originalName = chunk.originalName.trim();
      }
      total = chunk.size;
      if (total > MAX_ASSET_TEXT_PREVIEW_BYTES || !isTextPreviewableMime(chunk.mimeType)) {
        return { originalName, isBinary: true, textContent: null };
      }
      bytes = new Uint8Array(total);
    } else if (chunk.size !== total) {
      throw new Error('Asset size changed while reading');
    }
    const decoded = atob(chunk.content);
    if (decoded.length !== chunk.bytesRead || offset + decoded.length > total) {
      throw new Error('Asset chunk length mismatch');
    }
    for (let i = 0; i < decoded.length; i++) {
      const code = decoded.charCodeAt(i);
      if (code === 0) {
        return { originalName, isBinary: true, textContent: null };
      }
      bytes![offset + i] = code;
    }
    offset += chunk.bytesRead;
    if (chunk.bytesRead === 0 && offset < total) {
      throw new Error('Unexpected end of asset stream');
    }
  } while (offset < total);

  if (isCancelled()) return null;
  try {
    const textContent = new TextDecoder('utf-8', { fatal: true }).decode(
      bytes ?? new Uint8Array(0),
    );
    return { originalName, isBinary: false, textContent };
  } catch {
    return { originalName, isBinary: true, textContent: null };
  }
}
