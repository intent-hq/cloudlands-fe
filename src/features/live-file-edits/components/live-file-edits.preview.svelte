<script lang="ts" module>
  import { definePreview } from '$lib/component-catalog/preview-definition';

  interface PreviewProps {
    width: number;
    height: number;
    mode: 'typing' | 'finding' | 'diff' | 'paused' | 'empty' | 'narrow';
  }

  export const preview = definePreview<PreviewProps>({
    id: 'live-file-edits',
    title: 'Live File Edits',
    defaultState: 'typing',
    states: {
      typing: { props: { width: 920, height: 540, mode: 'typing' } },
      finding: { props: { width: 920, height: 540, mode: 'finding' } },
      diff: { props: { width: 920, height: 540, mode: 'diff' } },
      paused: { props: { width: 920, height: 540, mode: 'paused' } },
      empty: { props: { width: 920, height: 460, mode: 'empty' } },
      narrow: { props: { width: 492, height: 560, mode: 'narrow' } },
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
  let stageMode = $derived<'live' | 'diff'>(mode === 'diff' ? 'diff' : 'live');
  let typingPhase = $derived<'finding' | 'deleting' | 'typing' | 'done' | undefined>(
    mode === 'finding'
      ? 'finding'
      : mode === 'typing' || mode === 'narrow'
        ? 'typing'
        : mode === 'paused'
          ? 'done'
          : undefined,
  );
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
    initialStageMode={stageMode}
    previewTypingPhase={typingPhase}
  />
</section>
