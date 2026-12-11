<script lang="ts" module>
  import { definePreview } from '$lib/component-catalog/preview-definition';

  interface PreviewProps {
    width: number;
    height: number;
    mode: 'streaming' | 'paused' | 'empty' | 'narrow';
  }

  export const preview = definePreview<PreviewProps>({
    id: 'live-file-edits',
    title: 'Live File Edits',
    defaultState: 'streaming',
    states: {
      streaming: { props: { width: 960, height: 560, mode: 'streaming' } },
      paused: { props: { width: 960, height: 560, mode: 'paused' } },
      empty: { props: { width: 960, height: 480, mode: 'empty' } },
      narrow: { props: { width: 520, height: 580, mode: 'narrow' } },
    },
  });
</script>

<script lang="ts">
  import LiveFileEditsView from './LiveFileEditsView.svelte';
  import {
    LIVE_EDITS_PREVIEW_BASE_NOW_MS,
    LIVE_EDITS_PREVIEW_ITEMS,
  } from './live-file-edits.preview-fixtures';

  let { width, height, mode }: PreviewProps = $props();

  let items = $derived(mode === 'empty' ? [] : LIVE_EDITS_PREVIEW_ITEMS);
  let latestSequence = $derived(mode === 'empty' ? 0 : 14);
</script>

<section
  class="overflow-hidden rounded-lg border border-border bg-background text-foreground"
  style:width={`${width}px`}
  style:height={`${height}px`}
  data-live-file-edits-preview={mode}
>
  <LiveFileEditsView
    workspaceId="preview-live-edits"
    {items}
    {latestSequence}
    nowMsOverride={LIVE_EDITS_PREVIEW_BASE_NOW_MS}
    initialPaused={mode === 'paused'}
    initialSelectedId={mode === 'paused' ? 'preview-edit-3' : null}
    initialUnreadCount={mode === 'paused' ? 3 : 0}
  />
</section>
