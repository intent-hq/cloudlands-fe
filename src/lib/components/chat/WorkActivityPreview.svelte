<script lang="ts">
  import type { ContentBlock } from '$shared/types';
  import Fa from 'svelte-fa';
  import { faBrain, faComment } from '@fortawesome/free-solid-svg-icons';
  import type { IconDefinition } from '@fortawesome/fontawesome-common-types';
  import { classifyTool } from '$lib/utils/tool-classifier';
  import InlineMarkdownSnippet from './InlineMarkdownSnippet.svelte';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';
  import { m } from '$shared/paraglide/messages.js';
  import { buildToolResultsMap, findToolResult, resolveToolState } from './tool-result-pairing';

  let {
    blocks = [],
    constrained = true,
    isStreaming = false,
  }: { blocks?: readonly ContentBlock[]; constrained?: boolean; isStreaming?: boolean } = $props();

  const rows = $derived.by(() => {
    const recent: { text: string; icon?: IconDefinition; running?: boolean }[] = [];
    const results = buildToolResultsMap(blocks);
    // Only the newest tool call can still be in flight.
    const lastToolIndex = blocks.findLastIndex((block) => block.type === 'tool_use');
    // One row per source item; preserve chronological order with the latest at the bottom.
    for (let index = blocks.length - 1; index >= 0 && recent.length < 5; index--) {
      const block = blocks[index];
      let text = '';
      let icon: IconDefinition | undefined;
      if (block.type === 'tool_use') {
        const running =
          isStreaming &&
          index === lastToolIndex &&
          resolveToolState(block, findToolResult(results, block), true) === 'running';
        const tool = classifyTool(block.name ?? block.toolName, block.input ?? {});
        if (tool.hidden && !running) continue;
        text = [tool.verb, tool.subject, tool.path].filter(Boolean).join(' ');
        if (running && !text.trim()) text = m.events_bridge_callingTool_status();
        icon = tool.icon;
        if (running) {
          recent.unshift({ text: text.trim().slice(-1500), icon, running });
          continue;
        }
      } else if (['text', 'thinking', 'code'].includes(block.type)) {
        text = block.text ?? block.content ?? '';
        if (block.type === 'thinking') icon = faBrain;
        else if (block.type === 'code') icon = faComment;
      }
      const tail = text
        .trim()
        .split(/\r?\n/)
        .filter((line) => line.trim())
        .at(-1)
        ?.trim();
      if (tail) recent.unshift({ text: tail.slice(-1500), icon });
    }
    return recent;
  });
</script>

{#if rows.length > 0}
  <div
    class="type-body work-activity-preview min-w-0 text-muted-foreground opacity-60"
    class:constrained
    data-testid="work-activity-preview"
  >
    {#each rows as row}
      <div class="flex h-7 min-w-0 shrink-0 items-center gap-2" data-work-activity-item>
        {#if row.icon || row.running}<span
            class="flex size-5 shrink-0 items-center justify-center"
            aria-hidden="true"
          >
            {#if row.running}<IntentMarkLoader size={14} />{:else}<Fa
                icon={row.icon!}
                size={16}
                class="size-4!"
              />{/if}
          </span>{/if}
        <span class="min-w-0 truncate">
          <InlineMarkdownSnippet content={row.text} maxVisibleCharacters={1500} />
        </span>
      </div>
    {/each}
  </div>
{/if}

<style>
  .work-activity-preview {
    display: flex;
    flex-direction: column;
  }

  .work-activity-preview.constrained {
    max-height: calc(5 * 1.75rem);
    justify-content: flex-end;
    overflow: hidden;
  }
</style>
