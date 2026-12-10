import { Node } from '@tiptap/core';
import { SvelteNodeViewRenderer } from '$lib/utils/tiptap/svelte-node-view';
import InlineHtmlNoteView from './InlineHtmlNoteView.svelte';

export const InlineHtmlNoteBlock = Node.create({
  name: 'inlineHtmlNoteBlock',
  group: 'block',
  atom: true,

  addAttributes() {
    return { source: { default: '' } };
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-type="ws-block:html"][data-inline-html-source]',
        getAttrs(element) {
          try {
            return {
              source: decodeURIComponent(element.getAttribute('data-inline-html-source') ?? ''),
            };
          } catch {
            return false;
          }
        },
      },
    ];
  },

  renderHTML({ node }) {
    return [
      'div',
      {
        'data-type': 'ws-block:html',
        'data-inline-html-source': encodeURIComponent(node.attrs.source),
      },
    ];
  },

  addNodeView() {
    return SvelteNodeViewRenderer(InlineHtmlNoteView);
  },
});
