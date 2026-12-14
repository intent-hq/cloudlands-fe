<script lang="ts">
  import type { Snippet } from 'svelte';
  import { m } from '$shared/paraglide/messages.js';
  import type { LoadedShell } from './trusted-runtime';
  let {
    pending,
    children,
    styles = true,
  }: {
    pending: Promise<LoadedShell> | undefined;
    children: Snippet<[LoadedShell['components']]>;
    styles?: boolean;
  } = $props();
  function attachStyles(node: HTMLElement, css: string) {
    if (!css) return;
    const style = node.ownerDocument.createElement('style');
    style.textContent = css;
    node.ownerDocument.head.append(style);
    return { destroy: () => style.remove() };
  }
</script>

{#if pending}
  {#await pending then shell}
    <div
      use:attachStyles={styles ? shell.css : ''}
      class="intent-bench-shell"
      style="display:contents"
    >
      {@render children(shell.components)}
    </div>
  {:catch}
    <span role="alert">{m.installed_view_load_error()}</span>
  {/await}
{/if}
