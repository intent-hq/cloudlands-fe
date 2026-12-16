import type { Action } from 'svelte/action';
import { isTextEntryTarget } from '$lib/utils/text-entry';

const CONTAINED_ATTR = 'data-selection-contained';
const SCOPE_ATTR = 'data-selection-scope-active';

let activeScope: HTMLElement | null = null;

/**
 * Editable text (a composer, an inline rename) stays selectable under
 * `user-select: none`, so the browser can still move the selection's end
 * there. Pull it back to the nearest edge of the scope.
 */
function clampToScope() {
  const scope = activeScope;
  const selection = document.getSelection();
  if (!scope || !selection?.anchorNode || !selection.focusNode) return;
  if (!scope.contains(selection.anchorNode) || scope.contains(selection.focusNode)) return;
  const after =
    scope.compareDocumentPosition(selection.focusNode) & Node.DOCUMENT_POSITION_FOLLOWING;
  selection.extend(scope, after ? scope.childNodes.length : 0);
}

function release() {
  activeScope?.removeAttribute(SCOPE_ATTR);
  activeScope = null;
  document.documentElement.removeAttribute(CONTAINED_ATTR);
  document.removeEventListener('selectionchange', clampToScope);
  window.removeEventListener('pointerup', finish, true);
  window.removeEventListener('pointercancel', finish, true);
  window.removeEventListener('blur', finish);
}

function finish() {
  clampToScope();
  release();
}

/**
 * Keeps a drag selection that starts inside `node` within it. While the pointer
 * is down, the rest of the document is unselectable (app.css), so dragging over
 * the sidebar, panel headers or another pane does not paint the selection there.
 */
export const containSelection: Action<HTMLElement> = (node) => {
  const handlePointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || isTextEntryTarget(event.target)) return;
    release();
    activeScope = node;
    node.setAttribute(SCOPE_ATTR, '');
    document.documentElement.setAttribute(CONTAINED_ATTR, '');
    document.addEventListener('selectionchange', clampToScope);
    window.addEventListener('pointerup', finish, true);
    window.addEventListener('pointercancel', finish, true);
    window.addEventListener('blur', finish);
  };

  node.addEventListener('pointerdown', handlePointerDown);

  return {
    destroy() {
      node.removeEventListener('pointerdown', handlePointerDown);
      if (activeScope === node) release();
    },
  };
};
