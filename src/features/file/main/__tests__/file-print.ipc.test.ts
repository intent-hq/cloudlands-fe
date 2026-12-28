import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const createdWindows: Array<{
    options: Record<string, unknown>;
    loadFile: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    isDestroyed: ReturnType<typeof vi.fn>;
    once: ReturnType<typeof vi.fn>;
    webContents: {
      print: ReturnType<typeof vi.fn>;
      once: ReturnType<typeof vi.fn>;
      session: {
        webRequest: {
          onBeforeRequest: ReturnType<typeof vi.fn>;
        };
      };
    };
  }> = [];

  return {
    handlers: new Map<string, Function>(),
    createdWindows,
    printOutcome: { success: true, failureReason: '' },
    loadFileError: null as Error | null,
    stat: vi.fn(),
    realpath: vi.fn(),
    copyFile: vi.fn(),
    writeFile: vi.fn(),
    open: vi.fn(),
    mkdtemp: vi.fn(),
    rm: vi.fn(),
    backendRequest: vi.fn(),
    getBackendClientForIpcEvent: vi.fn(),
    getConfig: vi.fn(),
    shouldUseTransferConnection: vi.fn(),
    withTransferConnection: vi.fn(),
  };
});

vi.mock('electron', () => ({
  BrowserWindow: class MockBrowserWindow {
    static getAllWindows = vi.fn(() => mocks.createdWindows);
    options: Record<string, unknown>;
    destroyed = false;
    loadFile = vi.fn(async () => {
      if (mocks.loadFileError) throw mocks.loadFileError;
    });
    destroy = vi.fn(() => {
      this.destroyed = true;
    });
    isDestroyed = vi.fn(() => this.destroyed);
    once = vi.fn();
    webContents = {
      print: vi.fn((_opts: unknown, cb: (success: boolean, reason: string) => void) => {
        cb(mocks.printOutcome.success, mocks.printOutcome.failureReason);
      }),
      once: vi.fn(),
      session: {
        webRequest: {
          onBeforeRequest: vi.fn(),
        },
      },
    };
    constructor(options: Record<string, unknown>) {
      this.options = options;
      mocks.createdWindows.push(this);
    }
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: Function) => {
      mocks.handlers.set(channel, handler);
    }),
  },
  dialog: {
    showSaveDialog: vi.fn(),
  },
  shell: {
    openPath: vi.fn(),
  },
}));

vi.mock('fs', () => ({
  default: {
    promises: {
      stat: mocks.stat,
      realpath: mocks.realpath,
      copyFile: mocks.copyFile,
      writeFile: mocks.writeFile,
      open: mocks.open,
      mkdtemp: mocks.mkdtemp,
      rm: mocks.rm,
    },
  },
  promises: {
    stat: mocks.stat,
    realpath: mocks.realpath,
    copyFile: mocks.copyFile,
    writeFile: mocks.writeFile,
    open: mocks.open,
    mkdtemp: mocks.mkdtemp,
    rm: mocks.rm,
  },
}));

vi.mock('../../../backend/main/backend.ipc', () => ({
  getBackendClientForIpcEvent: mocks.getBackendClientForIpcEvent,
  getBackendClient: () => ({
    request: mocks.backendRequest,
    getConfig: mocks.getConfig,
  }),
}));

vi.mock('../../../backend/main/transfer-connections', () => ({
  shouldUseTransferConnection: mocks.shouldUseTransferConnection,
  withTransferConnection: mocks.withTransferConnection,
}));

vi.mock('../../../../shared/main/file-sync-utils', () => ({
  renameWithRetry: vi.fn(),
}));

vi.mock('../../../debug-export/main/zip-utils', () => ({
  createZipFromPaths: vi.fn(),
}));

import { IPC_CHANNELS } from '../../../../shared/ipc-registry';
import { isPrintWindow } from '../../../../main/print-window';
import {
  buildHtmlPrintDocument,
  buildImagePrintHtml,
  buildPagesPrintHtml,
  buildTextPrintHtml,
  isPrintableImageExtension,
} from '../print-file';
import { setupFileIPC } from '../file.ipc';

function getPrintHandler(): Function {
  setupFileIPC();
  const handler = mocks.handlers.get(IPC_CHANNELS.FILE.PRINT);
  expect(handler).toBeDefined();
  return handler as Function;
}

describe('print-file HTML builders', () => {
  it('escapes HTML special characters in titles and text content', () => {
    const html = buildTextPrintHtml(`<a href="x">&'test'</a>`, `<script>"&'</script>`);
    expect(html).toContain(
      '<title>&lt;a href=&quot;x&quot;&gt;&amp;&#39;test&#39;&lt;/a&gt;</title>',
    );
    expect(html).toContain('<pre>&lt;script&gt;&quot;&amp;&#39;&lt;/script&gt;</pre>');
  });

  it('recognizes printable image extensions case-insensitively', () => {
    expect(isPrintableImageExtension('.png')).toBe(true);
    expect(isPrintableImageExtension('.JPG')).toBe(true);
    expect(isPrintableImageExtension('.svg')).toBe(true);
    expect(isPrintableImageExtension('.webp')).toBe(true);
    expect(isPrintableImageExtension('.mp4')).toBe(false);
    expect(isPrintableImageExtension('.exe')).toBe(false);
  });

  it('builds a strict-CSP image print document', () => {
    const html = buildImagePrintHtml('chart & <1>.png', './chart.png');
    expect(html).toContain("default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline';");
    expect(html).toContain('<title>chart &amp; &lt;1&gt;.png</title>');
    expect(html).toContain('<img src="./chart.png"');
  });

  it('builds a strict-CSP escaped text print document', () => {
    const html = buildTextPrintHtml('notes.ts', 'const x = a < b && c > d;');
    expect(html).toContain("default-src 'none'; style-src 'unsafe-inline';");
    expect(html).toContain('<pre>const x = a &lt; b &amp;&amp; c &gt; d;</pre>');
  });

  it('strips scripts and injects strict print CSP for full HTML documents and fragments', () => {
    const fullDoc = buildHtmlPrintDocument(
      'page.html',
      '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="script-src *"><script>alert(1)</script></head><body><h1>Hello</h1></body></html>',
    );
    expect(fullDoc).not.toContain('<script');
    expect(fullDoc).not.toContain('script-src *');
    expect(fullDoc).toContain("default-src 'none'; style-src 'unsafe-inline';");
    expect(fullDoc).toContain('<h1>Hello</h1>');

    const fragment = buildHtmlPrintDocument(
      'README.md',
      '<h1>Title</h1><script>evil()</script><p>Body</p>',
    );
    expect(fragment).not.toContain('<script');
    expect(fragment).toContain('<h1>Title</h1><p>Body</p>');
    expect(fragment).toContain('<title>README.md</title>');
  });

  it('prevents comment-spoofed <head> and headerless document CSP bypasses via AST parsing', () => {
    const spoofed = buildHtmlPrintDocument(
      'spoof.html',
      '<!-- <head> --><!doctype html><html><head><meta http-equiv="refresh" content="0;url=https://evil.example"></head><body onload="evil()"><iframe src="file:///etc/passwd"></iframe><p>Safe</p></body></html>',
    );
    expect(spoofed).toMatch(
      /<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: https:; font-src data:;">/,
    );
    expect(spoofed).not.toContain('http-equiv="refresh"');
    expect(spoofed).not.toContain('<iframe');
    expect(spoofed).not.toContain('onload=');
    expect(spoofed).toContain('<p>Safe</p>');

    const headerless = buildHtmlPrintDocument(
      'bare.html',
      '<!doctype html><body><p>Bare</p></body>',
    );
    expect(headerless).toContain(
      '<head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data: https:; font-src data:;"></head>',
    );
    expect(headerless).toContain('<p>Bare</p>');
  });

  it('builds per-page @page rules preserving each page size and orientation', () => {
    const html = buildPagesPrintHtml('slides.pdf', [
      { src: './page-0.png', widthPt: 612, heightPt: 792 },
      { src: './page-1.png', widthPt: 792, heightPt: 612 },
    ]);
    expect(html).toContain('@page p0 { size: 612pt 792pt; margin: 0; }');
    expect(html).toContain('@page p1 { size: 792pt 612pt; margin: 0; }');
    expect(html).toContain('<img src="./page-0.png" alt="" />');
    expect(html).toContain('<img src="./page-1.png" alt="" />');
  });
});

describe('file:print IPC handler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handlers.clear();
    mocks.createdWindows.length = 0;
    mocks.printOutcome = { success: true, failureReason: '' };
    mocks.loadFileError = null;
    mocks.mkdtemp.mockResolvedValue('/tmp/intent-print-abc');
    mocks.rm.mockResolvedValue(undefined);
    mocks.writeFile.mockResolvedValue(undefined);
    mocks.copyFile.mockResolvedValue(undefined);
    mocks.getConfig.mockReturnValue({ type: 'local' });
    mocks.shouldUseTransferConnection.mockReturnValue(false);
    mocks.getBackendClientForIpcEvent.mockReturnValue({
      backendId: 'local',
      client: {
        request: mocks.backendRequest,
        getConfig: mocks.getConfig,
      },
    });
  });

  it('prints a local workspace PNG via a sandboxed, script-disabled hidden window and cleans up', async () => {
    mocks.backendRequest.mockResolvedValue({ workspace: { worktreePath: '/repo' } });
    mocks.realpath.mockImplementation(async (p: string) => p);
    mocks.stat.mockResolvedValue({ isDirectory: () => false });

    const result = await getPrintHandler()(
      {},
      {
        kind: 'file',
        workspaceId: 'ws-1',
        path: 'images/diagram.png',
        fileName: 'diagram.png',
      },
    );

    expect(result).toEqual({ success: true, data: { printed: true } });
    expect(mocks.copyFile).toHaveBeenCalledWith(
      '/repo/images/diagram.png',
      '/tmp/intent-print-abc/diagram.png',
    );
    expect(mocks.writeFile).toHaveBeenCalledWith(
      '/tmp/intent-print-abc/print.html',
      expect.stringContaining('<img src="./diagram.png"'),
      'utf-8',
    );
    expect(mocks.createdWindows).toHaveLength(1);
    const win = mocks.createdWindows[0];
    expect(isPrintWindow(win as never)).toBe(true);
    expect(win.options).toMatchObject({
      show: false,
      webPreferences: {
        partition: expect.stringMatching(/^intent-print-/),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        javascript: false,
      },
    });
    expect(String((win.options.webPreferences as { partition: string }).partition)).not.toContain(
      'persist:',
    );
    const onBeforeRequest = win.webContents.session.webRequest.onBeforeRequest;
    expect(onBeforeRequest).toHaveBeenCalledTimes(2);
    const guard = onBeforeRequest.mock.calls[0][0] as (
      details: { url: string; resourceType: string },
      cb: (res: { cancel: boolean }) => void,
    ) => void;
    expect(onBeforeRequest.mock.calls[1][0]).toBeNull();

    const checkUrl = (url: string, resourceType = 'image') => {
      let decision: { cancel: boolean } | undefined;
      guard({ url, resourceType }, (res) => {
        decision = res;
      });
      return decision?.cancel;
    };
    expect(checkUrl('file:///tmp/intent-print-abc/print.html', 'mainFrame')).toBe(false);
    expect(checkUrl('file:///tmp/intent-print-abc/diagram.png', 'image')).toBe(false);
    expect(checkUrl('file:///etc/passwd', 'image')).toBe(true);
    expect(checkUrl('file:///tmp/intent-print-abc-other/secret.png', 'image')).toBe(true);
    expect(checkUrl('data:image/png;base64,AA==', 'image')).toBe(false);
    expect(checkUrl('https://example.com/pic.png', 'image')).toBe(true);
    expect(checkUrl('http://127.0.0.1:5896/api', 'xhr')).toBe(true);
    expect(win.loadFile).toHaveBeenCalledWith('/tmp/intent-print-abc/print.html');
    expect(win.webContents.print).toHaveBeenCalledWith(
      { silent: false, printBackground: true },
      expect.any(Function),
    );
    expect(win.destroy).toHaveBeenCalledTimes(1);
    expect(mocks.rm).toHaveBeenCalledWith('/tmp/intent-print-abc', {
      recursive: true,
      force: true,
    });
  });

  it('rejects non-image extensions and path escapes for kind=file', async () => {
    const handler = getPrintHandler();

    const nonImage = await handler(
      {},
      { kind: 'file', workspaceId: 'ws-1', path: 'recordings/clip.mp4', fileName: 'clip.mp4' },
    );
    expect(nonImage).toMatchObject({ success: false, error: { code: 'PRINT_FAILED' } });
    expect(mocks.createdWindows).toHaveLength(0);

    mocks.backendRequest.mockResolvedValue({ workspace: { worktreePath: '/repo' } });
    const escape = await handler(
      {},
      { kind: 'file', workspaceId: 'ws-1', path: '../secret.png', fileName: 'secret.png' },
    );
    expect(escape).toMatchObject({ success: false, error: { code: 'PRINT_FAILED' } });
    expect(mocks.createdWindows).toHaveLength(0);
  });

  it('streams a saved asset image over note.readAssetChunk', async () => {
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const written: Buffer[] = [];
    mocks.open.mockResolvedValue({
      write: vi.fn(async (buf: Buffer) => {
        written.push(buf);
        return { bytesWritten: buf.length };
      }),
      close: vi.fn(async () => {}),
    });
    mocks.backendRequest.mockResolvedValue({
      content: pngBytes.toString('base64'),
      bytesRead: pngBytes.length,
      size: pngBytes.length,
    });

    const result = await getPrintHandler()(
      {},
      {
        kind: 'file',
        workspaceId: 'ws-1',
        assetId: 'm1-shot.png',
        fileName: 'Screenshot.png',
      },
    );

    expect(result).toEqual({ success: true, data: { printed: true } });
    expect(mocks.backendRequest).toHaveBeenCalledWith(
      'note.readAssetChunk',
      expect.objectContaining({ workspaceId: 'ws-1', asset: 'm1-shot.png', offset: 0 }),
    );
    expect(Buffer.concat(written)).toEqual(pngBytes);
  });

  it('writes PDF page PNGs to the temp dir and prints them', async () => {
    const page0 = Buffer.from('page0-png').toString('base64');
    const page1 = Buffer.from('page1-png').toString('base64');

    const result = await getPrintHandler()(
      {},
      {
        kind: 'pages',
        fileName: 'report.pdf',
        pages: [
          { pngBase64: page0, widthPt: 612, heightPt: 792 },
          { pngBase64: page1, widthPt: 792, heightPt: 612 },
        ],
      },
    );

    expect(result).toEqual({ success: true, data: { printed: true } });
    expect(mocks.writeFile).toHaveBeenCalledWith(
      '/tmp/intent-print-abc/page-0.png',
      Buffer.from('page0-png'),
    );
    expect(mocks.writeFile).toHaveBeenCalledWith(
      '/tmp/intent-print-abc/page-1.png',
      Buffer.from('page1-png'),
    );
    expect(mocks.writeFile).toHaveBeenCalledWith(
      '/tmp/intent-print-abc/print.html',
      expect.stringContaining('@page p1 { size: 792pt 612pt; margin: 0; }'),
      'utf-8',
    );
  });

  it('prints text and html payloads cleanly', async () => {
    const handler = getPrintHandler();

    const textResult = await handler(
      {},
      { kind: 'text', content: 'hello <world>', fileName: 'main.ts' },
    );
    expect(textResult).toEqual({ success: true, data: { printed: true } });
    expect(mocks.writeFile).toHaveBeenCalledWith(
      '/tmp/intent-print-abc/print.html',
      expect.stringContaining('<pre>hello &lt;world&gt;</pre>'),
      'utf-8',
    );

    const htmlResult = await handler(
      {},
      { kind: 'html', html: '<h1>Doc</h1><script>bad()</script>', fileName: 'README.md' },
    );
    expect(htmlResult).toEqual({ success: true, data: { printed: true } });
    expect(mocks.writeFile).toHaveBeenLastCalledWith(
      '/tmp/intent-print-abc/print.html',
      expect.not.stringContaining('<script'),
      'utf-8',
    );
  });

  it('returns canceled quietly when the user dismisses the print dialog', async () => {
    mocks.printOutcome = { success: false, failureReason: 'cancelled' };

    const result = await getPrintHandler()(
      {},
      { kind: 'text', content: 'hello', fileName: 'notes.txt' },
    );

    expect(result).toEqual({ success: false, canceled: true });
    expect(mocks.createdWindows[0].destroy).toHaveBeenCalledTimes(1);
    expect(mocks.rm).toHaveBeenCalledWith('/tmp/intent-print-abc', {
      recursive: true,
      force: true,
    });
  });

  it('returns PRINT_FAILED when the OS printer fails and still cleans up', async () => {
    mocks.printOutcome = { success: false, failureReason: 'printer offline' };

    const result = await getPrintHandler()(
      {},
      { kind: 'text', content: 'hello', fileName: 'notes.txt' },
    );

    expect(result).toMatchObject({
      success: false,
      error: { code: 'PRINT_FAILED' },
    });
    expect(mocks.createdWindows[0].destroy).toHaveBeenCalledTimes(1);
    expect(mocks.rm).toHaveBeenCalledWith('/tmp/intent-print-abc', {
      recursive: true,
      force: true,
    });
  });
});
