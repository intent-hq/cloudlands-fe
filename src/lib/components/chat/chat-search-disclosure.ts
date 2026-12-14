const CHAT_SEARCH_EXPAND_EVENT = 'chatsearchexpand';
const CHAT_SEARCH_RESTORE_EVENT = 'chatsearchrestore';
const CHAT_SEARCH_DISCLOSURE_ID_ATTR = 'data-chat-search-disclosure-id';

export const AUTOMATIC_DISCLOSURE_ID = 'automatic' as const;

export type LiveUpdateReplyId = `live-${string}`;
export type ResponseDisclosurePath = `response:${string}`;
export type ResponseEventsDisclosurePath = `response-events:${string}`;
export type HistoryDisclosurePath = `live-history:${string}`;
export type BackgroundUpdatesGroupPath = `request-background:${string}`;
export type BackgroundUpdateSectionPath = `request-background:${string}:${string}`;

export type ChatSectionDisclosurePath =
  | ResponseDisclosurePath
  | ResponseEventsDisclosurePath
  | HistoryDisclosurePath
  | BackgroundUpdatesGroupPath
  | BackgroundUpdateSectionPath;

export type GroupDisclosureId<P extends string = string> = `group:${P}`;
export type ThinkingDisclosureId<P extends string = string> = `thinking:${P}`;

export interface MessageResponseDisclosurePaths {
  activity?: ResponseDisclosurePath;
  events?: BackgroundUpdateSectionPath;
  history?: HistoryDisclosurePath;
}

export function liveUpdateReplyId(groupId: string): LiveUpdateReplyId {
  return `live-${groupId}`;
}

export function responseDisclosurePath(responseKey: string): ResponseDisclosurePath {
  return `response:${responseKey}`;
}

export function responseEventsDisclosurePath(responseKey: string): ResponseEventsDisclosurePath {
  return `response-events:${responseKey}`;
}

export function historyDisclosurePath(historyId: string): HistoryDisclosurePath {
  return `live-history:${historyId}`;
}

export function backgroundUpdatesGroupPath(groupId: string): BackgroundUpdatesGroupPath {
  return `request-background:${groupId}`;
}

export function backgroundUpdateSectionPath(
  groupId: string,
  sectionId: string,
): BackgroundUpdateSectionPath {
  return `${backgroundUpdatesGroupPath(groupId)}:${sectionId}`;
}

export function groupDisclosureId<P extends string>(path: P): GroupDisclosureId<P> {
  return `group:${path}`;
}

export function thinkingDisclosureId<P extends string>(path: P): ThinkingDisclosureId<P> {
  return `thinking:${path}`;
}

export function backgroundUpdatesGroupDisclosureId(
  groupId: string,
): GroupDisclosureId<BackgroundUpdatesGroupPath> {
  return groupDisclosureId(backgroundUpdatesGroupPath(groupId));
}

export function backgroundUpdateSectionDisclosureId(
  groupId: string,
  sectionId: string,
): GroupDisclosureId<BackgroundUpdateSectionPath> {
  return groupDisclosureId(backgroundUpdateSectionPath(groupId, sectionId));
}

function escapeAttributeValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/["\\\n\r\f]/g, (char) =>
    char === '"' || char === '\\' ? `\\${char}` : `\\${char.charCodeAt(0).toString(16)} `,
  );
}

function searchDisclosureSelector(disclosureId: string): string {
  return `[${CHAT_SEARCH_DISCLOSURE_ID_ATTR}="${escapeAttributeValue(disclosureId)}"]`;
}

export function querySearchDisclosure(
  root: ParentNode | null | undefined,
  disclosureId: string,
): Element | undefined {
  return root?.querySelector(searchDisclosureSelector(disclosureId)) ?? undefined;
}

export function queryGroupDisclosure(
  root: ParentNode | null | undefined,
  path: ChatSectionDisclosurePath,
): Element | undefined {
  return querySearchDisclosure(root, groupDisclosureId(path));
}

interface SearchDisclosureHandlers {
  onExpand?: () => void;
  onRestore?: () => void;
}

export function searchDisclosureEvents(
  node: HTMLElement,
  initialHandlers: SearchDisclosureHandlers,
) {
  let handlers = initialHandlers;
  const expand = () => handlers.onExpand?.();
  const restore = () => handlers.onRestore?.();
  node.addEventListener(CHAT_SEARCH_EXPAND_EVENT, expand);
  node.addEventListener(CHAT_SEARCH_RESTORE_EVENT, restore);
  return {
    update(nextHandlers: SearchDisclosureHandlers) {
      handlers = nextHandlers;
    },
    destroy() {
      node.removeEventListener(CHAT_SEARCH_EXPAND_EVENT, expand);
      node.removeEventListener(CHAT_SEARCH_RESTORE_EVENT, restore);
    },
  };
}

export function requestSearchDisclosure(node: Element, expand: boolean) {
  node.dispatchEvent(
    new CustomEvent(expand ? CHAT_SEARCH_EXPAND_EVENT : CHAT_SEARCH_RESTORE_EVENT),
  );
}
