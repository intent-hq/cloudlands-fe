<script lang="ts">
  import { onMount } from 'svelte';
  import { Editor } from '@tiptap/core';
  import StarterKit from '@tiptap/starter-kit';
  import { processHTMLToMarkdown, processMarkdownToHTML } from '$lib/utils/markdown-processor';
  import { InlineHtmlNoteBlock } from '../InlineHtmlNoteBlock';

  let { markdown, renderAsCode = false }: { markdown: string; renderAsCode?: boolean } = $props();
  let host: HTMLDivElement;
  let editor = $state<Editor>();
  let saved = $state('');

  onMount(() => {
    const instance = new Editor({
      element: host,
      extensions: [StarterKit, InlineHtmlNoteBlock],
    });
    void processMarkdownToHTML(markdown, { renderRichFencesAsCode: renderAsCode }).then((html) => {
      if (!instance.isDestroyed) instance.commands.setContent(html);
    });
    editor = instance;
    return () => instance.destroy();
  });

  async function saveAndReload() {
    if (!editor) return;
    saved = processHTMLToMarkdown(editor.getHTML());
    const html = await processMarkdownToHTML(saved);
    editor.commands.setContent('');
    editor.commands.setContent(html);
  }
</script>

<div bind:this={host} data-testid="note-editor"></div>
<button type="button" onclick={saveAndReload}>Save and reload</button>
<output data-testid="saved-markdown">{saved}</output>
