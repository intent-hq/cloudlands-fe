<script lang="ts">
  import type { NodeViewProps } from '@tiptap/core';
  import InlineHtmlPreview from '$features/inline-html/InlineHtmlPreview.svelte';
  import { NodeViewWrapper } from '$lib/utils/tiptap/svelte-node-view';

  let { node, editor, updateAttributes }: NodeViewProps = $props();
</script>

<NodeViewWrapper class="w-full min-w-0" contenteditable="false">
  <InlineHtmlPreview
    source={node.attrs.source}
    onSourceChange={editor.isEditable ? (source) => updateAttributes({ source }) : undefined}
  />
</NodeViewWrapper>
