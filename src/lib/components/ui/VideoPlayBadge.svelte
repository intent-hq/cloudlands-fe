<!-- @catalog-exempt: visual play-button overlay shared by chat, markdown, and note video cards -->

<script lang="ts">
  import PlayIcon from 'phosphor-svelte/lib/PlayIcon';
  import { cn } from '$lib/utils.js';

  interface Props {
    compact?: boolean;
    class?: string;
  }

  let { compact = false, class: className }: Props = $props();
</script>

<span
  class={cn(
    'video-play-scrim pointer-events-none absolute inset-0 flex items-center justify-center transition-colors duration-spring-fast ease-spring-fast motion-reduce:transition-none forced-colors:bg-transparent',
    className,
  )}
  aria-hidden="true"
>
  <span
    class={cn(
      'video-play-badge flex shrink-0 aspect-square items-center justify-center rounded-full border shadow-(--elevation-raised) transition-colors duration-spring-fast ease-spring-fast motion-reduce:transition-none forced-colors:border',
      compact ? 'size-6' : 'size-11',
    )}
  >
    <PlayIcon size={compact ? 11 : 18} weight="fill" class="ml-0.5" />
  </span>
</span>

<style>
  .video-play-scrim {
    background-color: rgb(var(--theme-light-overlay) / 0.1);
  }

  :global(.group:hover) .video-play-scrim {
    background-color: rgb(var(--theme-light-overlay) / 0.2);
  }

  .video-play-badge {
    border-color: rgb(var(--theme-dark-overlay) / 0.7);
    background-color: rgb(var(--theme-light-overlay) / 0.6);
    color: rgb(var(--theme-dark-overlay));
  }

  :global(.group:hover) .video-play-badge {
    background-color: rgb(var(--theme-light-overlay) / 0.75);
  }

  @media (forced-colors: active) {
    .video-play-badge {
      background-color: Canvas;
      color: CanvasText;
    }
  }
</style>
