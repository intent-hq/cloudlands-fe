import { isTextEntryTarget } from '$lib/utils/text-entry';

/** @internal */
export const CHAT_COMMENTABLE_ATTR = 'data-chat-commentable';

export interface SelectionAnchorRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface QuoteSelectionCapture {
  text: string;
  rawText: string;
  ranges: Range[];
  anchorRect: SelectionAnchorRect;
}

export interface QuotePopoverBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface QuotePopoverPosition {
  left: number;
  top: number;
  width: number;
  placement: 'below' | 'above';
}

export interface QuotePopoverPositionOptions {
  preferredWidth?: number;
  margin?: number;
  gap?: number;
}

/** @internal */
export function normalizeQuotedSnippet(raw: string): string | null {
  const normalized = raw.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
  const rawLines = normalized.split('\n').map((line) => line.replace(/[ \t]+$/, ''));

  let start = 0;
  while (start < rawLines.length && rawLines[start].trim() === '') start += 1;
  let end = rawLines.length - 1;
  while (end >= start && rawLines[end].trim() === '') end -= 1;

  if (start > end) return null;

  const trimmed = rawLines.slice(start, end + 1);
  if (trimmed.length === 1) {
    const single = trimmed[0].trim();
    return single.length > 0 ? single : null;
  }

  const collapsed: string[] = [];
  for (const line of trimmed) {
    const isEmpty = line.trim() === '';
    if (isEmpty) {
      if (collapsed.at(-1) !== '') collapsed.push('');
    } else {
      collapsed.push(line);
    }
  }

  let minIndent = Infinity;
  for (const line of collapsed) {
    if (line === '') continue;
    const match = /^[ \t]*/.exec(line);
    const indent = match ? match[0].length : 0;
    if (indent < minIndent) minIndent = indent;
  }

  const dedented =
    minIndent > 0 && Number.isFinite(minIndent)
      ? collapsed.map((line) => (line === '' ? '' : line.slice(minIndent)))
      : collapsed;

  const result = dedented.join('\n');
  return result.trim().length > 0 ? result : null;
}

export function formatQuotedChatComment(snippet: string, comment: string): string {
  const normalizedSnippet = normalizeQuotedSnippet(snippet);
  const normalizedComment = comment.replace(/\r\n?/g, '\n').trim();

  if (!normalizedSnippet) return normalizedComment;

  const quoted = normalizedSnippet
    .split('\n')
    .map((line) => (line === '' ? '>' : `> ${line}`))
    .join('\n');

  return normalizedComment ? `${quoted}\n\n${normalizedComment}` : `${quoted}\n\n`;
}

export function isSelectionQuoteTriggerKey(
  event: Pick<
    KeyboardEvent,
    'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'defaultPrevented' | 'isComposing'
  >,
): boolean {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey
  ) {
    return false;
  }
  const codePoints = Array.from(event.key);
  if (codePoints.length !== 1) return false;
  return !/^[\s\p{Cc}]$/u.test(event.key);
}

function isSelectionNodeEditable(node: Node | null): boolean {
  const element = closestElement(node);
  return isTextEntryTarget(element);
}

function isContentEditableHost(element: Element): boolean {
  if (element instanceof HTMLElement) {
    if (
      element.isContentEditable === true ||
      element.contentEditable === 'true' ||
      element.contentEditable === 'plaintext-only'
    ) {
      return true;
    }
  }
  const editableHost = element.closest('[contenteditable]');
  return editableHost !== null && editableHost.getAttribute('contenteditable') !== 'false';
}

function hasAttachedEditContext(element: Element): boolean {
  let current: Element | null = element;
  while (current) {
    if ('editContext' in current && (current as { editContext?: unknown }).editContext != null) {
      return true;
    }
    current = current.parentElement;
  }
  return false;
}

/**
 * Form controls (`input`, `textarea`, `select`), EditContext-backed editors (Monaco),
 * and non-`contenteditable` ARIA textboxes maintain their caret independently of
 * `document.getSelection()`. Plain `contenteditable` elements share
 * `document.getSelection()`, so a non-collapsed selection strictly inside the
 * non-editable transcript means that `contenteditable` is not actively being edited.
 */
export function isIndependentTextControl(target: EventTarget | null | undefined): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest('input, textarea, select')) return true;
  if (hasAttachedEditContext(target)) return true;
  const island = target.closest('[contenteditable="false"]');
  const textbox = target.closest('[role="textbox"]');
  if (textbox && (!island || island.contains(textbox)) && !isContentEditableHost(textbox)) {
    return true;
  }
  return false;
}

function containsComposedNode(root: ParentNode, node: Node | null): boolean {
  if (!node) return false;
  const rootNode = root as Node;
  if (rootNode.contains(node)) return true;
  const nodeRoot = node.getRootNode();
  return nodeRoot instanceof ShadowRoot && rootNode.contains(nodeRoot.host);
}

function closestElement(node: Node | null): Element | null {
  if (!node) return null;
  if (node instanceof Element) return node;
  if (node.parentElement) return node.parentElement;
  return node.parentNode instanceof ShadowRoot ? node.parentNode.host : null;
}

function parentElementComposed(element: Element): Element | null {
  if (element.parentElement) return element.parentElement;
  const root = element.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

function isNodeInCommentableRegion(node: Node | null, transcriptRoot: ParentNode): boolean {
  let current = closestElement(node);
  while (current) {
    if (current.hasAttribute(CHAT_COMMENTABLE_ATTR)) {
      return current.getAttribute(CHAT_COMMENTABLE_ATTR) !== 'false';
    }
    if (current === transcriptRoot) return false;
    current = parentElementComposed(current);
  }
  return false;
}

function isNodeHidden(node: Node, transcriptRoot: ParentNode): boolean {
  let current = closestElement(node);
  const view = node.ownerDocument?.defaultView;
  while (current) {
    if (current.hasAttribute('hidden')) return true;
    if (current instanceof HTMLElement && (current.hidden || current.style.display === 'none')) {
      return true;
    }
    if (view?.getComputedStyle) {
      const style = view.getComputedStyle(current);
      if (style.display === 'none' || style.visibility === 'hidden') return true;
    }
    if (current === transcriptRoot) break;
    current = parentElementComposed(current);
  }
  return false;
}

function getSelectedTextSlice(range: Range, textNode: Text): string {
  const length = textNode.length;
  if (length === 0) return '';

  if (textNode === range.startContainer && textNode === range.endContainer) {
    return range.endOffset > range.startOffset
      ? textNode.data.slice(range.startOffset, range.endOffset)
      : '';
  }
  if (textNode === range.startContainer) {
    return range.startOffset < length ? textNode.data.slice(range.startOffset) : '';
  }
  if (textNode === range.endContainer) {
    return range.endOffset > 0 ? textNode.data.slice(0, range.endOffset) : '';
  }

  try {
    if (range.comparePoint(textNode, 0) === 0) {
      return textNode.data;
    }
  } catch {
    return '';
  }
  return '';
}

function hasNonWhitespaceText(value: string): boolean {
  return value.replace(/\u00a0/g, ' ').trim().length > 0;
}

function rangeHasCommentableText(range: Range, transcriptRoot: ParentNode, doc: Document): boolean {
  if (range.collapsed) return false;

  const isEligibleTextNode = (textNode: Text): boolean => {
    const slice = getSelectedTextSlice(range, textNode);
    if (!hasNonWhitespaceText(slice)) return false;
    if (!isNodeInCommentableRegion(textNode, transcriptRoot)) return false;
    if (isSelectionNodeEditable(textNode)) return false;
    if (isNodeHidden(textNode, transcriptRoot)) return false;
    return true;
  };

  const ancestor = range.commonAncestorContainer;
  if (ancestor.nodeType === Node.TEXT_NODE) {
    return isEligibleTextNode(ancestor as Text);
  }

  const walker = doc.createTreeWalker(ancestor, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as Element;
        if (
          el.hasAttribute('hidden') ||
          (el instanceof HTMLElement && el.style.display === 'none')
        ) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_SKIP;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  let current = walker.nextNode();
  while (current) {
    if (current.nodeType === Node.TEXT_NODE && isEligibleTextNode(current as Text)) {
      return true;
    }
    current = walker.nextNode();
  }
  return false;
}

function rectFromDOMRect(rect: DOMRect): SelectionAnchorRect {
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
  };
}

export function getRangesBoundingRect(ranges: readonly Range[]): SelectionAnchorRect | null {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;

  const include = (rect: DOMRect) => {
    if (rect.width <= 0 && rect.height <= 0) return;
    if (rect.left < left) left = rect.left;
    if (rect.top < top) top = rect.top;
    if (rect.right > right) right = rect.right;
    if (rect.bottom > bottom) bottom = rect.bottom;
  };

  for (const range of ranges) {
    const clientRects = range.getClientRects?.();
    if (clientRects && clientRects.length > 0) {
      for (const rect of Array.from(clientRects)) include(rect);
    } else if (range.getBoundingClientRect) {
      include(range.getBoundingClientRect());
    }
  }

  if (!Number.isFinite(left) || !Number.isFinite(top)) return null;
  return rectFromDOMRect(
    new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top)),
  );
}

export function captureTranscriptSelection(
  transcriptRoot: ParentNode | null | undefined,
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
): QuoteSelectionCapture | null {
  if (!transcriptRoot || !doc) return null;
  const selection = doc.getSelection?.();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;

  if (
    !containsComposedNode(transcriptRoot, selection.anchorNode) ||
    !containsComposedNode(transcriptRoot, selection.focusNode) ||
    isSelectionNodeEditable(selection.anchorNode) ||
    isSelectionNodeEditable(selection.focusNode)
  ) {
    return null;
  }

  const liveRanges: Range[] = [];
  const ranges: Range[] = [];
  let hasCommentableText = false;
  for (let i = 0; i < selection.rangeCount; i += 1) {
    const range = selection.getRangeAt(i);
    if (
      !containsComposedNode(transcriptRoot, range.startContainer) ||
      !containsComposedNode(transcriptRoot, range.endContainer) ||
      isSelectionNodeEditable(range.startContainer) ||
      isSelectionNodeEditable(range.endContainer)
    ) {
      return null;
    }
    if (!hasCommentableText && rangeHasCommentableText(range, transcriptRoot, doc)) {
      hasCommentableText = true;
    }
    liveRanges.push(range);
    ranges.push(range.cloneRange());
  }

  if (!hasCommentableText) return null;

  const rawText = selection.toString();
  const text = normalizeQuotedSnippet(rawText);
  if (!text) return null;

  const anchorRect = getRangesBoundingRect(liveRanges);
  if (!anchorRect) return null;

  return { text, rawText, ranges, anchorRect };
}

export function computeQuotePopoverPosition(
  anchor: SelectionAnchorRect,
  bounds: QuotePopoverBounds,
  popoverHeight: number,
  options: QuotePopoverPositionOptions = {},
): QuotePopoverPosition {
  const margin = options.margin ?? 12;
  const gap = options.gap ?? 8;
  const preferredWidth = options.preferredWidth ?? 340;

  const boundsWidth = Math.max(0, bounds.right - bounds.left);
  const availableWidth = Math.max(200, boundsWidth - margin * 2);
  const width = Math.min(preferredWidth, availableWidth);

  const minLeft = bounds.left + margin;
  const maxLeft = Math.max(minLeft, bounds.right - margin - width);
  const left = Math.min(Math.max(anchor.left, minLeft), maxLeft);

  const minTop = bounds.top + margin;
  const maxTop = Math.max(minTop, bounds.bottom - margin - popoverHeight);

  const belowTop = anchor.bottom + gap;
  if (belowTop >= minTop && belowTop <= maxTop) {
    return { left, top: belowTop, width, placement: 'below' };
  }

  const aboveTop = anchor.top - gap - popoverHeight;
  if (aboveTop >= minTop && aboveTop <= maxTop) {
    return { left, top: aboveTop, width, placement: 'above' };
  }

  return {
    left,
    top: Math.min(Math.max(belowTop, minTop), maxTop),
    width,
    placement: 'below',
  };
}
