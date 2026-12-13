<script lang="ts">
  import { onMount } from 'svelte';
  import { Button } from '$lib/components/ui/button';
  import { invoke } from '$lib/electron-bridge';
  import { IPC_CHANNELS } from '$shared/ipc-registry';
  import { MACHINE_RAIL_WIDTH_PX } from '$shared/types/machine-rail';
  import { m } from '$shared/paraglide/messages.js';

  let { zoom, initiallyOpen }: { zoom: number; initiallyOpen: boolean } = $props();
  const labels = $derived([
    m.menu_file(),
    m.menu_edit(),
    m.menu_view(),
    m.menu_window(),
    m.menu_help(),
  ]);
  let bar: HTMLElement | undefined = $state();
  let selected = $state(-1);
  let altDown = false;
  let pending = false;

  function dismiss() {
    altDown = false;
    selected = -1;
  }

  function open(index: number) {
    const button = bar?.children[index];
    if (!button || pending) return;
    selected = index;
    pending = true;
    const inset = document.documentElement.hasAttribute('data-machine-rail-shown')
      ? MACHINE_RAIL_WIDTH_PX
      : 0;
    const x = inset + Math.round(button.getBoundingClientRect().left * zoom);
    function onClose() {
      pending = false;
      dismiss();
    }
    // eslint-disable-next-line intent/no-component-async-data-fetch -- native popup dismissal only, no domain data
    void invoke(IPC_CHANNELS.WINDOW.SHOW_WORKSPACE_MENU, { index, x }).then(onClose, onClose);
  }

  function keydown(event: KeyboardEvent) {
    if (event.key === 'Alt') {
      if (!event.repeat)
        altDown = !event.ctrlKey && !event.shiftKey && !event.metaKey && !event.isComposing;
      return;
    }
    altDown = false;
    if (selected < 0 || pending) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return dismiss();
    switch (event.key) {
      case 'ArrowLeft':
        selected = (selected + labels.length - 1) % labels.length;
        break;
      case 'ArrowRight':
        selected = (selected + 1) % labels.length;
        break;
      case 'ArrowDown':
      case 'Enter':
      case ' ':
        open(selected);
        break;
      case 'Escape':
        dismiss();
        break;
      default: {
        const index = labels.findIndex((label) =>
          label.toLowerCase().startsWith(event.key.toLowerCase()),
        );
        if (index < 0) return dismiss();
        open(index);
      }
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function keyup(event: KeyboardEvent) {
    const toggle = altDown && event.key === 'Alt';
    altDown = false;
    if (toggle && !pending) selected = selected < 0 ? 0 : -1;
  }

  function pointerdown(event: PointerEvent) {
    altDown = false;
    if (!bar?.contains(event.target as Node)) dismiss();
  }

  onMount(() => {
    if (initiallyOpen) selected = 0;
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    window.addEventListener('keydown', keydown, options);
    window.addEventListener('keyup', keyup, options);
    window.addEventListener('pointerdown', pointerdown, options);
    window.addEventListener('blur', dismiss, { signal: controller.signal });
    return () => controller.abort();
  });
</script>

{#if selected >= 0}
  <div
    bind:this={bar}
    class="app-no-drag absolute inset-y-0 left-2 z-[61] flex items-center"
    data-windows-menu
  >
    {#each labels as label, index (index)}
      <Button
        variant="ghost"
        size="sm"
        type="button"
        aria-haspopup="menu"
        class={selected === index ? 'bg-muted px-2' : 'px-2'}
        onmousedown={(event) => event.preventDefault()}
        onclick={() => open(index)}>{label}</Button
      >
    {/each}
  </div>
{/if}
