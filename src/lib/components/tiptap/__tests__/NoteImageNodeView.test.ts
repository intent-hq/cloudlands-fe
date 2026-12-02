/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import type { NodeViewProps } from '@tiptap/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import NoteImageNodeView from '../NoteImageNodeView.svelte';

afterEach(cleanup);

function makeProps(
  editable: boolean,
  attrs: Record<string, unknown> = {
    src: 'workspace-asset://asset-123',
    alt: 'Note image',
    title: null,
  },
): NodeViewProps {
  const editorElement = document.createElement('div');
  editorElement.tabIndex = 0;
  document.body.appendChild(editorElement);
  return {
    node: {
      attrs,
    },
    selected: false,
    editor: { isEditable: editable, view: { dom: editorElement } },
    extension: { options: { workspaceId: 'workspace-1' } },
    updateAttributes: vi.fn(),
  } as unknown as NodeViewProps;
}

describe('NoteImageNodeView', () => {
  it('opens a workspace-asset image from a read-only note click', async () => {
    render(NoteImageNodeView, { props: makeProps(false) });

    await fireEvent.click(screen.getByRole('button', { name: 'Note image' }));

    expect(screen.getByRole('dialog', { name: /image preview/i })).toBeTruthy();
  });

  it('opens the lightbox from a single click in an editable note', async () => {
    render(NoteImageNodeView, { props: makeProps(true) });

    await fireEvent.click(screen.getByRole('button', { name: 'Note image' }));

    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());
  });

  it.each(['shiftKey', 'metaKey', 'ctrlKey', 'altKey'])(
    'leaves an editable %s click to the editor selection',
    async (modifier) => {
      render(NoteImageNodeView, { props: makeProps(true) });

      await fireEvent.click(screen.getByRole('button', { name: 'Note image' }), {
        [modifier]: true,
      });

      expect(screen.queryByRole('dialog')).toBeNull();
    },
  );

  it.each(['Enter', ' '])('opens the lightbox with %s', async (key) => {
    render(NoteImageNodeView, { props: makeProps(false) });

    await fireEvent.keyDown(screen.getByRole('button', { name: 'Note image' }), { key });

    expect(screen.getByRole('dialog', { name: /image preview/i })).toBeTruthy();
  });

  it('keeps file actions without claiming an image load error proves absence', async () => {
    render(NoteImageNodeView, {
      props: makeProps(false, {
        src: 'workspace-file://workspace-1/docs/missing.png',
        alt: 'Missing image',
        title: null,
      }),
    });

    await fireEvent.error(screen.getByAltText('Missing image'));

    expect(screen.getByTestId('media-unavailable').dataset.reason).toBe('load-failed');
    expect(screen.getByRole('button', { name: /copy path/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /open file/i })).toBeTruthy();
  });

  it('does not misidentify a saved asset error as a missing repository file', async () => {
    render(NoteImageNodeView, {
      props: makeProps(false, {
        src: 'workspace-asset://workspace-1/saved.png',
        alt: 'Saved image',
      }),
    });
    await fireEvent.error(screen.getByAltText('Saved image'));
    expect(screen.getByTestId('media-unavailable').dataset.reason).toBe('load-failed');
    expect(screen.queryByRole('button', { name: /open file|copy path/i })).toBeNull();
  });

  it('renders unsupported note images as a placeholder without loading them', () => {
    render(NoteImageNodeView, {
      props: makeProps(false, {
        src: 'intent://local/file/art/logo.svg',
        alt: 'Vector logo',
        title: null,
        mediaUnsupported: 'svg',
      }),
    });

    expect(screen.queryByRole('button', { name: 'Vector logo' })).toBeNull();
    expect(screen.getByTestId('media-unavailable').dataset.reason).toBe('unsupported');
    expect(screen.getByRole('button', { name: /copy path/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /open file/i })).toBeTruthy();
  });
});
