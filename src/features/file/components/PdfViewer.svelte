<script lang="ts">
  import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
  import Fa from 'svelte-fa';
  import { faPrint } from '@fortawesome/free-solid-svg-icons';
  import { Button } from '$lib/components/ui/button';
  import { formatInteger, formatNumber } from '$lib/i18n/format';
  import { m } from '$shared/paraglide/messages.js';
  import { LoadingState, ErrorState } from '$lib/components/patterns/screen';
  import { createLogger } from '$lib/utils/client-logger';
  import { hasCapability } from '$lib/utils/platform-capabilities';
  import { store as appStore } from '$store/renderer/store';
  import { selectPdfPreview } from '$store/renderer/slices/pdf-preview/pdf-preview-selectors';
  import {
    pdfPreviewRequested,
    pdfPreviewReleased,
    pdfOpenInDefaultAppRequested,
  } from '$store/renderer/slices/pdf-preview/pdf-preview-slice';
  import type { PdfDocumentHandle } from '../services/pdf-renderer';

  const logger = createLogger('PdfViewer');
  const DEFAULT_READ_TIMEOUT_MS = 30_000;
  const DEFAULT_LOAD_TIMEOUT_MS = 15_000;
  const DEFAULT_RENDER_TIMEOUT_MS = 15_000;

  type PdfViewerError = 'missing' | 'large' | 'load' | 'invalid' | 'password' | 'timeout';

  class PdfLoadTimeoutError extends Error {
    readonly stage: 'read' | 'document' | 'render';
    readonly timeoutMs: number;
    constructor(stage: 'read' | 'document' | 'render', timeoutMs: number) {
      super(`PDF ${stage} timed out after ${timeoutMs}ms`);
      this.name = 'PdfLoadTimeoutError';
      this.stage = stage;
      this.timeoutMs = timeoutMs;
    }
  }

  function isWorkerError(cause: unknown): boolean {
    return cause instanceof Error && cause.name === 'PdfWorkerError';
  }

  function errorSummary(cause: unknown): string {
    return cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
  }

  function withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    stage: 'document' | 'render',
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new PdfLoadTimeoutError(stage, timeoutMs));
      }, timeoutMs);
      promise.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (reason) => {
          clearTimeout(timer);
          reject(reason);
        },
      );
    });
  }

  let {
    workspaceId,
    filePath,
    gitRootId,
    assetId,
    fileName,
    onPrint,
    printing = false,
    readTimeoutMs = DEFAULT_READ_TIMEOUT_MS,
    loadTimeoutMs = DEFAULT_LOAD_TIMEOUT_MS,
    renderTimeoutMs = DEFAULT_RENDER_TIMEOUT_MS,
  }: {
    workspaceId: string;
    filePath: string;
    gitRootId?: string;
    assetId?: string;
    fileName?: string;
    onPrint?: () => void;
    printing?: boolean;
    readTimeoutMs?: number;
    loadTimeoutMs?: number;
    renderTimeoutMs?: number;
  } = $props();

  const viewId = crypto.randomUUID();
  const preview = selectPdfPreview(viewId);
  const pageUsers = new WeakMap<PDFPageProxy, number>();
  let pdf = $state.raw<PDFDocumentProxy | null>(null);
  let activeHandle = $state.raw<PdfDocumentHandle | null>(null);
  let canvas = $state<HTMLCanvasElement>();
  let pageNumber = $state(1);
  let scale = $state(1);
  let loading = $state(true);
  let rendering = $state(false);
  let error = $state<PdfViewerError | null>(null);
  let retry = $state(0);
  let readRetry = $state(0);
  let documentReload = $state(0);
  let lastLoadKey = '';
  let readAutoRetried = false;
  let renderAutoRecovered = false;
  let rendererModule: typeof import('../services/pdf-renderer') | null = null;

  const previewUrl = $derived($preview?.url ?? null);
  const previewError = $derived($preview?.error ?? null);
  const previewStatus = $derived($preview?.status ?? null);
  const openingDefaultApp = $derived(Boolean($preview?.openingDefaultApp));
  const shownError = $derived<PdfViewerError | null>(previewError ?? error);
  const canOpenInDefaultApp = $derived(
    hasCapability('systemFileManager') && shownError !== 'missing',
  );
  const errorMessage = $derived(
    shownError === 'missing'
      ? m.file_pdf_missing_error()
      : shownError === 'large'
        ? m.file_pdf_large_error()
        : shownError === 'invalid'
          ? m.file_pdf_invalid_error()
          : shownError === 'password'
            ? m.file_pdf_password_error()
            : shownError === 'timeout'
              ? m.file_pdf_timeout_error()
              : m.file_pdf_load_error(),
  );

  function handleRetry() {
    rendererModule?.resetPdfWorker();
    error = null;
    loading = true;
    readAutoRetried = false;
    renderAutoRecovered = false;
    retry++;
  }

  function handleOpenInDefaultApp() {
    if (openingDefaultApp) return;
    appStore.dispatch(
      pdfOpenInDefaultAppRequested(viewId, workspaceId, filePath, {
        assetId,
        gitRootId,
        fileName: fileName || filePath,
      }),
    );
  }

  $effect(() => {
    const wsId = workspaceId;
    const path = filePath;
    const rootId = gitRootId;
    const asset = assetId;
    const loadKey = `${wsId}\0${path}\0${rootId ?? ''}\0${asset ?? ''}\0${retry}`;
    if (loadKey !== lastLoadKey) {
      lastLoadKey = loadKey;
      readAutoRetried = false;
      renderAutoRecovered = false;
      error = null;
      loading = true;
    }
    void readRetry;
    const requestId = crypto.randomUUID();
    const previewOptions =
      rootId || asset
        ? {
            ...(rootId ? { gitRootId: rootId } : {}),
            ...(asset ? { assetId: asset } : {}),
          }
        : undefined;
    appStore.dispatch(
      pdfPreviewRequested(
        viewId,
        requestId,
        wsId,
        path,
        ...(previewOptions ? [previewOptions] : []),
      ),
    );
    return () => {
      appStore.dispatch(pdfPreviewReleased(viewId, requestId));
    };
  });

  // Watchdog for stalled binary preview reads so a dropped transport never leaves a blank panel.
  $effect(() => {
    const wsId = workspaceId;
    const path = filePath;
    const asset = assetId;
    const timeoutMs = readTimeoutMs;
    const hasUrl = Boolean(previewUrl);
    const hasPreviewError = Boolean(previewError);
    const hasLocalError = Boolean(error);
    void retry;
    void readRetry;
    if (hasUrl || hasPreviewError || hasLocalError) return;
    const timer = setTimeout(() => {
      if (!readAutoRetried) {
        readAutoRetried = true;
        logger.warn('PDF binary read timed out; retrying automatically', {
          workspaceId: wsId,
          filePath: path,
          assetId: asset,
          stage: 'read',
          timeoutMs,
        });
        readRetry++;
        return;
      }
      logger.error('PDF binary read timed out after automatic retry', undefined, {
        workspaceId: wsId,
        filePath: path,
        assetId: asset,
        stage: 'read',
        timeoutMs,
      });
      error = 'timeout';
      loading = false;
    }, timeoutMs);
    return () => clearTimeout(timer);
  });

  $effect(() => {
    const url = previewUrl;
    const wsId = workspaceId;
    const path = filePath;
    const asset = assetId;
    const timeoutMs = loadTimeoutMs;
    void documentReload;
    let cancelled = false;
    let task: PdfDocumentHandle | undefined;
    pdf = null;
    activeHandle = null;
    pageNumber = 1;
    scale = 1;
    if (!url) {
      if (!error && !previewError) {
        loading = true;
      }
      return;
    }
    error = null;
    loading = true;
    void (async () => {
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          let loadedModule: typeof import('../services/pdf-renderer') | undefined;
          try {
            loadedModule = await withTimeout(
              import('../services/pdf-renderer'),
              timeoutMs,
              'document',
            );
            rendererModule = loadedModule;
            if (cancelled) return;
            task = loadedModule.loadPdfDocument(url);
            const document = await withTimeout(task.promise, timeoutMs, 'document');
            if (cancelled) return;
            activeHandle = task;
            pdf = document;
            return;
          } catch (cause) {
            if (cancelled) return;
            const failedTask = task;
            task = undefined;
            void failedTask?.destroy();

            if (cause instanceof Error && cause.name === 'PasswordException') {
              logger.warn('PDF document requires a password', {
                workspaceId: wsId,
                filePath: path,
                assetId: asset,
                errorName: cause.name,
              });
              error = 'password';
              return;
            }
            if (cause instanceof Error && cause.name === 'InvalidPDFException') {
              logger.warn('PDF document is invalid or unsupported', {
                workspaceId: wsId,
                filePath: path,
                assetId: asset,
                errorName: cause.name,
                message: cause.message,
              });
              error = 'invalid';
              return;
            }

            const timedOut = cause instanceof PdfLoadTimeoutError;
            const kind: PdfViewerError = timedOut ? 'timeout' : 'load';
            if (attempt === 0) {
              logger.warn('PDF document load failed; resetting worker and retrying automatically', {
                workspaceId: wsId,
                filePath: path,
                assetId: asset,
                stage: 'document',
                reason: kind,
                timedOut,
                timeoutMs: timedOut ? timeoutMs : undefined,
                attempt: 1,
                error: errorSummary(cause),
              });
              loadedModule?.resetPdfWorker();
              continue;
            }

            logger.error('PDF document load failed after automatic recovery', cause, {
              workspaceId: wsId,
              filePath: path,
              assetId: asset,
              stage: 'document',
              reason: kind,
              timedOut,
              timeoutMs: timedOut ? timeoutMs : undefined,
              attempt: 2,
            });
            loadedModule?.resetPdfWorker();
            error = kind;
            return;
          }
        }
      } finally {
        if (!cancelled) loading = false;
      }
    })();
    return () => {
      cancelled = true;
      void task?.destroy();
    };
  });

  $effect(() => {
    const document = pdf;
    const handle = activeHandle;
    const target = canvas;
    const number = pageNumber;
    const zoom = scale;
    const wsId = workspaceId;
    const path = filePath;
    const asset = assetId;
    const timeoutMs = renderTimeoutMs;
    if (!document || !target) return;
    let cancelled = false;
    let renderTask: RenderTask | undefined;
    let page: PDFPageProxy | undefined;
    const releasePage = () => {
      if (!page) return;
      const remaining = (pageUsers.get(page) ?? 1) - 1;
      if (remaining) pageUsers.set(page, remaining);
      else {
        pageUsers.delete(page);
        page.cleanup();
      }
      page = undefined;
    };
    let crashedError: Error | null = null;
    let rejectOnWorkerError: ((error: Error) => void) | undefined;
    const workerCrashPromise = new Promise<never>((_resolve, reject) => {
      rejectOnWorkerError = reject;
    });
    workerCrashPromise.catch(() => {});
    const unsubscribeWorkerError = handle?.onWorkerError?.((workerErr) => {
      crashedError = workerErr;
      rejectOnWorkerError?.(workerErr);
    });

    rendering = true;
    void (async () => {
      try {
        if (crashedError) throw crashedError;
        page = await withTimeout(
          Promise.race([document.getPage(number), workerCrashPromise]),
          timeoutMs,
          'render',
        );
        // A zoom or late getPage may share PDF.js's cached proxy with a newer effect.
        pageUsers.set(page, (pageUsers.get(page) ?? 0) + 1);
        if (cancelled) {
          releasePage();
          return;
        }
        const viewport = page.getViewport({ scale: zoom });
        // Bound canvas memory for unusually large pages while keeping CSS zoom.
        const density = Math.min(
          window.devicePixelRatio || 1,
          2,
          Math.sqrt(16_000_000 / (viewport.width * viewport.height)),
        );
        target.width = Math.ceil(viewport.width * density);
        target.height = Math.ceil(viewport.height * density);
        target.style.width = `${viewport.width}px`;
        target.style.height = `${viewport.height}px`;
        renderTask = page.render({
          canvas: target,
          viewport,
          transform: [density, 0, 0, density, 0, 0],
        });
        await withTimeout(
          Promise.race([renderTask.promise, workerCrashPromise]),
          timeoutMs,
          'render',
        );
      } catch (cause) {
        if (cancelled) return;
        if (cause instanceof Error && cause.name === 'RenderingCancelledException') return;

        const timedOut = cause instanceof PdfLoadTimeoutError;
        const workerCrashed = isWorkerError(cause);
        if ((timedOut || workerCrashed) && !renderAutoRecovered) {
          renderAutoRecovered = true;
          logger.warn(
            'PDF page render stalled or worker crashed; resetting worker and reloading document',
            {
              workspaceId: wsId,
              filePath: path,
              assetId: asset,
              pageNumber: number,
              stage: 'render',
              timedOut,
              timeoutMs: timedOut ? timeoutMs : undefined,
              error: errorSummary(cause),
            },
          );
          rendererModule?.resetPdfWorker();
          documentReload++;
          return;
        }

        logger.error('PDF page render failed', cause, {
          workspaceId: wsId,
          filePath: path,
          assetId: asset,
          pageNumber: number,
          stage: 'render',
          timedOut,
          timeoutMs: timedOut ? timeoutMs : undefined,
        });
        error = timedOut ? 'timeout' : workerCrashed ? 'load' : 'invalid';
      } finally {
        unsubscribeWorkerError?.();
        if (!cancelled) rendering = false;
      }
    })();
    return () => {
      cancelled = true;
      unsubscribeWorkerError?.();
      renderTask?.cancel();
      // PDF.js caches decoded images beyond render completion. Release the retired
      // page only after its render settles and no newer effect is using that proxy.
      if (renderTask) void renderTask.promise.then(releasePage, releasePage);
      else releasePage();
    };
  });
</script>

{#snippet errorView(messageText: string)}
  <ErrorState onRetry={handleRetry} retryLabel={m.ui_combobox_retry_label()} class="m-auto">
    {#snippet message()}{messageText}{/snippet}
    {#snippet actions()}
      {#if canOpenInDefaultApp}
        <Button variant="secondary" loading={openingDefaultApp} onclick={handleOpenInDefaultApp}>
          {m.file_pdf_openDefaultApp_label()}
        </Button>
      {/if}
    {/snippet}
  </ErrorState>
{/snippet}

<div class="flex h-full min-h-0 flex-col" data-testid="pdf-viewer">
  {#if shownError}
    {@render errorView(errorMessage)}
  {:else if loading || previewStatus === 'loading'}
    <LoadingState label={m.file_pdf_loading_label()} count={1} class="p-4" />
  {:else if pdf}
    <div
      class="flex shrink-0 flex-wrap items-center justify-center gap-2 border-b border-border p-2"
    >
      <Button
        variant="ghost"
        size="compact"
        disabled={pageNumber <= 1}
        onclick={() => pageNumber--}
      >
        {m.file_pdf_previous_label()}
      </Button>
      <span aria-live="polite"
        >{m.file_pdf_page_label({
          page: formatInteger(pageNumber),
          total: formatInteger(pdf.numPages),
        })}</span
      >
      <Button
        variant="ghost"
        size="compact"
        disabled={pageNumber >= pdf.numPages}
        onclick={() => pageNumber++}
      >
        {m.file_pdf_next_label()}
      </Button>
      <Button
        variant="ghost"
        size="compact"
        disabled={scale <= 0.25}
        onclick={() => (scale = Math.max(0.25, scale - 0.25))}
      >
        {m.editor_fileViewer_zoomOut_tooltip()}
      </Button>
      <span>{formatNumber(scale, { style: 'percent' })}</span>
      <Button
        variant="ghost"
        size="compact"
        disabled={scale >= 3}
        onclick={() => (scale = Math.min(3, scale + 0.25))}
      >
        {m.editor_fileViewer_zoomIn_tooltip()}
      </Button>
      {#if onPrint}
        <Button
          variant="ghost"
          size="compact"
          disabled={printing}
          onclick={onPrint}
          title={m.editor_fileViewer_print_tooltip()}
          aria-label={m.editor_fileViewer_print_tooltip()}
        >
          <Fa icon={faPrint} size="sm" />
          <span>{m.editor_fileViewer_print_tooltip()}</span>
        </Button>
      {/if}
    </div>
    <div class="min-h-0 flex-1 overflow-auto p-4" aria-busy={rendering}>
      <!-- svelte-ignore a11y_no_interactive_element_to_noninteractive_role (read-only rendered document image) -->
      <canvas
        bind:this={canvas}
        class="mx-auto block"
        style:visibility={rendering ? 'hidden' : 'visible'}
        role="img"
        aria-label={m.file_pdf_canvas_ariaLabel({
          name: filePath,
          page: formatInteger(pageNumber),
        })}
      ></canvas>
    </div>
  {:else}
    {@render errorView(m.file_pdf_load_error())}
  {/if}
</div>
