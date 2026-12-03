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
}

export type AgentMessageAttribution =
  AgentSenderAttribution | ChiefMessageAttribution | LineageMessageAttribution;

export type { LineageMessageAttribution };

/**
 * Split the daemon-composed lineage sender `{agent}, workspace {id} "{title}"`.
 * The last `, workspace {id} "` occurrence wins, so agent names may contain the
 * separator and titles may contain quotes. A non-matching name stays whole.
 */
function parseLineageSender(
  rawName: string,
  workspaceId: string,
): { agentName: string; title?: string } {
  const separator = `, workspace ${workspaceId} "`;
  const at = rawName.lastIndexOf(separator);
  const titleStart = at + separator.length;
  if (at < 0 || !rawName.endsWith('"') || titleStart > rawName.length - 1) {
    return { agentName: rawName };
  }
  return { agentName: rawName.slice(0, at), title: rawName.slice(titleStart, -1) };
}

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
    const { agentName, title } = parseLineageSender(rawName, fromWorkspaceId);
    const stampedWorkspaceTitle = title?.trim();
    return {
      kind: 'lineage',
      fromAgentId,
      displayName: agentName.trim() || 'Agent',
      rawName,
      fromWorkspaceId,
      ...(stampedWorkspaceTitle ? { stampedWorkspaceTitle } : {}),
    };
  }

  if (md.type !== 'agent_message') return null;

  const rawName = typeof md.fromAgentName === 'string' ? md.fromAgentName : '';
  const displayName = rawName.trim() || 'Agent';

  return { kind: 'agent', fromAgentId, displayName, rawName };
}

/**
 * The sender workspace's title: the live title when the viewer's workspace
 * list knows it, else the title stamped at send time, else the workspace id.
 */
export function resolveLineageWorkspaceTitle(
  attribution: Pick<LineageMessageAttribution, 'fromWorkspaceId' | 'stampedWorkspaceTitle'>,
  liveTitle: string | null | undefined,
): string {
  return (
    liveTitle?.trim() || attribution.stampedWorkspaceTitle?.trim() || attribution.fromWorkspaceId
  );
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
