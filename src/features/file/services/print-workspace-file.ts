import { invoke } from '$lib/electron-bridge';
import type { FileIpc, IpcResponse } from '$shared/ipc';
import { m } from '$shared/paraglide/messages.js';
import type { WorkspaceId } from '$shared/types/branded-ids';
import { workspaceRelativeFilePath } from '../utils/workspace-file-path';
import { readPdf } from './read-pdf';

const PRINTABLE_RASTER_IMAGE_RE = /\.(?:png|jpe?g|gif|webp|bmp|ico|avif)$/i;
const SVG_PATH_RE = /\.svg$/i;
const PDF_PATH_RE = /\.pdf$/i;
const NON_PRINTABLE_MEDIA_RE = /\.(?:mp4|webm|ogg|mov|avi|mp3|wav|m4a|flac)$/i;

const MAX_PRINT_CANVAS_PIXELS = 12_000_000;
const TARGET_PRINT_SCALE = 2.5;
const MAX_EMBEDDED_MARKDOWN_IMAGE_BYTES = 32 * 1024 * 1024;
const BROWSER_PRINT_FALLBACK_CLEANUP_MS = 60_000;
const PRINT_ROOT_ID = 'intent-print-root';
const PRINT_STYLE_ATTR = 'data-intent-print-style';

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
};

let activeBrowserPrintCleanup: (() => void) | null = null;

type PrintFileResult = IpcResponse<FileIpc.PrintResponse> & {
  canceled?: boolean;
  unsupported?: boolean;
};

export function isPrintableImagePath(filePath: string | null | undefined): boolean {
  return !!filePath && PRINTABLE_RASTER_IMAGE_RE.test(filePath);
}

export function isSvgPath(filePath: string | null | undefined): boolean {
  return !!filePath && SVG_PATH_RE.test(filePath);
}

export function isPrintableFilePath(
  filePath: string | null | undefined,
  options?: { isBinary?: boolean; isOutsideWorkspace?: boolean },
): boolean {
  if (!filePath || options?.isOutsideWorkspace) return false;
  if (PDF_PATH_RE.test(filePath)) return true;
  if (PRINTABLE_RASTER_IMAGE_RE.test(filePath) || SVG_PATH_RE.test(filePath)) return true;
  if (NON_PRINTABLE_MEDIA_RE.test(filePath)) return false;
  if (options?.isBinary) return false;
  return true;
}

/** Extract clean, non-interactive HTML from a rendered MarkdownViewer container for printing. */
export function extractPrintableMarkdownHtml(container: HTMLElement | null | undefined): string {
  if (!container) return '';
  const clone = container.cloneNode(true) as HTMLElement;
  for (const el of clone.querySelectorAll('button, [role="toolbar"], [data-print-hide]')) {
    el.remove();
  }
  return clone.innerHTML;
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize)));
  }
  return btoa(chunks.join(''));
}

function detectImageMime(pathHint: string, bytes: Uint8Array): string | null {
  const ext = pathHint.split('.').pop()?.toLowerCase() ?? '';
  if (IMAGE_MIME_BY_EXT[ext]) return IMAGE_MIME_BY_EXT[ext];
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return 'image/gif';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'image/bmp';
  }
  const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 256));
  if (/<svg[\s>]/i.test(head)) {
    return 'image/svg+xml';
  }
  return null;
}

function parseWorkspaceMediaUrl(
  rawUrl: string,
  expectedWorkspaceId: string,
): { kind: 'file'; path: string } | { kind: 'asset'; assetId: string } | null {
  const match = /^(workspace-file|workspace-asset):\/\/([^/?#]+)\/([^?#]*)(?:[?#].*)?$/i.exec(
    rawUrl.trim(),
  );
  if (!match) return null;
  const protocol = match[1].toLowerCase();
  const host = match[2];
  const rawPathname = match[3];
  if (host !== expectedWorkspaceId || !rawPathname) return null;

  if (protocol === 'workspace-file') {
    const rawSegments = rawPathname.split('/');
    const decoded: string[] = [];
    for (const seg of rawSegments) {
      let value: string;
      try {
        value = decodeURIComponent(seg);
      } catch {
        return null;
      }
      if (
        !value ||
        value === '.' ||
        value === '..' ||
        value.includes('/') ||
        value.includes('\\') ||
        value.includes('\0')
      ) {
        return null;
      }
      decoded.push(value);
    }
    return { kind: 'file', path: decoded.join('/') };
  }

  let assetId: string;
  try {
    assetId = decodeURIComponent(rawPathname);
  } catch {
    return null;
  }
  if (!/^[A-Za-z0-9._-]+$/.test(assetId) || assetId === '.' || assetId === '..') {
    return null;
  }
  return { kind: 'asset', assetId };
}

async function materializeWorkspaceImagesInHtml(
  htmlContent: string,
  workspaceId: string,
  signal?: AbortSignal,
): Promise<string> {
  if (
    typeof document === 'undefined' ||
    (!htmlContent.includes('workspace-file://') && !htmlContent.includes('workspace-asset://'))
  ) {
    return htmlContent;
  }

  const template = document.createElement('template');
  template.innerHTML = htmlContent;
  const images = Array.from(template.content.querySelectorAll('img[src]'));
  if (images.length === 0) return htmlContent;

  const controller = new AbortController();
  const effectiveSignal = signal ?? controller.signal;
  const cache = new Map<string, string | null>();
  let totalBytes = 0;

  for (const img of images) {
    const rawSrc = img.getAttribute('src');
    if (!rawSrc) continue;
    const parsed = parseWorkspaceMediaUrl(rawSrc, workspaceId);
    if (!parsed) continue;

    const cacheKey = parsed.kind === 'file' ? `file:${parsed.path}` : `asset:${parsed.assetId}`;
    let dataUrl = cache.get(cacheKey);
    if (dataUrl === undefined) {
      try {
        const bytes =
          parsed.kind === 'file'
            ? await readPdf(workspaceId, parsed.path, effectiveSignal)
            : await readPdf(
                workspaceId,
                parsed.assetId,
                effectiveSignal,
                undefined,
                parsed.assetId,
              );
        if (totalBytes + bytes.length > MAX_EMBEDDED_MARKDOWN_IMAGE_BYTES) {
          dataUrl = null;
        } else {
          const mime = detectImageMime(
            parsed.kind === 'file' ? parsed.path : parsed.assetId,
            bytes,
          );
          if (mime) {
            totalBytes += bytes.length;
            dataUrl = `data:${mime};base64,${bytesToBase64(bytes)}`;
          } else {
            dataUrl = null;
          }
        }
      } catch {
        dataUrl = null;
      }
      cache.set(cacheKey, dataUrl);
    }

    if (dataUrl) {
      img.setAttribute('src', dataUrl);
    }
  }

  return template.innerHTML;
}

async function renderPdfPagesForPrint(params: {
  workspaceId: string;
  path: string;
  gitRootId?: string;
  assetId?: string;
  signal?: AbortSignal;
}): Promise<FileIpc.PrintPageImage[]> {
  const controller = new AbortController();
  const signal = params.signal ?? controller.signal;
  const bytes = await readPdf(
    params.workspaceId,
    params.path,
    signal,
    params.gitRootId,
    params.assetId,
  );
  const blobUrl = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  let handle: Awaited<ReturnType<typeof import('./pdf-renderer').loadPdfDocument>> | undefined;
  try {
    const renderer = await import('./pdf-renderer');
    handle = renderer.loadPdfDocument(blobUrl);
    const pdf = await handle.promise;
    const pages: FileIpc.PrintPageImage[] = [];

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      signal.throwIfAborted();
      const page = await pdf.getPage(pageNumber);
      try {
        const baseViewport = page.getViewport({ scale: 1 });
        const area = Math.max(1, baseViewport.width * baseViewport.height);
        const scale = Math.min(TARGET_PRINT_SCALE, Math.sqrt(MAX_PRINT_CANVAS_PIXELS / area));
        const viewport = page.getViewport({ scale });

        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.ceil(viewport.width));
        canvas.height = Math.max(1, Math.ceil(viewport.height));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          throw new Error('Could not acquire 2D canvas context for PDF print');
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        await page.render({ canvas, viewport }).promise;
        const dataUrl = canvas.toDataURL('image/png');
        const prefix = 'data:image/png;base64,';
        const pngBase64 = dataUrl.startsWith(prefix) ? dataUrl.slice(prefix.length) : '';
        if (!pngBase64) {
          throw new Error(`Failed to encode PDF page ${pageNumber} for print`);
        }
        pages.push({
          pngBase64,
          widthPt: baseViewport.width,
          heightPt: baseViewport.height,
        });
        // Release backing store before moving to the next page.
        canvas.width = 0;
        canvas.height = 0;
      } finally {
        page.cleanup();
      }
    }

    return pages;
  } finally {
    await handle?.destroy().catch(() => {});
    URL.revokeObjectURL(blobUrl);
  }
}

const IMAGE_LOAD_TIMEOUT_MS = 5_000;

function waitForImages(root: HTMLElement): Promise<void> {
  const images = Array.from(root.querySelectorAll('img'));
  if (images.length === 0) return Promise.resolve();
  return Promise.all(
    images.map(
      (img) =>
        new Promise<void>((resolve) => {
          if (img.complete) {
            resolve();
            return;
          }
          const done = () => {
            clearTimeout(timer);
            img.removeEventListener('load', done);
            img.removeEventListener('error', done);
            resolve();
          };
          const timer = setTimeout(done, IMAGE_LOAD_TIMEOUT_MS);
          img.addEventListener('load', done);
          img.addEventListener('error', done);
        }),
    ),
  ).then(() => undefined);
}

type BrowserPrintFallbackPayload =
  | { kind: 'image'; src: string; fileName: string; revokeOnCleanup?: boolean }
  | { kind: 'text'; content: string; fileName: string }
  | { kind: 'markdown'; html: string; fileName: string }
  | { kind: 'pages'; pages: FileIpc.PrintPageImage[]; fileName: string };

async function printInBrowserFallback(
  payload: BrowserPrintFallbackPayload,
): Promise<PrintFileResult> {
  if (typeof window === 'undefined' || typeof document === 'undefined' || !window.print) {
    return {
      success: false,
      error: { code: 'PRINT_UNAVAILABLE', message: m.layout_fileTab_printFailed_error() },
    };
  }

  activeBrowserPrintCleanup?.();
  document.getElementById(PRINT_ROOT_ID)?.remove();
  document.querySelector(`style[${PRINT_STYLE_ATTR}]`)?.remove();

  const style = document.createElement('style');
  style.setAttribute(PRINT_STYLE_ATTR, 'true');

  const root = document.createElement('div');
  root.id = PRINT_ROOT_ID;

  let extraCss = '';
  if (payload.kind === 'image') {
    extraCss = `
      @page { margin: 12mm; }
      #${PRINT_ROOT_ID} { display: flex; align-items: center; justify-content: center; width: 100%; height: 100vh; background: #fff; }
      #${PRINT_ROOT_ID} img { max-width: 100%; max-height: 100vh; width: auto; height: auto; object-fit: contain; display: block; }
    `;
    const img = document.createElement('img');
    img.src = payload.src;
    img.alt = payload.fileName;
    root.appendChild(img);
  } else if (payload.kind === 'text') {
    extraCss = `
      @page { margin: 14mm; }
      #${PRINT_ROOT_ID} { background: #fff; color: #111; }
      #${PRINT_ROOT_ID} pre { margin: 0; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 9.5pt; line-height: 1.45; white-space: pre-wrap; word-break: break-word; }
    `;
    const pre = document.createElement('pre');
    pre.textContent = payload.content;
    root.appendChild(pre);
  } else if (payload.kind === 'markdown') {
    extraCss = `
      @page { margin: 14mm; }
      #${PRINT_ROOT_ID} { background: #fff; color: #111; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; font-size: 11pt; line-height: 1.6; }
      #${PRINT_ROOT_ID} img { max-width: 100%; height: auto; }
      #${PRINT_ROOT_ID} pre { padding: 10px 12px; border: 1px solid #e4e4e7; background: #f4f4f5; white-space: pre-wrap; word-break: break-word; }
      #${PRINT_ROOT_ID} table { width: 100%; border-collapse: collapse; }
      #${PRINT_ROOT_ID} th, #${PRINT_ROOT_ID} td { border: 1px solid #d4d4d8; padding: 6px 8px; text-align: left; }
    `;
    root.innerHTML = payload.html;
  } else {
    const pageRules = payload.pages
      .map((page, index) => {
        const w = Math.max(1, Number(page.widthPt.toFixed(2)));
        const h = Math.max(1, Number(page.heightPt.toFixed(2)));
        return `@page intentP${index} { size: ${w}pt ${h}pt; margin: 0; } #${PRINT_ROOT_ID} .intent-print-page-${index} { page: intentP${index}; }`;
      })
      .join('\n');
    extraCss = `
      @page { margin: 0; }
      ${pageRules}
      #${PRINT_ROOT_ID} .intent-print-page { width: 100vw; height: 100vh; display: flex; align-items: center; justify-content: center; page-break-after: always; break-after: page; background: #fff; }
      #${PRINT_ROOT_ID} .intent-print-page:last-child { page-break-after: auto; break-after: auto; }
      #${PRINT_ROOT_ID} .intent-print-page img { max-width: 100%; max-height: 100%; object-fit: contain; display: block; }
    `;
    payload.pages.forEach((page, index) => {
      const wrapper = document.createElement('div');
      wrapper.className = `intent-print-page intent-print-page-${index}`;
      const img = document.createElement('img');
      img.src = `data:image/png;base64,${page.pngBase64}`;
      img.alt = '';
      wrapper.appendChild(img);
      root.appendChild(wrapper);
    });
  }

  style.textContent = `
    @media screen {
      #${PRINT_ROOT_ID} { display: none !important; }
    }
    @media print {
      body > *:not(#${PRINT_ROOT_ID}) { display: none !important; }
      #${PRINT_ROOT_ID} { display: block !important; }
      ${extraCss}
    }
  `;

  document.head.appendChild(style);
  document.body.appendChild(root);

  const previousTitle = document.title;
  let cleanedUp = false;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (fallbackTimer !== null) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    if (activeBrowserPrintCleanup === cleanup) {
      activeBrowserPrintCleanup = null;
    }
    window.removeEventListener('afterprint', cleanup);
    document.title = previousTitle;
    root.remove();
    style.remove();
    if (payload.kind === 'image' && payload.revokeOnCleanup) {
      URL.revokeObjectURL(payload.src);
    }
  };
  activeBrowserPrintCleanup = cleanup;

  try {
    await waitForImages(root);
    document.title = payload.fileName;
    window.addEventListener('afterprint', cleanup, { once: true });
    // Keep the print root mounted across asynchronous print dialogs (e.g. Firefox);
    // fall back to a long safety cleanup only if the browser never fires afterprint.
    fallbackTimer = setTimeout(cleanup, BROWSER_PRINT_FALLBACK_CLEANUP_MS);
    window.print();
    return { success: true, data: { printed: true } };
  } catch (error) {
    cleanup();
    throw error;
  }
}

export type PrintWorkspaceTarget =
  | {
      kind: 'pdf';
      workspaceId: string;
      path: string;
      gitRootId?: string;
      assetId?: string;
      fileName: string;
      signal?: AbortSignal;
    }
  | {
      kind: 'image';
      workspaceId: string;
      path?: string;
      root?: string | null;
      gitRootId?: string;
      assetId?: string;
      fileName: string;
      fallbackUrl?: string | null;
      svgContent?: string | null;
      signal?: AbortSignal;
    }
  | {
      kind: 'text';
      content: string;
      fileName: string;
    }
  | {
      kind: 'html';
      html: string;
      workspaceId?: string;
      fallbackText?: string;
      isTrustedMarkdown?: boolean;
      fileName: string;
      signal?: AbortSignal;
    };

/** Print a workspace file, saved asset, or rendered document on desktop or web. */
export async function printWorkspaceFile(target: PrintWorkspaceTarget): Promise<PrintFileResult> {
  const fileName = target.fileName.trim().slice(0, 255) || 'document';

  if (target.kind === 'pdf') {
    const pages = await renderPdfPagesForPrint({
      workspaceId: target.workspaceId,
      path: target.path,
      gitRootId: target.gitRootId,
      assetId: target.assetId,
      signal: target.signal,
    });
    const result = (await invoke('file:print', {
      kind: 'pages',
      pages,
      fileName,
    })) as PrintFileResult;
    if (result?.unsupported) {
      return await printInBrowserFallback({ kind: 'pages', pages, fileName });
    }
    return result;
  }

  if (target.kind === 'image') {
    const relPath = target.assetId
      ? undefined
      : target.gitRootId
        ? target.path
        : target.path
          ? (workspaceRelativeFilePath(target.path, target.root) ?? undefined)
          : undefined;

    if (!target.workspaceId || (!relPath && !target.assetId)) {
      throw new Error('Invalid workspace print target');
    }

    const result = (await invoke('file:print', {
      kind: 'file',
      workspaceId: target.workspaceId as WorkspaceId,
      ...(relPath ? { path: relPath } : {}),
      ...(target.assetId ? { assetId: target.assetId } : {}),
      ...(target.gitRootId ? { gitRootId: target.gitRootId } : {}),
      fileName,
    })) as PrintFileResult;

    if (result?.unsupported) {
      if (target.fallbackUrl) {
        return await printInBrowserFallback({
          kind: 'image',
          src: target.fallbackUrl,
          fileName,
        });
      }
      if (target.svgContent != null) {
        const blobUrl = URL.createObjectURL(
          new Blob([target.svgContent], { type: 'image/svg+xml' }),
        );
        return await printInBrowserFallback({
          kind: 'image',
          src: blobUrl,
          fileName,
          revokeOnCleanup: true,
        });
      }
      const controller = new AbortController();
      const bytes = await readPdf(
        target.workspaceId,
        relPath ?? target.assetId!,
        target.signal ?? controller.signal,
        target.gitRootId,
        target.assetId,
      );
      const mime = detectImageMime(fileName, bytes) ?? 'application/octet-stream';
      const blobUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
      return await printInBrowserFallback({
        kind: 'image',
        src: blobUrl,
        fileName,
        revokeOnCleanup: true,
      });
    }
    return result;
  }

  if (target.kind === 'html') {
    const htmlToPrint =
      target.isTrustedMarkdown && target.workspaceId
        ? await materializeWorkspaceImagesInHtml(target.html, target.workspaceId, target.signal)
        : target.html;
    const result = (await invoke('file:print', {
      kind: 'html',
      html: htmlToPrint,
      fileName,
    })) as PrintFileResult;
    if (result?.unsupported) {
      if (target.isTrustedMarkdown) {
        return await printInBrowserFallback({ kind: 'markdown', html: htmlToPrint, fileName });
      }
      // Never inject untrusted workspace HTML into the host browser DOM; print escaped source instead.
      return await printInBrowserFallback({
        kind: 'text',
        content: target.fallbackText ?? target.html,
        fileName,
      });
    }
    return result;
  }

  const result = (await invoke('file:print', {
    kind: 'text',
    content: target.content,
    fileName,
  })) as PrintFileResult;
  if (result?.unsupported) {
    return await printInBrowserFallback({ kind: 'text', content: target.content, fileName });
  }
  return result;
}
