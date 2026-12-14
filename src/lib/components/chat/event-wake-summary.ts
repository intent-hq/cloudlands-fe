/**
 * Shared, dependency-light helpers for summarizing workspace event wakes
 * (`[WORKSPACE EVENTS]` notifications) in the chat UI. Used by
 * EventWakeupBanner (divider banner).
 */

import { m } from '$shared/paraglide/messages.js';
import { looksLikeAgentId } from '$shared/utils/agent-name-utils';
import { extractAllContent, type AgentMessage, type QueuedMessage } from '$shared/types';
import {
  confirmLineageAttribution,
  getAgentMessageAttribution,
  resolveLineageWorkspaceTitle,
} from '$lib/utils/agent-message-attribution';
import { getHookWakeAttribution } from '$lib/utils/hook-wake-attribution';
import {
  getPrMonitorWakeAttribution,
  getPrMonitorWakeChipLabel,
} from '$lib/utils/pr-monitor-wake-attribution';
import { getPrMonitorWakeSummary } from '$lib/utils/pr-monitor-wake-summary';
import { getUserMessagePreviewText } from '$lib/utils/user-message-presentation';
import { isUserAuthoredMetadata } from '$lib/utils/message-authorship';
import { TASK_STATUS_LABELS } from '$lib/components/workspace/utils/task-status-display';
import { formatInteger } from '$lib/i18n/format';
import { getActivityLabel } from '$features/events/activity-labels';
import { WorkspaceEventType, type WorkspaceEvent } from '$features/events/types';
import {
  getAutomatedWakePresentation,
  getScriptMonitorWakeSummary,
  type ScriptMonitorWakeSummary,
} from './automated-wake-presentation';

type AutomaticMessageKind =
  'workspace' | 'agent' | 'chief' | 'lineage' | 'hook' | 'pr' | 'script' | 'archive' | 'system';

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
    case 'lineage_message':
      return 'lineage';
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

/**
 * Classify input provenance independently of the condensed/full transcript preference.
 * @internal Exported so classification tests can verify exact source categories and
 * metadata precedence; production consumers use isAutomaticMessage below.
 */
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
    [fields.reason, fields.status, fields.outcome].some(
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
    if (
      metadata &&
      typeof metadata === 'object' &&
      'result' in metadata &&
      hasFailureFields(metadata.result)
    )
      return true;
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

/** Presentation only: original events and report payloads stay in the transcript. */
export function getAgentEventWakeSummary(message?: AgentMessage | null): {
  agentName?: string;
  agentId?: string;
  bookkeeping: boolean;
} | null {
  if (!message || !isAutomaticMessage(message)) return null;
  const text = extractAllContent(message).trim();
  const header =
    /^\[WORKSPACE EVENTS\]\s+Child agent\s+.+?\s+\(agent-[a-f0-9-]+\)\s+(completed|reported)\.(?=\s|$)/i.exec(
      text,
    );
  const legacyName = header ? parseLegacyEventLine(header[0]).agentName : undefined;
  const legacyId = header ? /\((agent-[a-f0-9-]+)\)/i.exec(header[0])?.[1] : undefined;
  const candidates = metadataCandidates(message).filter(
    (value): value is Record<string, unknown> =>
      value !== null &&
      typeof value === 'object' &&
      'type' in value &&
      value.type === 'event_notification',
  );
  const metadata =
    candidates.find((value) => Array.isArray(value.events) && value.events.length > 0) ??
    candidates[0];
  if (metadata) {
    const rawEvents = Array.isArray(metadata.events) ? metadata.events : [];
    const events = rawEvents.filter(
      (value): value is Record<string, unknown> =>
        value !== null && typeof value === 'object' && !Array.isArray(value),
    );
    if (events.length !== rawEvents.length) return null;
    const types = events.length
      ? events.map((event) => event.type)
      : Array.isArray(metadata.eventTypes)
        ? metadata.eventTypes
        : [];
    if (
      !types.length ||
      types.some((type) => typeof type !== 'string' || !type.startsWith('agent:'))
    )
      return null;
    const data = events.map((event) =>
      event.data !== null && typeof event.data === 'object' && !Array.isArray(event.data)
        ? (event.data as Record<string, unknown>)
        : {},
    );
    const names = [
      ...new Set(
        data
          .map((value) => firstNonEmptyString(value.agentName, value.name))
          .filter((name): name is string => !!name && !looksLikeAgentId(name))
          .map((name) => name.trim()),
      ),
    ];
    const agentName =
      names.reduce(
        (first, second) =>
          first ? m.chat_eventWakeup_summaryJoin_label({ first, second }) : second,
        '',
      ) || legacyName;
    const agentIds = [
      ...new Set(data.map((value) => firstNonEmptyString(value.agentId)?.trim()).filter(Boolean)),
    ];
    // Event data names the agent when present; the legacy header still identifies it otherwise.
    const agentId = agentIds.length === 1 ? agentIds[0] : agentIds.length ? undefined : legacyId;
    return {
      agentName,
      ...(agentId ? { agentId } : {}),
      bookkeeping:
        types.every((type) => type === 'agent:idle' || type === 'agent:completed') &&
        !/\bReport:\s*\S/i.test(text) &&
        !data.some(
          (value) =>
            hasFailureFields(value) ||
            firstNonEmptyString(value.completionReport, value.report, value.lastResponseSummary),
        ),
    };
  }
  if (!header) return null;
  const tail = text.slice(header[0].length).trim();
  return {
    agentName: legacyName,
    agentId: legacyId,
    bookkeeping:
      header[1].toLowerCase() === 'completed' &&
      (!tail ||
        /^(?:NOTE: this wake consumed your one-shot watch\b|\[SYSTEM NOTE\] This message was queued at\b)/.test(
          tail,
        )),
  };
}

const knownEventTypes = new Set<string>(Object.values(WorkspaceEventType));

/** How much each agent event tells the reader; the highest one names the agent's update. */
const AGENT_EVENT_TITLE_RANK: Readonly<Record<string, number>> = {
  'agent:idle': 1,
  'agent:completed': 2,
  'agent:message': 3,
  'agent:reportToParent': 3,
  'agent:failed': 4,
};

/**
 * Keep one title event per agent: a report plus its idle bookkeeping reads as one
 * "sent a message", not "sent a message & finished". Other events pass through in order.
 * @internal Exported for the title tests.
 */
export function collapseAgentEventsForTitle(events: readonly unknown[]): unknown[] {
  const identity = (event: unknown): string | undefined => {
    if (!event || typeof event !== 'object' || !('type' in event)) return undefined;
    if (typeof event.type !== 'string' || !Object.hasOwn(AGENT_EVENT_TITLE_RANK, event.type))
      return undefined;
    const data =
      'data' in event && event.data && typeof event.data === 'object' && !Array.isArray(event.data)
        ? (event.data as Record<string, unknown>)
        : {};
    const agentId = firstNonEmptyString(data.agentId)?.trim();
    if (agentId) return `id:${agentId}`;
    const name = firstNonEmptyString(data.agentName, data.name)?.trim();
    return name && !looksLikeAgentId(name) ? `name:${name}` : undefined;
  };
  const rank = (event: unknown) => AGENT_EVENT_TITLE_RANK[(event as { type: string }).type];
  const chosen = new Map<string, unknown>();
  for (const event of events) {
    const key = identity(event);
    if (!key) continue;
    const current = chosen.get(key);
    if (current === undefined || rank(event) > rank(current)) chosen.set(key, event);
  }
  return events.filter((event) => {
    const key = identity(event);
    return !key || chosen.get(key) === event;
  });
}

/** Optional store-backed context for confirming cross-workspace lineage senders. */
export interface UpdateRowPresentationContext {
  lineageSenderVerified?: boolean;
  conversationWorkspaceId?: string | null;
  workspaceTitle?: (workspaceId: string) => string | null | undefined;
  senderAgentWorkspaceId?: (agentId: string) => string | null | undefined;
}

function resolveAgentUpdateSender(
  metadata: Record<string, unknown> | undefined,
  kind: 'agent' | 'chief' | 'lineage',
  context?: UpdateRowPresentationContext,
): string | undefined {
  const clean = (value?: string) => (value?.trim() ? unwrapQuotes(value) : undefined);
  if (kind === 'chief') return m.layout_chiefCard_title();
  if (kind === 'lineage') {
    const attribution = getAgentMessageAttribution(metadata);
    if (attribution?.kind === 'lineage') {
      if (context !== undefined) {
        const shown = confirmLineageAttribution(attribution, {
          lineageSenderVerified: !!context.lineageSenderVerified,
          conversationWorkspaceId: context.conversationWorkspaceId,
          senderAgentWorkspaceId: context.senderAgentWorkspaceId?.(attribution.fromAgentId),
        });
        if (shown.kind === 'lineage') {
          const workspace = resolveLineageWorkspaceTitle(
            shown,
            context.workspaceTitle?.(shown.fromWorkspaceId),
            m.layout_workspaceTabStrip_untitled_label(),
          );
          const name = !looksLikeAgentId(shown.displayName) ? clean(shown.displayName) : undefined;
          return name ? m.chat_request_lineageSender_label({ name, workspace }) : workspace;
        }
        return shown.kind === 'agent' && !looksLikeAgentId(shown.displayName)
          ? clean(shown.displayName)
          : undefined;
      }
      return !looksLikeAgentId(attribution.displayName)
        ? clean(attribution.displayName)
        : undefined;
    }
    const fallback =
      attribution && attribution.kind === 'agent'
        ? attribution.displayName
        : firstNonEmptyString(metadata?.fromAgentName, metadata?.agentName, metadata?.name);
    return fallback && !looksLikeAgentId(fallback) ? clean(fallback) : undefined;
  }
  const name = firstNonEmptyString(metadata?.fromAgentName, metadata?.agentName, metadata?.name);
  return name && !looksLikeAgentId(name) ? clean(name) : undefined;
}

/** Describe the delivered event, independently of its report or subsequent live state. */
export function getEventWakeSummary(
  message: AgentMessage,
  context?: UpdateRowPresentationContext,
): string | undefined {
  const kind = getAutomaticMessageKind(message);
  const candidates = metadataCandidates(message).filter(
    (value): value is Record<string, unknown> =>
      value !== null && typeof value === 'object' && !Array.isArray(value),
  );
  if (kind === 'agent' || kind === 'chief' || kind === 'lineage') {
    const metadata = candidates.find((value) => metadataKind(value) === kind);
    const name = resolveAgentUpdateSender(metadata, kind, context);
    return name
      ? m.events_activity_nameSentMessage_label({ name })
      : m.events_activity_agentSentMessage_label();
  }
  if (kind !== 'workspace') return undefined;
  const metadata =
    candidates.find(
      (value) =>
        value.type === 'event_notification' &&
        Array.isArray(value.events) &&
        value.events.length > 0,
    ) ?? candidates.find((value) => value.type === 'event_notification');
  const legacyAgent = getAgentEventWakeSummary(message);
  const events =
    Array.isArray(metadata?.events) && metadata.events.length > 0
      ? metadata.events
      : Array.isArray(metadata?.eventTypes)
        ? metadata.eventTypes.map((type) => ({ type, data: { agentName: legacyAgent?.agentName } }))
        : [];
  if (events.length >= 5)
    return m.chat_eventWakeup_eventCount_many({ count: formatInteger(events.length) });
  const labels = collapseAgentEventsForTitle(events).flatMap((event: unknown): string[] => {
    if (!event || typeof event !== 'object' || !('type' in event)) return [];
    const type = event.type;
    if (typeof type !== 'string') return [];
    const data: Record<string, unknown> =
      'data' in event && event.data && typeof event.data === 'object' && !Array.isArray(event.data)
        ? { ...event.data }
        : {};
    const task = getTaskEventPresentation(type, data);
    if (task) return [task.summary];
    if (type.startsWith('agent:')) {
      for (const field of ['name', 'agentName'] as const)
        if (typeof data[field] === 'string' && looksLikeAgentId(data[field])) delete data[field];
    }
    const activityType = type === 'agent:reportToParent' ? 'agent:message' : type;
    if (!knownEventTypes.has(activityType)) return categorizeEventTypes([type]);
    const name = firstNonEmptyString(data.agentName, data.name);
    if (name && type === 'agent:idle') return [m.events_activity_nameFinished_label({ name })];
    if (name && type === 'agent:completed')
      return [m.events_activity_nameCompleted_label({ name })];
    if (name && type === 'agent:failed') return [m.events_activity_nameFailed_label({ name })];
    if (name && (type === 'agent:reportToParent' || type === 'agent:message'))
      return [m.events_activity_nameSentMessage_label({ name })];
    return [
      getActivityLabel({
        id: '',
        workspaceId: '',
        timestamp: '',
        type: activityType as WorkspaceEvent['type'],
        actor: { type: 'system', ...(type.startsWith('agent:') && name ? { name } : {}) },
        data,
      }),
    ];
  });
  if (labels.length)
    return [...new Set(labels)].reduce((first, second) =>
      m.chat_eventWakeup_summaryJoin_label({ first, second }),
    );
  const legacyHeader =
    /^\[WORKSPACE EVENTS\]\s+Child agent\s+.+?\s+\(agent-[a-f0-9-]+\)\s+(completed|reported)\./i.exec(
      extractAllContent(message).trim(),
    );
  if (legacyAgent && legacyHeader) {
    const name = legacyAgent.agentName ?? m.chat_shared_agentName_fallback();
    return legacyHeader[1].toLowerCase() === 'reported'
      ? m.events_activity_nameSentMessage_label({ name })
      : m.events_activity_nameCompleted_label({ name });
  }
  return m.chat_eventWakeup_subscriptionUpdate_label();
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

export interface TaskEventPresentation {
  tasks: Array<{
    title: string;
    noteId?: string;
    status?: string;
    previousStatus?: string;
  }>;
  removedCount: number;
  summary: string;
  workspaceId?: string;
}

function taskStatusLabel(value: unknown): string | undefined {
  return typeof value === 'string' && Object.hasOwn(TASK_STATUS_LABELS, value)
    ? TASK_STATUS_LABELS[value as keyof typeof TASK_STATUS_LABELS]
    : undefined;
}

/** Task pushes are current snapshots; only status-change events establish a transition. */
export function getTaskEventPresentation(
  type: string,
  data: Record<string, unknown>,
): TaskEventPresentation | null {
  const workspaceId = firstNonEmptyString(data.workspaceId);
  if (type === 'task:updated') {
    const tasks = (Array.isArray(data.tasks) ? data.tasks : []).flatMap((value: unknown) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
      const task = value as Record<string, unknown>;
      const title = firstNonEmptyString(task.title);
      return title
        ? [{ title, noteId: firstNonEmptyString(task.id), status: taskStatusLabel(task.status) }]
        : [];
    });
    const removedCount = new Set(
      (Array.isArray(data.removedIds) ? data.removedIds : []).filter(
        (id): id is string => typeof id === 'string' && id.trim().length > 0,
      ),
    ).size;
    if (!tasks.length && !removedCount) return null;
    return {
      tasks,
      removedCount,
      workspaceId,
      summary:
        tasks.length === 1
          ? m.chat_taskEvent_updated_one({ title: tasks[0].title })
          : tasks.length
            ? m.chat_taskEvent_updated_many({ count: formatInteger(tasks.length) })
            : removedCount === 1
              ? m.chat_taskEvent_removed_one()
              : m.chat_taskEvent_removed_many({ count: formatInteger(removedCount) }),
    };
  }
  if (type === 'task:status-changed') {
    const title = firstNonEmptyString(data.noteTitle, data.taskName);
    if (!title) return null;
    return {
      tasks: [
        {
          title,
          noteId: firstNonEmptyString(data.noteId),
          status: taskStatusLabel(data.newStatus),
          previousStatus: taskStatusLabel(data.previousStatus),
        },
      ],
      removedCount: 0,
      workspaceId,
      summary: m.chat_taskEvent_updated_one({ title }),
    };
  }
  return null;
}

/** Use the delivered payload, never a task's newer live state, to name its trigger. */
export function getTaskEventWakeSummary(message: AgentMessage): string | undefined {
  for (const candidate of metadataCandidates(message)) {
    if (
      !candidate ||
      typeof candidate !== 'object' ||
      !('events' in candidate) ||
      !('type' in candidate) ||
      candidate.type !== 'event_notification'
    )
      continue;
    if (!Array.isArray(candidate.events) || candidate.events.length !== 1) continue;
    const event = candidate.events[0];
    if (!event || typeof event !== 'object' || typeof event.type !== 'string') continue;
    if (!event.data || typeof event.data !== 'object' || Array.isArray(event.data)) continue;
    const task = getTaskEventPresentation(event.type, event.data);
    if (task) return task.summary;
  }
  return undefined;
}

const WRAPPING_QUOTES = /^(["“”'‘’«»])(.+)(["“”'‘’«»])$/s;

/** A label the sender wrapped in quotes reads the same as an unquoted one. */
/** @internal */
export function unwrapQuotes(value: string): string {
  const trimmed = value.trim();
  const match = WRAPPING_QUOTES.exec(trimmed);
  return match && !/["“”]/.test(match[2]) ? match[2].trim() : trimmed;
}

/**
 * The first line a reader would quote from a message: markdown markers, images and
 * a lone section heading ("## Summary") are dropped so the line carries content.
 * @internal Exported for the preview tests.
 */
export function firstReadableLine(text: string): string | undefined {
  const lines = text.split(/\r?\n/).flatMap((raw) => {
    const line = raw
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)+/, '')
      .replace(/\*\*|__|`/g, '')
      .replace(/^Report:\s*/i, '')
      .trim();
    return line ? [{ line, heading: /^\s*#{1,6}\s/.test(raw) }] : [];
  });
  // A short heading only names the section that follows it.
  const first =
    lines.find(({ line, heading }) => !heading || line.split(/\s+/).length > 2) ?? lines[0];
  return first ? unwrapQuotes(first.line).slice(0, 240) : undefined;
}

/** "A", "A, B", or "A, B +2": the newest senders first, the rest as a count. */
export function formatUpdateSenders(senders: readonly string[], limit = 2, extraCount = 0): string {
  const unique = [...new Set(senders.map((sender) => sender.trim()).filter(Boolean))];
  const shown = unique.slice(0, limit).join(', ');
  const rest = Math.max(0, unique.length - limit) + Math.max(0, extraCount);
  if (!shown) return rest > 0 ? `+${formatInteger(rest)}` : '';
  return rest > 0 ? `${shown} +${formatInteger(rest)}` : shown;
}

function capitalize(value: string): string {
  return value ? value.charAt(0).toLocaleUpperCase() + value.slice(1) : value;
}

function eventNotificationMetadata(message: AgentMessage): Record<string, unknown> | undefined {
  const candidates = metadataCandidates(message).filter(
    (value): value is Record<string, unknown> =>
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      (value as Record<string, unknown>).type === 'event_notification',
  );
  return (
    candidates.find((value) => Array.isArray(value.events) && value.events.length > 0) ??
    candidates[0]
  );
}

function eventReport(
  message: AgentMessage,
  metadata?: Record<string, unknown>,
): string | undefined {
  const events = Array.isArray(metadata?.events) ? metadata.events : [];
  for (const event of [...events].reverse()) {
    if (!event || typeof event !== 'object' || !('data' in event)) continue;
    const data = event.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) continue;
    const fields = data as Record<string, unknown>;
    const report = firstNonEmptyString(
      fields.completionReport,
      fields.report,
      fields.lastResponseSummary,
    );
    if (report) return report;
  }
  const legacy = /\bReport:\s*([\s\S]+?)(?:\s+NOTE: this wake consumed\b|$)/.exec(
    extractAllContent(message),
  );
  return legacy?.[1];
}

const SCRIPT_STATUS_LABELS: Readonly<Record<ScriptMonitorWakeSummary['status'], () => string>> = {
  succeeded: m.chat_request_scriptUpdate_succeeded_description,
  failed: m.chat_request_scriptUpdate_failed_description,
  cancelled: m.chat_request_scriptUpdate_cancelled_description,
  interrupted: m.chat_request_scriptUpdate_interrupted_description,
  finished: m.chat_request_scriptUpdate_finished_description,
  'ttl-expired': m.chat_request_scriptUpdate_expired_description,
  'output-match': m.chat_request_scriptUpdate_matched_description,
  'line-count': m.chat_request_scriptUpdate_counted_description,
};

export interface UpdateRowPresentation {
  /** Who or what sent the update: an agent, hook, script, PR title or "Events". */
  sender?: string;
  /** What the update said, in one line. */
  preview?: string;
}

/** Presentation only: names an update's sender and its first readable line. */
export function getUpdateRowPresentation(
  message: AgentMessage,
  context?: UpdateRowPresentationContext,
): UpdateRowPresentation {
  const kind = getAutomaticMessageKind(message);
  const clean = (value?: string) => (value?.trim() ? unwrapQuotes(value) : undefined);
  if (kind === 'agent' || kind === 'chief' || kind === 'lineage') {
    const metadata = metadataCandidates(message).find(
      (value): value is Record<string, unknown> => metadataKind(value) === kind,
    );
    return {
      sender: resolveAgentUpdateSender(metadata, kind, context),
      preview: firstReadableLine(getUserMessagePreviewText(message)),
    };
  }
  const wake = getAutomatedWakePresentation(message);
  if (wake?.kind === 'hook')
    return {
      sender: clean(wake.attribution.displayName),
      preview: firstReadableLine(wake.bodyText),
    };
  if (wake?.kind === 'script') {
    const status = getScriptMonitorWakeSummary(message)?.status;
    return {
      sender: clean(wake.attribution.scriptName),
      preview: status ? capitalize(SCRIPT_STATUS_LABELS[status]()) : undefined,
    };
  }
  if (wake?.kind === 'pr') {
    const body = wake.bodyText;
    const title = /^(?:[1-9][0-9]* changes? detected on )?"([^"\n]+)"/.exec(body)?.[1];
    return {
      sender: clean(title) ?? getPrMonitorWakeChipLabel(wake.attribution),
      preview: title
        ? getPrMonitorWakeSummary(wake.attribution, body)
        : (firstReadableLine(body) ?? getPrMonitorWakeSummary(wake.attribution, body)),
    };
  }
  if (kind !== 'workspace') return {};
  const metadata = eventNotificationMetadata(message);
  const agent = getAgentEventWakeSummary(message);
  const report = eventReport(message, metadata);
  const events = Array.isArray(metadata?.events) ? metadata.events : [];
  const types = events
    .map((event: unknown) =>
      event && typeof event === 'object' && 'type' in event ? event.type : undefined,
    )
    .filter((type): type is string => typeof type === 'string');
  const categories = categorizeEventTypes(types);
  return {
    sender: clean(agent?.agentName) ?? m.chat_eventSubscriptions_eventsHeading_label(),
    preview:
      (report ? firstReadableLine(report) : undefined) ??
      (types.length >= 5 && categories.length
        ? capitalize(
            categories.reduce((first, second) =>
              m.chat_eventWakeup_summaryJoin_label({ first, second }),
            ),
          )
        : (getTaskEventWakeSummary(message) ?? getEventWakeSummary(message))),
  };
}
