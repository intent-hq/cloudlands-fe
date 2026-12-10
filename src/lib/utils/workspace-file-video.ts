import type { VideoSource } from '$shared/types/content-block';
import { getWorkspaceVideoSource } from '$shared/types/content-block';
import { parseWorkspaceFileImageUrl } from './image-actions';
import {
  intentFileImageUrlToWorkspaceFileUrl,
  intentFileMediaUrlToWorkspaceFile,
  isWorkspaceAssetVideoCandidate,
  resolveRelativeMediaPath,
  workspaceAssetImageSource,
  workspaceAssetVideoSource,
  workspaceFileMediaUrlToIntentFileUrl,
} from './workspace-file-image';

export type WorkspaceVideoMarkdownSegment =
  | { type: 'markdown'; content: string }
  | {
      type: 'video';
      source: Extract<VideoSource, { kind: 'workspace' }>;
      name?: string;
      poster?: string;
    };

const IMAGE_LINE_RE = /^\s*!\[([^\]\n]*)\]\((?:<)?([^)\s>]+)(?:>)?\)\s*$/;
const SCHEME_PREFIX_RE = /^(?:intent:\/\/local\/|workspace-file:\/\/|workspace-asset:\/\/)/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

function resolveVideoPath(
  path: unknown,
  workspaceId?: string,
  relativeMediaBase?: string,
): Extract<VideoSource, { kind: 'workspace' }> | null {
  if (typeof path !== 'string' || !path || path !== path.trim()) return null;
  if (path.startsWith('workspace-asset://')) return workspaceAssetVideoSource(path, workspaceId);
  if (path.startsWith('workspace-file://')) {
    const target = parseWorkspaceFileImageUrl(path);
    if (!target || target.workspaceId !== workspaceId) return null;
    const portableUrl = workspaceFileMediaUrlToIntentFileUrl(path);
    return portableUrl ? getWorkspaceVideoSource(portableUrl, workspaceId) : null;
  }
  if (path.startsWith('intent://')) {
    const media = intentFileMediaUrlToWorkspaceFile(path, workspaceId, { readOnly: true });
    if (media?.kind === 'video') {
      const mimeType: 'video/mp4' | 'video/webm' = media.url.toLowerCase().endsWith('.webm')
        ? 'video/webm'
        : 'video/mp4';
      return { kind: 'workspace', url: media.url, mimeType };
    }
    return null;
  }
  if (relativeMediaBase !== undefined && workspaceId) {
    const resolved = resolveRelativeMediaPath(path, relativeMediaBase);
    if (!resolved) return null;
    const encodedPath = resolved
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    return getWorkspaceVideoSource(`intent://local/file/${encodedPath}`, workspaceId);
  }
  return getWorkspaceVideoSource(`intent://local/file/${path}`, workspaceId);
}

/**
 * Resolve a workspace video link target (`workspace-asset://`, `intent://local/file/`,
 * `workspace-file://`, or a document-relative `.mp4`/`.webm` path) for modal playback.
 */
export function resolveWorkspaceVideoLinkSource(
  href: string,
  workspaceId?: string,
  relativeMediaBase?: string,
): Extract<VideoSource, { kind: 'workspace' }> | null {
  if (!href || href !== href.trim()) return null;
  if (href.startsWith('workspace-asset://')) return workspaceAssetVideoSource(href, workspaceId);
  if (href.startsWith('intent://')) {
    const media = intentFileMediaUrlToWorkspaceFile(href, workspaceId, { readOnly: true });
    if (media?.kind !== 'video') return null;
    const mimeType = media.url.toLowerCase().endsWith('.webm') ? 'video/webm' : 'video/mp4';
    return { kind: 'workspace', url: media.url, mimeType };
  }
  if (href.startsWith('workspace-file://')) {
    return resolveVideoPath(href, workspaceId);
  }
  if (relativeMediaBase !== undefined && workspaceId && !/^[a-z][a-z0-9+.-]*:/i.test(href)) {
    const withoutQuery = href.split(/[?#]/)[0];
    if (!/\.(?:mp4|webm)$/i.test(withoutQuery)) return null;
    return resolveVideoPath(withoutQuery, workspaceId, relativeMediaBase);
  }
  return null;
}

function resolvesWorkspaceImage(path: string, workspaceId?: string): boolean {
  if (path.startsWith('workspace-file://')) {
    const target = parseWorkspaceFileImageUrl(path);
    if (!target || target.workspaceId !== workspaceId) return false;
    const portableUrl = workspaceFileMediaUrlToIntentFileUrl(path);
    return !!portableUrl && !!intentFileImageUrlToWorkspaceFileUrl(portableUrl, workspaceId);
  }
  // Both callers render chat/viewer markdown read-only (intent-hq/intent#7185).
  return !!intentFileImageUrlToWorkspaceFileUrl(path, workspaceId, { readOnly: true });
}

function resolveVideoPoster(poster: unknown, workspaceId?: string): string | undefined {
  if (typeof poster !== 'string' || !poster || poster !== poster.trim()) return undefined;
  if (/^data:image\/(?:gif|jpeg|png|webp);base64,[a-z0-9+/=]+$/i.test(poster)) return poster;
  if (poster.startsWith('workspace-asset://')) {
    return workspaceAssetImageSource(poster, workspaceId) ?? undefined;
  }
  if (poster.startsWith('workspace-file://')) {
    return resolvesWorkspaceImage(poster, workspaceId) ? poster : undefined;
  }
  if (poster.startsWith('intent://')) {
    return (
      intentFileImageUrlToWorkspaceFileUrl(poster, workspaceId, { readOnly: true }) ?? undefined
    );
  }
  try {
    const url = new URL(poster);
    return url.protocol === 'https:' && !url.username && !url.password ? poster : undefined;
  } catch {
    return undefined;
  }
}

function isParagraphBoundary(lines: string[], index: number): boolean {
  return (
    (index === 0 || !lines[index - 1].trim()) &&
    (index === lines.length - 1 || !lines[index + 1].trim())
  );
}

function findFenceClose(lines: string[], index: number, openingFence: string): number {
  const marker = openingFence[0];
  return lines.findIndex((line, candidate) => {
    if (candidate <= index) return false;
    const closingFence = line.trim();
    return (
      closingFence.length >= openingFence.length &&
      closingFence.split('').every((character) => character === marker)
    );
  });
}

/** Split standalone workspace video markdown into Svelte-renderable segments. */
export function splitWorkspaceVideoMarkdown(
  markdown: string,
  workspaceId?: string,
  relativeMediaBase?: string,
): WorkspaceVideoMarkdownSegment[] {
  const lines = markdown.split('\n');
  const segments: WorkspaceVideoMarkdownSegment[] = [];
  let markdownLines: string[] = [];

  const flushMarkdown = () => {
    const content = markdownLines.join('\n');
    if (content.trim()) segments.push({ type: 'markdown', content });
    markdownLines = [];
  };

  for (let index = 0; index < lines.length; index += 1) {
    const fence = lines[index].match(FENCE_RE);
    if (fence) {
      const closeIndex = findFenceClose(lines, index, fence[1]);
      if (closeIndex > index) {
        const rawBlock = lines.slice(index, closeIndex + 1);
        if (fence[2].trim() === 'ws-block:video') {
          try {
            const payload = JSON.parse(lines.slice(index + 1, closeIndex).join('\n'));
            const source = resolveVideoPath(payload?.path, workspaceId);
            if (source) {
              flushMarkdown();
              segments.push({
                type: 'video',
                source,
                name: typeof payload.path === 'string' ? payload.path : undefined,
                poster: resolveVideoPoster(payload.poster, workspaceId),
              });
              index = closeIndex;
              continue;
            }
          } catch {
            // Invalid rich blocks remain visible as markdown source.
          }
        }
        markdownLines.push(...rawBlock);
        index = closeIndex;
        continue;
      }

      markdownLines.push(...lines.slice(index));
      break;
    }

    const isIndentedCode = /^(?: {4}|\t)/.test(lines[index]);
    const image =
      !isIndentedCode && isParagraphBoundary(lines, index)
        ? lines[index].match(IMAGE_LINE_RE)
        : null;
    if (!image) {
      markdownLines.push(lines[index]);
      continue;
    }

    const [, alt, mediaUrl] = image;
    const isWorkspaceScheme = SCHEME_PREFIX_RE.test(mediaUrl);
    const isRelativeVideoCandidate =
      !isWorkspaceScheme &&
      relativeMediaBase !== undefined &&
      Boolean(workspaceId) &&
      !/^[a-z][a-z0-9+.-]*:/i.test(mediaUrl) &&
      !mediaUrl.startsWith('//') &&
      /\.(?:mp4|webm)$/i.test(mediaUrl.split(/[?#]/)[0]);
    if (!isWorkspaceScheme && !isRelativeVideoCandidate) {
      markdownLines.push(lines[index]);
      continue;
    }

    const source = resolveVideoPath(mediaUrl, workspaceId, relativeMediaBase);
    if (source) {
      flushMarkdown();
      segments.push({ type: 'video', source, name: alt || undefined });
    } else if (
      !isWorkspaceScheme ||
      (mediaUrl.startsWith('workspace-asset://') && !isWorkspaceAssetVideoCandidate(mediaUrl)) ||
      resolvesWorkspaceImage(mediaUrl, workspaceId)
    ) {
      markdownLines.push(lines[index]);
    } else {
      markdownLines.push(`[${alt}](${mediaUrl})`);
    }
  }

  flushMarkdown();
  return segments;
}
