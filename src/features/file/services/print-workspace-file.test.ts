import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { invokeMock, readPdfMock, loadPdfDocumentMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  readPdfMock: vi.fn(),
  loadPdfDocumentMock: vi.fn(),
}));

vi.mock('$lib/electron-bridge', () => ({
  invoke: invokeMock,
}));

vi.mock('./read-pdf', () => ({
  readPdf: readPdfMock,
}));

vi.mock('./pdf-renderer', () => ({
  loadPdfDocument: loadPdfDocumentMock,
}));

import {
  extractPrintableMarkdownHtml,
  isPrintableFilePath,
  printWorkspaceFile,
} from './print-workspace-file';

describe('isPrintableFilePath', () => {
  it.each([
    ['docs/report.pdf', false, true],
    ['docs/REPORT.PDF', true, true],
    ['assets/photo.png', true, true],
    ['assets/photo.jpeg', true, true],
    ['assets/logo.svg', false, true],
    ['assets/anim.webp', true, true],
    ['README.md', false, true],
    ['src/main.ts', false, true],
    ['page.html', false, true],
    ['recordings/clip.mp4', true, false],
    ['recordings/clip.webm', true, false],
    ['audio/voice.mp3', true, false],
    ['archive.zip', true, false],
    ['bin/tool.wasm', true, false],
  ])('classifies %s (isBinary=%s) as printable=%s', (filePath, isBinary, expected) => {
    expect(isPrintableFilePath(filePath, { isBinary })).toBe(expected);
  });

  it('rejects empty or out-of-workspace paths', () => {
    expect(isPrintableFilePath(undefined)).toBe(false);
    expect(isPrintableFilePath(null)).toBe(false);
    expect(isPrintableFilePath('/etc/hosts', { isOutsideWorkspace: true })).toBe(false);
  });
});

describe('extractPrintableMarkdownHtml', () => {
  it('strips buttons and toolbars while preserving rendered content', () => {
    const container = document.createElement('div');
    container.innerHTML =
      '<h1>Heading</h1><div role="toolbar"><button>Copy</button></div><pre><code>x = 1</code></pre><button>Action</button>';

    const html = extractPrintableMarkdownHtml(container);
    expect(html).toContain('<h1>Heading</h1>');
    expect(html).toContain('<pre><code>x = 1</code></pre>');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('role="toolbar"');
  });
});

describe('printWorkspaceFile', () => {
  const originalPrint = window.print;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    vi.clearAllMocks();
    window.print = vi.fn();
    URL.createObjectURL = vi.fn(() => 'blob:mock-url');
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    window.print = originalPrint;
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    document.getElementById('intent-print-root')?.remove();
    document.querySelector('style[data-intent-print-style]')?.remove();
  });

  it('forwards image print targets to file:print with kind=file', async () => {
    invokeMock.mockResolvedValue({ success: true, data: { printed: true } });

    const result = await printWorkspaceFile({
      kind: 'image',
      workspaceId: 'ws-1',
      path: '/repo/images/shot.png',
      root: '/repo',
      fileName: 'shot.png',
    });

    expect(result).toEqual({ success: true, data: { printed: true } });
    expect(invokeMock).toHaveBeenCalledExactlyOnceWith('file:print', {
      kind: 'file',
      workspaceId: 'ws-1',
      path: 'images/shot.png',
      fileName: 'shot.png',
    });
  });

  it('forwards asset image targets without workspace path', async () => {
    invokeMock.mockResolvedValue({ success: true, data: { printed: true } });

    await printWorkspaceFile({
      kind: 'image',
      workspaceId: 'ws-1',
      assetId: 'm1-shot.png',
      fileName: 'Capture.png',
    });

    expect(invokeMock).toHaveBeenCalledExactlyOnceWith('file:print', {
      kind: 'file',
      workspaceId: 'ws-1',
      assetId: 'm1-shot.png',
      fileName: 'Capture.png',
    });
  });

  it('renders PDF pages via pdfjs-dist, cleans up pages/handles, and sends kind=pages', async () => {
    const cleanup1 = vi.fn();
    const cleanup2 = vi.fn();
    const destroy = vi.fn().mockResolvedValue(undefined);
    readPdfMock.mockResolvedValue(new Uint8Array([1, 2, 3]));
    loadPdfDocumentMock.mockReturnValue({
      promise: Promise.resolve({
        numPages: 2,
        getPage: vi.fn(async (num: number) => ({
          getViewport: ({ scale }: { scale: number }) => ({
            width: (num === 1 ? 612 : 792) * scale,
            height: (num === 1 ? 792 : 612) * scale,
          }),
          render: vi.fn(() => ({ promise: Promise.resolve() })),
          cleanup: num === 1 ? cleanup1 : cleanup2,
        })),
      }),
      destroy,
    });

    const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillStyle: '',
      fillRect: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    const toDataUrlSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValue('data:image/png;base64,QUJDRA==');
    invokeMock.mockResolvedValue({ success: true, data: { printed: true } });

    try {
      const result = await printWorkspaceFile({
        kind: 'pdf',
        workspaceId: 'ws-1',
        path: 'docs/report.pdf',
        fileName: 'report.pdf',
      });

      expect(result).toEqual({ success: true, data: { printed: true } });
      expect(invokeMock).toHaveBeenCalledExactlyOnceWith('file:print', {
        kind: 'pages',
        fileName: 'report.pdf',
        pages: [
          { pngBase64: 'QUJDRA==', widthPt: 612, heightPt: 792 },
          { pngBase64: 'QUJDRA==', widthPt: 792, heightPt: 612 },
        ],
      });
      expect(cleanup1).toHaveBeenCalledTimes(1);
      expect(cleanup2).toHaveBeenCalledTimes(1);
      expect(destroy).toHaveBeenCalledTimes(1);
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-url');
    } finally {
      getContextSpy.mockRestore();
      toDataUrlSpy.mockRestore();
    }
  });

  it('falls back to window.print() in browser builds and restores document state', async () => {
    invokeMock.mockResolvedValue({ success: false, unsupported: true });
    document.title = 'Original Title';

    let seenTitle = '';
    let seenText = '';
    window.print = vi.fn(() => {
      seenTitle = document.title;
      seenText = document.getElementById('intent-print-root')?.textContent ?? '';
      window.dispatchEvent(new Event('afterprint'));
    });

    const result = await printWorkspaceFile({
      kind: 'text',
      content: 'const answer = 42;',
      fileName: 'answer.ts',
    });

    expect(result).toEqual({ success: true, data: { printed: true } });
    expect(seenTitle).toBe('answer.ts');
    expect(seenText).toBe('const answer = 42;');
    expect(document.title).toBe('Original Title');
    expect(document.getElementById('intent-print-root')).toBeNull();
  });

  it('prints untrusted HTML as escaped text during browser fallback instead of injecting DOM', async () => {
    invokeMock.mockResolvedValue({ success: false, unsupported: true });
    let hasScriptElement = false;
    let printedText = '';
    window.print = vi.fn(() => {
      const root = document.getElementById('intent-print-root');
      hasScriptElement = Boolean(root?.querySelector('script'));
      printedText = root?.textContent ?? '';
      window.dispatchEvent(new Event('afterprint'));
    });

    await printWorkspaceFile({
      kind: 'html',
      html: '<html><body><script>alert(1)</script><h1>Hi</h1></body></html>',
      fallbackText: '<h1>Hi</h1>',
      isTrustedMarkdown: false,
      fileName: 'demo.html',
    });

    expect(hasScriptElement).toBe(false);
    expect(printedText).toBe('<h1>Hi</h1>');
  });

  it('materializes workspace-file and workspace-asset images into data URLs before printing Markdown', async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    readPdfMock.mockResolvedValue(pngBytes);
    invokeMock.mockResolvedValue({ success: true, data: { printed: true } });

    await printWorkspaceFile({
      kind: 'html',
      workspaceId: 'ws-1',
      isTrustedMarkdown: true,
      fileName: 'README.md',
      html: [
        '<p><img src="workspace-file://ws-1/docs/arch%20diagram.png?v=1" alt="arch"></p>',
        '<p><img src="workspace-asset://ws-1/m1-shot.png" alt="shot"></p>',
        '<p><img src="workspace-file://other-ws/secret.png" alt="foreign"></p>',
        '<p><img src="workspace-file://ws-1/docs/%2e%2e/secret.png" alt="escape"></p>',
      ].join(''),
    });

    expect(readPdfMock).toHaveBeenCalledTimes(2);
    expect(readPdfMock).toHaveBeenNthCalledWith(
      1,
      'ws-1',
      'docs/arch diagram.png',
      expect.any(AbortSignal),
    );
    expect(readPdfMock).toHaveBeenNthCalledWith(
      2,
      'ws-1',
      'm1-shot.png',
      expect.any(AbortSignal),
      undefined,
      'm1-shot.png',
    );
    const expectedDataUrl = 'data:image/png;base64,iVBORw0KGgo=';
    expect(invokeMock).toHaveBeenCalledExactlyOnceWith('file:print', {
      kind: 'html',
      fileName: 'README.md',
      html: expect.stringContaining(`src="${expectedDataUrl}"`),
    });
    const sentHtml = invokeMock.mock.calls[0][1].html as string;
    expect(sentHtml).not.toContain('workspace-file://ws-1/docs/arch%20diagram.png');
    expect(sentHtml).not.toContain('workspace-asset://ws-1/m1-shot.png');
  });

  it('keeps browser fallback print DOM mounted across macrotasks until afterprint fires', async () => {
    invokeMock.mockResolvedValue({ success: false, unsupported: true });
    document.title = 'Before Print';
    window.print = vi.fn();

    await printWorkspaceFile({
      kind: 'text',
      content: 'async print body',
      fileName: 'notes.txt',
    });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(document.getElementById('intent-print-root')?.textContent).toBe('async print body');
    expect(document.querySelector('style[data-intent-print-style]')).not.toBeNull();
    expect(document.title).toBe('notes.txt');

    window.dispatchEvent(new Event('afterprint'));
    expect(document.getElementById('intent-print-root')).toBeNull();
    expect(document.querySelector('style[data-intent-print-style]')).toBeNull();
    expect(document.title).toBe('Before Print');
  });

  it('reads .bmp bytes via readPdf for browser print fallback when no fallbackUrl is provided', async () => {
    invokeMock.mockResolvedValue({ success: false, unsupported: true });
    readPdfMock.mockResolvedValue(new Uint8Array([0x42, 0x4d, 0x00, 0x00]));
    window.print = vi.fn(() => {
      window.dispatchEvent(new Event('afterprint'));
    });
    const completeSpy = vi
      .spyOn(HTMLImageElement.prototype, 'complete', 'get')
      .mockReturnValue(true);

    try {
      const result = await printWorkspaceFile({
        kind: 'image',
        workspaceId: 'ws-1',
        path: 'images/icon.bmp',
        root: '/repo',
        fileName: 'icon.bmp',
        fallbackUrl: null,
      });

      expect(result).toEqual({ success: true, data: { printed: true } });
      expect(readPdfMock).toHaveBeenCalledWith(
        'ws-1',
        'images/icon.bmp',
        expect.any(AbortSignal),
        undefined,
        undefined,
      );
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-url');
    } finally {
      completeSpy.mockRestore();
    }
  });
});
