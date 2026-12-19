<script lang="ts" module>
  import { definePreview } from '$lib/component-catalog/preview-definition';

  interface Props {
    annotate?: boolean;
    loading?: boolean;
    brokenFavicon?: boolean;
    error?: 'connection' | 'long' | 'closed';
    showDetails?: boolean;
    /** A workspace guest's service preview refusal from `browser:resolve-url`. */
    guestRefusal?: 'not-shared' | 'host-update';
  }

  export const preview = definePreview<Props>({
    id: 'embedded-browser',
    title: 'Embedded browser address',
    defaultState: 'ready',
    states: {
      ready: { props: {} },
      annotate: { props: { annotate: true } },
      loading: { props: { loading: true } },
      'broken-favicon': { props: { brokenFavicon: true } },
      'load-error': { props: { error: 'connection' } },
      'long-load-error': { props: { error: 'long' } },
      'load-error-details': { props: { error: 'connection', showDetails: true } },
      'page-closed': { props: { error: 'closed' } },
      'guest-port-not-shared': { props: { guestRefusal: 'not-shared' } },
      'guest-host-update': { props: { guestRefusal: 'host-update' } },
    },
  });
</script>

<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { overrideMockIpcHandler } from '$shared/ipc-mock-router';
  import EmbeddedBrowser from './EmbeddedBrowser.svelte';

  let {
    loading = false,
    annotate = false,
    brokenFavicon = false,
    error,
    showDetails = false,
    guestRefusal,
  }: Props = $props();
  let root: HTMLElement;
  let url = $state('about:blank');
  let lastAction = $state('');
  let ready = $state(false);

  onMount(() => {
    let disposed = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    // A guest's daemon.localhost alias resolves through main; the fixture
    // answers like main does for each refusal so the real copy renders.
    const refusal = guestRefusal;
    const restoreResolve = refusal
      ? overrideMockIpcHandler('browser:resolve-url', async () => ({
          url: 'http://10.0.0.5:5173/',
          rewritten: true,
          requestedUrl: 'http://daemon.localhost:5173/',
          error: 'Preview refusal',
          ...(refusal === 'not-shared' ? { notShared: true } : { forbidden: true }),
        }))
      : null;
    void tick().then(async () => {
      if (disposed) return;
      const webview = root.querySelector<HTMLElement>('webview');
      if (!webview) throw new Error('Embedded browser fixture webview missing');
      // The only native src is about:blank.
      // Fake guest events exercise the production toolbar without live browsing.
      let currentUrl =
        error === 'connection' ? 'http://localhost:5173' : 'https://example.invalid/docs';
      let guestClosed = false;
      const emit = (type: string, fields: Record<string, unknown> = {}) =>
        webview.dispatchEvent(Object.assign(new Event(type), fields));
      if (annotate) {
        webview.style.display = 'block';
        const canvas = document.createElement('canvas');
        canvas.className = 'block h-full w-full';
        webview.append(canvas);
        let captures = 0;
        root.dataset.captures = '0';
        let seconds = 0;
        const paint = () => {
          canvas.width = webview.clientWidth;
          canvas.height = webview.clientHeight;
          const ctx = canvas.getContext('2d')!;
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = '#202124';
          ctx.font = 'bold 28px sans-serif';
          ctx.fillText('Live preview', 32, 76);
          ctx.font = '18px sans-serif';
          ctx.fillText(`Elapsed time: ${seconds++}s`, 32, 120);
        };
        paint();
        timer = setInterval(paint, 1000);
        Object.assign(webview, {
          capturePage: async () => {
            root.dataset.captures = String(++captures);
            return canvas;
          },
        });
      }
      Object.assign(webview, {
        getWebContentsId: () => 1,
        getURL: () => {
          if (guestClosed) throw new Error('Preview guest closed');
          return currentUrl;
        },
        executeJavaScript: async () => undefined,
        canGoBack: () => false,
        canGoForward: () => false,
        loadURL: async (url: string) => {
          currentUrl = url;
          lastAction = `navigate ${url}`;
          emit('did-navigate', { url });
          emit('did-stop-loading');
        },
        reload: () => {
          lastAction = 'refresh';
          emit('did-navigate', { url: currentUrl });
          emit('did-stop-loading');
        },
        setAudioMuted: () => {},
      });
      emit('did-navigate', { url: currentUrl });
      if (error !== 'connection') emit('page-title-updated', { title: 'Example docs' });
      emit('dom-ready');
      if (annotate) {
        await tick();
        root.querySelector<HTMLButtonElement>('[data-browser-annotate]')?.click();
      }
      if (brokenFavicon) {
        emit('page-favicon-updated', { favicons: ['data:image/png;base64,broken'] });
      }
      emit(loading ? 'did-start-loading' : 'did-stop-loading');
      if (error === 'connection')
        emit('did-fail-load', {
          isMainFrame: true,
          errorCode: -102,
          validatedURL: 'http://localhost:5173',
        });
      if (error === 'long')
        emit('did-fail-load', {
          isMainFrame: true,
          errorCode: -105,
          validatedURL: currentUrl,
          errorDescription: `The server could not be reached at https://${'unreachable-'.repeat(12)}example.invalid. Check the connection and try again.`,
        });
      if (error === 'closed') {
        guestClosed = true;
        emit('destroyed');
      }
      if (showDetails) {
        await tick();
        if (!disposed)
          root.querySelector<HTMLButtonElement>('[data-browser-status] button')?.click();
      }
      if (refusal) {
        root.querySelector<HTMLButtonElement>('[data-browser-address-surface] button')?.click();
        await tick();
        const input = root.querySelector<HTMLInputElement>('[data-browser-address-surface] input');
        if (!input) throw new Error('Embedded browser fixture address input missing');
        input.value = 'http://daemon.localhost:5173/';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await tick();
        input.form?.requestSubmit();
        for (let i = 0; i < 50 && !root.querySelector('[data-browser-load-error]'); i++) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      }
      ready = true;
    });
    return () => {
      disposed = true;
      clearInterval(timer);
      restoreResolve?.();
    };
  });
</script>

<section class="grid w-full gap-3" bind:this={root} data-embedded-browser-fixture={ready}>
  <div
    class="overflow-hidden rounded-lg border border-border {annotate
      ? 'h-140'
      : error === 'long'
        ? 'h-48'
        : 'h-80'}"
  >
    <EmbeddedBrowser
      tabId={annotate ? 'preview-tab' : undefined}
      ownerAgentId="preview-agent"
      {url}
      workspaceId="preview-browser-address"
      onNavigate={(next) => (url = next)}
    />
  </div>
  {#if lastAction}
    <p class="text-sm text-muted-foreground" data-preview-last-action={lastAction}>{lastAction}</p>
  {/if}
</section>
