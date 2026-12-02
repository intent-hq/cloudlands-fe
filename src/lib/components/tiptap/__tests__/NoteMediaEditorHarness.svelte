<script lang="ts">
  /** CT harness: production note image and video node views inside a real TipTap editor. */
  import { onMount } from 'svelte';
  import { Editor, type JSONContent } from '@tiptap/core';
  import StarterKit from '@tiptap/starter-kit';
  import { Table } from '@tiptap/extension-table';
  import { TableRow } from '@tiptap/extension-table-row';
  import { TableHeader } from '@tiptap/extension-table-header';
  import { TableCell } from '@tiptap/extension-table-cell';
  import { NoteImage } from '../NoteImage';
  import { NoteVideo } from '../NoteVideo';

  interface Props {
    src: string;
    videoSrc?: string;
    editable?: boolean;
  }

  let { src, videoSrc, editable = true }: Props = $props();

  let editorElement: HTMLDivElement;
  let docTypes = $state('');

  onMount(() => {
    const image = (alt: string): JSONContent => ({ type: 'image', attrs: { src, alt } });
    const cell = (type: 'tableHeader' | 'tableCell', content: JSONContent[]): JSONContent => ({
      type,
      content,
    });
    const editor = new Editor({
      element: editorElement,
      editable,
      extensions: [
        StarterKit,
        NoteImage.configure({ inline: false, allowBase64: true }),
        NoteVideo,
        Table.configure({ resizable: false, renderWrapper: true }),
        TableRow,
        TableHeader,
        TableCell,
      ],
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Before the image.' }] },
          image('Paragraph image'),
          ...(videoSrc ? [{ type: 'video', attrs: { src: videoSrc, name: 'Demo video' } }] : []),
          {
            type: 'table',
            content: [
              {
                type: 'tableRow',
                content: [
                  cell('tableHeader', [
                    { type: 'paragraph', content: [{ type: 'text', text: 'Step' }] },
                  ]),
                  cell('tableHeader', [
                    { type: 'paragraph', content: [{ type: 'text', text: 'Shot' }] },
                  ]),
                ],
              },
              {
                type: 'tableRow',
                content: [
                  cell('tableCell', [
                    { type: 'paragraph', content: [{ type: 'text', text: 'back' }] },
                  ]),
                  cell('tableCell', [image('Table image')]),
                ],
              },
            ],
          },
          { type: 'paragraph' },
        ],
      },
    });

    const syncDoc = () =>
      (docTypes = JSON.stringify(editor.getJSON().content?.map((block) => block.type)));
    syncDoc();
    editor.on('update', syncDoc);

    return () => editor.destroy();
  });
</script>

<div bind:this={editorElement} class="tiptap-editor-wrapper" data-testid="editor"></div>
<output hidden data-testid="note-blocks">{docTypes}</output>
