import {
  getDocument,
  GlobalWorkerOptions,
  PDFWorker,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
} from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { createLogger } from '$lib/utils/client-logger';

const logger = createLogger('PdfRenderer');
const DEFAULT_DESTROY_GRACE_MS = 750;

// Vite emits these as local, hashed assets, including in the packaged app.
// No PDF content or font request goes to a third-party CDN.
const assets = import.meta.glob<string>(
  '/node_modules/pdfjs-dist/{cmaps,standard_fonts,wasm}/*.{bcmap,pfb,ttf,wasm}',
  { eager: true, query: '?url', import: 'default' },
);
const directories: Record<string, string> = {
  cMapUrl: 'cmaps',
  standardFontDataUrl: 'standard_fonts',
  wasmUrl: 'wasm',
};

class BundledPdfData {
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const url = assets[`/node_modules/pdfjs-dist/${directories[kind]}/${filename}`];
    if (!url) throw new Error('Unsupported PDF resource');
    const response = await fetch(url);
    if (!response.ok) throw new Error('Could not load PDF resource');
    return new Uint8Array(await response.arrayBuffer());
  }
}

export class PdfWorkerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PdfWorkerError';
  }
}

export interface PdfDocumentHandle {
  promise: Promise<PDFDocumentProxy>;
  destroy: () => Promise<void>;
  onWorkerError?: (listener: (error: Error) => void) => () => void;
}

function createDedicatedWebWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  try {
    const resolved =
      typeof window !== 'undefined' && window.location?.href
        ? new URL(workerUrl, window.location.href)
        : null;
    if (resolved && resolved.origin !== window.location.origin) {
      return null;
    }
    return new Worker(resolved ? resolved.href : workerUrl, { type: 'module' });
  } catch (error) {
    logger.warn('Failed to create dedicated PDF Web Worker; falling back to PDF.js default', {
      workerUrl,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * Reset shared PDF.js global worker options before a recovery attempt.
 * Each document load uses its own dedicated Web Worker, so resetting global
 * options never disrupts unrelated open PDF tabs.
 */
export function resetPdfWorker(): void {
  GlobalWorkerOptions.workerPort = null;
  GlobalWorkerOptions.workerSrc = workerUrl;
  logger.warn('Reset PDF.js worker state', { workerUrl });
}

export function loadPdfDocument(
  url: string,
  options?: { destroyGraceMs?: number },
): PdfDocumentHandle {
  const destroyGraceMs = options?.destroyGraceMs ?? DEFAULT_DESTROY_GRACE_MS;
  GlobalWorkerOptions.workerSrc = workerUrl;

  let webWorker = createDedicatedWebWorker();
  let pdfWorker: PDFWorker | null = null;
  if (webWorker) {
    try {
      // Passing a caller-owned Worker port bypasses pdf.js's sticky static
      // `#isWorkerDisabled` flag, ensuring transient worker failures never
      // permanently disable worker loading for the rest of the app session.
      pdfWorker = PDFWorker.create({ port: webWorker });
    } catch (error) {
      logger.warn('Failed to bind PDFWorker to dedicated port; falling back to default worker', {
        workerUrl,
        error: error instanceof Error ? error.message : String(error),
      });
      webWorker.terminate();
      webWorker = null;
      pdfWorker = null;
    }
  }

  const task: PDFDocumentLoadingTask = getDocument({
    url,
    ...(pdfWorker ? { worker: pdfWorker } : {}),
    BinaryDataFactory: BundledPdfData,
    useWorkerFetch: false,
    stopAtErrors: true,
  });

  if (!webWorker || !pdfWorker) {
    return {
      promise: task.promise,
      destroy: () => task.destroy().catch(() => {}),
    };
  }

  let destroyed = false;
  let settled = false;
  let workerError: PdfWorkerError | null = null;
  const workerErrorListeners = new Set<(error: Error) => void>();
  let rejectWorkerPromise!: (error: Error) => void;
  const workerFailurePromise = new Promise<never>((_resolve, reject) => {
    rejectWorkerPromise = reject;
  });
  // Prevent unhandled rejection when task.promise settles before a later worker error.
  workerFailurePromise.catch(() => {});

  const teardownWorkers = () => {
    if (webWorker) {
      webWorker.removeEventListener('error', handleWorkerError);
      webWorker.removeEventListener('messageerror', handleWorkerMessageError);
      try {
        webWorker.terminate();
      } catch {
        // Best-effort worker termination.
      }
      webWorker = null;
    }
    if (pdfWorker) {
      try {
        pdfWorker.destroy();
      } catch {
        // Best-effort PDFWorker teardown.
      }
      pdfWorker = null;
    }
  };

  const failWorker = (error: PdfWorkerError) => {
    if (destroyed || workerError) return;
    workerError = error;
    logger.error('PDF worker failed', error, { workerUrl });
    teardownWorkers();
    void task.promise.catch(() => {});
    if (!settled) {
      settled = true;
      rejectWorkerPromise(error);
    }
    for (const listener of workerErrorListeners) {
      listener(error);
    }
    workerErrorListeners.clear();
  };

  const handleWorkerError = (event: Event) => {
    const message =
      'message' in event && typeof event.message === 'string' && event.message.trim()
        ? event.message
        : 'PDF worker failed to load or crashed';
    failWorker(new PdfWorkerError(message));
  };

  const handleWorkerMessageError = () => {
    failWorker(new PdfWorkerError('PDF worker message error'));
  };

  webWorker.addEventListener('error', handleWorkerError);
  webWorker.addEventListener('messageerror', handleWorkerMessageError);

  const promise = Promise.race([
    task.promise.then(
      (doc) => {
        settled = true;
        return doc;
      },
      (err) => {
        settled = true;
        throw err;
      },
    ),
    workerFailurePromise,
  ]);

  return {
    promise,
    destroy: async () => {
      if (destroyed) return;
      destroyed = true;
      workerErrorListeners.clear();
      void task.promise.catch(() => {});
      try {
        // Let WorkerTransport.destroy() complete its "Terminate" handshake so
        // FontLoader and DOMFilterFactory release DOM/font resources on normal
        // closes, while bounding teardown with a grace timer if the worker hangs.
        if (!workerError && webWorker) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              task.destroy().catch(() => {}),
              new Promise<void>((resolve) => {
                timer = setTimeout(resolve, destroyGraceMs);
              }),
            ]);
          } finally {
            if (timer !== undefined) clearTimeout(timer);
          }
        } else {
          void task.destroy().catch(() => {});
        }
      } finally {
        teardownWorkers();
      }
    },
    onWorkerError: (listener) => {
      if (workerError) {
        listener(workerError);
        return () => {};
      }
      if (destroyed) return () => {};
      workerErrorListeners.add(listener);
      return () => {
        workerErrorListeners.delete(listener);
      };
    },
  };
}
