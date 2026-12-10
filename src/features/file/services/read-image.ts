import { resolveBackendTransport } from '$lib/client/live/backend-transport-factory';
import { OBJECT_WHOLE_MAX_BYTES, readAllChunks } from '$lib/client/live/bounded-object-read';
import { isElectronPlatform } from '$lib/utils/platform-capabilities';
import { workspaceFileImageUrlToIntentFileUrl } from '$lib/utils/workspace-file-image';
import { store as appStore } from '$store/renderer/store';
import { selectLabsCondensedConversationEnabled } from '$store/renderer/slices/user-preferences/user-preferences-selectors';

/** Web renderers read workspace images over the daemon only under the Labs condensed conversation. */
export function browserWorkspaceImageReadsEnabled(): boolean {
  if (isElectronPlatform()) return false;
  let state: typeof appStore.state;
  try {
    state = appStore.state;
  } catch {
    return false;
  }
  return Boolean(state) && selectLabsCondensedConversationEnabled.select(state);
}

const IMAGE_CHUNK_BYTES = 1024 * 1024;
const MIME_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

interface ImageSource {
  workspaceId: string;
  method: 'file.readChunk' | 'note.readAssetChunk';
  params: Record<string, unknown>;
  mimeType: string;
}

/** Explicit backend hints cannot be honored by a single-daemon web connection. */
export function browserWorkspaceImageSource(source: string): ImageSource | null {
  const match =
    /^(workspace-file|workspace-asset):\/\/([A-Za-z0-9._-]+)\/([^?#]+)(?:\?v=[A-Za-z0-9._-]+)?$/.exec(
      source,
    );
  if (!match || match[2] === '.' || match[2] === '..') return null;
  const [, scheme, workspaceId, encoded] = match;
  let filePath: string;
  try {
    filePath = encoded.split('/').map(decodeURIComponent).join('/');
  } catch {
    return null;
  }
  if (filePath.includes('\0')) return null;
  const mimeType = MIME_TYPES[filePath.split('.').pop()?.toLowerCase() ?? ''];
  if (!mimeType) return null;
  if (scheme === 'workspace-file') {
    if (!workspaceFileImageUrlToIntentFileUrl(source)) return null;
    return {
      workspaceId,
      method: 'file.readChunk',
      params: { workspaceId, path: filePath },
      mimeType,
    };
  }
  if (!/^[A-Za-z0-9._-]+$/.test(filePath)) return null;
  return {
    workspaceId,
    method: 'note.readAssetChunk',
    params: { workspaceId, asset: filePath },
    mimeType,
  };
}

/** Read image bytes without changing the portable source used by file actions. */
export async function readImageBlob(source: string, signal?: AbortSignal): Promise<Blob> {
  signal?.throwIfAborted();
  if (!browserWorkspaceImageReadsEnabled() || !/^workspace-(?:file|asset):/i.test(source)) {
    const response = await (signal ? fetch(source, { signal }) : fetch(source));
    if (!response.ok) throw new Error(`Image fetch failed: ${response.status}`);
    return response.blob();
  }
  const image = browserWorkspaceImageSource(source);
  if (!image) throw new Error('Invalid browser workspace image URL');
  const transport = resolveBackendTransport();
  let reconnected = false;
  const unsubscribe = transport.onReconnected(() => {
    reconnected = true;
  });
  const check = () => {
    signal?.throwIfAborted();
    if (reconnected || transport !== resolveBackendTransport()) {
      throw new DOMException('Image backend changed', 'AbortError');
    }
  };
  try {
    const bytes = await readAllChunks(
      image.method,
      image.params,
      async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
        check();
        const chunk = await transport.request<{
          content: string;
          bytesRead: number;
          size: number;
        }>(method, params);
        check();
        const offset = params.offset as number;
        const length = params.length as number;
        if (
          !chunk ||
          !Number.isSafeInteger(chunk.size) ||
          chunk.size < 0 ||
          chunk.size > OBJECT_WHOLE_MAX_BYTES ||
          !Number.isSafeInteger(chunk.bytesRead) ||
          chunk.bytesRead < 0 ||
          offset > chunk.size ||
          chunk.bytesRead !== Math.min(length, chunk.size - offset)
        )
          throw new Error('Invalid or oversized image chunk');
        return chunk as T;
      },
      IMAGE_CHUNK_BYTES,
    );
    check();
    return new Blob([new Uint8Array(bytes)], { type: image.mimeType });
  } finally {
    unsubscribe();
  }
}
