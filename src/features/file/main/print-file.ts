import { randomUUID } from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import { BrowserWindow } from 'electron';
import { defaultTreeAdapter as tree, html, parse, serializeOuter } from 'parse5';
import type { DefaultTreeAdapterTypes as Ast } from 'parse5';
import { markPrintWindow, runWhileCreatingPrintWindow } from '../../../main/print-window';

const STRICT_IMAGE_CSP = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline';";
const STRICT_TEXT_CSP = "default-src 'none'; style-src 'unsafe-inline';";
const STRICT_HTML_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data: https:; font-src data:;";

const PRINTABLE_IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.bmp',
  '.ico',
  '.avif',
]);

const BLOCKED_PRINT_ELEMENTS = new Set([
  'applet',
  'base',
  'embed',
  'fencedframe',
  'frame',
  'frameset',
  'iframe',
  'object',
  'portal',
  'script',
  'webview',
]);

const BLOCKED_META_HTTP_EQUIV = new Set(['content-security-policy', 'refresh']);

export function isPrintableImageExtension(ext: string): boolean {
  return PRINTABLE_IMAGE_EXTENSIONS.has(ext.toLowerCase());
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isBlockedPrintElement(element: Ast.Element): boolean {
  const tag = element.tagName.toLowerCase();
  if (BLOCKED_PRINT_ELEMENTS.has(tag)) return true;
  if (tag === 'meta') {
    const httpEquiv = element.attrs
      .find((attr) => attr.name.toLowerCase() === 'http-equiv')
      ?.value.trim()
      .toLowerCase();
    if (httpEquiv && BLOCKED_META_HTTP_EQUIV.has(httpEquiv)) return true;
  }
  return false;
}

function sanitizePrintAst(parent: Ast.ParentNode): void {
  parent.childNodes = parent.childNodes.filter(
    (child) => !tree.isElementNode(child) || !isBlockedPrintElement(child),
  );
  for (const child of parent.childNodes) {
    if (!tree.isElementNode(child)) continue;
    child.attrs = child.attrs.filter((attr) => !attr.name.toLowerCase().startsWith('on'));
    sanitizePrintAst(child);
    if ('content' in child && child.content) {
      sanitizePrintAst(child.content);
    }
  }
}

export function buildImagePrintHtml(fileName: string, relativeImageSrc: string): string {
  const safeTitle = escapeHtml(fileName);
  const safeSrc = escapeHtml(relativeImageSrc);
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="${STRICT_IMAGE_CSP}" />
    <title>${safeTitle}</title>
    <style>
      @page { margin: 12mm; }
      html, body {
        margin: 0;
        padding: 0;
        width: 100%;
        height: 100%;
        background: #ffffff;
      }
      body {
        display: flex;
        align-items: center;
        justify-content: center;
      }
      img {
        display: block;
        max-width: 100%;
        max-height: 100vh;
        width: auto;
        height: auto;
        object-fit: contain;
      }
    </style>
  </head>
  <body>
    <img src="${safeSrc}" alt="${safeTitle}" />
  </body>
</html>`;
}

export function buildTextPrintHtml(fileName: string, content: string): string {
  const safeTitle = escapeHtml(fileName);
  const safeContent = escapeHtml(content);
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="${STRICT_TEXT_CSP}" />
    <title>${safeTitle}</title>
    <style>
      @page { margin: 14mm; }
      html, body {
        margin: 0;
        padding: 0;
        background: #ffffff;
        color: #111111;
      }
      pre {
        margin: 0;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
        font-size: 9.5pt;
        line-height: 1.45;
        white-space: pre-wrap;
        word-break: break-word;
        overflow-wrap: anywhere;
      }
    </style>
  </head>
  <body>
    <pre>${safeContent}</pre>
  </body>
</html>`;
}

const MARKDOWN_PRINT_STYLES = `
      @page { margin: 14mm; }
      html, body {
        margin: 0;
        padding: 0;
        background: #ffffff;
        color: #111111;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
        font-size: 11pt;
        line-height: 1.6;
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
      }
      h1, h2, h3, h4, h5, h6 {
        margin-top: 1.2em;
        margin-bottom: 0.5em;
        line-height: 1.3;
        break-after: avoid;
      }
      h1 { font-size: 1.75em; border-bottom: 1px solid #d4d4d8; padding-bottom: 0.25em; }
      h2 { font-size: 1.4em; border-bottom: 1px solid #e4e4e7; padding-bottom: 0.2em; }
      h3 { font-size: 1.15em; }
      p, ul, ol, blockquote, pre, table { margin: 0 0 0.85em; }
      pre {
        padding: 10px 12px;
        border: 1px solid #e4e4e7;
        border-radius: 6px;
        background: #f4f4f5;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 9pt;
        white-space: pre-wrap;
        word-break: break-word;
        overflow-wrap: anywhere;
      }
      code {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 0.9em;
      }
      blockquote {
        margin-left: 0;
        padding-left: 12px;
        border-left: 3px solid #d4d4d8;
        color: #52525b;
      }
      table {
        width: 100%;
        border-collapse: collapse;
        font-size: 9.5pt;
      }
      th, td {
        border: 1px solid #d4d4d8;
        padding: 6px 8px;
        text-align: left;
        vertical-align: top;
      }
      th { background: #f4f4f5; font-weight: 600; }
      img { max-width: 100%; height: auto; }
      hr { border: 0; border-top: 1px solid #d4d4d8; margin: 1.2em 0; }
      a { color: #1d4ed8; text-decoration: underline; }
`;

export function buildHtmlPrintDocument(fileName: string, htmlContent: string): string {
  const safeTitle = escapeHtml(fileName);
  const isFullDocument = /^\s*(?:<!doctype\s+html|<html\b)/i.test(htmlContent);
  const source = isFullDocument
    ? htmlContent
    : `<!doctype html><html><head><meta charset="utf-8" /><title>${safeTitle}</title><style>${MARKDOWN_PRINT_STYLES}</style></head><body>${htmlContent}</body></html>`;

  const document = parse(source);
  const root = document.childNodes.find(tree.isElementNode);
  if (!root) {
    return buildTextPrintHtml(fileName, htmlContent);
  }
  sanitizePrintAst(document);

  let head = root.childNodes.find(
    (child): child is Ast.Element =>
      tree.isElementNode(child) && child.tagName.toLowerCase() === 'head',
  );
  if (!head) {
    head = tree.createElement('head', html.NS.HTML, []);
    const firstChild = root.childNodes[0];
    if (firstChild) tree.insertBefore(root, head, firstChild);
    else tree.appendChild(root, head);
  }

  const cspMeta = tree.createElement('meta', html.NS.HTML, [
    { name: 'http-equiv', value: 'Content-Security-Policy' },
    { name: 'content', value: STRICT_HTML_CSP },
  ]);
  const firstHeadChild = head.childNodes[0];
  if (firstHeadChild) tree.insertBefore(head, cspMeta, firstHeadChild);
  else tree.appendChild(head, cspMeta);

  return `<!doctype html>${serializeOuter(root)}`;
}

export function buildPagesPrintHtml(
  fileName: string,
  pages: Array<{ src: string; widthPt: number; heightPt: number }>,
): string {
  const safeTitle = escapeHtml(fileName);
  const pageRules = pages
    .map((page, index) => {
      const width = Math.max(1, Number(page.widthPt.toFixed(2)));
      const height = Math.max(1, Number(page.heightPt.toFixed(2)));
      return `@page p${index} { size: ${width}pt ${height}pt; margin: 0; } .page-${index} { page: p${index}; }`;
    })
    .join('\n      ');
  const pageMarkup = pages
    .map(
      (page, index) =>
        `<div class="pdf-page page-${index}"><img src="${escapeHtml(page.src)}" alt="" /></div>`,
    )
    .join('\n    ');

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="${STRICT_IMAGE_CSP}" />
    <title>${safeTitle}</title>
    <style>
      @page { margin: 0; }
      ${pageRules}
      html, body {
        margin: 0;
        padding: 0;
        background: #ffffff;
      }
      .pdf-page {
        width: 100vw;
        height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        box-sizing: border-box;
        page-break-after: always;
        break-after: page;
      }
      .pdf-page:last-child {
        page-break-after: auto;
        break-after: auto;
      }
      .pdf-page img {
        display: block;
        max-width: 100%;
        max-height: 100%;
        width: auto;
        height: auto;
        object-fit: contain;
      }
    </style>
  </head>
  <body>
    ${pageMarkup}
  </body>
</html>`;
}

function isPrintRequestAllowed(
  url: string,
  resourceType: string,
  stagedDir: string,
  allowHttpsImages: boolean,
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === 'data:') return true;
  if (parsed.protocol === 'file:') {
    try {
      const resolvedDir = path.resolve(stagedDir);
      const dirPrefix = resolvedDir.endsWith(path.sep) ? resolvedDir : `${resolvedDir}${path.sep}`;
      const targetPath = path.resolve(fileURLToPath(parsed));
      return targetPath === resolvedDir || targetPath.startsWith(dirPrefix);
    } catch {
      return false;
    }
  }
  if (parsed.protocol === 'https:') {
    return allowHttpsImages && resourceType === 'image';
  }
  return false;
}

type HiddenWindowPrintResult =
  { outcome: 'printed' } | { outcome: 'canceled' } | { outcome: 'failed'; reason: string };

export async function printHtmlFileInHiddenWindow(
  htmlPath: string,
  options?: { allowHttpsImages?: boolean },
): Promise<HiddenWindowPrintResult> {
  const stagedDir = path.resolve(path.dirname(htmlPath));
  const allowHttpsImages = options?.allowHttpsImages ?? false;
  const printWindow = runWhileCreatingPrintWindow(() => {
    const win = new BrowserWindow({
      show: false,
      width: 800,
      height: 600,
      webPreferences: {
        partition: `intent-print-${randomUUID()}`,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        javascript: false,
      },
    });
    markPrintWindow(win);
    return win;
  });

  const webRequest = printWindow.webContents.session?.webRequest;
  webRequest?.onBeforeRequest((details, callback) => {
    callback({
      cancel: !isPrintRequestAllowed(
        details.url,
        details.resourceType,
        stagedDir,
        allowHttpsImages,
      ),
    });
  });

  try {
    await printWindow.loadFile(htmlPath);
    if (printWindow.isDestroyed()) {
      // i18n-ignore (internal diagnostic reason)
      return { outcome: 'failed', reason: 'Print window closed before printing' };
    }
    return await new Promise<HiddenWindowPrintResult>((resolve) => {
      let settled = false;
      const finish = (result: HiddenWindowPrintResult) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      printWindow.once('closed', () => {
        // i18n-ignore (internal diagnostic reason)
        finish({ outcome: 'failed', reason: 'Print window closed unexpectedly' });
      });
      printWindow.webContents.once('render-process-gone', () => {
        // i18n-ignore (internal diagnostic reason)
        finish({ outcome: 'failed', reason: 'Print renderer process crashed' });
      });

      printWindow.webContents.print(
        { silent: false, printBackground: true },
        (success, failureReason) => {
          if (success) {
            finish({ outcome: 'printed' });
            return;
          }
          if (/cancel/i.test(failureReason ?? '')) {
            finish({ outcome: 'canceled' });
            return;
          }
          // i18n-ignore (internal diagnostic reason)
          finish({ outcome: 'failed', reason: failureReason || 'Print failed' });
        },
      );
    });
  } finally {
    webRequest?.onBeforeRequest(null);
    if (!printWindow.isDestroyed()) {
      printWindow.destroy();
    }
  }
}
