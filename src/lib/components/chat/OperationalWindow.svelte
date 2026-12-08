<script module lang="ts">
  let attachingDepth = 0;
</script>

<script
  lang="ts"
  generics="T extends {key:string; kind:'tool'|'reasoning'|'group'|'content';estimatedHeight:number}"
>
  import { untrack, type Snippet } from 'svelte';
  import { useOperationalPanel, type WindowSegment } from './operational-panel.svelte';
  let { items, scope, row }: { items: T[]; scope: string; row: Snippet<[T, boolean]> } = $props();
  const panel = useOperationalPanel();
  let segments = $state.raw<WindowSegment[]>([]);
  let publishedItems = $state.raw<T[]>([]);
  let selfAttaching = false;
  let detached = false;
  let deferredSegments: WindowSegment[] | undefined;

  function notify(next: WindowSegment[]) {
    if (attachingDepth > 0 && !selfAttaching) {
      // Another window's `use:attach` runs in Svelte's user-effect flush; defer
      // displaced-sibling updates so eager `{#each}` runs cannot detach after an
      // earlier row teardown in Svelte 5.60.
      const scheduled = deferredSegments !== undefined;
      deferredSegments = next;
      if (!scheduled) {
        queueMicrotask(() => {
          const pending = deferredSegments;
          deferredSegments = undefined;
          if (!detached && pending !== undefined) segments = pending;
        });
      }
      return;
    }
    deferredSegments = undefined;
    segments = next;
  }

  function attach(node: HTMLElement) {
    detached = false;
    selfAttaching = true;
    attachingDepth++;
    let detach: () => void;
    try {
      detach = panel.attach(scope, node, items, notify);
      publishedItems = items;
    } finally {
      attachingDepth--;
      selfAttaching = false;
    }
    return {
      destroy() {
        detached = true;
        deferredSegments = undefined;
        detach();
      },
    };
  }

  $effect.pre(() => {
    const next = items;
    untrack(() => {
      panel.update(scope, next);
      publishedItems = next;
    });
  });
</script>

<div use:attach data-operational-window={scope} style="overflow-anchor:none">
  {#each segments as segment (segment.key)}
    {#if segment.type === 'spacer'}
      <div
        data-operational-spacer
        data-operational-spacer-rows={segment.end - segment.start}
        style:height={`${segment.height}px`}
        aria-hidden="true"
      ></div>
    {:else}
      {@const item = publishedItems[segment.start]}
      {#if item}
        <div
          use:panel.watch={item.key}
          data-operational-window-key={item.key}
          style="display:flow-root"
        >
          {@render row(item, segment.admitted)}
        </div>
      {/if}
    {/if}
  {/each}
</div>
