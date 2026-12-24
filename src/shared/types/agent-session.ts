/**
 * Unified AgentSession Type Definition
 *
 * This is the canonical definition of AgentSession, consolidating all previous
 * definitions from src/shared/types.ts, src/shared/types/agent.types.ts, and
 * src/lib/types/agent.ts.
 *
 * Key naming convention:
 * - `id`: The agent's unique identifier (AgentId)
 * - `backendSessionId`: The backend/Auggie session ID (AgentId | null)
 *
 * This eliminates confusion between agent ID and session ID.
 */

import type { AgentId, WorkspaceId } from './branded-ids';
import { splitLegacyCompoundId } from '$shared/utils/legacy-model-id';
import type { AgentMessage, MessageAuthor, SubmissionCorrelation } from './agent-message';
import { AgentStatus } from './agent.types';
import type { AgentNodeFields } from './agent-node';
import type { AgentMetadata } from '../types';

/**
 * Context item attached to a message
 * Re-exported here to avoid circular dependencies
 */
export interface QueuedMessageContextItem {
  id: string;
  type: 'selection' | 'file' | 'note' | 'memory' | 'rule' | string;
  label?: string;
  content?: string;
  path?: string;
}

/**
 * A message queued to be sent to an agent.
 * Stored in backend to survive workspace switches.
 */
export interface QueuedMessage extends SubmissionCorrelation {
  /** Exact full-snapshot permission to predict same-principal append, not mutation authority. */
  mergeEligible?: boolean;
  /** Unique identifier for this queued message */
  id: string;
  /**
   * Turn-correlation id (PROTOCOL §6.6). Fresh enqueues set `turnId = id`; a
   * terminal-failure requeue mints a new entry `id` but PRESERVES the failed
   * turn's `turnId`. Omitted by older daemons.
   */
  turnId?: string;
  /** Stable app-owned logical ID for the user message created from this queue entry */
  appMessageId?: string;
  /** The message content */
  content: string;
  /** When the message was queued */
  queuedAt: string;
  /** Optional context items attached to the message */
  contextItems?: QueuedMessageContextItem[];
  /** Optional image blocks attached to the message (inline data or attachment reference) */
  imageBlocks?: Array<{ type: 'image'; data?: string; mimeType?: string; attachmentId?: string }>;
  /** Optional attachment-reference file blocks attached to the message */
  fileBlocks?: Array<{
    type: 'file';
    attachmentId: string;
    fileName: string;
    mimeType?: string;
    size?: number;
  }>;
  /** Ordered original text/attachment units in a combined retry; authority belongs to this row. */
  deliveryGroups?: Array<{
    content: string;
    /** This original unit's provenance; outer metadata never authenticates another unit. */
    messageMetadata?: Record<string, unknown>;
    imageBlocks?: QueuedMessage['imageBlocks'];
    fileBlocks?: QueuedMessage['fileBlocks'];
  }>;
  /** Position in queue (0 = next to be sent) */
  position: number;
  /**
   * Optional editing flag (STAB-27). When true, the daemon holds this message
   * and skips it during queue drain. Only included in responses when true.
   */
  editing?: boolean;
  /** Original active edit identity when a held entry was absorbed into this survivor. */
  editingMessageId?: string;
  /** Server hold marker; readiness resumes at holdUntil. */
  holdKind?: string;
  holdUntil?: string;
  /**
   * Optional terminal-failure requeue marker (STAB-112). When true, this message
   * was requeued after a terminal provider failure and should be visually distinguished
   * from normal queued messages (e.g., "failed — will retry" indicator). Backward-compatible:
   * field is only present when true.
   */
  requeuedAfterFailure?: boolean;
  /**
   * Optional opaque metadata attached by the daemon and echoed on read.
   * System event wakes carry `{ type: 'event_notification', eventCount,
   * eventTypes, events? }` so the UI can render them as system notifications
   * instead of raw `[WORKSPACE EVENTS]` text. Agent-to-agent messages carry
   * `{ type: 'agent_message', fromAgentId, fromAgentName? }` so the UI can
   * render sender attribution. User-typed entries carry the daemon's
   * `fromPrincipalId` principal stamp (intent-hq/intentd#1869).
   */
  messageMetadata?: Record<string, unknown>;
  /**
   * Serve-time projection of the principal that enqueued the entry
   * (multiplayer w2), resolved by the daemon from the `fromPrincipalId`
   * stamp, or a portable human snapshot with principalId:null and no local
   * admission. Portable display does not change queue edit/send authority.
   * Authoritative when present: `null` means the principal row is
   * gone (no author, no fallback). Absent on older daemons, where the queue
   * surface falls back to the projections the transcript already carries.
   */
  author?: MessageAuthor | null;
}

/**
 * Agent activation state machine
 * Tracks the lifecycle of agent activation from pending to active
 */
export enum AgentActivationState {
  ACTIVATING = 'activating',
  ACTIVE = 'active',
  ERROR = 'error',
}

/**
 * Cumulative per-session usage counters (PROTOCOL §5.24).
 *
 * Emitted verbatim from `agent.getSessionStats` and the
 * `agent:session-stats-changed` event; `creditsUsed` is `null` when the
 * provider has not reported a credit total yet.
 */
export interface SessionStats {
  creditsUsed: number | null;
  messageCount: number;
  toolCount: number;
}

/**
 * `agent.list` row scope (§5.5 row scope, intent-hq/intent#5383). The three
 * bins partition the workspace's NON-retired sessions: `topLevel` = no parent
 * and foreground (the rows the sidebar lists by default), `delegated` = any
 * parented row (a background CHILD is delegated, not background),
 * `background` = unparented background agents. `all` is the default read.
 */
export type AgentListScope = 'all' | 'topLevel' | 'delegated' | 'background';

/** One of the three `agent.list` bins (the non-default scopes). */
export type AgentListBin = Exclude<AgentListScope, 'all'>;

/**
 * Per-bin counts of the workspace's non-retired sessions, served as
 * `scopeCounts` on every `agent.list` response by daemons that support
 * `scope`. Absent on older daemons (which also ignore `scope`).
 */
export interface AgentScopeCounts {
  topLevel: number;
  delegated: number;
  background: number;
}

/** One parent's direct non-retired children: `total` rows, `running` of them mid-turn. */
export interface AgentDelegatedParentCounts {
  total: number;
  running: number;
}

/**
 * Per-parent counts of the workspace's non-retired DELEGATED sessions, served
 * as `delegatedCounts` on every `agent.list` response (§5.5). `running` is the
 * workspace-wide running delegated count (persisted status `pending` /
 * `active` / legacy `Processing`); `byParent` keys are raw `parentAgentId`
 * values — a parent with no non-retired children has NO entry, and a key may
 * name a parent outside this workspace (cross-workspace delegation). Invariant
 * daemon-side: `Σ byParent[*].total === scopeCounts.delegated`. Absent on
 * older daemons.
 *
 * `orphaned` counts the delegated rows whose parent is NOT a non-retired
 * session of the same workspace (parent deleted, retired, or absent); a child
 * of an orphan is not itself an orphan. Presence-detected: a daemon that
 * serves it does so on every response (`{ total: 0, running: 0 }` when none,
 * `total ≤ scopeCounts.delegated`); a daemon predating it omits the field and
 * ignores the `orphanedOnly` list param, so it is never defaulted here.
 */
export interface AgentDelegatedCounts {
  running: number;
  byParent: Record<string, AgentDelegatedParentCounts>;
  orphaned?: AgentDelegatedParentCounts;
}

/**
 * Canonical AgentSession interface
 *
 * Represents a runtime session for an agent within a workspace.
 * Consolidates all fields from previous definitions.
 *
 * MIGRATION NOTE: The old `sessionId` field has been renamed to `backendSessionId`
 * for clarity. Use `backendSessionId` for new code.
 */
/** §5.54 `AgentLite.providerReplacementRequired`. */
interface ProviderReplacementRequired {
  providerRef: string;
  reason: 'profile-missing' | 'provider-disabled';
}

/** Values accepted by `agent.update { changes: { permissionPolicy } }` (§5.5). */
export type AgentPermissionPolicy = 'interactive' | 'allow' | 'auto' | 'deny';

/**
 * Latest context-window occupancy of an agent (`AgentLite.contextUsage`,
 * PROTOCOL `methods/agents.md`). `used` is point-in-time occupancy, not a
 * cumulative counter. `cacheExpiresAt` / `cacheLifetimeMs` come only from
 * daemons that advertise `agentCompact: 1`.
 */
export interface AgentContextUsage {
  used: number;
  size: number;
  /** RFC-3339 receipt time of the report, close to the last model call. */
  updatedAt: string;
  /** RFC-3339 time the provider's prompt cache expires (`updatedAt` + lifetime). */
  cacheExpiresAt?: string;
  cacheLifetimeMs?: number;
}

/** `goalSetBy` on AgentLite, the session form, and goal results and events. */
export interface GoalSetBy {
  principalId: string;
  displayName: string | null;
  login: string | null;
}

export interface AgentSession extends AgentNodeFields {
  // ========== Primary Identifiers ==========
  /** The agent's unique identifier */
  id: AgentId;

  /** Backend/Auggie session ID (null until first message) */
  backendSessionId: AgentId | null;

  /** ACP session UUID from the provider's session:created event.
   *  Written ONLY by the session:created listener — never overwritten by internal routing.
   *  Used to resume sessions via session/load across Intent restarts. */
  acpSessionId?: string;

  /** Workspace this agent belongs to */
  workspaceId: WorkspaceId;

  /**
   * Daemon parent linkage (§5.5 `AgentLite.parentAgentId`): the agent that
   * spawned this one via `agent.delegate` / `ws.agent.create`. The daemon
   * partitions the `agent.list` bins by this field, so it is the primary
   * delegated-row marker; `metadata.createdByAgentId` is the older fallback.
   * Omitted (never `null`) on top-level rows.
   */
  parentAgentId?: AgentId;

  /** Optional thread ID for conversation threading */
  threadId?: string;

  // ========== Basic Information ==========
  /** Display name for the agent */
  name: string;

  /** Whether the name was explicitly set via setAgentName API */
  nameExplicitlySet?: boolean;

  /** Model identifier (e.g., "sonnet-3.5", "gpt-4"). Null when using provider/settings default (persisted from backend). Undefined when omitted. */
  model?: string | null;

  /**
   * Reasoning effort level for the session's model (Option B, first-class
   * session field). Provider-interpreted string (e.g. "low"/"medium"/"high",
   * plus provider-specific levels like "xhigh"/"max"); valid levels come from
   * the model's `effortLevels` catalog metadata. Null when explicitly cleared
   * (provider default); undefined when omitted. Applies on the next prompt
   * send.
   */
  reasoningEffort?: string | null;

  /**
   * Session-advertised reasoning-effort levels (§5.5, additive): the values
   * the provider's `thought_level` config select advertised at the most
   * recent session open, discovered and persisted by the daemon. Omitted when
   * the provider advertised no such option. Takes precedence over the model's
   * catalog `effortLevels` metadata in the picker gate; rendered verbatim.
   */
  effortLevels?: string[];

  /** ACP provider ID (e.g., "auggie", "claude-code", "opencode"). Mutable only until first real session use, then locked. */
  provider?: string;

  /**
   * §5.54: present (always `true`) while this agent's live provider process
   * started with settings older than its profile's saved ones. Omitted once
   * they match or no process is live.
   */
  usingEarlierProfileSettings?: true;

  /**
   * §5.54: present when the next turn would be refused because the selected
   * profile was removed or its base provider is disabled. The user must pick
   * a replacement; the daemon never substitutes another account.
   */
  providerReplacementRequired?: ProviderReplacementRequired;

  /** System prompt for the agent */
  systemPrompt?: string;

  // ========== State ==========
  /** Current status of the agent */
  status: AgentStatus;

  /** Activation state (pending/activating/active/error) */
  activationState?: AgentActivationState;

  /** Canonical runtime activity flag from backend/status events */
  isActive?: boolean;

  /** Last activation error if activation failed */
  lastActivationError?: string;

  /** Number of activation attempts */
  activationAttempts?: number;

  /** Messages in this session */
  messages: AgentMessage[];

  /** Whether the agent is currently streaming */
  isStreaming?: boolean;

  /** Whether the agent is processing a request */
  isProcessing?: boolean;

  // ========== Message Queue ==========
  /** Messages queued to be sent when agent finishes current response */
  queuedMessages?: QueuedMessage[];

  // ========== Timestamps ==========
  /** When the session was created */
  createdAt: Date | string;

  /** When the session was last updated */
  updatedAt: Date | string;

  /** When the session last had activity */
  lastActivity?: Date | string;

  /** When the session started (if applicable) */
  startedAt?: Date | string;

  /** When the session ended (if applicable) */
  endedAt?: Date | string;

  // ========== Flags ==========
  /** True if this agent was created with the workspace */
  isInitialAgent?: boolean;

  /** True if this is a background agent */
  isBackground?: boolean;

  /**
   * Daemon-owned per-agent notification mute (`notificationsMuted`, §5.5
   * AgentLite). Set via `agent.update { changes: { notificationsMuted } }`
   * and converged through `agent:updated`. A muted agent never derives
   * `hasUnread` (see `deriveAgentHasUnread`).
   */
  notificationsMuted?: boolean;

  /**
   * Daemon-owned sidebar pin (`pinned`, §5.5 AgentLite). Set via
   * `agent.update { changes: { pinned } }` and converged through
   * `agent:updated`. Pinned agents list first in the sidebar. A daemon that
   * supports pins always sends the boolean on list rows; absent means the
   * daemon cannot pin, so the menu hides the action.
   */
  pinned?: boolean;

  /**
   * User-set conversation goal (`goal`, AgentLite / `agent.getSession`; see
   * PROTOCOL `methods/agents.md` "Conversation goal"). Omitted when unset.
   * Written only by `/goal` sends and `agent.setGoal`; `agent:updated
   * { goal }` converges it (`null` there means removed).
   */
  goal?: string;

  /**
   * The live provider session can take a steer (`steerable`, AgentLite /
   * `agent.getSession`; PROTOCOL `methods/agents.md` "Steering a running
   * turn"). Omitted by older daemons; `agent:updated { steerable }` converges it.
   */
  steerable?: boolean;

  /**
   * Context-window occupancy from the latest ACP `usage_update`
   * (`contextUsage`, AgentLite; PROTOCOL `methods/agents.md`). Omitted until
   * the provider reports one. With `agentCompact: 1` it is persisted and
   * carries `cacheExpiresAt` (updatedAt + the provider's prompt-cache lifetime).
   */
  contextUsage?: AgentContextUsage;

  /**
   * The adapter advertised a `compact` command (`compactable: true`,
   * AgentLite; resume cost). Omitted otherwise, never `false`.
   */
  compactable?: true;

  /**
   * Who wrote the current goal (`goalSetBy`, PROTOCOL `methods/agents.md`
   * "Conversation goal" → "Attribution"): the writer's principal plus a
   * profile snapshot taken at write time. Present only with `goal` and a
   * known writer; clients show it only in shared workspaces.
   */
  goalSetBy?: GoalSetBy;

  /**
   * Per-chat permission policy override (`permissionPolicy`, §5.5 AgentLite).
   * Set via `agent.update { changes: { permissionPolicy } }`; `null` means the
   * daemon default applies. A daemon that supports the override always sends
   * the field (possibly `null`); absent means it cannot, so the chat settings
   * menu hides the "Ask before using tools" toggle.
   */
  permissionPolicy?: AgentPermissionPolicy | null;

  /**
   * The policy the next turn runs under (`effectivePermissionPolicy`, §5.5
   * AgentLite): the override, else the daemon default. Omitted for remote
   * agents, which use `remoteAgents.permission` instead.
   */
  effectivePermissionPolicy?: string;

  /**
   * Per-agent preference to automatically approve future `workspace-create`
   * proposals using workspace and daemon defaults
   * (`autoApproveProposedWorkspaces`, §5.5 AgentLite). Set via
   * `agent.update { changes: { autoApproveProposedWorkspaces } }`. Always
   * present on supporting daemons (`false` included); absent on older daemons.
   */
  autoApproveProposedWorkspaces?: boolean;

  /** Current turn number for this session */
  currentTurnNumber?: number;

  // ========== Unread Tracking ==========
  /**
   * Whether the agent has unread messages. FE-derived at wire ingest
   * (`normalizeAgent`) from the §5.5 AgentLite freshness fields:
   * `lastMessageRole === 'assistant' && lastMessageId != null &&
   * lastMessageId !== metadata.lastSeenMessageId` (an absent seen marker
   * counts as unread). See `deriveAgentHasUnread` and
   * intent-hq/monorepo#1597. Always `false` for daemons that omit
   * `lastMessageId`, for background agents (`isBackground` /
   * `metadata.isBackground`), for delegated child agents
   * (`metadata.createdByAgentId` set), and for muted agents
   * (`notificationsMuted`).
   */
  hasUnread?: boolean;

  /** When the user last viewed this agent's messages */
  lastViewedAt?: Date | string;

  /** ISO deadline of an in-memory pending deletion (PROTOCOL §5.5 delete grace
   *  window). Present only while an `agent.delete { undoDelayMs > 0 }`
   *  grace window is running; cleared by `agent.cancelDelete` and dropped by a
   *  daemon restart (the session survives). Rows carrying it are hidden from
   *  the FE agent list. */
  pendingDeleteAt?: string;

  /** ISO timestamp of a soft retirement (PROTOCOL §5.5 soft retire, `agent.retire`).
   *  Presence-detected: served on `agent.get`/`agent.getSession` always and on
   *  `agent.list` rows on retired-row reads (`retiredOnly: true` — the
   *  FE seam's sole path to retired rows; `includeRetired` remains on the wire
   *  for other clients but is not exposed here); omitted on active rows, never
   *  `null`. A retired session is inert daemon-side (sends, queueing, watches,
   *  retry all reject) until `agent.restore` clears it. */
  retiredAt?: string;

  /** Harness version stamped at session creation (PROTOCOL §5.5, additive;
   *  e.g. "1.0" — legacy rows backfill to "1.0"). Immutable creation-time
   *  stamp — a daemon upgrade never changes it. Omitted by older daemons.
   *  Rendered verbatim (read-only). */
  harnessVersion?: string;

  /** Effective agent-feature on/off values captured at session creation
   *  (PROTOCOL §5.5, additive; camelCase keys per the §5.12 catalog).
   *  Immutable snapshot; legacy rows without a snapshot project the daemon's
   *  current settings on read. Omitted by older daemons. */
  harnessFeatures?: Record<string, boolean>;

  // ========== UI State ==========
  /** Current user message being composed */
  currentUserMessage?: string;

  /** Last user message sent */
  lastUserMessage?: string;

  /**
   * `true` only on an agent.list row whose `lastUserMessage` the daemon's
   * list-row preview cap shortened (PROTOCOL §5.5 truncation flags); the
   * value is then a prefix and agent.get serves the full text.
   */
  lastUserMessageTruncated?: boolean;

  /** Last agent response */
  lastAgentResponse?: string;

  /** `true` only when the list-row cap shortened `lastAgentResponse`. */
  lastAgentResponseTruncated?: boolean;

  /**
   * Number of transcript messages (PROTOCOL.md §5.5 `AgentLite` additive
   * field), served on `agent.list`/`agent.get` when messages are stripped.
   * Rendered verbatim.
   */
  messageCount?: number;

  /**
   * Most recent tool call preview, from two wire sources sharing this field:
   * (a) the in-flight turn's live tool signal (PROTOCOL §7, tool-call arm of
   * `agent:stream:activity`, `{ name, status? }`) — push-applied by the
   * daemon-events bridge, cleared at each turn boundary and on the terminal
   * `agent:stream:end`; (b) the PERSISTED `AgentLite.lastToolUse` preview
   * (PROTOCOL §5.5, additive — `{ name, input?, inputTruncated?, inputBytes? }`,
   * the newest user/assistant message's last `tool_use` block with `input`
   * bounded by the slim-projection budget), served on `agent.list`/`agent.get`
   * and on every user/assistant `agent:last-message` event (§6.5), where its
   * absence means the preview was just cleared. Omitted by older daemons.
   * Stored verbatim.
   */
  lastToolUse?: {
    name: string;
    status?: string;
    input?: Record<string, unknown>;
    inputTruncated?: boolean;
    inputBytes?: number;
  };

  /**
   * Role of the session's newest user/assistant transcript message
   * (PROTOCOL.md §5.5 `AgentLite` additive field); system rows are
   * transparent. Omitted by older daemons and when the session has no
   * user/assistant message. Mid-turn the daemon overlays `'assistant'` once
   * the in-flight turn has derivable streamed text. Rendered verbatim.
   */
  lastMessageRole?: 'user' | 'assistant';

  /**
   * Id of the session's newest user/assistant transcript message
   * (PROTOCOL.md §5.5 `AgentLite` additive field) — the same message
   * `lastMessageRole` describes. Omitted by older daemons and when the
   * session has no user/assistant message. Compared against
   * `metadata.lastSeenMessageId` to derive `hasUnread`.
   */
  lastMessageId?: string;

  /** Whether the agent is currently responding */
  isResponding?: boolean;

  /**
   * Daemon-owned turn liveness (PROTOCOL.md §5.5, STAB-125). True while an
   * active worker is draining a session/prompt turn for this agent.
   */
  turnInFlight?: boolean;

  /** Most recent stream activity for the in-flight turn (RFC-3339). */
  lastStreamActivityAt?: string;

  /**
   * Daemon-owned activity flag (PROTOCOL.md §5.5): the in-flight turn has an
   * unresolved `tool_use` block. Implies `isResponding`. Rendered verbatim —
   * the FE no longer derives this from message internals.
   */
  isWaitingOnTool?: boolean;

  /**
   * Daemon-owned activity flag (PROTOCOL.md §5.5): the agent parents one or
   * more pending completion watches. Rendered verbatim.
   */
  isWaitingForOtherAgents?: boolean;

  /**
   * Daemon-owned companion to `isWaitingForOtherAgents` (PROTOCOL.md §5.5): the
   * distinct child `agentId`s this agent currently parents a pending completion
   * watch against. Emitted on `AgentLite` (`agent.list`/`agent.get`) and the
   * `chat.subscribe` seq-0 snapshot as `string[]` (never `null`/omitted). Not
   * present on `workspace.agentSummary.agents[]` — read it from those surfaces.
   * Rendered verbatim.
   */
  waitingForAgentIds?: string[];

  /**
   * Idle-visibility for hook-owning agents (PROTOCOL §5.5 `AgentLite`,
   * additive): light metadata for the agent's ACTIVE (`scheduled`/`running`)
   * background hooks (§5.40), omitted when empty (absent, never `[]`) — so
   * a parent or client can tell a hook-waiting idle agent from a stalled
   * one. Emitted on `AgentLite` (`agent.list`/`agent.get`), the `agent:idle`
   * event payload, and `agent.diagnostics` agent rows. Rendered verbatim.
   */
  waitingOnHooks?: Array<{ hookId: string; name: string; nextRunAt?: string; expiresAt?: string }>;

  /** Active script-run watches (§5.8a), omitted by the daemon when empty. */
  waitingOnScriptMonitors?: Array<{
    monitorId: string;
    scriptId: string;
    runId: string;
    scriptName: string;
    expiresAt: string;
  }>;
  /**
   * Idle-visibility for PR-monitor-owning agents — the `waitingOnHooks`
   * companion for centralized PR monitoring (§5.42): light metadata for the
   * agent's active PR monitors, omitted when empty (absent, never `[]`), so
   * a parent or client can tell a PR-monitor-waiting idle agent from a
   * stalled one. Rendered verbatim.
   */
  waitingOnPrMonitors?: Array<{
    monitorId: string;
    repo: string;
    prNumber: number;
    title?: string;
  }>;

  /** Canonical stop/finish reason from the latest terminal stream/status event */
  stopReason?: string | null;

  /**
   * ISO timestamp of when the latest terminal stop/failure occurred.
   * Accompanies `stopReason`; exposed top-level on both the full session
   * projection and `AgentLite` (agent.list / agent.get) per PROTOCOL §5.5.
   * Rendered verbatim — used for "failed X ago" displays.
   */
  stopReasonTimestamp?: string | null;

  /**
   * Persisted machine-readable failure code accompanying `stopReason`
   * (currently `"quota-exceeded"`), populated on terminal failures and
   * cleared when `stopReason` clears or is overwritten by an unclassified
   * failure. Exposed top-level on both `AgentSession` and `AgentLite`
   * (PROTOCOL §5.5).
   */
  stopReasonErrorCode?: string | null;

  /**
   * Persisted provider identifier attributed to `stopReasonErrorCode`
   * (never present without `stopReasonErrorCode`). Lets clients rehydrate
   * the "Usage limit reached" card and alternate-provider retry actions
   * after an app or daemon restart.
   */
  stopReasonProviderId?: string | null;

  /**
   * Derived corrupted/poisoned-session flag (monorepo#940). Present (`true`)
   * only when the session is parked in `error` and the failure classifies as
   * session-fatal — `agent.retry` will recreate the provider session instead
   * of resuming. Omitted when false and on older daemons.
   */
  sessionCorrupted?: boolean;

  /**
   * Cumulative usage counters (PROTOCOL §5.24). Point-read via
   * `agent.getSessionStats`; live-updated by `agent:session-stats-changed`.
   */
  stats?: SessionStats;

  // ========== Attention Request ==========
  /**
   * Pending attention request raised by the agent (requestDiscussion /
   * reportBlocker). Present only while pending — the daemon clears all three
   * fields when the user next responds, i.e. on a user-origin delivery
   * (`agent.sendMessage`, `agent.sendQueuedMessageNow`,
   * `agent.editAndRegenerate`, or a drained user-origin queue entry),
   * emitting `agent:updated` with `attentionRequestCleared: true`; automatic
   * deliveries (A2A sends, parent/subscription wakes) do not clear them.
   * Exposed top-level on the full session projection and under `metadata` on
   * `AgentLite` (agent.list / agent.get). Rendered verbatim.
   */
  attentionRequestKind?: 'discussion' | 'blocker';

  /** Reason text accompanying the pending attention request. */
  attentionRequestReason?: string;

  /** ISO timestamp when the pending attention request was raised. */
  attentionRequestTimestamp?: string;

  // ========== Metadata & Progress ==========
  /** Session metadata */
  metadata?: AgentMetadata;

  /** Agent metadata (alternative location) */
  agentMetadata?: AgentMetadata;

  /** Agent info */
  agentInfo?: {
    id: AgentId;
    name: string;
    model: string;
    scope?: string | Record<string, any>;
  };

  /** Progress tracking */
  progress?: {
    current?: number;
    total?: number;
    status?: string;
  };

  // ========== Task Delegation ==========
  /**
   * Short digest/summary for display in task status
   * Agents can set this via <agent_digest>...</agent_digest> tags
   * to provide a 1-sentence summary or question for the user
   */
  digest?: string;

  /** `true` only when the list-row cap shortened `digest`. */
  digestTruncated?: boolean;

  // ========== File Operations ==========
  /** File changes made by this agent */
  fileChanges?: Array<{
    path: string;
    type: 'create' | 'modify' | 'delete';
    timestamp?: Date | string;
  }>;

  // ========== Fork Metadata ==========
  /** ID of parent session if this is a fork */
  parentSessionId?: AgentId;

  /** When this session was forked from parent */
  forkedAt?: string;

  /** Message index at which the fork occurred (number of messages copied) */
  forkPoint?: number;

  /** IDs of sessions forked from this one */
  childSessionIds?: AgentId[];

  /** Additional fork context */
  forkMetadata?: {
    /** Text that was selected when forking */
    selectedText?: string;
    /** Model that was selected for the fork */
    selectedModel?: string;
  };
}

/**
 * Pending agent session (not yet connected to backend)
 *
 * Used when creating an agent before the backend session is established.
 */
export interface PendingAgentSession extends Omit<AgentSession, 'backendSessionId' | 'status'> {
  backendSessionId: null;
  status: 'pending';
  isPending: true;
  agentConfig?: {
    agentId?: string;
    rules?: string;
    prompt?: string;
    model?: string;
  };
}

/**
 * Type guard to check if a session is pending
 */
export function isPendingAgentSession(
  session: AgentSession | PendingAgentSession,
): session is PendingAgentSession {
  return (session as any).isPending === true || (session as any).status === 'pending';
}

/**
 * Resolve the provider for an agent session, with fallback chain.
 * Checks top-level `provider`, then `metadata.provider`, then `config.provider`.
 * Explicit identities, including historical aliases, are preserved verbatim.
 * Renderer consumers resolve aliases against the daemon's provider catalog.
 * Falls back to inferring provider from the model ID if available —
 * `defaultProviderId` (the settings-derived effective default provider)
 * attributes bare model ids.
 */
export function getAgentProvider(
  session: AgentSession,
  defaultProviderId: string,
): string | undefined {
  const explicit =
    session.provider || session.metadata?.provider || (session as any).config?.provider;

  if (explicit) {
    return explicit;
  }

  // Fallback: infer provider from model ID. Bare ids ('haiku4.5') attribute
  // to the default provider; legacy persisted compound ids
  // ('opencode:haiku4.5' -> 'opencode') still resolve via the lenient
  // splitter. An empty resolution (bare id before catalog hydration, or a
  // malformed ':model' prefix) is "unknown", never an empty-string provider id.
  if (session.model) {
    return (splitLegacyCompoundId(session.model).providerId ?? defaultProviderId) || undefined;
  }

  return undefined;
}

/**
 * Returns true once an agent has executed its first prompt/session work.
 *
 * Blank agents may already have backend/runtime setup before the first prompt, so
 * provider/model locking should key off the first real user message instead of
 * backend session IDs or ACP session initialization alone.
 */
export function hasAgentHandledFirstPrompt(session: AgentSession): boolean {
  return session.messages.length > 0;
}
