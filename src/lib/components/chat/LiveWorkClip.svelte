<!--
  One work surface for a live disclosure. Clipped, it is the peek: the same
  rows held to the cylinder's height with the newest at the bottom. Opening
  eases the clip to the content's full height and closing eases it back, so
  the rows never remount or jump between the two.
-->
<script lang="ts">
  import { onDestroy, untrack, type Snippet } from 'svelte';
  import { spring } from '$lib/motion/springs';
  import { prefersReducedMotion } from '$lib/utils/reduced-motion';

  let {
    clipped,
    onSettled,
    children,
  }: { clipped: boolean; onSettled?: () => void; children: Snippet } = $props();

  /** Matches CylinderScroller's default cap. */
  const PEEK_PX = 100;
  const PEEK_HEIGHT = `min(${PEEK_PX}px, 40vh)`;
  const MOTION = ['transition-[height]', 'duration-spring-slow', 'ease-spring-slow'];
  let box = $state<HTMLElement | null>(null);
  let content = $state<HTMLElement | null>(null);
  let applied = untrack(() => clipped);
  let overflowing = $state(false);
  // The top fade grows with what the peek hides, so a nearly-fitting peek stays crisp.
  let hiddenAbove = $state(0);
  let cancelMotion: (() => void) | undefined;

  function peekPixels(): number {
    return Math.min(PEEK_PX, window.innerHeight * 0.4);
  }

  function settle(node: HTMLElement) {
    cancelMotion?.();
    node.classList.remove(...MOTION);
    node.style.height = '';
    node.style.maxHeight = applied ? PEEK_HEIGHT : '';
    delete node.dataset.animating;
    if (!applied) delete node.dataset.clipped;
    onSettled?.();
  }

  function animate(node: HTMLElement, inner: HTMLElement, clip: boolean) {
    const from = node.getBoundingClientRect().height;
    applied = clip;
    // The cap lands when the motion settles; it would otherwise override the eased height.
    node.style.maxHeight = '';
    // The fade and clip arrive as closing starts; opening keeps them until it settles.
    if (clip) node.dataset.clipped = '';
    const natural = inner.getBoundingClientRect().height;
    const to = clip ? Math.min(natural, peekPixels()) : natural;
    cancelMotion?.();
    if (prefersReducedMotion() || Math.abs(to - from) < 1) {
      settle(node);
      return;
    }
    node.dataset.animating = '';
    node.style.height = `${from}px`;
    void node.offsetHeight;
    node.classList.add(...MOTION);
    node.style.height = `${to}px`;
    const onEnd = (event: TransitionEvent) => {
      if (event.target === node && event.propertyName === 'height') settle(node);
    };
    const timer = setTimeout(() => settle(node), spring.slow.settleMs + 100);
    node.addEventListener('transitionend', onEnd);
    cancelMotion = () => {
      cancelMotion = undefined;
      clearTimeout(timer);
      node.removeEventListener('transitionend', onEnd);
    };
  }

  $effect(() => {
    const next = clipped;
    untrack(() => {
      if (box && content && next !== applied) animate(box, content, next);
    });
  });

  $effect(() => {
    if (!box || !content || typeof ResizeObserver === 'undefined') return;
    const node = box;
    const inner = content;
    const measure = () => {
      hiddenAbove = Math.max(0, inner.offsetHeight - node.clientHeight);
      overflowing = hiddenAbove > 1;
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    observer.observe(inner);
    measure();
    return () => observer.disconnect();
  });

  onDestroy(() => cancelMotion?.());
</script>

<div
  bind:this={box}
  class="live-work-clip"
  style:max-height={untrack(() => clipped) ? PEEK_HEIGHT : undefined}
  data-clipped={untrack(() => clipped) ? '' : undefined}
  data-overflowing={overflowing || undefined}
  style:--live-work-clip-fade="{Math.min(24, hiddenAbove)}px"
  data-live-work-clip
>
  <div bind:this={content} class="min-w-0">
    {@render children()}
  </div>
</div>

<style>
  .live-work-clip {
    display: flex;
    min-width: 0;
    flex-direction: column;
    justify-content: flex-end;
  }

  .live-work-clip[data-clipped],
  .live-work-clip[data-animating] {
    overflow: hidden;
  }

  .live-work-clip[data-clipped][data-overflowing] {
    mask-image: linear-gradient(to bottom, transparent 0, black var(--live-work-clip-fade, 1.5rem));
  }
</style>
