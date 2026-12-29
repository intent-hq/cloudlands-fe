<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';

  export const preview = definePreview<{ screenshot?: boolean }>({
    id: 'browser-activity',
    title: 'Browser activity',
    defaultState: 'opened',
    states: { opened: { props: {} }, screenshot: { props: { screenshot: true } } },
  });
</script>

<script lang="ts">
  import ToolCall from '$lib/components/chat/ToolCall.svelte';
  import { store as appStore } from '$store/renderer/store';
  import { openHiddenTab } from '$store/renderer/slices/panel-layout/panel-layout-slice';

  import { createImageSharingRaster } from '$lib/components/markdown/image-sharing.preview-fixtures';

  let { screenshot = false }: { screenshot?: boolean } = $props();
  const base64 = screenshot ? createImageSharingRaster().split(',')[1] : '';
  const workspaceId = 'browser-activity-preview';
  const destinations = [
    { tabId: 'browser-docs', url: 'https://svelte.dev/docs/svelte/overview' },
    { tabId: 'browser-local', url: 'http://daemon.localhost:5173/sandbox' },
    {
      tabId: 'browser-long',
      url: 'https://a-very-long-preview-hostname-for-narrow-chat-layouts.example.com/page',
    },
  ];
  for (const destination of destinations) {
    appStore.dispatch(
      openHiddenTab(
        workspaceId,
        {
          type: 'browser',
          closable: true,
          title: destination.url,
          browserUrl: destination.url,
          ownerAgentId: 'preview-agent',
        },
        destination.tabId,
      ),
    );
  }
</script>

<div
  class="w-full min-w-0 space-y-3 bg-background p-4 text-foreground"
  data-testid="browser-activity-preview"
  data-annotation-agent="preview-agent"
  data-annotation-workspace={workspaceId}
>
  {#if screenshot}
    <ToolCall
      {workspaceId}
      toolUse={{
        type: 'tool_use',
        id: 'take-screenshot',
        name: 'workspace_api',
        input: {
          code: "return await ws.browser.exec([{ action: 'screenshot' }])",
          summary: 'Capture the page',
        },
      }}
      result={JSON.stringify({ base64, width: 960, height: 600 })}
    />
  {/if}
  {#each screenshot ? [] : destinations as destination}
    <ToolCall
      {workspaceId}
      toolUse={{
        type: 'tool_use',
        id: `open-${destination.tabId}`,
        name: 'workspace_api',
        input: {
          code: `return await ws.browser.exec([{ action: 'openTab', url: '${destination.url}', visible: true }])`,
          summary: 'Open the preview',
        },
      }}
      result={JSON.stringify({
        action: 'openTab',
        success: true,
        result: { success: true, ...destination },
      })}
    />
  {/each}
</div>
