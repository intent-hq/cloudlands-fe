/**
 * Agent, Chief and other-workspace message attribution.
 *
 * The daemon tags user-role rows sent by another agent with `agent_message`,
 * rows sent by the Chief with `chief_message` plus an exact source link, and
 * rows an agent in a related workspace sent (`ws.crossWorkspace.send`) with
 * `lineage_message` plus the sender's workspace id.
 * Missing sender identity returns `null`. Incomplete Chief source metadata
 * keeps the label but omits navigation, so callers never render a broken link.
 */

import { agentUrl, conversationMessageUrl, workspaceUrl } from '$shared/constants/intent-links';
import {
  CHIEF_WORKSPACE_ID,
  ROOT_WORKSPACE_ID,
  isValidWorkspaceId,
} from '$shared/types/branded-ids';

interface BaseMessageAttribution {
  /** Sender agent id — used to seed the avatar and open the agent tab. */
  fromAgentId: string;
}

interface AgentSenderAttribution extends BaseMessageAttribution {
  kind: 'agent';
  /** Full display name for the sender ("Agent" fallback). */
  displayName: string;
  /**
   * Verbatim sender name from metadata (empty when absent) — untrimmed and
   * untruncated, exactly as the daemon used it in the literal sender header.
   * Used for the exact-header strip in {@link stripAgentMessageHeader}, same
   * pattern as `rawName` in `hook-wake-attribution.ts`.
   */
  rawName: string;
}

interface ChiefMessageAttribution extends BaseMessageAttribution {
  kind: 'chief';
  /** Verbatim sender name used to rebuild the daemon's literal sender header. */
  rawName: string;
  /** Exact source message link when the complete metadata contract is valid. */
  sourceUrl?: string;
}

interface LineageMessageAttribution extends BaseMessageAttribution {
  kind: 'lineage';
  /** The sending agent's own name ("Agent" fallback), without its workspace. */
  displayName: string;
  /** Verbatim daemon-composed sender name, used for the exact-header strip. */
  rawName: string;
  /** The sending agent's workspace. */
  fromWorkspaceId: string;
  /** Workspace title the daemon stamped at send time, when the sender name carries it. */
  stampedWorkspaceTitle?: string;
  /**
   * The daemon's per-message `senderVerified: true` marker: only `ws.crossWorkspace.send`
   * stamps it, and rows stored by older daemons never carry it.
   */
  senderVerified: boolean;
}

export type AgentMessageAttribution =
  AgentSenderAttribution | ChiefMessageAttribution | LineageMessageAttribution;

export type { LineageMessageAttribution };

/**
 * Split the daemon-composed lineage sender `{agent}, workspace {id} "{title}"`
 * on the first `, workspace {id} "` marker, so a title may contain the marker
 * text. `null` when the marker or the closing quote is missing.
 */
function parseLineageSender(
  rawName: string,
  workspaceId: string,
): { agentName: string; title: string } | null {
  const marker = `, workspace ${workspaceId} "`;
  const at = rawName.indexOf(marker);
  const titleStart = at + marker.length;
  if (at < 0 || !rawName.endsWith('"') || titleStart > rawName.length - 1) return null;
  return { agentName: rawName.slice(0, at), title: rawName.slice(titleStart, -1) };
}

function plainAgentAttribution(fromAgentId: string, rawName: string): AgentSenderAttribution {
  return { kind: 'agent', fromAgentId, displayName: rawName.trim() || 'Agent', rawName };
}

/** The daemon's title for an untitled sender workspace (workspace_lineage.rs). */
const DAEMON_UNTITLED_TITLE = 'Untitled';

function readLineageWorkspaceId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const id = value.trim();
  if (id === CHIEF_WORKSPACE_ID || id === ROOT_WORKSPACE_ID || !isValidWorkspaceId(id)) {
    return null;
  }
  return id;
}

/**
 * Extract sender attribution from an opaque message metadata object.
 * Returns `null` unless the type is supported and `fromAgentId` is non-empty.
 */
export function getAgentMessageAttribution(metadata: unknown): AgentMessageAttribution | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const md = metadata as Record<string, unknown>;
  const fromAgentId = typeof md.fromAgentId === 'string' ? md.fromAgentId.trim() : '';
  if (!fromAgentId) return null;

  if (md.type === 'chief_message') {
    const rawName = typeof md.fromAgentName === 'string' ? md.fromAgentName : '';
    const fromWorkspaceId = typeof md.fromWorkspaceId === 'string' ? md.fromWorkspaceId.trim() : '';
    const sourceMessageId = typeof md.sourceMessageId === 'string' ? md.sourceMessageId.trim() : '';
    const sourceUrl = typeof md.sourceUrl === 'string' ? md.sourceUrl.trim() : '';
    const expectedSourceUrl =
      fromWorkspaceId === CHIEF_WORKSPACE_ID && sourceMessageId
        ? conversationMessageUrl(fromWorkspaceId, fromAgentId, sourceMessageId)
        : '';

    return {
      kind: 'chief',
      fromAgentId,
      rawName,
      ...(sourceUrl && sourceUrl === expectedSourceUrl ? { sourceUrl } : {}),
    };
  }

  if (md.type === 'lineage_message') {
    const fromWorkspaceId = readLineageWorkspaceId(md.fromWorkspaceId);
    if (!fromWorkspaceId) return null;
    const rawName = typeof md.fromAgentName === 'string' ? md.fromAgentName : '';
    const sender = parseLineageSender(rawName, fromWorkspaceId);
    if (!sender) return plainAgentAttribution(fromAgentId, rawName);
    const { agentName, title } = sender;
    const stampedWorkspaceTitle = title.trim();
    return {
      kind: 'lineage',
      fromAgentId,
      displayName: agentName.trim() || 'Agent',
      rawName,
      fromWorkspaceId,
      ...(stampedWorkspaceTitle ? { stampedWorkspaceTitle } : {}),
      senderVerified: md.senderVerified === true,
    };
  }

  if (md.type !== 'agent_message') return null;

  return plainAgentAttribution(
    fromAgentId,
    typeof md.fromAgentName === 'string' ? md.fromAgentName : '',
  );
}

/**
 * Accept a lineage attribution only when the daemon verifies lineage senders
 * (`lineageSenderVerified`), the row carries the daemon's `senderVerified: true`
 * marker (absent on rows stored before the fix), and the rest of the client agrees: without that
 * capability metadata is caller-influenced, so a same-workspace message could
 * claim `lineage_message`. Lineage also needs the viewed conversation's workspace to
 * differ from `fromWorkspaceId`, and a sender agent known to the store to
 * belong to `fromWorkspaceId`. Otherwise the row is a plain agent message:
 * no workspace chip and no cross-workspace link.
 */
export function confirmLineageAttribution(
  attribution: AgentMessageAttribution,
  context: {
    lineageSenderVerified: boolean;
    conversationWorkspaceId: string | null | undefined;
    senderAgentWorkspaceId: string | null | undefined;
  },
): AgentMessageAttribution {
  if (attribution.kind !== 'lineage') return attribution;
  const { conversationWorkspaceId, senderAgentWorkspaceId } = context;
  const confirmed =
    context.lineageSenderVerified &&
    attribution.senderVerified &&
    !!conversationWorkspaceId &&
    conversationWorkspaceId !== attribution.fromWorkspaceId &&
    (!senderAgentWorkspaceId || senderAgentWorkspaceId === attribution.fromWorkspaceId);
  return confirmed
    ? attribution
    : plainAgentAttribution(attribution.fromAgentId, attribution.rawName);
}

/**
 * The sender workspace's title: the live title when the viewer's workspace
 * list knows it, else the title stamped at send time (the daemon's
 * `Untitled` placeholder shown as `untitledLabel`), else the workspace id.
 */
export function resolveLineageWorkspaceTitle(
  attribution: Pick<LineageMessageAttribution, 'fromWorkspaceId' | 'stampedWorkspaceTitle'>,
  liveTitle: string | null | undefined,
  untitledLabel: string,
): string {
  const live = liveTitle?.trim();
  if (live) return live;
  const stamped = attribution.stampedWorkspaceTitle?.trim();
  if (stamped === DAEMON_UNTITLED_TITLE) return untitledLabel;
  return stamped || attribution.fromWorkspaceId;
}

/**
 * Navigation targets for a lineage sender: its conversation in its own
 * workspace, and that workspace. `null` when the viewer cannot open the
 * workspace (unknown to its workspace list) or the transcript is read-only.
 */
export function getLineageMessageLinks(
  attribution: Pick<LineageMessageAttribution, 'fromAgentId' | 'fromWorkspaceId'>,
  access: { workspaceKnown: boolean; readOnly: boolean },
): { agentUrl: string; workspaceUrl: string } | null {
  if (!access.workspaceKnown || access.readOnly) return null;
  return {
    agentUrl: agentUrl(attribution.fromAgentId, attribution.fromWorkspaceId),
    workspaceUrl: workspaceUrl(attribution.fromWorkspaceId),
  };
}

/**
 * Single-line sender header the daemon prepends to agent-origin message
 * content: `[MESSAGE FROM AGENT {name} ({agent-id})]` (name-absent shape
 * `[MESSAGE FROM AGENT ({agent-id})]`), followed by a blank line. The
 * attribution chip conveys the sender instead, so the rendered body strips
 * the header (same pattern as `stripHookWakePrefix`): the exact literal
 * header rebuilt from the row's own attribution metadata is stripped first
 * — the daemon builds the header from the same fromAgentName/fromAgentId
 * it stamps into the metadata, so this is byte-exact and handles names
 * containing newlines or regex-significant text — and the regex fallback,
 * pinned to the two daemon shapes via the required `(agent-{uuid})]` tail,
 * covers rows whose metadata is unavailable to the caller. Both paths
 * consume exactly the header line plus the one blank separator line the
 * daemon emits (`{header}\n\n`), never leading whitespace belonging to the
 * body, so a user-authored lookalike first line stays byte-identical.
 * Display-only strip — the stored message text is never mutated. Returns
 * the input unchanged when no header matches.
 *
 * Note: the daemon's own idempotence guard is looser (a bare
 * `starts_with("[MESSAGE FROM AGENT")` — it never re-annotates such
 * content), so a lookalike first line on an attributed row means the
 * daemon skipped annotation and the line is user/agent-authored — which
 * is exactly why the strip requires the full daemon shape (exact literal
 * or pinned regex) before touching it.
 */
const A2A_SENDER_HEADER = /^\[MESSAGE FROM AGENT (?:[^\n]+ )?\(agent-[0-9a-f-]+\)\](?:\n\n?|$)/;

/**
 * Consume an exact daemon-prepended `prefix` plus the one blank separator
 * line after it, never body whitespace. Returns `null` when `text` does not
 * start with the exact daemon shape (`prefix`, `prefix\n`, `prefix\n\n…`).
 * Shared with the collaborator sender preamble strip.
 */
export function stripLiteralHeader(text: string, prefix: string): string | null {
  if (!text.startsWith(prefix)) return null;
  const rest = text.slice(prefix.length);
  if (rest === '') return '';
  if (rest.startsWith('\n\n')) return rest.slice(2);
  if (rest.startsWith('\n')) return rest.slice(1);
  return null;
}

export function stripAgentMessageHeader(
  text: string,
  attribution?: AgentMessageAttribution | null,
): string {
  if (attribution) {
    const { rawName, fromAgentId } = attribution;
    const literal = rawName
      ? `[MESSAGE FROM AGENT ${rawName} (${fromAgentId})]`
      : `[MESSAGE FROM AGENT (${fromAgentId})]`;
    const stripped = stripLiteralHeader(text, literal);
    if (stripped !== null) return stripped;
  }
  return text.replace(A2A_SENDER_HEADER, '');
}
