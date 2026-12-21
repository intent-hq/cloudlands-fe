<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';

  interface Props {
    state?: 'home-only' | 'many' | 'unavailable' | 'loading' | 'failed';
  }

  export const preview = definePreview<Props>({
    id: 'terminal-target-menu',
    title: 'Terminal target menu',
    defaultState: 'many',
    states: {
      'home-only': { props: { state: 'home-only' } },
      many: { props: { state: 'many' } },
      unavailable: { props: { state: 'unavailable' } },
      loading: { props: { state: 'loading' } },
      failed: { props: { state: 'failed' } },
    },
  });
</script>

<script lang="ts">
  import type { TerminalTarget } from '$lib/client/app-client';
  import TerminalTargetMenu from './TerminalTargetMenu.svelte';

  let { state: scenario = 'many' }: Props = $props();

  const home: TerminalTarget = {
    kind: 'home',
    nodeId: 'mac-studio',
    label: 'Mac Studio',
    available: true,
  };
  const rows: Record<string, TerminalTarget[]> = {
    'home-only': [home],
    many: [
      home,
      {
        kind: 'agent',
        nodeId: 'e2b-1',
        remoteAgentId: 'a1',
        label: 'Fix flaky login test',
        machineName: 'E2B sandbox',
        available: true,
      },
      {
        kind: 'agent',
        nodeId: 'linux-box',
        remoteAgentId: 'a2',
        label: 'Docs sweep',
        machineName: 'Linux box',
        available: true,
      },
      { kind: 'machine', nodeId: 'linux-box', label: 'Linux box', available: true },
      { kind: 'machine', nodeId: 'build-01', label: 'build-01', available: true },
    ],
    unavailable: [
      { ...home, available: false, reason: 'home-unavailable' },
      {
        kind: 'agent',
        nodeId: 'old-mac',
        remoteAgentId: 'a3',
        label: 'Release notes',
        machineName: 'Old MacBook',
        available: false,
        reason: 'update-required',
      },
      {
        kind: 'machine',
        nodeId: 'laptop',
        label: 'Travel laptop',
        available: false,
        reason: 'offline',
      },
    ],
  };

  function load(): Promise<TerminalTarget[]> {
    if (scenario === 'loading') return new Promise(() => {});
    if (scenario === 'failed') return Promise.reject(new Error('offline'));
    return Promise.resolve(rows[scenario] ?? []);
  }
</script>

<section class="flex h-80 w-96 items-end p-4" data-testid="terminal-target-menu-preview">
  <TerminalTargetMenu
    enabled
    defaultOpen
    staticPosition
    loadTargets={load}
    onCreate={() => {}}
  />
</section>
