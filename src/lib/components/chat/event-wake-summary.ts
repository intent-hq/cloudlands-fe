/**
 * Shared, dependency-light helpers for summarizing workspace event wakes
 * (`[WORKSPACE EVENTS]` notifications) in the chat UI. Used by
 * EventWakeupBanner (divider banner).
 */

import { m } from '$shared/paraglide/messages.js';
import { looksLikeAgentId } from '$shared/utils/agent-name-utils';
import { extractAllContent, type AgentMessage, type QueuedMessage } from '$shared/types';
import { getHookWakeAttribution } from '$lib/utils/hook-wake-attribution';
import { getPrMonitorWakeAttribution } from '$lib/utils/pr-monitor-wake-attribution';
import { isUserAuthoredMetadata } from '$lib/utils/message-authorship';

export type AutomaticMessageKind =
  'workspace' | 'agent' | 'chief' | 'hook' | 'pr' | 'script' | 'archive' | 'system';

function metadataCandidates(message: AgentMessage): unknown[] {
  return [
    message.metadata,
    ...(message.contentBlocks ?? []).flatMap((block) =>
      block.type === 'text' ? [block.messageMetadata] : [],
    ),
  ];
}

function metadataKind(metadata: unknown): AutomaticMessageKind | null {
  if (!metadata || typeof metadata !== 'object' || !('type' in metadata)) return null;
  switch (metadata.type) {
    case 'event_notification':
      return 'workspace';
    case 'agent_message':
      return 'agent';
    case 'chief_message':
      return 'chief';
    case 'hook_wake':
      return 'hook';
    case 'pr_monitor_wake':
      return 'pr';
    case 'script_monitor_wake':
      return 'script';
    case 'workspace_archive_wake':
      return 'archive';
    default:
      return null;
  }
}

function classifyAutomaticInput(
  candidates: unknown[],
  text: () => string,
): AutomaticMessageKind | null {
  // Human stamps take precedence even when a restored block retains an old
  // automatic source tag. Benign metadata does not override block provenance.
  if (candidates.some(isExplicitHumanMetadata)) return null;
  for (const metadata of candidates) {
    const kind = metadataKind(metadata);
    if (kind) return kind;
    if (!isUserAuthoredMetadata(metadata)) return 'system';
  }
  const content = text().trimStart();
  if (content.startsWith('[WORKSPACE EVENTS]')) return 'workspace';
  if (getHookWakeAttribution(undefined, content)) return 'hook';
  if (getPrMonitorWakeAttribution(undefined, content)) return 'pr';
  return null;
}

function isExplicitHumanMetadata(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== 'object' || !isUserAuthoredMetadata(metadata)) return false;
  const md = metadata as Record<string, unknown>;
  return (
    md.type === 'question_answers' ||
    (typeof md.fromPrincipalId === 'string' && md.fromPrincipalId.trim().length > 0)
  );
}

/** Classify input provenance independently of the condensed/full transcript preference. */
export function getAutomaticMessageKind(
  message?: AgentMessage | null,
): AutomaticMessageKind | null {
  if (!message || String(message.role).toLowerCase() !== 'user') return null;
  return classifyAutomaticInput(metadataCandidates(message), () => extractAllContent(message));
}

export function isAutomaticMessage(message?: AgentMessage | null): boolean {
  return getAutomaticMessageKind(message) !== null;
}

/** Only presentation grouping: never changes delivery order or queue mutation authority. */
export function isAutomaticQueuedMessage(message: QueuedMessage): boolean {
  // A combined retry can contain both automatic and human submissions.
  if (message.recoverySources?.some((source) => source.origin === 'user')) return false;
  return classifyAutomaticInput([message.messageMetadata], () => message.content) !== null;
}

const FAILURE_STATE =
  /^(?:failed|failure|error|bailed|bailout|evicted|cancelled|canceled|expired|timeout|timed[_ -]?out)(?:$|[_:-])/i;

function hasFailureFields(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const fields = value as Record<string, unknown>;
  if (
    typeof fields.exitCode === 'number' &&
    Number.isFinite(fields.exitCode) &&
    fields.exitCode !== 0
  )
    return true;
  if (
    [fields.reason, fields.status].some(
      (state) => typeof state === 'string' && FAILURE_STATE.test(state.trim()),
    )
  )
    return true;
  const error = fields.error;
  return (
    error === true ||
    (typeof error === 'string' && error.trim().length > 0) ||
    (error !== null && typeof error === 'object' && !Array.isArray(error))
  );
}

/** Attention comes from structured failure facts, never words in an event body. */
export function hasAutomaticMessageFailure(message?: AgentMessage | null): boolean {
  if (!isAutomaticMessage(message) || !message) return false;
  return metadataCandidates(message).some((metadata) => {
    if (hasFailureFields(metadata)) return true;
    if (!metadata || typeof metadata !== 'object' || !('events' in metadata)) return false;
    return (
      Array.isArray(metadata.events) &&
      metadata.events.some((event: unknown) => {
        if (!event || typeof event !== 'object') return false;
        if ('type' in event && typeof event.type === 'string') {
          const separator = event.type.lastIndexOf(':');
          if (separator > 0 && FAILURE_STATE.test(event.type.slice(separator + 1))) return true;
        }
        return 'data' in event && hasFailureFields(event.data);
      })
    );
  });
}

/** Match both current subscription metadata and restored legacy wake messages. */
export function isEventWakeMessage(message?: AgentMessage): boolean {
  if (!message) return false;
  return (
    classifyAutomaticInput(metadataCandidates(message), () => extractAllContent(message)) ===
    'workspace'
  );
}

/** First value that is a non-empty (non-whitespace) string, if any. */
export function firstNonEmptyString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim().length > 0) return value;
  }
  return undefined;
}

/**
 * Extract agentId + display name from one legacy wake-message event line
 * (the text after the "N. [type] " prefix). Name sources, in order: a quoted
 * "Name", else the daemon's unquoted `Child agent NAME (agent-id)` wording.
 * Names that are themselves agent-id-shaped are dropped so callers never
 * render a raw UUID.
 */
export function parseLegacyEventLine(rawSummary: string): {
  agentId?: string;
  agentName?: string;
} {
  // Extract agentId - try new format first: {{agentId:xxx}}
  let agentId = rawSummary.match(/\{\{agentId:([^}]+)\}\}/)?.[1];
  // Fallback: old format with ID in parentheses: (agent-xxx-xxx-xxx)
  if (!agentId) agentId = rawSummary.match(/\((agent-[a-f0-9-]+)\)/i)?.[1];

  let agentName = rawSummary.match(/"([^"]+)"/)?.[1];
  if (!agentName) {
    agentName = rawSummary.match(/child agent\s+(.+?)\s*\(agent-[a-f0-9-]+\)/i)?.[1];
  }
  if (agentName && looksLikeAgentId(agentName)) agentName = undefined;
  return { agentId, agentName };
}

/** Ordered mapping of non-agent event-type prefixes to human category labels. */
const EVENT_CATEGORY_LABELS: ReadonlyArray<readonly [prefix: string, label: () => string]> = [
  ['file:', () => m.chat_eventWake_category_fileChanges()],
  ['task:', () => m.chat_eventWake_category_taskUpdates()],
  ['note:', () => m.chat_eventWake_category_noteChanges()],
  ['git:', () => m.chat_eventWake_category_gitActivity()],
  ['terminal:', () => m.chat_eventWake_category_terminalActivity()],
  ['test:', () => m.chat_eventWake_category_testActivity()],
  ['build:', () => m.chat_eventWake_category_buildActivity()],
  ['comment:', () => m.chat_eventWake_category_commentUpdates()],
  ['workspace:', () => m.chat_eventWake_category_workspaceUpdates()],
  ['spec:', () => m.chat_eventWake_category_specUpdates()],
  ['goal:', () => m.chat_eventWake_category_goalUpdates()],
];

/** Map non-agent event types to human category labels (e.g. "file changes"). */
export function categorizeEventTypes(types: string[]): string[] {
  return EVENT_CATEGORY_LABELS.filter(([prefix]) => types.some((t) => t.startsWith(prefix))).map(
    ([, label]) => label(),
  );
}
