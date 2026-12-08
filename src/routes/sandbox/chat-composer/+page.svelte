<script lang="ts">
  import { page } from '$app/state';
  import QueuedMessageList from '$lib/components/chat/QueuedMessageList.svelte';
  import SimpleRichInput from '$lib/components/chat/input/SimpleRichInput.svelte';
  import type { ContextItem } from '$lib/components/chat/input/context-api';
  import type { QueuedMessage } from '$shared/types';

  const timestamp = '2026-09-05T04:00:00.000Z';
  const initialState = page.url.searchParams.get('state');
  let value = $state(
    initialState === 'queue'
      ? 'Queue this follow-up while the agent is responding.'
      : initialState === 'image'
        ? 'The sidebar overlaps the list here.'
        : '',
  );
  let contextItems = $state<ContextItem[]>([]);
  let imageReady = $state(initialState !== 'image');

  /** A deterministic screenshot-like image for the attached-image state. */
  function sampleScreenshot(): string {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 400;
    const context = canvas.getContext('2d');
    if (!context) return '';
    const colors = {
      page: '#f4f4f5',
      bar: '#d4d4d8',
      side: '#e4e4e7',
      row: '#ffffff',
      mark: '#3b82f6',
    };
    context.fillStyle = colors.page;
    context.fillRect(0, 0, 640, 400);
    context.fillStyle = colors.bar;
    context.fillRect(0, 0, 640, 36);
    context.fillStyle = colors.side;
    context.fillRect(0, 36, 168, 364);
    for (let row = 0; row < 6; row += 1) {
      context.fillStyle = colors.row;
      context.fillRect(140, 64 + row * 52, 460, 40);
    }
    context.fillStyle = colors.mark;
    context.fillRect(188, 76, 120, 16);
    return canvas.toDataURL('image/png').split(',')[1] ?? '';
  }

  $effect(() => {
    if (imageReady) return;
    contextItems = [
      {
        id: 'preview-screenshot',
        type: 'file',
        label: 'screenshot.png',
        path: 'screenshot.png',
        imageData: sampleScreenshot(),
        imageMimeType: 'image/png',
      },
    ];
    imageReady = true;
  });
  let messages = $state<QueuedMessage[]>([
    {
      id: 'queued-message-one',
      content: 'Review the updated visual hierarchy and spacing.',
      messageMetadata: { fromPrincipalId: 'preview-author' },
      queuedAt: timestamp,
      position: 0,
    },
    {
      id: 'queued-message-two',
      content:
        'Then verify the full interaction flow at narrow widths and document any remaining visual differences.',
      messageMetadata: { fromPrincipalId: 'preview-author' },
      queuedAt: timestamp,
      position: 1,
    },
  ]);

  const previewState = $derived(page.url.searchParams.get('state') ?? 'rest');
  const isStreaming = $derived(previewState === 'stop' || previewState === 'queue');

  async function editMessage(messageId: string, content: string) {
    messages = messages.map((message) =>
      message.id === messageId ? { ...message, content } : message,
    );
    return { success: true };
  }

  function removeMessage(messageId: string) {
    messages = messages.filter((message) => message.id !== messageId);
  }
</script>

<article
  class="showcase-page"
  data-preview-ready={imageReady ? 'true' : 'false'}
  data-capture-state={previewState}
>
  <header>
    <h1>Chat composer</h1>
    <p>A deterministic showcase of the production rich editor and daemon-backed queue rows.</p>
  </header>

  <section
    id="chat-composer-overlays"
    class="composer-stage"
    aria-label="Chat composer preview"
    data-testid="chat-composer-showcase"
  >
    {#if previewState !== 'image'}
      <div class="pb-2">
        <QueuedMessageList
          ownPrincipalId="preview-author"
          {messages}
          onedit={editMessage}
          onremove={removeMessage}
          onsendnow={removeMessage}
        />
      </div>
    {/if}
    <SimpleRichInput
      bind:value
      bind:contextItems
      workspace={null}
      currentContext={null}
      {isStreaming}
      isResponding={isStreaming}
      editorClassName="w-full px-4! sm:px-6!"
      contentInsetClassName="w-full px-4 sm:px-6"
      tooltipPortalTarget="#chat-composer-overlays"
      edgeDocked
      onsubmit={() => {}}
      onforcesubmit={() => {}}
      onstop={() => {}}
    />
  </section>
</article>

<style>
  .showcase-page {
    display: grid;
    width: 100%;
    min-width: 0;
    gap: 2rem;
    padding: 7rem 1.5rem;
  }

  header p {
    max-width: 34rem;
  }

  h1 {
    font-size: 1.75rem;
    font-weight: 400;
    line-height: 1;
  }

  header p {
    margin-top: 0.5rem;
    color: hsl(var(--muted-foreground));
    font-size: var(--text-caption-size);
    line-height: 1.6;
  }

  .composer-stage {
    width: min(100%, 760px);
    min-width: 0;
    margin-inline: auto;
  }
</style>
