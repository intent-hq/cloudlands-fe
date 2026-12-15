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
  messageIds: string[];
  occurrenceIndex: number;
}

export interface QuoteSelectionReanchorTarget {
  rawText: string;
  text: string;
  messageIds: readonly string[];
  occurrenceIndex: number;
}

export interface QuoteSelectionReanchorResult {
  ranges: Range[];
  anchorRect: SelectionAnchorRect;
  reanchored: boolean;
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

function getRangesBoundingRect(ranges: readonly Range[]): SelectionAnchorRect | null {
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

function closestMessageId(node: Node | null, transcriptRoot: ParentNode): string | null {
  let current = closestElement(node);
  while (current) {
    const id = current.getAttribute('data-message-id');
    if (id) return id;
    if (current === transcriptRoot) return null;
    current = parentElementComposed(current);
  }
  return null;
}

function escapeAttributeSelectorValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function resolveAnchorScope(transcriptRoot: ParentNode, messageIds: readonly string[]): ParentNode {
  if (messageIds.length === 1 && 'querySelector' in transcriptRoot) {
    const scoped = transcriptRoot.querySelector(
      `[data-message-id="${escapeAttributeSelectorValue(messageIds[0])}"]`,
    );
    if (scoped) return scoped;
  }
  return transcriptRoot;
}

const BLOCK_ANCESTOR_TAGS = new Set([
  'ARTICLE',
  'BLOCKQUOTE',
  'DD',
  'DIV',
  'DT',
  'FIGCAPTION',
  'FOOTER',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'LI',
  'P',
  'PRE',
  'SECTION',
  'TD',
  'TH',
  'TR',
]);

function closestBlockAncestor(node: Node, scope: ParentNode): Element | ParentNode {
  let current = closestElement(node);
  while (current && current !== scope) {
    if (BLOCK_ANCESTOR_TAGS.has(current.tagName)) return current;
    current = parentElementComposed(current);
  }
  return scope;
}

function collapseSelectionWhitespace(value: string): string {
  return value.replace(/[\s\u00a0]+/g, ' ').trim();
}

interface CollapsedCharPosition {
  node: Text;
  startOffset: number;
  endOffset: number;
}

interface CollapsedTextIndex {
  text: string;
  positions: CollapsedCharPosition[];
}

function buildCollapsedTextIndex(
  scope: ParentNode,
  transcriptRoot: ParentNode,
  doc: Document,
): CollapsedTextIndex {
  const walker = doc.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as Element;
        if (
          el.hasAttribute('hidden') ||
          (el instanceof HTMLElement && el.style.display === 'none')
        ) {
          return NodeFilter.FILTER_REJECT;
        }
        return el.tagName === 'BR' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  let text = '';
  const positions: CollapsedCharPosition[] = [];
  let lastBlock: Element | ParentNode | null = null;
  let pendingBreak = false;
  let current = walker.nextNode();

  while (current) {
    if (current.nodeType === Node.ELEMENT_NODE) {
      if (!isNodeHidden(current, transcriptRoot)) pendingBreak = true;
    } else if (current.nodeType === Node.TEXT_NODE) {
      const textNode = current as Text;
      if (
        textNode.length > 0 &&
        isNodeInCommentableRegion(textNode, transcriptRoot) &&
        !isSelectionNodeEditable(textNode) &&
        !isNodeHidden(textNode, transcriptRoot)
      ) {
        const block = closestBlockAncestor(textNode, scope);
        if (
          (pendingBreak || (lastBlock !== null && block !== lastBlock)) &&
          text.length > 0 &&
          !text.endsWith(' ')
        ) {
          text += ' ';
          positions.push({ node: textNode, startOffset: 0, endOffset: 0 });
        }
        pendingBreak = false;
        lastBlock = block;
        const data = textNode.data;
        for (let i = 0; i < data.length; i += 1) {
          const ch = data[i];
          if (/[\s\u00a0]/.test(ch)) {
            if (text.length > 0 && !text.endsWith(' ')) {
              text += ' ';
              positions.push({ node: textNode, startOffset: i, endOffset: i + 1 });
            }
          } else {
            text += ch;
            positions.push({ node: textNode, startOffset: i, endOffset: i + 1 });
          }
        }
      }
    }
    current = walker.nextNode();
  }

  if (text.endsWith(' ')) {
    text = text.slice(0, -1);
    positions.pop();
  }

  return { text, positions };
}

function collectRangeMessageIds(
  ranges: readonly Range[],
  transcriptRoot: ParentNode,
  doc: Document,
): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const addNode = (node: Node | null) => {
    const id = closestMessageId(node, transcriptRoot);
    if (id && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  };

  for (const range of ranges) {
    addNode(range.startContainer);
    const ancestor = range.commonAncestorContainer;
    if (ancestor.nodeType !== Node.TEXT_NODE) {
      const walker = doc.createTreeWalker(ancestor, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        if (getSelectedTextSlice(range, node as Text).length > 0) {
          addNode(node);
        }
        node = walker.nextNode();
      }
    }
    addNode(range.endContainer);
  }
  return ids;
}

function computeOccurrenceIndex(
  scope: ParentNode,
  transcriptRoot: ParentNode,
  firstRange: Range,
  needle: string,
  doc: Document,
): number {
  if (!needle) return 0;
  const index = buildCollapsedTextIndex(scope, transcriptRoot, doc);
  let selectionStart = -1;
  for (let i = 0; i < index.positions.length; i += 1) {
    const pos = index.positions[i];
    if (pos.startOffset === pos.endOffset) continue;
    try {
      if (firstRange.comparePoint(pos.node, pos.startOffset) >= 0) {
        selectionStart = i;
        break;
      }
    } catch {
      return 0;
    }
  }
  if (selectionStart <= 0) return 0;

  let count = 0;
  let searchFrom = 0;
  while (searchFrom < selectionStart) {
    const found = index.text.indexOf(needle, searchFrom);
    if (found === -1 || found >= selectionStart) break;
    count += 1;
    searchFrom = found + Math.max(1, needle.length);
  }
  return count;
}

function stripSelectionWhitespace(value: string): string {
  return value.replace(/[\s\u00a0]+/g, '');
}

function areRangesConnected(
  ranges: readonly Range[],
  transcriptRoot: ParentNode,
  expectedCompactText: string,
): boolean {
  if (ranges.length === 0) return false;
  if (
    !ranges.every(
      (range) =>
        !range.collapsed &&
        range.startContainer.isConnected &&
        range.endContainer.isConnected &&
        containsComposedNode(transcriptRoot, range.startContainer) &&
        containsComposedNode(transcriptRoot, range.endContainer) &&
        !isNodeHidden(range.startContainer, transcriptRoot) &&
        !isNodeHidden(range.endContainer, transcriptRoot),
    )
  ) {
    return false;
  }
  if (!expectedCompactText) return true;
  const currentCompactText = stripSelectionWhitespace(
    ranges.map((range) => range.toString()).join(''),
  );
  return currentCompactText === expectedCompactText;
}

export function reanchorSelectionRanges(
  transcriptRoot: ParentNode | null | undefined,
  currentRanges: readonly Range[],
  target: QuoteSelectionReanchorTarget,
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
): QuoteSelectionReanchorResult | null {
  if (!transcriptRoot || !doc) return null;

  const needle =
    collapseSelectionWhitespace(target.rawText) || collapseSelectionWhitespace(target.text);
  const compactNeedle = stripSelectionWhitespace(needle);

  if (areRangesConnected(currentRanges, transcriptRoot, compactNeedle)) {
    const currentRect = getRangesBoundingRect(currentRanges);
    if (currentRect) {
      return {
        ranges: [...currentRanges],
        anchorRect: currentRect,
        reanchored: false,
      };
    }
  }

  if (!needle) return null;

  const scope = resolveAnchorScope(transcriptRoot, target.messageIds);
  const index = buildCollapsedTextIndex(scope, transcriptRoot, doc);
  const matches: number[] = [];
  let searchFrom = 0;
  while (searchFrom <= index.text.length - needle.length) {
    const found = index.text.indexOf(needle, searchFrom);
    if (found === -1) break;
    matches.push(found);
    searchFrom = found + Math.max(1, needle.length);
  }
  if (matches.length === 0) return null;

  const chosenStart = matches[Math.min(Math.max(0, target.occurrenceIndex), matches.length - 1)];
  const startPos = index.positions[chosenStart];
  const endPos = index.positions[chosenStart + needle.length - 1];
  if (!startPos || !endPos) return null;

  const range = doc.createRange();
  range.setStart(startPos.node, startPos.startOffset);
  range.setEnd(endPos.node, endPos.endOffset);
  const anchorRect = getRangesBoundingRect([range]);
  if (!anchorRect) return null;

  return {
    ranges: [range],
    anchorRect,
    reanchored: true,
  };
}

export function selectionAnchorRectsEqual(
  a: SelectionAnchorRect,
  b: SelectionAnchorRect,
  epsilon = 0.5,
): boolean {
  return (
    Math.abs(a.left - b.left) <= epsilon &&
    Math.abs(a.top - b.top) <= epsilon &&
    Math.abs(a.right - b.right) <= epsilon &&
    Math.abs(a.bottom - b.bottom) <= epsilon
  );
}

export function quotePopoverBoundsEqual(
  a: QuotePopoverBounds,
  b: QuotePopoverBounds,
  epsilon = 0.5,
): boolean {
  return (
    Math.abs(a.left - b.left) <= epsilon &&
    Math.abs(a.top - b.top) <= epsilon &&
    Math.abs(a.right - b.right) <= epsilon &&
    Math.abs(a.bottom - b.bottom) <= epsilon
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

  const messageIds = collectRangeMessageIds(liveRanges, transcriptRoot, doc);
  const scope = resolveAnchorScope(transcriptRoot, messageIds);
  const needle = collapseSelectionWhitespace(rawText) || collapseSelectionWhitespace(text);
  const occurrenceIndex = computeOccurrenceIndex(scope, transcriptRoot, liveRanges[0], needle, doc);

  return { text, rawText, ranges, anchorRect, messageIds, occurrenceIndex };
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
