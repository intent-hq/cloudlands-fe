<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import { Textarea } from '$lib/components/ui/textarea';
  import { NodeViewWrapper } from '$lib/utils/tiptap/svelte-node-view';
  import type { NodeViewProps } from '@tiptap/core';
  import hljs from 'highlight.js';
  import '$lib/styles/syntax-highlighting.css';
  import Fa from 'svelte-fa';
  import { faPencil, faExpand, faCode } from '@fortawesome/free-solid-svg-icons';
  import { slide } from '$lib/motion';
  import { onDestroy, tick, untrack } from 'svelte';
  import { selectIsDarkTheme } from '$store/renderer/slices/theme/theme-selectors';
  import DiagramPresentation from '$lib/components/diagrams/DiagramPresentation.svelte';
  import { serializeDiagramSvg } from '$lib/components/diagrams/diagram-export';
  import {
    diagramHeightCacheKey,
    estimateMermaidDiagramHeight,
    getCachedDiagramHeight,
    getNoteDiagramController,
    recordDiagramHeight,
  } from '$lib/components/diagrams/note-diagram-admission';
  import { toast } from '$lib/components/ui/toast';
  import MermaidRenderer, {
    type MermaidRenderState,
  } from '$lib/components/markdown/MermaidRenderer.svelte';
  import MediaLightbox from '$lib/components/ui/MediaLightbox.svelte';
  import ZoomPanViewport from '$lib/components/ui/ZoomPanViewport.svelte';
  import { m } from '$shared/paraglide/messages.js';

  // TipTap NodeViewProps
  let { node, selected, updateAttributes, editor }: NodeViewProps = $props();

  const isDarkTheme = selectIsDarkTheme();
  let isEditable = $derived(editor?.isEditable !== false);

  // Extract mermaid code from node attributes
  let savedCode = $derived<string>(node?.attrs?.code || '');

  const admissionController = untrack(() => getNoteDiagramController(editor?.options?.element));
  let admitted = $state(
    untrack(
      () =>
        !admissionController ||
        admissionController.isAdmitAllActive() ||
        !decodeBase64(savedCode).trim(),
    ),
  );
  let hostElement = $state<HTMLElement>();

  function admitNow() {
    if (admitted) return;
    if (admissionController && hostElement) {
      admissionController.admitNow(hostElement);
    }
    admitted = true;
  }

  $effect(() => {
    const target = hostElement;
    if (!admissionController || admitted || !target) return;
    return admissionController.register({
      element: target,
      admit: () => {
        admitted = true;
      },
    });
  });

  // Exposed on the wrapper so tiptap-editor.css can keep failed renders in
  // the prose column instead of the wide diagram lane.
  let renderState = $state<MermaidRenderState>('pending');

  // Decode base64 for display
  function decodeBase64(str: string): string {
    try {
      if (/^[A-Za-z0-9+/=]+$/.test(str.trim())) {
        return decodeURIComponent(escape(atob(str)));
      }
      return str;
    } catch {
      return str;
    }
  }

  // Encode to base64 for storage
  function encodeBase64(str: string): string {
    try {
      return btoa(unescape(encodeURIComponent(str)));
    } catch {
      return str;
    }
  }

  // Check if the code is base64 encoded
  function isBase64(str: string): boolean {
    try {
      return /^[A-Za-z0-9+/=]+$/.test(str.trim()) && str.trim().length > 0;
    } catch {
      return false;
    }
  }

  // Fullscreen state
  let isFullscreen = $state(false);
  let fullscreenSvg = $state('');
  let fullscreenOpenerElement: HTMLElement | null = $state(null);
  let diagramContainerEl: HTMLDivElement | undefined = $state();
  let zoomPanViewport: ZoomPanViewport | undefined = $state();

  let cancelFullscreenRequest: (() => void) | undefined;

  function cancelPendingFullscreen() {
    cancelFullscreenRequest?.();
    cancelFullscreenRequest = undefined;
  }

  onDestroy(cancelPendingFullscreen);

  function openFullscreen(e: MouseEvent) {
    // Prevent the click from propagating to ProseMirror selection handling.
    e.stopPropagation();
    e.preventDefault();
    cancelPendingFullscreen();
    const wasDeferred = !admitted;
    if (wasDeferred) admitNow();
    const opener = e.currentTarget as HTMLElement;
    const container = diagramContainerEl;
    const source = displayCode;
    const requestedNode = node;
    const presentation = container?.closest<HTMLElement>('[data-diagram-presentation]');

    const open = () => {
      cancelPendingFullscreen();
      if (requestedNode !== node || source !== displayCode || container !== diagramContainerEl)
        return;
      try {
        if (!container) throw new Error('Diagram container is unavailable');
        // eslint-disable-next-line intent/no-component-async-data-fetch -- synchronous DOM snapshot; this export helper does not fetch domain data
        fullscreenSvg = serializeDiagramSvg(container);
      } catch {
        fullscreenSvg = '';
        toast.error(m.markdown_mermaid_renderFailed_error());
        return;
      }
      fullscreenOpenerElement = opener;
      // Blur only when ready to open, so settling does not discard keyboard focus.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      isFullscreen = true;
    };

    if (
      (!wasDeferred && renderState !== 'rendered') ||
      presentation?.dataset.diagramPresentationSettled !== 'false'
    ) {
      open();
      return;
    }

    // Source disclosure can queue presentation geometry without changing the graph.
    // Retain this activation until the atomic width/readiness publication, keeping
    // the serializer's guard authoritative instead of guessing a number of frames.
    const observer = new MutationObserver(() => {
      if (presentation.dataset.diagramPresentationSettled === 'true') open();
    });
    observer.observe(presentation, {
      attributes: true,
      attributeFilter: ['data-diagram-presentation-settled'],
    });
    const onKeydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') cancelPendingFullscreen();
    };
    const onFocus = (event: FocusEvent) => {
      if (event.target !== opener) cancelPendingFullscreen();
    };
    window.addEventListener('keydown', onKeydown);
    document.addEventListener('focusin', onFocus);
    cancelFullscreenRequest = () => {
      observer.disconnect();
      window.removeEventListener('keydown', onKeydown);
      document.removeEventListener('focusin', onFocus);
    };
  }

  function closeFullscreen() {
    cancelPendingFullscreen();
    isFullscreen = false;
    fullscreenSvg = '';
  }

  function handleFullscreenKeydown(e: KeyboardEvent) {
    // Zoom keys (+/-/0): forward to the viewport unless it already handled
    // the event itself (keydown bubbling up from inside the viewport)
    if (!e.defaultPrevented) zoomPanViewport?.handleKeydown(e);
  }

  // Whether code editor is visible
  let showCode = $state(false);
  let showSource = $state(false);

  function toggleSource(e: MouseEvent) {
    cancelPendingFullscreen();
    admitNow();
    e.stopPropagation();
    e.preventDefault();
    showSource = !showSource;
  }

  // The code being edited (live updates the diagram)
  let editCode = $state('');

  // Track the original code when editing started (for revert)
  let originalCode = $state('');

  // Whether we have unsaved changes
  let hasChanges = $derived(editCode !== originalCode);

  let decodedSavedCode = $derived(decodeBase64(savedCode));
  let heightCacheKey = $derived(diagramHeightCacheKey('mermaid', decodedSavedCode));
  let estimatedHeight = $derived(
    getCachedDiagramHeight(heightCacheKey) ?? estimateMermaidDiagramHeight(decodedSavedCode),
  );

  $effect(() => {
    if (!admitted && !decodedSavedCode.trim()) {
      admitNow();
    }
  });

  $effect(() => {
    if (!admitted || (renderState !== 'rendered' && renderState !== 'error')) return;
    const presentation = hostElement;
    const container = diagramContainerEl;
    const key = heightCacheKey;
    if (!presentation || !container || !key) return;
    let recorded = false;
    const record = () => {
      if (recorded) return;
      if (presentation.dataset.diagramPresentationSettled !== 'true') return;
      const height = container.getBoundingClientRect().height;
      if (height > 0) {
        recorded = true;
        recordDiagramHeight(key, height);
        observer.disconnect();
      }
    };
    const observer = new MutationObserver(record);
    observer.observe(presentation, {
      attributes: true,
      attributeFilter: ['data-diagram-presentation-settled'],
    });
    record();
    return () => observer.disconnect();
  });

  // The code to render in the diagram
  let displayCode = $derived(
    showCode ? (isBase64(savedCode) ? encodeBase64(editCode) : editCode) : savedCode,
  );

  // A request belongs to the exact source activated by the user, never its replacement.
  $effect.pre(() => {
    node;
    displayCode;
    cancelPendingFullscreen();
  });

  // Syntax highlighted HTML
  let highlightedCode = $derived.by(() => {
    try {
      // Use auto-detection for best highlighting
      return hljs.highlightAuto(editCode).value;
    } catch {
      return editCode.replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }
  });

  // Debounce timer for auto-saving
  let saveTimeout: ReturnType<typeof setTimeout> | null = null;
  let textareaEl = $state<HTMLTextAreaElement>();

  async function openCodeView(e: MouseEvent) {
    cancelPendingFullscreen();
    admitNow();
    // Prevent the click from selecting text or triggering bubble menu
    e.stopPropagation();
    e.preventDefault();
    // Blur any focused element (including TipTap editor) to hide bubble menu
    (document.activeElement as HTMLElement)?.blur();

    const decoded = decodeBase64(savedCode);
    editCode = decoded;
    originalCode = decoded;
    showCode = true;

    // Focus the textarea after DOM updates
    await tick();
    textareaEl?.focus();
  }

  function closeCodeView() {
    showCode = false;
  }

  function handleCodeInput(e: Event) {
    editCode = (e.target as HTMLTextAreaElement).value;
    if (saveTimeout) clearTimeout(saveTimeout);
    // Auto-save after 1 second of inactivity (doesn't close editor)
    saveTimeout = setTimeout(() => autoSave(), 1000);
  }

  // Auto-save: persist changes without closing the editor
  // Does NOT update originalCode so Cancel can still revert to initial state
  function autoSave() {
    if (saveTimeout) {
      clearTimeout(saveTimeout);
      saveTimeout = null;
    }
    const newCode = isBase64(savedCode) ? encodeBase64(editCode) : editCode;
    updateAttributes({ code: newCode });
  }

  // Explicit save: persist changes and close the editor
  function saveChanges() {
    autoSave();
    originalCode = editCode; // Now there are no unsaved changes
    showCode = false;
  }

  function cancelChanges() {
    if (saveTimeout) {
      clearTimeout(saveTimeout);
      saveTimeout = null;
    }
    editCode = originalCode;
    const revertCode = isBase64(savedCode) ? encodeBase64(originalCode) : originalCode;
    updateAttributes({ code: revertCode });
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (hasChanges) {
        cancelChanges();
      }
      showCode = false;
    }
  }
</script>

<NodeViewWrapper class="mermaid-block-wrapper" data-drag-handle data-render-state={renderState}>
  <DiagramPresentation
    kind="mermaid"
    selected={Boolean(selected)}
    actionsInTopMargin
    deferred={!admitted}
    bind:rootElement={hostElement}
  >
    {#snippet actions()}
      {#if !showCode}
        {#if isEditable}
          <Button
            type="button"
            variant="ghost"
            size="icon-compact"
            iconOnly
            onclick={openCodeView}
            title={m.tiptap_mermaidBlock_editCode_tooltip()}
            aria-label={m.tiptap_mermaidBlock_editCode_tooltip()}
          >
            <Fa icon={faPencil} size="xs" />
          </Button>
        {:else if renderState === 'rendered'}
          <Button
            type="button"
            variant="ghost"
            size="icon-compact"
            iconOnly
            onclick={toggleSource}
            aria-pressed={showSource}
            title={m.markdown_mermaid_viewSource_label()}
            aria-label={m.markdown_mermaid_viewSource_label()}
          >
            <Fa icon={faCode} size="xs" />
          </Button>
        {/if}
        <Button
          type="button"
          variant="ghost"
          size="icon-compact"
          iconOnly
          onclick={openFullscreen}
          title={m.tiptap_mermaidBlock_fullscreen_tooltip()}
          aria-label={m.tiptap_mermaidBlock_fullscreen_tooltip()}
        >
          <Fa icon={faExpand} size="xs" />
        </Button>
      {/if}
    {/snippet}

    <div class="mermaid-note-content" class:dark-mode={$isDarkTheme}>
      <div bind:this={diagramContainerEl}>
        {#if admitted}
          <MermaidRenderer
            code={displayCode}
            showExpandButton={false}
            showSourceButton={false}
            showSource={showSource && !isEditable}
            onRenderStateChange={(state) => (renderState = state)}
          />
        {:else}
          <div
            class="mermaid-deferred-placeholder"
            data-diagram-deferred="true"
            aria-busy="true"
            style:min-height="{estimatedHeight}px"
          ></div>
        {/if}
        {#if (!admitted || renderState === 'pending') && decodedSavedCode.trim()}
          <pre class="mermaid-print-fallback" data-diagram-print-fallback="true"><code
              >{decodedSavedCode}</code
            ></pre>
        {/if}
      </div>

      {#if showCode}
        <div
          class="mermaid-code-section"
          contenteditable="false"
          transition:slide={{ axis: 'y', tier: 'moderate' }}
        >
          <div class="code-editor-wrapper">
            <pre class="code-highlight hljs" aria-hidden="true">{@html highlightedCode + '\n'}</pre>
            <Textarea
              bind:ref={textareaEl}
              class="code-textarea"
              value={editCode}
              oninput={handleCodeInput}
              onkeydown={handleKeyDown}
              spellcheck="false"
              autocorrect="off"
              autocapitalize="off"
            ></Textarea>
          </div>
          <div class="edit-actions">
            {#if hasChanges}
              <Button type="button" variant="ghost" class="action-btn" onclick={cancelChanges}
                >{m.tiptap_mermaidBlock_cancel_label()}</Button
              >
              <Button type="button" class="action-btn primary" onclick={saveChanges}
                >{m.tiptap_mermaidBlock_save_label()}</Button
              >
            {:else}
              <Button type="button" variant="ghost" class="action-btn" onclick={closeCodeView}
                >{m.tiptap_mermaidBlock_close_label()}</Button
              >
            {/if}
          </div>
        </div>
      {/if}
    </div>
  </DiagramPresentation>
</NodeViewWrapper>

<MediaLightbox
  bind:open={isFullscreen}
  ariaLabel={m.tiptap_mermaidBlock_fullscreenView_ariaLabel()}
  closeLabel={m.tiptap_mermaidBlock_closeFullscreen_ariaLabel()}
  onClose={closeFullscreen}
  openerElement={fullscreenOpenerElement}
  onKeydown={handleFullscreenKeydown}
>
  <div
    class="h-[90vh] w-[90vw] overflow-hidden rounded-lg bg-background shadow-2xl"
    data-media-lightbox-content
  >
    <ZoomPanViewport bind:this={zoomPanViewport}>
      <div class="fullscreen-diagram">{@html fullscreenSvg}</div>
    </ZoomPanViewport>
  </div>
</MediaLightbox>

<style>
  .mermaid-block-wrapper {
    display: block;
  }

  .mermaid-deferred-placeholder {
    width: 100%;
    border-radius: var(--radius-medium);
    background: hsl(var(--muted) / 0.18);
  }

  .fullscreen-diagram {
    padding: 40px;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 100%;
  }

  .fullscreen-diagram :global(svg) {
    max-width: 100%;
    max-height: 100%;
    width: auto;
    height: auto;
  }

  /* Code section */
  .mermaid-code-section {
    margin-top: 0.5rem;
    background: hsl(var(--sidebar));
    padding: 0.5rem;
    overflow: hidden;
  }

  .code-editor-wrapper {
    position: relative;
    font-family: 'Fira Code', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 13px;
    line-height: 1.5;
  }

  .code-highlight {
    margin: 0;
    padding: 0.5rem;
    white-space: pre-wrap;
    word-wrap: break-word;
    pointer-events: none;
    background: transparent;
  }

  .code-editor-wrapper :global(.code-textarea) {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    padding: 0.5rem;
    font: inherit;
    line-height: inherit;
    color: transparent;
    background: transparent;
    border: none;
    resize: none;
    caret-color: hsl(var(--foreground));
    white-space: pre-wrap;
    word-wrap: break-word;
    overflow: hidden;
  }

  .code-editor-wrapper :global(.code-textarea:focus) {
    outline: none;
  }

  .edit-actions {
    display: flex;
    gap: 0.5rem;
    margin-top: 0.25rem;
  }

  .action-btn {
    padding: 0.25rem 0.5rem;
    font-size: 0.7rem;
    background: transparent;
    border: none;
    color: hsl(var(--muted-foreground));
    cursor: pointer;
    transition: color 0.15s;
  }

  .action-btn:hover {
    color: hsl(var(--foreground));
  }

  .action-btn.primary {
    color: hsl(var(--primary));
  }

  .action-btn.primary:hover {
    color: hsl(var(--primary) / 0.8);
  }

  .mermaid-loading {
    display: flex;
    justify-content: center;
    align-items: center;
    min-height: 40px;
  }

  .loading-spinner {
    width: 16px;
    height: 16px;
    border: 2px solid hsl(var(--muted));
    border-top-color: hsl(var(--primary));
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  .mermaid-error {
    font-size: 0.75rem;
    color: hsl(var(--danger));
  }

  /* Syntax highlighting for dark mode */
  .dark-mode .code-highlight {
    color: #d4d4d4;
  }

  .dark-mode :global(.hljs-keyword) {
    color: #569cd6;
  }
  .dark-mode :global(.hljs-string) {
    color: #ce9178;
  }
  .dark-mode :global(.hljs-number) {
    color: #b5cea8;
  }
  .dark-mode :global(.hljs-comment) {
    color: #6a9955;
  }
  .dark-mode :global(.hljs-section) {
    color: #569cd6;
  }
  .dark-mode :global(.hljs-bullet) {
    color: #d7ba7d;
  }
  .dark-mode :global(.hljs-emphasis) {
    font-style: italic;
  }
  .dark-mode :global(.hljs-strong) {
    font-weight: bold;
  }

  /* Syntax highlighting for light mode */
  .mermaid-note-content:not(.dark-mode) .code-highlight {
    color: #1f2937;
  }

  .mermaid-note-content:not(.dark-mode) :global(.hljs-keyword) {
    color: #0000ff;
  }
  .mermaid-note-content:not(.dark-mode) :global(.hljs-string) {
    color: #a31515;
  }
  .mermaid-note-content:not(.dark-mode) :global(.hljs-number) {
    color: #098658;
  }
  .mermaid-note-content:not(.dark-mode) :global(.hljs-comment) {
    color: #008000;
  }
  .mermaid-note-content:not(.dark-mode) :global(.hljs-section) {
    color: #0000ff;
  }
  .mermaid-note-content:not(.dark-mode) :global(.hljs-bullet) {
    color: #795e26;
  }
  .mermaid-note-content:not(.dark-mode) :global(.hljs-emphasis) {
    font-style: italic;
  }
  .mermaid-note-content:not(.dark-mode) :global(.hljs-strong) {
    font-weight: bold;
  }

  .mermaid-print-fallback {
    display: none;
  }

  @media print {
    .mermaid-deferred-placeholder {
      display: none;
    }

    .mermaid-print-fallback {
      display: block;
      margin: 0;
      padding: var(--space-3);
      border: 1px solid hsl(var(--border));
      border-radius: var(--radius-medium);
      font-family: 'Fira Code', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 0.75rem;
      line-height: 1.5;
      white-space: pre-wrap;
      word-break: break-word;
    }
  }
</style>
