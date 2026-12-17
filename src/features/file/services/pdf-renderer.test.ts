import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getDocument: vi.fn(),
  pdfWorkerInstances: [] as Array<{ port: unknown; destroy: ReturnType<typeof vi.fn> }>,
  globalWorkerOptions: {
    workerSrc: '',
    workerPort: null as Worker | null,
  },
}));

vi.mock('pdfjs-dist', () => {
  class FakePDFWorker {
    port: unknown;
    destroy = vi.fn();
    constructor(params?: { port?: unknown }) {
      this.port = params?.port ?? null;
      mocks.pdfWorkerInstances.push(this);
    }
    static create(params?: { port?: unknown }) {
      return new FakePDFWorker(params);
    }
  }
  return {
    getDocument: mocks.getDocument,
    GlobalWorkerOptions: mocks.globalWorkerOptions,
    PDFWorker: FakePDFWorker,
  };
});

vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({
  default: '/app/immutable/assets/pdf.worker.min.test.mjs',
}));

import { loadPdfDocument, PdfWorkerError, resetPdfWorker } from './pdf-renderer';

class FakeWebWorker extends EventTarget {
  static instances: FakeWebWorker[] = [];
  readonly url: string;
  readonly options: WorkerOptions | undefined;
  readonly terminate = vi.fn();

  constructor(url: string | URL, options?: WorkerOptions) {
    super();
    this.url = String(url);
    this.options = options;
    FakeWebWorker.instances.push(this);
  }

  emitError(message: string) {
    const event = new Event('error') as Event & { message?: string };
    event.message = message;
    this.dispatchEvent(event);
  }

  emitMessageError() {
    this.dispatchEvent(new Event('messageerror'));
  }
}

describe('pdf-renderer worker lifecycle and recovery', () => {
  const originalWorker = globalThis.Worker;
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    FakeWebWorker.instances = [];
    mocks.pdfWorkerInstances.length = 0;
    mocks.globalWorkerOptions.workerSrc = '';
    mocks.globalWorkerOptions.workerPort = null;
    Object.defineProperty(globalThis, 'Worker', {
      configurable: true,
      writable: true,
      value: FakeWebWorker,
    });
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    errorSpy.mockRestore();
    warnSpy.mockRestore();
    Object.defineProperty(globalThis, 'Worker', {
      configurable: true,
      writable: true,
      value: originalWorker,
    });
  });

  it('spawns a dedicated module Web Worker per load and tears it down on destroy even if pdf.js destroy stalls', async () => {
    const neverEndingDestroy = vi.fn(() => new Promise<void>(() => {}));
    const doc = { numPages: 1 };
    mocks.getDocument.mockReturnValue({
      promise: Promise.resolve(doc),
      destroy: neverEndingDestroy,
    });

    const handle = loadPdfDocument('blob:first');
    expect(FakeWebWorker.instances).toHaveLength(1);
    expect(FakeWebWorker.instances[0].options).toEqual({ type: 'module' });
    expect(mocks.pdfWorkerInstances).toHaveLength(1);
    expect(mocks.pdfWorkerInstances[0].port).toBe(FakeWebWorker.instances[0]);
    expect(mocks.getDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'blob:first',
        worker: mocks.pdfWorkerInstances[0],
        useWorkerFetch: false,
        stopAtErrors: true,
      }),
    );
    expect(await handle.promise).toBe(doc);

    await handle.destroy();
    expect(FakeWebWorker.instances[0].terminate).toHaveBeenCalledOnce();
    expect(mocks.pdfWorkerInstances[0].destroy).toHaveBeenCalledOnce();
    expect(neverEndingDestroy).toHaveBeenCalledOnce();
  });

  it('rejects immediately, terminates the worker, and logs when the worker emits an error', async () => {
    mocks.getDocument.mockReturnValue({
      promise: new Promise(() => {}),
      destroy: vi.fn().mockResolvedValue(undefined),
    });

    const handle = loadPdfDocument('blob:broken');
    const postLoadListener = vi.fn();
    handle.onWorkerError?.(postLoadListener);

    FakeWebWorker.instances[0].emitError('Failed to fetch pdf.worker.min.mjs');

    await expect(handle.promise).rejects.toBeInstanceOf(PdfWorkerError);
    expect(FakeWebWorker.instances[0].terminate).toHaveBeenCalledOnce();
    expect(mocks.pdfWorkerInstances[0].destroy).toHaveBeenCalledOnce();
    expect(postLoadListener).toHaveBeenCalledOnce();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[PdfRenderer]'),
      expect.anything(),
    );
  });

  it('notifies post-load listeners if the worker crashes after the document resolved', async () => {
    const doc = { numPages: 3 };
    mocks.getDocument.mockReturnValue({
      promise: Promise.resolve(doc),
      destroy: vi.fn().mockResolvedValue(undefined),
    });

    const handle = loadPdfDocument('blob:resolved');
    expect(await handle.promise).toBe(doc);

    const listener = vi.fn();
    handle.onWorkerError?.(listener);

    FakeWebWorker.instances[0].emitMessageError();

    expect(listener).toHaveBeenCalledOnce();
    expect(listener.mock.calls[0][0]).toBeInstanceOf(PdfWorkerError);
    expect(FakeWebWorker.instances[0].terminate).toHaveBeenCalledOnce();
  });

  it('resets global worker options and logs when resetPdfWorker is called', () => {
    mocks.globalWorkerOptions.workerPort = {} as Worker;
    mocks.globalWorkerOptions.workerSrc = 'stale';

    resetPdfWorker();

    expect(mocks.globalWorkerOptions.workerPort).toBeNull();
    expect(mocks.globalWorkerOptions.workerSrc).toContain('pdf.worker.min.test.mjs');
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[PdfRenderer]'),
      expect.anything(),
    );
  });

  it('falls back cleanly when Web Worker construction is unavailable', async () => {
    Object.defineProperty(globalThis, 'Worker', {
      configurable: true,
      writable: true,
      value: undefined,
    });
    const doc = { numPages: 1 };
    mocks.getDocument.mockReturnValue({
      promise: Promise.resolve(doc),
      destroy: vi.fn().mockResolvedValue(undefined),
    });

    const handle = loadPdfDocument('blob:fallback');
    expect(await handle.promise).toBe(doc);
    expect(mocks.pdfWorkerInstances).toHaveLength(0);
    expect(mocks.getDocument).toHaveBeenCalledWith(
      expect.not.objectContaining({ worker: expect.anything() }),
    );
  });
});
