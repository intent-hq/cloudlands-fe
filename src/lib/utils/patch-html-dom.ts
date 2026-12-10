const sourceHtmlMap = new WeakMap<Node, string>();
const lastAppliedHtmlMap = new WeakMap<HTMLElement, string>();
const replacedHostNodes = new WeakSet<Node>();

interface SelectionBookmark {
  anchorNode: Node;
  anchorOffset: number;
  focusNode: Node;
  focusOffset: number;
  anchorInside: boolean;
  focusInside: boolean;
  anchorTextOffset: number;
  focusTextOffset: number;
  selectedText: string;
}

interface TextPosition {
  node: Node;
  offset: number;
}

function isReplacedMediaElement(element: Element): boolean {
  return element.localName === 'img' || element.localName === 'video';
}

function isTrackedSignatureElement(element: Element): boolean {
  return (
    element.localName === 'img' || element.localName === 'video' || element.localName === 'pre'
  );
}

/**
 * Copy the patched-HTML identity from an element replaced by a DOM post-processor
 * (such as image framing, media fallback placeholders, or mounted diagrams) so
 * subsequent patches treat the replacement as matching its original source HTML.
 */
export function preservePatchedNodeIdentity(from: Node, to: Node): void {
  const snapshot = sourceHtmlMap.get(from);
  if (snapshot !== undefined) {
    sourceHtmlMap.set(to, snapshot);
  }
  replacedHostNodes.add(to);
}

function recordInsertSignatures(node: Node, isTopLevel: boolean): void {
  if (!(node instanceof Element)) return;
  if (isTopLevel || isTrackedSignatureElement(node)) {
    sourceHtmlMap.set(node, node.outerHTML);
  }
  for (const descendant of node.querySelectorAll('img, video, pre')) {
    sourceHtmlMap.set(descendant, descendant.outerHTML);
  }
}

function patchTextNode(current: Text, nextData: string): void {
  const prevData = current.data;
  if (prevData === nextData) return;

  const minLen = Math.min(prevData.length, nextData.length);
  let prefix = 0;
  while (prefix < minLen && prevData.charCodeAt(prefix) === nextData.charCodeAt(prefix)) {
    prefix += 1;
  }

  let prevEnd = prevData.length;
  let nextEnd = nextData.length;
  while (
    prevEnd > prefix &&
    nextEnd > prefix &&
    prevData.charCodeAt(prevEnd - 1) === nextData.charCodeAt(nextEnd - 1)
  ) {
    prevEnd -= 1;
    nextEnd -= 1;
  }

  const deleteCount = prevEnd - prefix;
  const insertText = nextData.slice(prefix, nextEnd);
  if (deleteCount === 0 && prefix === prevData.length) {
    current.appendData(insertText);
  } else {
    current.replaceData(prefix, deleteCount, insertText);
  }
}

function syncElementAttributes(current: Element, next: Element): void {
  for (const attr of Array.from(current.attributes)) {
    if (!next.hasAttribute(attr.name)) {
      current.removeAttribute(attr.name);
    }
  }
  for (const attr of Array.from(next.attributes)) {
    if (current.getAttribute(attr.name) !== attr.value) {
      current.setAttribute(attr.name, attr.value);
    }
  }
  if (current instanceof HTMLInputElement && next instanceof HTMLInputElement) {
    if (current.checked !== next.checked) current.checked = next.checked;
    if (current.disabled !== next.disabled) current.disabled = next.disabled;
  }
}

function patchChildren(currentParent: Node, nextParent: Node, isTopLevel: boolean): void {
  const nextChildren = Array.from(nextParent.childNodes);

  for (let i = 0; i < nextChildren.length; i += 1) {
    const nextChild = nextChildren[i];
    const currentChild = currentParent.childNodes[i];

    if (!currentChild) {
      recordInsertSignatures(nextChild, isTopLevel);
      currentParent.appendChild(nextChild);
      continue;
    }

    if (currentChild.nodeType === Node.TEXT_NODE && nextChild.nodeType === Node.TEXT_NODE) {
      patchTextNode(currentChild as Text, (nextChild as Text).data);
      continue;
    }

    if (currentChild.nodeType === Node.COMMENT_NODE && nextChild.nodeType === Node.COMMENT_NODE) {
      const nextComment = (nextChild as Comment).data;
      if ((currentChild as Comment).data !== nextComment) {
        (currentChild as Comment).data = nextComment;
      }
      continue;
    }

    if (nextChild instanceof Element) {
      const prevSig = sourceHtmlMap.get(currentChild);
      if (prevSig !== undefined) {
        const nextSig = nextChild.outerHTML;
        if (prevSig === nextSig) continue;

        if (
          currentChild instanceof Element &&
          !isReplacedMediaElement(currentChild) &&
          !replacedHostNodes.has(currentChild) &&
          currentChild.localName === nextChild.localName &&
          currentChild.namespaceURI === nextChild.namespaceURI
        ) {
          syncElementAttributes(currentChild, nextChild);
          patchChildren(currentChild, nextChild, false);
          sourceHtmlMap.set(currentChild, nextSig);
          continue;
        }

        recordInsertSignatures(nextChild, isTopLevel);
        currentParent.replaceChild(nextChild, currentChild);
        continue;
      }

      if (
        currentChild instanceof Element &&
        !isReplacedMediaElement(currentChild) &&
        !replacedHostNodes.has(currentChild) &&
        currentChild.localName === nextChild.localName &&
        currentChild.namespaceURI === nextChild.namespaceURI
      ) {
        const nextSig =
          isTopLevel || isTrackedSignatureElement(currentChild) ? nextChild.outerHTML : undefined;
        syncElementAttributes(currentChild, nextChild);
        patchChildren(currentChild, nextChild, false);
        if (nextSig !== undefined) sourceHtmlMap.set(currentChild, nextSig);
        continue;
      }
    }

    recordInsertSignatures(nextChild, isTopLevel);
    currentParent.replaceChild(nextChild, currentChild);
  }

  while (currentParent.childNodes.length > nextChildren.length) {
    currentParent.lastChild?.remove();
  }
}

function getTextOffsetInContainer(
  container: HTMLElement,
  targetNode: Node,
  targetOffset: number,
): number {
  const doc = container.ownerDocument;
  try {
    const range = doc.createRange();
    range.selectNodeContents(container);
    range.setEnd(targetNode, targetOffset);
    return range.toString().length;
  } catch {
    return 0;
  }
}

function captureSelectionBookmark(container: HTMLElement): SelectionBookmark | null {
  const selection = container.ownerDocument.getSelection?.();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  if (!anchorNode || !focusNode) return null;

  const anchorInside = container.contains(anchorNode);
  const focusInside = container.contains(focusNode);
  if (!anchorInside && !focusInside) return null;

  return {
    anchorNode,
    anchorOffset,
    focusNode,
    focusOffset,
    anchorInside,
    focusInside,
    anchorTextOffset: anchorInside
      ? getTextOffsetInContainer(container, anchorNode, anchorOffset)
      : 0,
    focusTextOffset: focusInside ? getTextOffsetInContainer(container, focusNode, focusOffset) : 0,
    selectedText: selection.getRangeAt(0).toString(),
  };
}

function findClosestOccurrence(haystack: string, needle: string, expectedStart: number): number {
  if (!needle) return -1;
  let bestIndex = -1;
  let bestDistance = Infinity;
  let searchFrom = 0;

  while (searchFrom <= haystack.length) {
    const index = haystack.indexOf(needle, searchFrom);
    if (index === -1) break;
    const distance = Math.abs(index - expectedStart);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = index;
      if (distance === 0) break;
    }
    searchFrom = index + 1;
  }

  return bestIndex;
}

function resolveTextOffset(
  container: HTMLElement,
  targetOffset: number,
  preferStart: boolean,
): TextPosition {
  const clamped = Math.max(0, targetOffset);
  const walker = container.ownerDocument.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let consumed = 0;
  let lastText: Text | null = null;
  let current = walker.nextNode() as Text | null;

  while (current) {
    const len = current.data.length;
    if (preferStart ? consumed + len > clamped : consumed + len >= clamped) {
      return { node: current, offset: clamped - consumed };
    }
    consumed += len;
    lastText = current;
    current = walker.nextNode() as Text | null;
  }

  if (lastText) {
    return { node: lastText, offset: lastText.data.length };
  }
  return { node: container, offset: 0 };
}

function applySelectionEndpoints(
  selection: Selection,
  doc: Document,
  anchor: TextPosition,
  focus: TextPosition,
): void {
  if (typeof selection.setBaseAndExtent === 'function') {
    selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
    return;
  }

  const range = doc.createRange();
  const relation = anchor.node.compareDocumentPosition(focus.node);
  const isBackward =
    anchor.node === focus.node
      ? anchor.offset > focus.offset
      : Boolean(relation & Node.DOCUMENT_POSITION_PRECEDING);
  if (isBackward) {
    range.setStart(focus.node, focus.offset);
    range.setEnd(anchor.node, anchor.offset);
  } else {
    range.setStart(anchor.node, anchor.offset);
    range.setEnd(focus.node, focus.offset);
  }
  selection.removeAllRanges();
  selection.addRange(range);
}

function restoreSelectionIfDisrupted(container: HTMLElement, bookmark: SelectionBookmark): void {
  const selection = container.ownerDocument.getSelection?.();
  if (!selection) return;

  const intact =
    !selection.isCollapsed &&
    selection.rangeCount > 0 &&
    selection.anchorNode === bookmark.anchorNode &&
    selection.anchorOffset === bookmark.anchorOffset &&
    selection.focusNode === bookmark.focusNode &&
    selection.focusOffset === bookmark.focusOffset &&
    bookmark.anchorNode.isConnected &&
    bookmark.focusNode.isConnected &&
    selection.getRangeAt(0).toString() === bookmark.selectedText;
  if (intact) return;

  if (bookmark.anchorInside && bookmark.focusInside) {
    const text = container.textContent ?? '';
    const isBackward = bookmark.anchorTextOffset > bookmark.focusTextOffset;
    const expectedStart = Math.min(bookmark.anchorTextOffset, bookmark.focusTextOffset);
    const matchStart = findClosestOccurrence(text, bookmark.selectedText, expectedStart);

    const startOffset = matchStart !== -1 ? matchStart : expectedStart;
    const endOffset =
      matchStart !== -1
        ? matchStart + bookmark.selectedText.length
        : Math.max(bookmark.anchorTextOffset, bookmark.focusTextOffset);
    const clampedStart = Math.min(startOffset, text.length);
    const clampedEnd = Math.min(endOffset, text.length);
    if (clampedStart === clampedEnd) return;

    const startPos = resolveTextOffset(container, clampedStart, true);
    const endPos = resolveTextOffset(container, clampedEnd, false);
    applySelectionEndpoints(
      selection,
      container.ownerDocument,
      isBackward ? endPos : startPos,
      isBackward ? startPos : endPos,
    );
    return;
  }

  if (bookmark.anchorInside && bookmark.focusNode.isConnected) {
    const newAnchor = resolveTextOffset(container, bookmark.anchorTextOffset, true);
    applySelectionEndpoints(selection, container.ownerDocument, newAnchor, {
      node: bookmark.focusNode,
      offset: bookmark.focusOffset,
    });
    return;
  }

  if (bookmark.focusInside && bookmark.anchorNode.isConnected) {
    const newFocus = resolveTextOffset(container, bookmark.focusTextOffset, false);
    applySelectionEndpoints(
      selection,
      container.ownerDocument,
      { node: bookmark.anchorNode, offset: bookmark.anchorOffset },
      newFocus,
    );
  }
}

/**
 * Patch `container`'s children in place to match `html` while preserving
 * unchanged nodes and live text selections across streaming updates.
 */
function patchHtmlDom(container: HTMLElement, html: string): void {
  if (lastAppliedHtmlMap.get(container) === html) return;

  const bookmark = captureSelectionBookmark(container);
  const template = container.ownerDocument.createElement('template');
  template.innerHTML = html;

  patchChildren(container, template.content, true);
  lastAppliedHtmlMap.set(container, html);

  if (bookmark) {
    restoreSelectionIfDisrupted(container, bookmark);
  }
}

/** Svelte action that patches an element's inner HTML in place without full teardown. */
export function patchHtml(node: HTMLElement, html: string) {
  patchHtmlDom(node, html);
  return {
    update(nextHtml: string) {
      patchHtmlDom(node, nextHtml);
    },
  };
}
