import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readPdf, PdfReadError } from '../services/read-pdf';
import { loadPdfDocument, resetPdfWorker, PdfWorkerError } from '../services/pdf-renderer';
import { openWorkspaceFileInDefaultApp } from '../services/open-in-default-app';
import { hasCapability } from '$lib/utils/platform-capabilities';
import { notify } from '$lib/components/patterns/notify';
import PdfViewer from './PdfViewer.svelte';
import { store as appStore } from '$store/renderer/store';
import { pdfPreviewSaga } from '$store/renderer/slices/pdf-preview/sagas/pdf-preview-saga';

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMock } = await import('$store/renderer/utils/test-helpers/store-mock');
  const { createPdfStoreParts } = await import('../__tests__/pdf-test-store');
  const parts = createPdfStoreParts();
  const store = createAppStoreMock(parts);
  return { store: Object.assign(store, parts.members(store)) };
});

vi.mock('../services/read-pdf', async (original) => ({
  ...(await original<typeof import('../services/read-pdf')>()),
  readPdf: vi.fn(),
}));
vi.mock('../services/pdf-renderer', () => {
  class MockPdfWorkerError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'PdfWorkerError';
    }
  }
  return {
    loadPdfDocument: vi.fn(),
    resetPdfWorker: vi.fn(),
    PdfWorkerError: MockPdfWorkerError,
  };
});
vi.mock('../services/open-in-default-app', () => ({
  openWorkspaceFileInDefaultApp: vi.fn(),
}));
vi.mock('$lib/utils/platform-capabilities', () => ({
  hasCapability: vi.fn(() => true),
}));
vi.mock('$lib/components/patterns/notify', () => ({
  notify: {
    error: vi.fn(),
    info: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
  },
}));
const read = vi.mocked(readPdf);
const load = vi.mocked(loadPdfDocument);
const resetWorker = vi.mocked(resetPdfWorker);
const openDefaultApp = vi.mocked(openWorkspaceFileInDefaultApp);
const checkCapability = vi.mocked(hasCapability);
let stop: () => void;
beforeEach(() => {
  vi.resetAllMocks();
  checkCapability.mockReturnValue(true);
  openDefaultApp.mockResolvedValue({ success: true, data: { filePath: '/tmp/report.pdf' } });
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => `blob:${crypto.randomUUID()}`),
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
  appStore.init();
  stop = appStore.runSaga(pdfPreviewSaga);
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  stop();
});

function loadingTask(promise: Promise<unknown>) {
  const destroy = vi.fn().mockResolvedValue(undefined);
  load.mockReturnValue({ promise, destroy } as unknown as ReturnType<typeof loadPdfDocument>);
  return destroy;
}

function document() {
  const cancel = vi.fn();
  const renderPage = vi.fn(() => ({ promise: Promise.resolve(), cancel }));
  const getPage = vi.fn().mockResolvedValue({
    getViewport: () => ({ width: 300, height: 200 }),
    render: renderPage,
    cleanup: vi.fn(),
  });
  return { numPages: 2, getPage, cancel, renderPage };
}

describe('PDF viewer lifecycle', () => {
  it.each(['missing', 'large', 'load'] as const)(
    'shows %s failures and retries the binary read',
    async (reason) => {
      read.mockRejectedValue(new PdfReadError(reason));
      render(PdfViewer, { workspaceId: 'ws', filePath: 'report.pdf' });
      await screen.findByRole('alert');
      expect(load).not.toHaveBeenCalled();
      await fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    },
  );

  it.each(['PasswordException', 'InvalidPDFException'])(
    'reports renderer rejection %s',
    async (name) => {
      read.mockResolvedValue(new Uint8Array([0]));
      load.mockImplementation(
        () =>
          ({
            promise: Promise.reject(Object.assign(new Error('invalid'), { name })),
            destroy: vi.fn().mockResolvedValue(undefined),
          }) as unknown as ReturnType<typeof loadPdfDocument>,
      );
      render(PdfViewer, { workspaceId: 'ws', filePath: 'report.pdf' });
      await screen.findByRole('alert');
      expect(screen.queryByRole('img')).toBeNull();
    },
  );

  it('aborts a pending read on close and ignores its late response', async () => {
    let finish!: (bytes: Uint8Array<ArrayBuffer>) => void;
    read.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const view = render(PdfViewer, { workspaceId: 'ws', filePath: 'report.pdf' });
    await waitFor(() => expect(read).toHaveBeenCalledOnce());
    view.unmount();
    expect(read.mock.calls[0][2].aborted).toBe(true);
    finish(new Uint8Array([1]));
    await Promise.resolve();
    await Promise.resolve();
    expect(load).not.toHaveBeenCalled();
  });

  it('destroys the old document and resets navigation when switching workspace/path', async () => {
    read.mockResolvedValue(new Uint8Array([1]));
    const first = document();
    const destroy = loadingTask(Promise.resolve(first));
    const view = render(PdfViewer, { workspaceId: 'local', filePath: 'first.pdf' });
    await waitFor(() => expect(first.renderPage).toHaveBeenCalled());
    await fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(first.getPage).toHaveBeenLastCalledWith(2));
    const second = document();
    const destroySecond = loadingTask(Promise.resolve(second));
    await view.rerender({ workspaceId: 'remote', filePath: 'second.pdf' });
    await waitFor(() => expect(second.getPage).toHaveBeenCalledWith(1));
    expect(destroy).toHaveBeenCalledOnce();
    expect(first.cancel).toHaveBeenCalled();
    expect(read.mock.calls[1].slice(0, 2)).toEqual(['remote', 'second.pdf']);
    view.unmount();
    expect(destroySecond).toHaveBeenCalledOnce();
    expect(second.cancel).toHaveBeenCalled();
  });
});

function pageResource(renderPromise = Promise.resolve()) {
  return {
    getViewport: () => ({ width: 300, height: 200 }),
    render: vi.fn(() => ({ promise: renderPromise, cancel: vi.fn() })),
    cleanup: vi.fn(),
  };
}

describe('retired PDF page resources', () => {
  beforeEach(() => read.mockResolvedValue(new Uint8Array([1])));

  it('cleans a completed page on navigation and can render it again when returning', async () => {
    const pages = [pageResource(), pageResource()];
    loadingTask(
      Promise.resolve({ numPages: 2, getPage: (n: number) => Promise.resolve(pages[n - 1]) }),
    );
    render(PdfViewer, { workspaceId: 'ws', filePath: 'report.pdf' });
    await waitFor(() => expect(pages[0].render).toHaveBeenCalledOnce());
    await fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(pages[0].cleanup).toHaveBeenCalledOnce());
    await waitFor(() => expect(pages[1].render).toHaveBeenCalledOnce());
    await fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
    await waitFor(() => expect(pages[1].cleanup).toHaveBeenCalledOnce());
    await waitFor(() => expect(pages[0].render).toHaveBeenCalledTimes(2));
  });

  it('waits for a cancelled render to settle before releasing its page', async () => {
    let finish!: () => void;
    const first = pageResource(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const second = pageResource();
    loadingTask(
      Promise.resolve({
        numPages: 2,
        getPage: (n: number) => Promise.resolve(n === 1 ? first : second),
      }),
    );
    render(PdfViewer, { workspaceId: 'ws', filePath: 'report.pdf' });
    await waitFor(() => expect(first.render).toHaveBeenCalledOnce());
    const task = first.render.mock.results[0].value;
    await fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(task.cancel).toHaveBeenCalledOnce();
    expect(first.cleanup).not.toHaveBeenCalled();
    finish();
    await waitFor(() => expect(first.cleanup).toHaveBeenCalledOnce());
  });

  it('releases a page whose getPage resolves after the view closes', async () => {
    let finish!: (page: ReturnType<typeof pageResource>) => void;
    const getPage = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    loadingTask(Promise.resolve({ numPages: 1, getPage }));
    const view = render(PdfViewer, { workspaceId: 'ws', filePath: 'report.pdf' });
    await waitFor(() => expect(getPage).toHaveBeenCalledOnce());
    view.unmount();
    const page = pageResource();
    finish(page);
    await waitFor(() => expect(page.cleanup).toHaveBeenCalledOnce());
    expect(page.render).not.toHaveBeenCalled();
  });

  it('keeps a cached page alive while a newer zoom render still uses it', async () => {
    let finishOld!: () => void;
    const page = pageResource();
    page.render.mockReturnValueOnce({
      promise: new Promise((resolve) => {
        finishOld = resolve;
      }),
      cancel: vi.fn(),
    });
    loadingTask(Promise.resolve({ numPages: 1, getPage: () => Promise.resolve(page) }));
    const view = render(PdfViewer, { workspaceId: 'ws', filePath: 'report.pdf' });
    await waitFor(() => expect(page.render).toHaveBeenCalledOnce());
    await fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    await waitFor(() => expect(page.render).toHaveBeenCalledTimes(2));
    finishOld();
    await Promise.resolve();
    await Promise.resolve();
    expect(page.cleanup).not.toHaveBeenCalled();
    view.unmount();
    await waitFor(() => expect(page.cleanup).toHaveBeenCalledOnce());
  });
});

describe('PDF viewer recovery, timeout, logging, and open-in-default-app', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it('automatically resets the worker and recovers when the first pdf.js load fails', async () => {
    read.mockResolvedValue(new Uint8Array([37, 80, 68, 70]));
    const firstDestroy = vi.fn().mockResolvedValue(undefined);
    const secondDestroy = vi.fn().mockResolvedValue(undefined);
    const recoveredDoc = document();

    load
      .mockReturnValueOnce({
        promise: Promise.reject(new PdfWorkerError('Worker crashed during init')),
        destroy: firstDestroy,
      } as unknown as ReturnType<typeof loadPdfDocument>)
      .mockReturnValueOnce({
        promise: Promise.resolve(recoveredDoc),
        destroy: secondDestroy,
      } as unknown as ReturnType<typeof loadPdfDocument>);

    render(PdfViewer, { workspaceId: 'ws', filePath: 'docs/report.pdf' });

    await waitFor(() => expect(recoveredDoc.renderPage).toHaveBeenCalledOnce());
    expect(load).toHaveBeenCalledTimes(2);
    expect(firstDestroy).toHaveBeenCalledOnce();
    expect(resetWorker).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('[PdfViewer]'), expect.anything());
  });

  it('shows error state with Retry and Open in default app and logs when load still fails after auto-recovery', async () => {
    read.mockResolvedValue(new Uint8Array([37, 80, 68, 70]));
    load.mockImplementation(
      () =>
        ({
          promise: Promise.reject(new PdfWorkerError('Worker failed')),
          destroy: vi.fn().mockResolvedValue(undefined),
        }) as unknown as ReturnType<typeof loadPdfDocument>,
    );

    render(PdfViewer, { workspaceId: 'ws', filePath: 'docs/report.pdf' });

    await screen.findByRole('alert');
    expect(load).toHaveBeenCalledTimes(2);
    expect(resetWorker).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open in default app' })).toBeTruthy();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[PdfViewer]'),
      expect.anything(),
    );
  });

  it('auto-recovers from a stalled pdf.js load that times out', async () => {
    vi.useFakeTimers();
    read.mockResolvedValue(new Uint8Array([37, 80, 68, 70]));
    const stalledDestroy = vi.fn().mockResolvedValue(undefined);
    const recoveredDoc = document();

    load
      .mockReturnValueOnce({
        promise: new Promise(() => {}),
        destroy: stalledDestroy,
      } as unknown as ReturnType<typeof loadPdfDocument>)
      .mockReturnValueOnce({
        promise: Promise.resolve(recoveredDoc),
        destroy: vi.fn().mockResolvedValue(undefined),
      } as unknown as ReturnType<typeof loadPdfDocument>);

    render(PdfViewer, { workspaceId: 'ws', filePath: 'docs/stalled.pdf', loadTimeoutMs: 500 });

    await vi.advanceTimersByTimeAsync(10);
    expect(load).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(500);
    await vi.advanceTimersByTimeAsync(10);

    expect(stalledDestroy).toHaveBeenCalledOnce();
    expect(resetWorker).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledTimes(2);
    expect(recoveredDoc.renderPage).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('[PdfViewer]'), expect.anything());
  });

  it('shows a timeout error with Retry and Open in default app and logs when load stalls even after auto-recovery', async () => {
    vi.useFakeTimers();
    read.mockResolvedValue(new Uint8Array([37, 80, 68, 70]));
    load.mockImplementation(
      () =>
        ({
          promise: new Promise(() => {}),
          destroy: vi.fn().mockResolvedValue(undefined),
        }) as unknown as ReturnType<typeof loadPdfDocument>,
    );

    render(PdfViewer, { workspaceId: 'ws', filePath: 'docs/hung.pdf', loadTimeoutMs: 500 });

    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(500);
    await vi.advanceTimersByTimeAsync(500);
    await vi.advanceTimersByTimeAsync(10);

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('timed out');
    expect(load).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open in default app' })).toBeTruthy();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[PdfViewer]'),
      expect.anything(),
    );

    // Manual Retry resets worker and tries a fresh read + load
    const recoveredDoc = document();
    load.mockReturnValueOnce({
      promise: Promise.resolve(recoveredDoc),
      destroy: vi.fn().mockResolvedValue(undefined),
    } as unknown as ReturnType<typeof loadPdfDocument>);

    await fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await vi.advanceTimersByTimeAsync(10);

    expect(recoveredDoc.renderPage).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('recovers automatically when page rendering stalls and surfaces timeout if it stalls again', async () => {
    vi.useFakeTimers();
    read.mockResolvedValue(new Uint8Array([37, 80, 68, 70]));
    const stalledPage = pageResource(new Promise(() => {}));
    const stalledDoc = { numPages: 1, getPage: vi.fn().mockResolvedValue(stalledPage) };
    const recoveredDoc = document();

    load
      .mockReturnValueOnce({
        promise: Promise.resolve(stalledDoc),
        destroy: vi.fn().mockResolvedValue(undefined),
      } as unknown as ReturnType<typeof loadPdfDocument>)
      .mockReturnValueOnce({
        promise: Promise.resolve(recoveredDoc),
        destroy: vi.fn().mockResolvedValue(undefined),
      } as unknown as ReturnType<typeof loadPdfDocument>);

    render(PdfViewer, {
      workspaceId: 'ws',
      filePath: 'docs/render-stall.pdf',
      renderTimeoutMs: 400,
    });

    await vi.advanceTimersByTimeAsync(10);
    expect(stalledPage.render).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(400);
    await vi.advanceTimersByTimeAsync(10);

    expect(resetWorker).toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(2);
    expect(recoveredDoc.renderPage).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('recovers immediately on the next page turn when a worker crash was latched while idle', async () => {
    vi.useFakeTimers();
    read.mockResolvedValue(new Uint8Array([37, 80, 68, 70]));
    const firstDoc = document();
    let latchedError: Error | null = null;
    const listeners = new Set<(err: Error) => void>();
    const recoveredDoc = document();

    load
      .mockReturnValueOnce({
        promise: Promise.resolve(firstDoc),
        destroy: vi.fn().mockResolvedValue(undefined),
        onWorkerError: (listener: (err: Error) => void) => {
          if (latchedError) {
            listener(latchedError);
            return () => {};
          }
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      } as unknown as ReturnType<typeof loadPdfDocument>)
      .mockReturnValueOnce({
        promise: Promise.resolve(recoveredDoc),
        destroy: vi.fn().mockResolvedValue(undefined),
      } as unknown as ReturnType<typeof loadPdfDocument>);

    render(PdfViewer, {
      workspaceId: 'ws',
      filePath: 'docs/idle-crash.pdf',
      renderTimeoutMs: 15_000,
    });

    await vi.advanceTimersByTimeAsync(10);
    expect(firstDoc.renderPage).toHaveBeenCalledOnce();
    expect(listeners.size).toBe(0);

    // Worker crashes while idle between page turns
    latchedError = new PdfWorkerError('Worker died while idle');
    firstDoc.getPage.mockReturnValueOnce(new Promise(() => {}));

    await fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    // Only advance 10ms — well below the 15s renderTimeoutMs
    await vi.advanceTimersByTimeAsync(10);

    expect(resetWorker).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledTimes(2);
    expect(recoveredDoc.renderPage).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('times out and logs if the binary preview read stalls without settling', async () => {
    vi.useFakeTimers();
    read.mockReturnValue(new Promise(() => {}));

    render(PdfViewer, {
      workspaceId: 'ws',
      filePath: 'docs/stalled-read.pdf',
      readTimeoutMs: 600,
    });

    await vi.advanceTimersByTimeAsync(600);
    await vi.advanceTimersByTimeAsync(600);
    await vi.advanceTimersByTimeAsync(10);

    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('alert').textContent).toContain('timed out');
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[PdfViewer]'),
      expect.anything(),
    );
  });

  it('opens the PDF in the default app from the error state and reports failures via toast', async () => {
    read.mockResolvedValue(new Uint8Array([37, 80, 68, 70]));
    load.mockImplementation(
      () =>
        ({
          promise: Promise.reject(
            Object.assign(new Error('invalid'), { name: 'InvalidPDFException' }),
          ),
          destroy: vi.fn().mockResolvedValue(undefined),
        }) as unknown as ReturnType<typeof loadPdfDocument>,
    );

    render(PdfViewer, {
      workspaceId: 'ws-1',
      filePath: 'm1-abc.pdf',
      assetId: 'm1-abc.pdf',
      fileName: 'Quarterly Report.pdf',
    });

    await screen.findByRole('alert');
    // InvalidPDFException is deterministic and must not auto-retry
    expect(load).toHaveBeenCalledTimes(1);

    await fireEvent.click(screen.getByRole('button', { name: 'Open in default app' }));
    await waitFor(() =>
      expect(openDefaultApp).toHaveBeenCalledWith({
        workspaceId: 'ws-1',
        path: undefined,
        assetId: 'm1-abc.pdf',
        gitRootId: undefined,
        fileName: 'Quarterly Report.pdf',
      }),
    );

    openDefaultApp.mockResolvedValueOnce({
      success: false,
      error: { code: 'OPEN_IN_DEFAULT_APP_FAILED', message: 'No PDF viewer installed' },
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Open in default app' }));
    await waitFor(() => expect(notify.error).toHaveBeenCalledWith('No PDF viewer installed'));
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[PdfPreviewSaga]'),
      expect.anything(),
    );
  });

  it('hides Open in default app when systemFileManager capability is unavailable or file is missing', async () => {
    checkCapability.mockReturnValue(false);
    read.mockRejectedValue(new PdfReadError('load'));
    const first = render(PdfViewer, { workspaceId: 'ws', filePath: 'report.pdf' });
    await screen.findByRole('alert');
    expect(screen.queryByRole('button', { name: 'Open in default app' })).toBeNull();
    first.unmount();

    checkCapability.mockReturnValue(true);
    read.mockRejectedValue(new PdfReadError('missing'));
    render(PdfViewer, { workspaceId: 'ws', filePath: 'missing.pdf' });
    await screen.findByRole('alert');
    expect(screen.queryByRole('button', { name: 'Open in default app' })).toBeNull();
  });

  it('renders a toolbar Print button when onPrint is provided and disables it while printing', async () => {
    read.mockResolvedValue(new Uint8Array([37, 80, 68, 70]));
    load.mockImplementation(
      () =>
        ({
          promise: Promise.resolve(document()),
          destroy: vi.fn().mockResolvedValue(undefined),
        }) as unknown as ReturnType<typeof loadPdfDocument>,
    );
    const onPrint = vi.fn();
    const first = render(PdfViewer, {
      workspaceId: 'ws',
      filePath: 'report.pdf',
      onPrint,
      printing: false,
    });

    const button = await screen.findByRole<HTMLButtonElement>('button', { name: 'Print' });
    expect(button.disabled).toBe(false);
    await fireEvent.click(button);
    expect(onPrint).toHaveBeenCalledTimes(1);
    first.unmount();

    render(PdfViewer, {
      workspaceId: 'ws',
      filePath: 'report.pdf',
      onPrint,
      printing: true,
    });
    const disabledButton = await screen.findByRole<HTMLButtonElement>('button', { name: 'Print' });
    expect(disabledButton.disabled).toBe(true);
  });
});
