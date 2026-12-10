<script lang="ts">
  import type { Snippet } from 'svelte';
  let {
    title,
    subtitle,
    header,
    action,
    children,
    footer,
    showFooter = true,
  }: {
    title?: string;
    subtitle?: string;
    header?: Snippet;
    action?: Snippet;
    children?: Snippet;
    footer?: Snippet;
    showFooter?: boolean;
  } = $props();
</script>

<div class="type-body flex min-w-0 flex-col p-4" data-testid="watch-details-card">
  {#if header}{@render header()}{:else if title}
    <div class="flex items-start gap-3">
      <div class="min-w-0 flex-1">
        <h3 class="type-body break-words font-medium text-foreground">{title}</h3>
        {#if subtitle}<p class="type-body break-words text-muted-foreground">{subtitle}</p>{/if}
      </div>
      {#if action}<div class="shrink-0">{@render action()}</div>{/if}
    </div>
  {/if}
  <div class="mt-2 min-w-0 space-y-1 text-muted-foreground">
    {@render children?.()}
  </div>
  {#if footer && showFooter}<div class="mt-3 flex shrink-0 items-center gap-2">
      {@render footer()}
    </div>{/if}
</div>
