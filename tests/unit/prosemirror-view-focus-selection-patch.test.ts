// @verify-changed-triggers: patches/prosemirror-view@*.patch, package.json, pnpm-lock.yaml
/**
 * Regression test for the prosemirror-view focus-selection patch
 * (intent-hq/intent#11715, intent-hq/intent#11716).
 *
 * Since prosemirror-view 1.44.0, DOMObserver treats any collapsed DOM
 * selection at the document start within 200ms of focus as a browser
 * focus-reset glitch and restores the previous selection. Clicks no longer
 * exempt it, so clicking an editor and pressing Home snapped the caret back.
 * The patch clears `lastFocus` on a keydown that ProseMirror leaves to the
 * browser: a native caret move after a key press is never a focus reset.
 */

import { Editor } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import Paragraph from '@tiptap/extension-paragraph';
import Text from '@tiptap/extension-text';
import { TextSelection } from '@tiptap/pm/state';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

type InternalView = {
  dom: HTMLElement;
  state: Editor['state'];
  domObserver: { flush: (readSel?: boolean) => void };
  domSel: { read: () => boolean; sync: (force?: boolean) => void };
  input: { lastFocus: number };
  posAtCoords: (coords: {
    left: number;
    top: number;
  }) => { pos: number; inside: number; affinity: -1 | 0 | 1 } | null;
  scrollToSelection: () => void;
};

describe('prosemirror-view focus-reset selection guard patch (#11715, #11716)', () => {
  let host: HTMLDivElement;
  let editor: Editor;

  const createEditor = (text = 'Test text') => {
    editor = new Editor({
      element: host,
      extensions: [Document, Paragraph, Text],
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text }],
          },
        ],
      },
    });
    const view = editor.view as unknown as InternalView;
    // jsdom lacks Range.prototype.getClientRects used by scrollToSelection.
    view.scrollToSelection = () => {};
    const endPos = 1 + text.length;
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, endPos)),
    );
    return { view, endPos };
  };

  const getTextNode = (view: InternalView): Text => {
    const p = view.dom.querySelector('p');
    const textNode = p?.firstChild;
    if (!textNode || textNode.nodeType !== Node.TEXT_NODE) {
      throw new Error('Expected paragraph text node');
    }
    return textNode as Text;
  };

  const setDomCaret = (node: Text, offset: number) => {
    const sel = window.getSelection();
    if (!sel) throw new Error('Expected window.getSelection()');
    sel.collapse(node, offset);
  };

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
  });

  afterEach(() => {
    editor?.destroy();
    host.remove();
  });

  it('keeps cursor moved to doc start within 200ms after click-focusing the editor', () => {
    const { view, endPos } = createEditor('Test text');
    // Stub posAtCoords because jsdom does not compute layout rects for mouse clicks.
    view.posAtCoords = () => ({ pos: endPos, inside: 0, affinity: 0 });

    view.dom.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, detail: 1 }));
    view.dom.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, detail: 1 }));

    // Simulate native Home key moving the DOM caret to offset 0 immediately after click.
    view.dom.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, key: 'Home', code: 'Home', keyCode: 36 }),
    );
    const textNode = getTextNode(view);
    setDomCaret(textNode, 0);
    view.domObserver.flush(true);

    expect(editor.state.selection.from).toBe(1);
    expect(editor.state.selection.to).toBe(1);
    expect(window.getSelection()?.focusOffset).toBe(0);
  });

  it('keeps cursor moved to doc start via Home within 200ms after non-click focus', () => {
    const { view, endPos } = createEditor('Test question');

    view.dom.focus();
    view.dom.dispatchEvent(new FocusEvent('focus'));
    view.domSel.sync(true);
    expect(editor.state.selection.from).toBe(endPos);

    view.dom.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, key: 'Home', code: 'Home', keyCode: 36 }),
    );
    const textNode = getTextNode(view);
    setDomCaret(textNode, 0);
    view.domObserver.flush(true);

    expect(editor.state.selection.from).toBe(1);
    expect(editor.state.selection.to).toBe(1);
    expect(window.getSelection()?.focusOffset).toBe(0);
  });

  it('still restores state selection when the browser spuriously resets to doc start on focus without click or keydown', () => {
    const { view, endPos } = createEditor('Keep end cursor');

    view.dom.focus();
    view.dom.dispatchEvent(new FocusEvent('focus'));
    view.domSel.sync(true);
    expect(editor.state.selection.from).toBe(endPos);

    // Browser spuriously resets DOM selection to doc start right after focus (no click/key).
    const textNode = getTextNode(view);
    setDomCaret(textNode, 0);
    view.domObserver.flush(true);

    expect(editor.state.selection.from).toBe(endPos);
    expect(editor.state.selection.to).toBe(endPos);
    expect(window.getSelection()?.focusOffset).toBe('Keep end cursor'.length);
  });
});
