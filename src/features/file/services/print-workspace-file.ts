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
const PRINT_ROOT_ID = 'intent-print-root';
const PRINT_STYLE_ATTR = 'data-intent-print-style';

type PrintFileResult = IpcResponse<FileIpc.PrintResponse> & {
  canceled?: boolean;
  unsupported?: boolean;
};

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
            img.removeEventListener('load', done);
            img.removeEventListener('error', done);
            resolve();
          };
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
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    window.removeEventListener('afterprint', cleanup);
    document.title = previousTitle;
    root.remove();
    style.remove();
    if (payload.kind === 'image' && payload.revokeOnCleanup) {
      URL.revokeObjectURL(payload.src);
    }
  };

  try {
    await waitForImages(root);
    document.title = payload.fileName;
    window.addEventListener('afterprint', cleanup, { once: true });
    window.print();
    return { success: true, data: { printed: true } };
  } finally {
    // Some headless/non-blocking print environments do not fire afterprint;
    // yield a macrotask so browsers that print asynchronously finish layout.
    setTimeout(cleanup, 0);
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
    }
  | {
      kind: 'text';
      content: string;
      fileName: string;
    }
  | {
      kind: 'html';
      html: string;
      fallbackText?: string;
      isTrustedMarkdown?: boolean;
      fileName: string;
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
      return result;
    }
    return result;
  }

  if (target.kind === 'html') {
    const result = (await invoke('file:print', {
      kind: 'html',
      html: target.html,
      fileName,
    })) as PrintFileResult;
    if (result?.unsupported) {
      if (target.isTrustedMarkdown) {
        return await printInBrowserFallback({ kind: 'markdown', html: target.html, fileName });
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
