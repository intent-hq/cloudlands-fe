<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';
  import { store as appStore } from '$store/renderer/store';
  import { setCollapseIntermediateOutput } from '$store/renderer/slices/user-preferences/user-preferences-slice';

  type Scenario = 'finished' | 'ends-on-work' | 'stopped';

  interface Props {
    scenario: Scenario;
    expanded?: boolean;
    timed?: boolean;
    /** Stream first, then finish: shows the fold settling closed. */
    finishAfterMs?: number;
  }

  function withSetting(enabled: boolean) {
    return () => {
      const previous = appStore.state.userPreferences?.collapseIntermediateOutput ?? false;
      appStore.dispatch(setCollapseIntermediateOutput(enabled));
      return () => appStore.dispatch(setCollapseIntermediateOutput(previous));
    };
  }

  export const preview = definePreview<Props>({
    id: 'turn-fold',
    title: 'Worked-for turn fold',
    defaultState: 'collapsed',
    states: {
      collapsed: { props: { scenario: 'finished' }, setup: withSetting(true) },
      expanded: { props: { scenario: 'finished', expanded: true }, setup: withSetting(true) },
      'just-finished': {
        props: { scenario: 'finished', finishAfterMs: 1500 },
        setup: withSetting(true),
      },
      'older-daemon': { props: { scenario: 'finished', timed: false }, setup: withSetting(true) },
      'setting-off': { props: { scenario: 'finished' }, setup: withSetting(false) },
      'ends-on-work': { props: { scenario: 'ends-on-work' }, setup: withSetting(true) },
      stopped: { props: { scenario: 'stopped' }, setup: withSetting(true) },
    },
  });
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import type { ContentBlock, MessageMetadata } from '$shared/types';
  import StreamingMessageContent from './StreamingMessageContent.svelte';
  import { provideOperationalPanel } from './operational-panel.svelte';
  import { turnFoldStateKey } from './turn-fold';

  let { scenario, expanded = false, timed = true, finishAfterMs }: Props = $props();

  // svelte-ignore state_referenced_locally -- each preview state mounts fresh.
  let isStreaming = $state(finishAfterMs !== undefined);
  onMount(() => {
    if (finishAfterMs === undefined) return;
    const timer = setTimeout(() => (isStreaming = false), finishAfterMs);
    return () => clearTimeout(timer);
  });

  // svelte-ignore state_referenced_locally -- each preview state mounts fresh.
  const messageId = `preview-turn-fold-${scenario}-${expanded}-${timed}`;
  const panel = provideOperationalPanel(() => undefined);
  // svelte-ignore state_referenced_locally -- each preview state mounts fresh.
  if (finishAfterMs === undefined) panel.state(turnFoldStateKey(messageId), () => ({ expanded }));

  const view = (id: string, path: string): ContentBlock[] => [
    { type: 'tool_use', id, name: 'view', input: { path } } as ContentBlock,
    { type: 'tool_result', tool_use_id: id, output: 'ok' } as ContentBlock,
  ];
  const run = (id: string, command: string): ContentBlock[] => [
    { type: 'tool_use', id, name: 'launch-process', input: { command } } as ContentBlock,
    { type: 'tool_result', tool_use_id: id, output: 'exit 0' } as ContentBlock,
  ];
  const reply: ContentBlock = {
    type: 'text',
    text: 'The fold now keeps the final reply visible. Turns that end on a tool call stay expanded, and chat search opens the fold when a match is inside it.',
  };

  const work: ContentBlock[] = [
    { type: 'text', text: 'Let me look at how tool runs collapse today.' },
    ...view('t1', 'src/lib/components/chat/operational-run-collapse.ts'),
    ...view('t2', 'src/lib/components/chat/ResponseGroup.svelte'),
    { type: 'thinking', id: 'th1', text: 'The fold has to sit outside the block paths.' },
    { type: 'text', text: 'Found it. Running the checks next.' },
    ...run('t3', 'pnpm vitest run turn-fold'),
  ];

  const content: ContentBlock[] = $derived.by(() => {
    if (scenario === 'ends-on-work') return [...work, ...view('t4', 'README.md')];
    return [...work, reply];
  });

  const metadata: MessageMetadata = $derived({
    ...(timed
      ? { turnStartedAt: '2026-12-02T10:00:00Z', turnEndedAt: '2026-12-02T10:03:12Z' }
      : {}),
    ...(scenario === 'stopped' ? { interrupted: true, interruptReason: 'user_stop' } : {}),
  });
</script>

<div class="max-w-2xl p-4">
  <StreamingMessageContent {content} {messageId} {metadata} {isStreaming} />
</div>
