<script lang="ts">
  import OperationalWindow from '../OperationalWindow.svelte';
  import { provideOperationalPanel } from '../operational-panel.svelte';

  export interface ReactivityRowItem {
    key: string;
    kind: 'tool';
    estimatedHeight: number;
  }

  let {
    items,
    teardownTick = 0,
    showSecond = false,
    secondItems = [],
    ready,
  }: {
    items: ReactivityRowItem[];
    teardownTick?: number;
    showSecond?: boolean;
    secondItems?: ReactivityRowItem[];
    ready: (panel: ReturnType<typeof provideOperationalPanel>) => void;
  } = $props();

  const panel = provideOperationalPanel(() => undefined);
  // svelte-ignore state_referenced_locally -- report the owner once at attachment
  ready(panel);

  const derivedInTeardown = $derived(teardownTick * 2);

  function readDerivedOnDestroy(_node: HTMLElement) {
    return {
      destroy() {
        void derivedInTeardown;
      },
    };
  }
</script>

<OperationalWindow scope="main" {items}>
  {#snippet row(item)}
    <div data-test-row={item.key} use:readDerivedOnDestroy>{item.key}</div>
  {/snippet}
</OperationalWindow>

{#if showSecond}
  <OperationalWindow scope="sibling" items={secondItems}>
    {#snippet row(item)}
      <div data-test-sibling-row={item.key}>{item.key}</div>
    {/snippet}
  </OperationalWindow>
{/if}
