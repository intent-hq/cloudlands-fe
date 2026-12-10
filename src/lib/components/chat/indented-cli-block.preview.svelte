<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';

  export const preview = definePreview({
    id: 'indented-cli-block',
    title: 'CLI block inside a list item',
    defaultState: 'list',
    states: { list: { props: {} } },
  });
</script>

<script lang="ts">
  import type { ContentBlock } from '$shared/types/content-block';
  import MessageContent from './MessageContent.svelte';

  const fence = '```';
  const content: ContentBlock[] = [
    {
      type: 'text',
      text: [
        "**What I'd do next**",
        '',
        '1. You replace the local install; that is a change to your machine, so I left it to you:',
        '',
        `   ${fence}ws-block:cli`,
        '   {"command": "brew uninstall --cask periphery && brew untap peripheryapp/periphery && brew install periphery", "description": "Replace the cask install with the Homebrew formula"}',
        `   ${fence}`,
        '2. Then rerun the scan.',
      ].join('\n'),
    },
  ];
</script>

<div class="max-w-2xl p-4">
  <MessageContent agentId="preview-indented-cli" workspaceId="preview-indented-cli" {content} />
</div>
