/**
 * Dependency-light helpers for chat image actions (download / copy / info).
 *
 * Chat transcript images arrive either as inline base64 `data:` URLs (agent
 * image blocks) or as `workspace-file://{workspaceId}/{percent-encoded-path}`
 * URLs (markdown-embedded workspace images rewritten by
 * `workspace-file-image.ts`). These helpers classify a source URL and derive
 * the values the image actions menu needs.
 */

/** Parsed `workspace-file://` image source. */
export interface WorkspaceFileImage {
  workspaceId: string;
  /** Decoded workspace-relative path (what "Copy path" copies). */
  path: string;
}

/**
 * Parse a `workspace-file://{workspaceId}/{percent-encoded-path}` URL into
 * its workspace ID and decoded workspace-relative path. Returns null for any
 * other URL shape.
 */
export function parseWorkspaceFileImageUrl(url: string): WorkspaceFileImage | null {
  if (!url.startsWith('workspace-file://')) return null;
  const rest = url.slice('workspace-file://'.length).split(/[?#]/)[0];
  const segments = rest.split('/');
  const workspaceId = segments[0];
  const pathSegments = segments.slice(1);
  if (!workspaceId || pathSegments.length === 0) return null;

  const decoded: string[] = [];
  for (const segment of pathSegments) {
    if (!segment) return null;
    try {
      decoded.push(decodeURIComponent(segment));
    } catch {
      return null;
    }
  }
  return { workspaceId, path: decoded.join('/') };
}

/** Whether an image source is a remote HTTPS URL with a shareable link. */
export function isHttpsImageUrl(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

/** Parsed base64 `data:` URL. */
export interface Base64DataUrl {
  mimeType: string;
  base64: string;
}

/** Split a base64 `data:` URL into MIME type + payload; null otherwise. */
export function parseBase64DataUrl(url: string): Base64DataUrl | null {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  if (!match) return null;
  return { mimeType: match[1], base64: match[2] };
}

/** Sources whose original bytes can be copied or downloaded by the image menu. */
export function supportsImageActions(url: string): boolean {
  return (
    isHttpsImageUrl(url) ||
    parseWorkspaceFileImageUrl(url) !== null ||
    /^workspace-asset:\/\/[^/?#]+/.test(url) ||
    /^data:image\/[a-z0-9.+-]+(?:;[^,]*)?,/i.test(url)
  );
}

/** Byte size encoded by a base64 payload (accounts for `=` padding). */
export function base64ByteSize(base64: string): number {
  if (base64.length === 0) return 0;
  let padding = 0;
  if (base64.endsWith('==')) padding = 2;
  else if (base64.endsWith('=')) padding = 1;
  return Math.floor((base64.length * 3) / 4) - padding;
}

/** Decode a base64 payload into a Blob of the given MIME type. */
export function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mimeType });
}

/** Redraw an image (the first frame of an animated one) as PNG. */
export async function convertToPngBlob(blob: Blob): Promise<Blob> {
  let bitmap: ImageBitmap | undefined;
  let objectUrl: string | undefined;
  try {
    let image: ImageBitmap | HTMLImageElement;
    if (blob.type.split(';')[0].trim() === 'image/svg+xml') {
      // Chromium cannot decode SVG Blobs with createImageBitmap directly.
      objectUrl = URL.createObjectURL(blob);
      const element = new Image();
      element.src = objectUrl;
      await element.decode();
      image = element;
    } else {
      image = bitmap = await createImageBitmap(blob);
    }
    const canvas = document.createElement('canvas');
    canvas.width = image instanceof HTMLImageElement ? image.naturalWidth : image.width;
    canvas.height = image instanceof HTMLImageElement ? image.naturalHeight : image.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('2d canvas context unavailable');
    context.drawImage(image, 0, 0);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => (result ? resolve(result) : reject(new Error('canvas toBlob failed'))),
        'image/png',
      );
    });
  } finally {
    bitmap?.close();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

const MIME_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
};

/**
 * Filename for downloading an image: the workspace path's basename when
 * available, else the display name (extension appended from the MIME type
 * when missing).
 */
export function imageDownloadFileName(opts: {
  workspacePath?: string | null;
  imageName?: string;
  mimeType?: string;
}): string {
  if (opts.workspacePath) {
    const basename = opts.workspacePath.split('/').pop();
    if (basename) return basename;
  }
  // i18n-ignore (fallback file name, not UI copy)
  const base = (opts.imageName || 'image').replace(/[/\\]/g, '_');
  if (/\.[A-Za-z0-9]+$/.test(base)) return base;
  const mimeType = opts.mimeType?.split(';')[0].trim().toLowerCase();
  const extension = (mimeType && MIME_EXTENSIONS[mimeType]) || 'png';
  return `${base}.${extension}`;
}
