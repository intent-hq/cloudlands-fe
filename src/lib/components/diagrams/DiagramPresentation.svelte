<script lang="ts">
  import { flushSync, untrack, type Snippet } from 'svelte';
  import { scheduleLayoutRead, scheduleLayoutWrite } from '$lib/utils/layout-phases';
  import DiagramActionsMenu from './DiagramActionsMenu.svelte';

  interface Props {
    kind: 'mermaid' | 'custom';
    children: Snippet;
    header?: Snippet;
    actions?: Snippet;
    actionsInTopMargin?: boolean;
    /** Chat Mermaid owns one inline toolbar instead of this surface's action row. */
    rendererOwnsActions?: boolean;
    selected?: boolean;
    exportable?: boolean;
    fileName?: string;
    /** True while an offscreen note diagram waits on progressive admission. */
    deferred?: boolean;
    /** True once both child rendering and presentation width measurement have settled. */
    settled?: boolean;
    /** Optional ref to the presentation root `<section>` for IntersectionObserver registration. */
    rootElement?: HTMLElement;
  }

  let {
    kind,
    children,
    header,
    actions,
    actionsInTopMargin = false,
    rendererOwnsActions = false,
    selected = false,
    exportable = true,
    fileName,
    deferred = false,
    settled = $bindable(false),
    rootElement = $bindable(),
  }: Props = $props();
  let contentElement: HTMLDivElement | undefined = $state();
  let noteWidth = $state<number>();
  let controlsWidth = $state<number>();
  // Renderer settlement covers its scene. Note consumers also need the queued
  // presentation measurement and its Svelte style update to have completed.
  let initializing = $state(false);
  let wasDeferred = false;

  function isPrintFallbackOnlyMutation(records: MutationRecord[]): boolean {
    return (
      records.length > 0 &&
      records.every((record) => {
        if (record.type !== 'childList') return false;
        const nodes = [...record.addedNodes, ...record.removedNodes];
        const elements = nodes.filter((node): node is Element => node instanceof Element);
        return (
          elements.length > 0 &&
          nodes.every(
            (node) =>
              node.nodeType === Node.COMMENT_NODE ||
              (node instanceof Element && node.matches('[data-diagram-print-fallback]')),
          )
        );
      })
    );
  }

  $effect(() => {
    const content = contentElement;
    if (deferred) {
      wasDeferred = true;
      settled = false;
      initializing = false;
      if (!content) return;
      return untrack(() => {
        const lane = content.closest<HTMLElement>('.node-mermaidBlock, .node-diagram_block');
        const prose = lane?.parentElement;
        if (!lane || !prose?.matches('.tiptap-editor.ProseMirror')) return;
        let disposed = false;
        let cancelWrite: (() => void) | undefined;
        const cancelRead = scheduleLayoutRead(() => {
          const laneWidth = lane.clientWidth;
          const proseWidth = prose.clientWidth;
          const nextWidth = Math.min(laneWidth, proseWidth);
          if (nextWidth <= 0) return;
          cancelWrite = scheduleLayoutWrite(() => {
            if (disposed) return;
            cancelWrite = undefined;
            if (noteWidth === undefined) noteWidth = nextWidth;
            controlsWidth = nextWidth;
          });
        });
        return () => {
          disposed = true;
          cancelRead();
          cancelWrite?.();
        };
      });
    }
    if (!content) return;
    return untrack(() => {
      const lane = content.closest<HTMLElement>('.node-mermaidBlock, .node-diagram_block');
      const prose = lane?.parentElement;
      if (!lane || !prose?.matches('.tiptap-editor.ProseMirror')) {
        settled = true;
        return;
      }
      // Only hide/inert on initial non-deferred mount; post-reveal admission of
      // a deferred diagram must not flash opacity:0 or drop focus (e.g. Edit code).
      if (!wasDeferred) {
        initializing = true;
      }
      let intrinsic = 0;
      let revision = 0;
      let disposed = false;
      let cancelRead: (() => void) | undefined;
      let cancelWrite: (() => void) | undefined;
      const computeMeasurement = () => {
        const custom = content.querySelector<HTMLElement>('[data-diagram-intrinsic-width]');
        const svg = content.querySelector<SVGSVGElement>('.mermaid-svg > svg');
        // Read authored/layout dimensions, never the fitted screen rectangle: fitting
        // into this presentation must not feed back into its preferred width.
        if (custom?.dataset.diagramSettled === 'true') {
          intrinsic = Number(custom.dataset.diagramIntrinsicWidth);
        } else if (svg?.dataset.layoutSettled === 'true') {
          intrinsic = svg.viewBox.baseVal.width + 16;
        } else if (!custom && !svg) {
          intrinsic = 0;
        }
        const laneWidth = lane.clientWidth;
        const proseWidth = prose.clientWidth;
        const nextNoteWidth = Math.min(laneWidth, Math.max(proseWidth, intrinsic));
        const nextControlsWidth = Math.min(laneWidth, proseWidth);
        const childSettled = custom
          ? custom.dataset.diagramSettled === 'true'
          : svg
            ? svg.dataset.layoutSettled === 'true'
            : !content.querySelector('[data-render-settled="false"]');
        return { laneWidth, proseWidth, nextNoteWidth, nextControlsWidth, childSettled };
      };
      const measureWidth = () => {
        cancelRead = undefined;
        const measuredRevision = revision;
        const { laneWidth, proseWidth, nextNoteWidth, nextControlsWidth, childSettled } =
          computeMeasurement();
        cancelWrite = scheduleLayoutWrite(() => {
          if (disposed || revision !== measuredRevision) return;
          cancelWrite = undefined;
          const widthChanged = noteWidth !== nextNoteWidth;
          noteWidth = nextNoteWidth;
          controlsWidth = nextControlsWidth;
          // Publish the marker in the same Svelte DOM flush as these dimensions.
          settled = childSettled;
          if (initializing && childSettled && laneWidth > 0 && proseWidth > 0) {
            // Let the fitted width reach the child before the first visible frame.
            if (widthChanged) cancelRead ??= scheduleLayoutRead(measureWidth);
            else initializing = false;
          }
        });
      };
      const updateWidth = () => {
        revision += 1;
        settled = false;
        cancelWrite?.();
        cancelWrite = undefined;
        // SVG mutations arrive throughout layout. Measure once with the other
        // note diagrams, before any presentation writes dirty the document again.
        cancelRead ??= scheduleLayoutRead(measureWidth);
      };
      // Synchronously settle already-rendered diagrams at the print boundary
      // so a print-media resize or pending animation frame never leaves them
      // unsettled without a print fallback.
      const flushBeforePrint = () => {
        if (disposed) return;
        cancelRead?.();
        cancelRead = undefined;
        cancelWrite?.();
        cancelWrite = undefined;
        revision += 1;
        const { laneWidth, proseWidth, nextNoteWidth, nextControlsWidth, childSettled } =
          computeMeasurement();
        if (laneWidth > 0 && proseWidth > 0) {
          noteWidth = nextNoteWidth;
          controlsWidth = nextControlsWidth;
        }
        settled = childSettled;
        if (initializing && childSettled && laneWidth > 0 && proseWidth > 0) {
          initializing = false;
        }
        flushSync();
      };
      const resize = new ResizeObserver(updateWidth);
      resize.observe(lane);
      resize.observe(prose);
      const mutation = new MutationObserver((records) => {
        if (isPrintFallbackOnlyMutation(records)) return;
        updateWidth();
      });
      mutation.observe(content, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [
          'data-diagram-settled',
          'data-diagram-intrinsic-width',
          'data-layout-settled',
          'data-render-settled',
        ],
      });
      window.addEventListener('beforeprint', flushBeforePrint);
      updateWidth();
      return () => {
        disposed = true;
        window.removeEventListener('beforeprint', flushBeforePrint);
        resize.disconnect();
        mutation.disconnect();
        cancelRead?.();
        cancelWrite?.();
      };
    });
  });
</script>

<section
  bind:this={rootElement}
  class="diagram-presentation"
  class:selected
  class:initializing
  class:renderer-owns-actions={rendererOwnsActions}
  inert={initializing}
  data-diagram-presentation
  data-diagram-presentation-settled={settled}
  data-diagram-presentation-initializing={initializing}
  data-diagram-presentation-deferred={deferred ? 'true' : undefined}
  data-diagram-kind={kind}
  style:width={noteWidth === undefined ? undefined : `${noteWidth}px`}
  style:min-width={noteWidth === undefined ? undefined : '0'}
  style={controlsWidth === undefined ? undefined : `--diagram-controls-width: ${controlsWidth}px`}
>
  {#if header}
    <header class="diagram-presentation-header" data-diagram-presentation-header>
      {@render header()}
    </header>
  {/if}

  {#if !rendererOwnsActions && (actions || (exportable && !deferred))}
    <div
      class="diagram-presentation-actions"
      class:actions-in-top-margin={actionsInTopMargin}
      data-diagram-presentation-actions
    >
      {@render actions?.()}
      {#if exportable && !deferred}
        <DiagramActionsMenu
          container={contentElement}
          {fileName}
          compactTrigger={actionsInTopMargin}
        />
      {/if}
    </div>
  {/if}

  <div
    bind:this={contentElement}
    class="diagram-presentation-content"
    data-diagram-presentation-content
  >
    {@render children()}
  </div>
</section>

<style>
  .diagram-presentation {
    position: relative;
    box-sizing: border-box;
    width: fit-content;
    max-width: 100%;
    min-width: min(100%, 16rem);
    margin: 24px auto;
    overflow: visible;
    border: 0;
    background: transparent;
    color: hsl(var(--card-foreground));
    box-shadow: none;
  }

  .diagram-presentation.initializing {
    opacity: 0;
  }

  @media print {
    .diagram-presentation.initializing {
      opacity: 1;
    }
  }

  .diagram-presentation[data-diagram-presentation-deferred='true'] {
    width: 100%;
  }

  :global([data-diagram-presentation] [data-diagram-presentation]) {
    margin-top: 0;
    margin-bottom: 0;
  }

  .diagram-presentation-header {
    min-width: 0;
    padding: var(--space-2) var(--space-3);
    font-family: var(--font-ui);
  }

  .diagram-presentation[data-diagram-kind='custom']:has(:global(.stateful-diagram))
    > .diagram-presentation-header {
    /* A scene's wider canvas must not unwrap the header and move its local footer. */
    width: min(100%, var(--diagram-controls-width, 100%));
    margin-inline: auto;
    box-sizing: border-box;
  }

  .diagram-presentation-content {
    min-width: 0;
    padding: var(--space-3);
    overflow: hidden;
    background: transparent;
  }

  .diagram-presentation.renderer-owns-actions {
    /* SVG fitting must not resize its host across the renderer's layout breakpoints. */
    width: 100%;
    /* The renderer's single toolbar provides the upper separation from prose.
       Do not stack an outer margin and content inset on top of that row. */
    margin-top: 0;
  }

  .renderer-owns-actions > .diagram-presentation-content {
    padding-top: 0;
  }

  /* Condensed chat: the diagram starts at the prose edge and uses the full column. */
  :global([data-condensed-transcript]) .diagram-presentation-content {
    padding-inline: 0;
  }

  .diagram-presentation[data-diagram-kind='custom']:has(:global(.stateful-diagram)) {
    width: 100%;
  }

  .diagram-presentation[data-diagram-kind='custom']:has(:global(.stateful-diagram))
    > .diagram-presentation-content {
    /* Keep canvas paint contained without intercepting the note's sticky scrollport. */
    overflow: clip;
  }

  .diagram-presentation-actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: var(--space-1);
    padding: var(--space-1) var(--space-2);
    opacity: 0;
    pointer-events: none;
    transition: opacity var(--motion-fast) var(--ease-standard);
  }

  .diagram-presentation:hover .diagram-presentation-actions,
  .diagram-presentation:focus-within .diagram-presentation-actions {
    opacity: 1;
    pointer-events: auto;
  }

  .diagram-presentation-actions.actions-in-top-margin {
    /* Note controls fit in the existing margin and content inset, above SVG paint.
       Keep them out of flow even while hidden; do not move the canvas on focus. */
    position: absolute;
    bottom: calc(100% - var(--space-3));
    inset-inline: 0;
    width: min(100%, var(--diagram-controls-width, 100%));
    margin-inline: auto;
    box-sizing: border-box;
  }

  .diagram-presentation-actions :global(button) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: var(--control-height-small);
    min-height: var(--control-height-small);
    padding: var(--space-1) var(--space-2);
    border: 1px solid hsl(var(--border) / 0.5);
    border-radius: var(--radius-small);
    background: hsl(var(--card) / 0.48);
    color: hsl(var(--muted-foreground));
    font-family: var(--font-ui);
    font-size: var(--text-caption-size);
    line-height: var(--text-caption-line-height);
    box-shadow: none;
    cursor: pointer;
    transition:
      color var(--motion-fast) var(--ease-standard),
      border-color var(--motion-fast) var(--ease-standard),
      background-color var(--motion-fast) var(--ease-standard);
  }

  .diagram-presentation-actions :global(button:hover) {
    border-color: hsl(var(--border));
    background: hsl(var(--muted) / 0.42);
    color: hsl(var(--foreground));
  }

  .diagram-presentation-actions :global(button:active) {
    background: hsl(var(--muted) / 0.58);
  }

  .diagram-presentation-actions :global(button:focus-visible) {
    outline: 2px solid hsl(var(--ring));
    outline-offset: 2px;
    border-color: hsl(var(--ring) / 0.7);
  }

  :global(.catalog-reduced-motion) .diagram-presentation-actions,
  :global(.catalog-reduced-motion) .diagram-presentation-actions :global(button) {
    transition: none;
  }

  @container style(--motion-reduced: 1) {
    .diagram-presentation-actions,
    .diagram-presentation-actions :global(button) {
      transition: none;
    }
  }
</style>
