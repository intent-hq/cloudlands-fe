import { getItems } from '@themislib/themis/utils/collections/collection-utils';
import { goalFromAgentUpdated } from '$features/conversation-goal/utils/goal-command';
import {
  selectCanReadScriptDefinition,
  selectUsesGuestScriptScope,
} from '$store/renderer/slices/scripts/scripts-selectors';
import {
  parseMachineOrder,
  parseMachineStrategy,
  parseRemoteMachine,
} from '$shared/types/remote-machines';
import {
  machineOrderLoaded,
  remoteMachineChanged,
  remoteMachineRemoved,
} from '$features/remote-machines/remote-machines-slice';
import { parseCloudMachineProvider } from '$shared/types/cloud-machines';
import { parseWorkspaceHome } from '$shared/types/workspace-home';
import {
  cloudMachineChanged,
  cloudMachineRemoved,
  cloudProviderChanged,
  cloudProviderRemoved,
} from '$features/cloud-machines/cloud-machines-slice';
import type { Note, WorkspaceTask, WorkspaceTaskStats } from '$shared/types';
import { workspaceTasksPushed } from '$store/renderer/slices/workspace-tasks/workspace-tasks-slice';
import { workspaceTaskStatsPushed } from '$store/renderer/slices/workspace/workspace-slice';
import {
  isDiscussionConversationEvent,
  isDiscussionDeletedEvent,
  isDiscussionMessageEvent,
  isDiscussionAgentActivityEvent,
  hasDiscussionAgentActivity,
  hasDiscussionAgentMentions,
  hasDiscussionPrincipalMentions,
  isDiscussionReactionEvent,
  hasDiscussionMessageActions,
  DEFAULT_DISCUSSION_ID,
} from '$shared/types/workspace-discussion';
import {
  discussionConversationDeleted,
  discussionMessageReceived,
  discussionAgentActivityReceived,
  discussionReactionReceived,
  discussionConversationReceived,
  discussionMembershipInvalidated,
} from '$store/renderer/slices/workspace-discussion/workspace-discussion-slice';
import {
  selectDiscussionTarget,
  selectDiscussionContext,
} from '$store/renderer/slices/workspace-discussion/workspace-discussion-selectors';
import { applyAgentMetadataPatch } from '$store/renderer/slices/agent-session/agent-metadata-patch';
import type {
  AgentSessionUpdate,
  AgentMetadataPatch,
} from '$store/renderer/slices/agent-session/agent-session-types';
import { workspaceCatalogEventReceived } from '$store/renderer/slices/provider-catalog/provider-catalog-slice';
import { providerProfilesChanged } from '$store/renderer/slices/provider-settings/provider-settings-slice';
import { PROVIDER_PROFILES_CHANGED_EVENT } from '$shared/provider-profiles';
import {
  PROVIDER_AUTH_FLOW_CHANGED_EVENT,
  parseProviderAuthFlowSnapshot,
} from '$shared/provider-auth-flow';
import { claudeAuthFlowEventReceived } from '$features/providers/provider-auth-flow-slice';
import { activeStreamsTracker } from '$features/agent/services/active-streams-tracker';
import {
  observeSubmissionEvidence,
  observeSubmissionLifecycle,
  announceSubmissionDelivery,
} from '$features/agent/submission-evidence';
import { scriptChangeSnapshot, scriptRuntimeSnapshot } from '$features/scripts/utils/script-change';
import { parseScriptOutputPosition } from '$features/scripts/utils/script-output-position';
import { desktopEventReceived } from '$store/renderer/slices/desktop-control/desktop-control-slice';
import { parseDesktopEvent } from '$features/desktop/renderer/desktop-client';
import { captureDeletionExpiry } from '$store/renderer/slices/workspace/utils/workspace-deletion';
import { hostExecutionAuthorizationMessage } from '$features/providers/host-execution-errors';
import { hostExecutionInvalidated } from '$store/renderer/slices/host-execution/host-execution-slice';
import { getMcpServerKey } from '$lib/components/settings/mcp/types';
import {
  claimAgentReadOwnership,
  isAgentReadWorkspaceCurrent,
} from '$features/agent/agent-read-ownership';
import { selectWorkspaceMcpServerName } from '$store/renderer/slices/mcp-settings/mcp-settings-selectors';
/**
 * Daemon events → renderer Redux bridge.
 *
 * Consumes the daemon's `events.event` JSON-RPC notifications (PROTOCOL §7)
 * and dispatches three families of actions:
 *
 *   1. `workspaceEvents/eventReceived` for the agent-lifecycle subset, so the
 *      `agentSession` reducer can faithfully apply BE-canonical status
 *      transitions (notably `agent:idle` clearing the optimistic
 *      `isStreaming`/`isProcessing`/`isResponding` flags set by
 *      `chatSendStarted`).
 *   2. `workspaceAgents/agentStreamUpdateReceived` for the live stream subset
 *      (`agent:stream:start`, `agent:stream:chunk`, `agent:tool:call`,
 *      `agent:stream:end`, `agent:failed`), carrying BOOKKEEPING ONLY: the
 *      `agent-stream-service` saga applies streaming flags and terminal
 *      metadata under the BE-canonical `messageId`, never transcript content.
 *      The standing `chat.subscribe` stream (PROTOCOL §7.1) is the sole
 *      transcript writer; this bridge never dispatches `contentBlocks`.
 *      `agent:stream:start` (§6.6, agent-initiated
 *      harness-wake turns only) additionally dispatches `chatSendStarted` so
 *      the busy/Thinking UI opens without a user send — see
 *      `handleStreamStartEvent`. `agent:stream:activity` (§7 — the content-free
 *      liveness ping that superseded `agent:stream:chunk`, PROTOCOL §7 /
 *      intentd#775) is routed separately, not into this accumulator: it feeds
 *      `chatState/streamActivityReceived` bookkeeping and push-applies the
 *      server-derived `lastAgentResponse`/`digest`/`lastToolUse` preview
 *      fields (intentd#792) onto the agent-session slice — see
 *      `handleStreamActivityEvent`.
 *   3. `chatState/streamStatusReceived` on `agent:tool:call` — surfaces the
 *      "Calling tool" hint next to the Thinking spinner on `status=started`
 *      and appends a follow-up "Awaiting tool response" entry on
 *      `status=completed`/`error`, so `computeCompletedEvents` measures the
 *      tool-call entry from its start to the tool's terminal event instead of
 *      to the next text chunk (a gap that inflates the reported duration when
 *      the model pauses before streaming again). Repeated ticks for the same
 *      `toolCallId` are deduped against the prior recorded status so progress
 *      updates never spam duplicate status entries. The chunk reducer still
 *      auto-emits "Streaming response…" on the first text chunk after the tool
 *      (both dispatches carry `resetFirstChunk: true`), and the
 *      `'complete'` / `'error'` paths clear `statusEvents` on
 *      `agent:stream:end` / `agent:failed`. The `agent:stream:status` wire
 *      event (STAT-1 / PROTOCOL §7) — the pre-first-token turn-startup family
 *      (`launch` / `init` / `session-create` / `session-load` / `prompt`) —
 *      flows through the same dispatch with its exact daemon message and
 *      `resetFirstChunk: false` so the spinner shows the startup phase until
 *      the first chunk / stream:end / failed clears it.
 *   4. `note:*` (workspace-scoped, §7) → `noteEventReceived` in the registered
 *      workspace-notes saga, which dispatches `applyNoteCreated`/
 *      `applyNoteUpdated`/`applyNoteDeleted` on the workspace-notes slice so
 *      agent-side note writes (add_to_note etc.) appear live in the notes
 *      panel while the workspace is open. The same events also trigger a
 *      immediate invalidation and debounced refresh (visible
 *      consumers only) — task notes are plain notes, so a created/deleted
 *      task note changes the BE-owned `task.list` stats rollup without a
 *      `task:status-changed` edge.
 *   5. `task:status-changed` (§6.5) → `applyTaskStatusChanged` on BOTH the
 *      workspace-tasks slice (tasks pane / progress card) and the
 *      workspace-notes slice (the context sidebar's per-row task icon reads
 *      `note.metadata.task.status`) so a task ticked complete/in-progress by
 *      an agent or a sibling client updates live without a workspace reload
 *      or opening the note. The event payload is self-sufficient
 *      (`{ noteId, previousStatus, newStatus, ... }`), so the bridge maps it
 *      directly without a follow-up fetch.
 *   6. `comment:added` / `comment:resolved` (§6.5) → `commentEventReceived` in
 *      the workspace-notes saga, which refetches the affected note's comments
 *      and reconciles the global comments slice per-comment (add / update /
 *      remove) so other notes' comments stay intact. Wired the same way
 *      `note:*` funnels through the same registered saga owner.
 *   7. `pr:linked` / `pr:updated` / `pr:unlinked` (§7.6) → `updateWorkspaceEntity`
 *      on the workspace slice with `{ prNumber, prUrl, prStatus, activePullRequest }`
 *      (or the cleared shape on unlink). This replaces the legacy main→renderer
 *      relay path so the "View PR" pill / progress card refresh live while the
 *      app runs.
 *
 * The stream family is tracked per agent (one in-flight assistant per agent)
 * under the BE-canonical `messageId`. The firehose is BOOKKEEPING-ONLY:
 * transcript CONTENT comes solely from the standing `chat.subscribe` stream
 * (PROTOCOL §7.1) and `agents.getConversation` hydration, so no stream
 * dispatch from this bridge carries `contentBlocks` — the saga applies only
 * streaming flags and terminal metadata (stopReason / finishReason /
 * interrupt attribution). The per-agent accumulator keeps the tool blocks it
 * sees (`agent:tool:call` ticks, `seedStreamFromSnapshot`) purely so repeated
 * ticks for the same tool can be recognised for the status-hint dedup below.
 * Cleanup runs on `agent:stream:end` / `agent:failed` so a subsequent prompt
 * turn starts from a clean slate. Dedup on hydration is preserved by carrying
 * the BE-canonical `messageId` as `assistantMessageId` so the in-flight
 * message id matches the one `agents.getConversation` returns later.
 *
 * Dependency-light: registers a one-shot subscription on first dispatch and a
 * single notification listener; both are cleaned up if the host store
 * disposes. The `appClient.events.subscribe(["agent:*"])` call piggybacks on
 * the existing live transport.
 *
 * Besides the Redux dispatches, the bridge re-emits a small set of daemon
 * events onto the LEGACY mock-IPC event channels (`relayLegacyIpcEvent`) that
 * components still subscribe to via `listenSync`/`on` — `workspace:updated`,
 * `task:ready-tasks-changed`, `agent:status-changed`, `agent:idle`. Without
 * the relay those listeners never fire (the silent-gap class: stale git
 * status, lost ready-task transitions). The emitted channel set is declared in
 * `EMITTED_MOCK_IPC_EVENT_CHANNELS` (ipc-mock-router.ts) and reconciled
 * against listener call sites by ipc-channel-reconciliation.test.ts.
 *
 * Workspace lifecycle: on `workspace:deleted` (§7) the bridge resolves the
 * agent-id list for the doomed workspace from the agent-session index and
 * dispatches `workspace-lifecycle/workspaceDeleted(wsId, agentIds)`, which
 * purges the agent-session slice, workspace-agents index, and per-agent
 * chat-state entries — preventing a recreated same-slug workspace from
 * surfacing ghost agents. It also calls `closeWorkspaceTabAndNavigateAway` so
 * a workspace deleted by another client closes its tab (on screen or in the
 * background) and routes away when it was on screen — this is the PRIMARY
 * navigate-away path: the `events.event`
 * firehose fires in both live and legacy modes, whereas the workspace-list
 * snapshot diff is suppressed post-boot under live-state
 * (intent-hq/monorepo#775). `workspace:created` covers the recycled-ID case:
 * if the created ID still has local agent/chat state (the delete event was
 * missed or never delivered), the bridge purges it the same way and then
 * dispatches `hydrateAgentsRequested` so the store converges on the daemon's
 * canonical agent list for the new workspace. A created ID unknown to the
 * workspace collection (created by another client on the same daemon)
 * dispatches `loadWorkspacesRequested` so the open window refetches the list
 * and shows the new row without a reload (intent-hq/monorepo#3558).
 *
 * Fan-out scoping: the daemon emits one `events.event` notification per
 * matching subscription on the socket (PROTOCOL §6.3 / intent-transport
 * `build_event_notification`), each tagged with `params.subscriptionId`. If any
 * other consumer on the same socket subscribes to an overlapping `agent:*`
 * type, the same chunk would be delivered once per subscription and
 * `handleStreamChunkEvent`'s `priorText + content` append would run N times,
 * echoing each delta. The handler therefore gates on the envelope's
 * `subscriptionId`: notifications carrying a foreign id are dropped, and
 * legacy/flat envelopes (no id) are still accepted for back-compat. This
 * mirrors the same fan-out dedupe `live-terminals-client.ts` applies to
 * `terminal:*` deliveries. The gate accepts a SET of expected ids because the
 * daemon-events-saga owns two subscriptions on the socket: the global
 * firehose plus the active-workspace-scoped `file:*` lease (monorepo#1853).
 */
import { isHostMembershipChange } from '$shared/types/principal';
import { selectPrincipalConnectionContext } from '$store/renderer/slices/principal/principal-selectors';
import { hostMembershipListsChanged } from '$store/renderer/slices/host-membership/host-membership-slice';
import {
  hostMembershipChanged,
  principalIdentityChanged,
} from '$store/renderer/slices/principal/principal-slice';
import { m } from '$shared/paraglide/messages.js';
import { AgentStatus } from '$shared/types/agent.types';
import type {
  ContentBlock,
  MessageMetadata,
  PullRequestInfo,
  PullRequestStatus,
  QueuedMessage,
  TaskStatus,
  Workspace,
} from '$shared/types';
import { WorkspaceStatus, isWorkspaceAttention, isWorkspaceDisplayStatus } from '$shared/types';
import type { AppliedSettingChange } from '$lib/client/app-client';
import {
  isAcceptChangesStatusEvent,
  isPushedAcceptChangesStatus,
} from './accept-changes-status-events';
import { store as appStore } from '$store/renderer/store';
import {
  bulkEventsReceived,
  eventReceived,
} from '$store/renderer/slices/workspace-events/workspace-events-slice';
import { agentStreamUpdateReceived } from '$store/renderer/slices/workspace-agents/workspace-agents-stream-slice';
import {
  streamStatusReceived,
  chatErrorCleared,
  chatModelUnavailableCleared,
  chatQueueProcessingReceived,
  chatSendFailed,
  chatTurnEnded,
  chatSendStarted,
  streamActivityReceived,
} from '$store/renderer/slices/chat-state/chat-state-slice';
import { replaceAgentQueue } from '$store/renderer/slices/agent-queue/agent-queue-slice';
import {
  pendingQuestionMarkersFromWorkspaceEvent,
  removeSession,
  renameSession,
  restoreStoredSessions,
  setProcessQueueHint,
  clearProcessQueueHint,
  processEvicted,
  updateSession,
  updateAgentDigest,
} from '$store/renderer/slices/agent-session/agent-session-slice';
import type { StoredAgentSession } from '$store/renderer/slices/agent-session/agent-session-types';
import { workspaceDeleted } from '$store/renderer/slices/workspace-lifecycle/workspace-lifecycle-slice';
import {
  adjustDelegatedParentCount,
  adjustRetiredCount,
  adjustScopeCount,
  hydrateAgentsRequested,
  removeAgent,
} from '$store/renderer/slices/workspace-agents/workspace-agents-slice';
import { agentDelegationParentOf, classifyAgentScope } from '$shared/utils/agent-scope';
import { removeWatchedAgent } from '$store/renderer/slices/agent-subscription-ui/agent-subscription-ui-slice';
import {
  destroyOwnedTabsForWorkspace,
  destroyTabsByOwnerAgent,
  pruneRecentlyClosed,
} from '$store/renderer/slices/panel-layout/panel-layout-slice';
import { selectHiddenTabs } from '$store/renderer/slices/panel-layout/panel-layout-selectors';
import { recentAgentsWorkspaceArchived } from '$store/renderer/slices/recent-agents/recent-agents-slice';
import {
  selectIsSelfLeftWorkspace,
  selectWindowGuestSession,
} from '$store/renderer/slices/guest-sessions/guest-sessions-selectors';
import { guestWorkspaceLeaveAnnounced } from '$store/renderer/slices/guest-sessions/guest-sessions-slice';
import { applyTaskStatusChanged } from '$store/renderer/slices/workspace-tasks/workspace-tasks-slice';
import { applyTaskStatusChanged as applyNoteTaskStatusChanged } from '$store/renderer/slices/workspace-notes/workspace-notes-slice';
import { changesEventReceived } from '$store/renderer/slices/changes/changes-slice';
import { acceptChangesStatusInvalidated } from '$store/renderer/slices/git/git-slice';
import { setAgentLockState } from '$store/renderer/slices/agent-lock/agent-lock-slice';
import { toLockRecord } from '$features/file-tracking/file-tracking.client';
import {
  bulkUpdateWorkspaceEntities,
  clearWorkspacePendingDeletion,
  loadWorkspacesRequested,
  markWorkspacePendingDeletion,
  refreshWorkspaceMembershipRequested,
  removeWorkspaceEntity,
  updateWorkspaceEntity,
  workspacePullRequestsRefreshed,
} from '$store/renderer/slices/workspace/workspace-slice';
import { selectWorkspaceById } from '$store/renderer/slices/workspace/workspace-selectors';
import {
  liveToolEditReceived,
  liveToolEditSettled,
} from '$store/renderer/slices/live-file-edits/live-file-edits-slice';
import { extractToolFileEdits } from '$features/live-file-edits/utils/tool-edit-extractor';
import {
  closeWorkspaceTabAndNavigateAway,
  navigateAwayIfViewing,
} from '$features/workspace/navigate-away-if-viewing';
import {
  proposalWorkspaceCreated,
  restoreWorkspaceTab,
} from '$store/renderer/slices/tab-state/tab-state-slice';
import {
  commentEventReceived,
  noteEventReceived,
  noteMetadataPushed,
} from '$store/renderer/slices/workspace-notes/workspace-notes-slice';
import {
  ensureAgentSession,
  notePendingQuestionMarkerProjection,
  refreshAgentSessionAfterEvent,
} from '$features/agent/agent-read-service';
import { deriveAgentHasUnread } from '$shared/utils/agent-unread';
import {
  getPendingAgentDeletion,
  isAgentDeletionPending,
  removePendingAgentDeletion,
  setPendingAgentDeletion,
} from '$features/agent/utils/pending-agent-deletions';
import { isStructuredAgentNotFoundError } from '$features/agent/utils/agent-not-found-error';
import { notifyInterruptedAgentUpdated } from '$features/agent/interrupted-agents-service';
import {
  getAgentFailureEntry,
  getDelegatedAgentFailureEntry,
  listAgentFailureEntries,
  recordAgentFailure,
  recordDelegatedAgentFailure,
  removeAgentFailure,
  removeAgentFailureIfSwitched,
  updateAgentFailureIdentity,
  type AgentFailureEntry,
} from '$features/agent/agent-failure-registry';
import {
  dismissAgentAttentionToast,
  showAgentAttentionToast,
  showWorkspaceAccessRemovedToast,
  showWorkspaceAutoUnarchiveToast,
} from '$features/agent/agent-attention-toast-service';
import { refreshWorkspaceSubscriptionEntriesRequested } from '$store/renderer/slices/agent-subscription-ui/agent-subscription-ui-slice';
import {
  permissionRequestReceived,
  removePermissionRequest,
  type PermissionRequest,
} from '$store/renderer/slices/permission/permission-slice';
import { tokenUsageReceived } from '$store/renderer/slices/token-usage/token-usage-slice';
import {
  presenceRosterReceived,
  presenceMembershipChanged,
} from '$store/renderer/slices/presence/presence-slice';
import { isPresenceRoster } from '$shared/types/presence';
import {
  workspaceCreateProgressDone,
  workspaceCreateProgressReceived,
} from '$store/renderer/slices/workspace-create-progress/workspace-create-progress-slice';
import { parseCreateProgressTransfer } from '$lib/components/workspace/initializer/create-progress-transfer';
import { safeParseTokenUsage } from '$features/token-usage/token-usage-schema';
import { hydrateContextItems } from '$store/renderer/slices/context/context-slice';
import type { ContextItem } from '$features/context/types';
import {
  applyTaskAgentLinked,
  applyTaskAgentUnlinked,
} from '$store/renderer/slices/task-agent-associations/task-agent-associations-slice';
import type { TaskAgentAssociation } from '$store/renderer/slices/task-agent-associations/task-agent-associations-types';
import { applySettingsChanges } from '$features/settings/settings-hydration-service';
import {
  appendScriptOutput,
  removeScript,
  refreshScripts,
  scriptSnapshotReceived,
  updateRuntimeState,
} from '$store/renderer/slices/scripts/scripts-slice';
import { removeTerminal } from '$store/renderer/slices/terminals/terminals-slice';
import {
  clearServerErrorMessage,
  setServerErrorMessage,
  setServerStatus,
  setWorkspaceMcpServerDisabled,
} from '$store/renderer/slices/mcp-settings/mcp-settings-slice';
import { mapDaemonMcpState } from '$store/renderer/slices/mcp-settings/mcp-settings-normalization';
import { githubAuthChanged } from '$store/renderer/slices/github-auth/github-auth-slice';
import { gitlabAuthChanged } from '$store/renderer/slices/gitlab-auth/gitlab-auth-slice';
import { identityChanged } from '$store/renderer/slices/identity/identity-slice';
import type { PrincipalIdentity } from '$features/workspace-sharing/types';
import { shareMembershipChanged } from '$store/renderer/slices/workspace-share/workspace-share-slice';
import {
  browserRouteInputChanged,
  browserTabClosed,
  browserTabUpserted,
  workspaceBrowserClientPinReceived,
  refreshLiveClientsRequested,
} from '$store/renderer/slices/browser-clients/browser-clients-slice';
import { isBrowserTab, isLiveClientTransition } from '$shared/types/browser-clients';
import {
  hydrateAgentQueue,
  noteAgentQueueEventSnapshotApplied,
} from '$features/agent/agent-queue-read-service';
import { emitMockIpcEvent } from '$shared/ipc-mock-router';
import type { WorkspaceEvent } from '$features/events/types';
import { createLogger } from '$lib/utils/client-logger';
import { formatGuestSessionLabel } from '$lib/utils/connection-label';
import {
  reportStreamLifecycle,
  streamTurnCorrelation,
} from '$lib/utils/stream-lifecycle-telemetry';
import { requestUiHighlight } from '$store/renderer/slices/ui-highlight/ui-highlight-slice';
import { resolveHashToTarget } from '$shared/app-ui-targets';
import { invoke } from '$lib/electron-bridge';
import { IPC_CHANNELS } from '$shared/ipc-registry';

const logger = createLogger('DaemonEventsBridge');

/**
 * Completion lifecycle invalidations. A child terminal event can advance
 * known parent groups; subscriptions-changed names the changed parent. The
 * latter carries waiting flags, but still omits watch/group detail records.
 */
const SUBSCRIPTION_REFRESH_EVENT_TYPES = new Set([
  'agent:idle',
  'agent:failed',
  'agent:deleted',
  'agent:subscriptions-changed',
]);

/**
 * Per-agent in-flight stream accumulator. The BE assigns each block a
 * monotonic `blockIndex` (see `crates/intent-services/src/agent_session.rs`
 * `Transcript`); we key tool blocks by that index so a later
 * `agent:tool:call` tick for the same tool finds its prior copy (status-hint
 * dedup, progress-only updates). The blocks are never dispatched as
 * transcript content — the standing chat.subscribe stream owns that,
 * including the synthesized `tool_result` and any standalone resource blocks
 * a completed tool claims.
 */
interface StreamState {
  messageId: string;
  workspaceId: string;
  blocksByIndex: Map<number, ContentBlock>;
}

const streamsByAgent = new Map<string, StreamState>();

/**
 * Per-workspace/agent turn tracking for the push-applied preview digest: the last
 * `agent:stream:activity` / `agent:stream:end` messageId seen. When an
 * activity ping arrives for a NEW messageId (a new turn), the previous turn's
 * `session.digest` and `lastToolUse` are cleared before the ping's own fields
 * apply, so a stale summary/tool can't outrank this turn's live text in the
 * AgentCard preview (monorepo#1327). `agent:stream:end` also stamps its
 * turn's messageId here (not just activity pings): a straggler same-turn
 * activity ping delivered after the terminal event must not look like a new
 * turn and wipe the final digest `agent:stream:end` just applied, and a
 * stale/out-of-order `agent:stream:end` for an EARLIER turn than the one
 * already tracked must not clobber a newer turn's live preview either — see
 * the ordering guards in `handleStreamActivityEvent` /
 * `handleStreamEndEvent`.
 */
const previewTurnMessageIdByAgent = new Map<string, string>();

/**
 * Per-workspace/agent messageId of the last turn whose terminal `agent:stream:end` was
 * applied. An activity ping is self-sufficient evidence of a live turn (it
 * opens the sticky `liveTurnOpen` bit so a never-hydrated delegated agent's
 * footer preview goes live without an `agent:status-changed` edge), but a
 * same-turn straggler ping delivered after the terminal event must not
 * re-open the bit `agent:idle` / the terminal fold just closed — this map is
 * how the activity handler tells a mid-turn ping from that straggler.
 */
const previewTurnEndedMessageIdByAgent = new Map<string, string>();

/**
 * `scopeCounts` nudge idempotency (§5.5 row scope): created ids already
 * counted by `handleAgentCreatedEvent`, and each agent's last applied
 * retire/restore transition (see `claimRetireTransition`).
 */
const scopeCountedCreatedAgentIds = new Set<string>();
const lastAppliedRetireTransitionByAgent = new Map<string, 'retired' | 'restored'>();

let agentRefreshGeneration = 0;

function workspaceIdOf(event: WorkspaceEvent | undefined): string | null {
  if (!event || typeof event !== 'object') return null;
  const wsId = (event as { workspaceId?: unknown }).workspaceId;
  if (typeof wsId === 'string' && wsId.length > 0) return wsId;
  // PROTOCOL §7 events are workspace-scoped; if a relay strips workspaceId we
  // bail rather than guessing — the reducer will simply not run.
  return null;
}

function extractEvent(params: unknown): WorkspaceEvent | null {
  if (!params || typeof params !== 'object') return null;
  // The daemon wraps each domain event in `{ event, subscriptionId? }` per the
  // notification envelope; older paths may send the event flat as `params`.
  const wrapped = (params as { event?: unknown }).event;
  if (wrapped && typeof wrapped === 'object') return wrapped as WorkspaceEvent;
  return params as WorkspaceEvent;
}

/**
 * Read the wire-level `params.subscriptionId` tag the daemon attaches when
 * fanning a domain event out per matching subscription. Returns `undefined`
 * for flat/legacy envelopes that carry no id (those bypass the scope gate).
 */
function extractSubscriptionId(params: unknown): string | undefined {
  if (!params || typeof params !== 'object') return undefined;
  const id = (params as { subscriptionId?: unknown }).subscriptionId;
  return typeof id === 'string' ? id : undefined;
}

function ensureStream(agentId: string, messageId: string, workspaceId: string): StreamState {
  const existing = streamsByAgent.get(agentId);
  if (existing && existing.messageId === messageId) return existing;
  const fresh: StreamState = {
    messageId,
    workspaceId,
    blocksByIndex: new Map(),
  };
  streamsByAgent.set(agentId, fresh);
  return fresh;
}

/**
 * Parse the daemon blockIndex out of a stable `{messageId}:{blockIndex}` block
 * id (PROTOCOL §7.1). Bare unsigned decimal only — mirrors the
 * `{messageId}:{index}` scheme produced by the daemon's `Transcript::block_id`
 * (agent_session.rs). Returns undefined for id-less or foreign-shaped ids.
 */
function parseBlockIndexFromId(blockId: unknown): number | undefined {
  if (typeof blockId !== 'string') return undefined;
  const separator = blockId.lastIndexOf(':');
  if (separator < 0) return undefined;
  const suffix = blockId.slice(separator + 1);
  if (!/^[0-9]+$/.test(suffix)) return undefined;
  return Number(suffix);
}

/**
 * REJOIN-STREAM SEEDING: prime the stream accumulator with the TOOL blocks
 * from a chat.subscribe snapshot's in-flight assistant message so a subsequent
 * agent:tool:call tick for an already-running tool is recognised as a repeat
 * (progress-only update / status-hint dedup) instead of a fresh tool start.
 * Called by the chat-subscribe saga after merging the snapshot's partial
 * assistant into the hydrated transcript.
 *
 * TOOL BLOCKS ONLY (monorepo#2818): post-intentd#775 the agent:* firehose
 * carries no text updates, and text/thinking blocks are subscription-owned —
 * the accumulator never dispatches content, so there is nothing for a seeded
 * text block to feed.
 *
 * tool_use blocks seed under their daemon blockIndex (parsed from the stable
 * `{messageId}:{blockIndex}` id, PROTOCOL §7.1) so a later agent:tool:call
 * tick — whose blockIndex is the daemon's — lands on the seeded block. The
 * daemon's index space is shared by all block kinds (text, tool_use,
 * tool_result, resource; `Transcript::block_id` in agent_session.rs), so a
 * faithful snapshot array has position == id suffix; parsing from the id
 * keeps seeding correct even if the array is ever partial or reordered
 * relative to daemon indices. Every other block kind (text, thinking,
 * tool_result, resource) is subscription-owned and skipped.
 *
 * NO-OP when the message has no content blocks or when a different message id
 * already holds the stream slot.
 */
export function seedStreamFromSnapshot(
  agentId: string,
  inFlightMessage: { id?: string; contentBlocks?: ContentBlock[] },
  workspaceId: string,
): void {
  const messageId =
    typeof inFlightMessage.id === 'string' && inFlightMessage.id.length > 0
      ? inFlightMessage.id
      : null;
  if (!messageId) return;
  const existing = streamsByAgent.get(agentId);
  if (existing && existing.messageId !== messageId) return;
  const blocks = Array.isArray(inFlightMessage.contentBlocks) ? inFlightMessage.contentBlocks : [];
  if (blocks.length === 0) return;
  const state = ensureStream(agentId, messageId, workspaceId);
  for (const block of blocks) {
    if (block.type !== 'tool_use') continue;
    const blockIndex = parseBlockIndexFromId((block as { id?: unknown }).id);
    if (blockIndex === undefined) continue;
    state.blocksByIndex.set(blockIndex, block);
  }
}

/**
 * Optional terminal fields of `agent:stream:end` (PROTOCOL §7 / §7.2) that
 * the finalized message's metadata mirrors: the interrupt marker with its
 * reason + sender attribution, and the abnormal finish reason. Every field is
 * omitted when absent on the wire — never defaulted or `null`ed.
 */
interface StreamEndMetadata {
  stopReason?: string;
  finishReason?: string;
  interruptReason?: MessageMetadata['interruptReason'];
  interruptedBy?: MessageMetadata['interruptedBy'];
}

/**
 * Read the §7.2 `interruptedBy` sender attribution off an `agent:stream:end`
 * payload: `{ kind: "user" }` or `{ kind: "agent", agentId?, name? }`. A value
 * that diverges from the documented shape is rejected whole rather than
 * partially absorbed — and logged, so a daemon/FE contract drift is visible
 * instead of silent (same posture as bare `trailingBlocks`).
 */
function readInterruptedBy(
  value: unknown,
  agentId: string,
): MessageMetadata['interruptedBy'] | undefined {
  if (value === undefined) return undefined;
  const parsed = parseInterruptedBy(value);
  if (parsed === undefined) {
    logger.debug('Dropping malformed agent:stream:end interruptedBy', { agentId, value });
  }
  return parsed;
}

function parseInterruptedBy(value: unknown): MessageMetadata['interruptedBy'] | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { kind, agentId, name } = value as Record<string, unknown>;
  if (kind === 'user') return { kind: 'user' };
  if (kind !== 'agent') return undefined;
  if (agentId !== undefined && typeof agentId !== 'string') return undefined;
  if (name !== undefined && typeof name !== 'string') return undefined;
  return {
    kind: 'agent',
    ...(agentId !== undefined ? { agentId } : {}),
    ...(name !== undefined ? { name } : {}),
  };
}

function streamEndMetadataFields(end: StreamEndMetadata | undefined): StreamEndMetadata {
  if (!end) return {};
  return {
    ...(end.stopReason ? { stopReason: end.stopReason } : {}),
    ...(end.finishReason ? { finishReason: end.finishReason } : {}),
    ...(end.interruptReason ? { interruptReason: end.interruptReason } : {}),
    ...(end.interruptedBy ? { interruptedBy: end.interruptedBy } : {}),
  };
}

function dispatchStreamUpdate(
  agentId: string,
  state: StreamState,
  eventType: 'chunk' | 'content-blocks' | 'complete' | 'error',
  end?: StreamEndMetadata,
): void {
  // BOOKKEEPING-ONLY (PROTOCOL §7.1): the standing chat.subscribe stream is
  // the transcript's sole content writer, so this dispatch never carries
  // `contentBlocks` — it keeps only its bookkeeping duties (streaming flags,
  // stopReason/finishReason metadata, chat-state resets). The saga applies
  // those to the covered agent's target row and, for an agent without a
  // standing subscription, runs only the session-level resets (no row writes).
  appStore.dispatch(
    agentStreamUpdateReceived({
      workspaceId: state.workspaceId,
      agentId,
      handlerSessionId: agentId,
      source: 'sendMessage',
      eventType,
      assistantMessageId: state.messageId,
      ...streamEndMetadataFields(end),
    }),
  );
  reportStreamLifecycle({
    stage: 'bridge',
    event: `stream-${eventType}-dispatched`,
    turnCorrelation: streamTurnCorrelation(state.messageId),
    callbackResult: 'dispatched',
  });
}

/**
 * Extract the `lastToolUse` preview hint from an `agent:stream:activity`
 * tool-arm ping (PROTOCOL §7): `{ name, status? }`, omitted entirely on
 * text-chunk pings. `name` is required and non-empty; a payload that diverges
 * from the documented shape is rejected whole rather than partially absorbed.
 */
function readLastToolUse(value: unknown): { name: string; status?: string } | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { name, status } = value as { name?: unknown; status?: unknown };
  if (typeof name !== 'string' || name.trim().length === 0) return undefined;
  if (status !== undefined && typeof status !== 'string') return undefined;
  return status === undefined ? { name } : { name, status };
}

/**
 * Push-apply the server-derived live-preview fields carried on
 * `agent:stream:activity` / terminal `agent:stream:end` (intentd#792) into
 * the agent-session slice — no RPC, no client-side debounce (the daemon
 * already throttles the activity signal to 1s leading-edge). `updateSession`
 * is a no-op for unknown agents, so callers route this through
 * `withHydratedSession` (below) rather than calling it directly.
 */
function applyStreamPreviewFields(
  agentId: string,
  lastAgentResponse: string | undefined,
  digest: string | undefined,
  lastToolUse?: { name: string; status?: string },
): void {
  const updates: {
    lastAgentResponse?: string;
    digest?: string;
    lastToolUse?: { name: string; status?: string };
  } = {};
  if (typeof lastAgentResponse === 'string' && lastAgentResponse.trim()) {
    updates.lastAgentResponse = lastAgentResponse;
  }
  if (typeof digest === 'string' && digest.trim()) {
    updates.digest = digest;
  }
  if (lastToolUse) {
    updates.lastToolUse = lastToolUse;
  }
  if (Object.keys(updates).length === 0) return;
  appStore.dispatch(updateSession(agentId, updates));
}

/**
 * A live-stream event can arrive for an agent the agent-session slice does
 * not know yet — e.g. a delegated sub-agent whose session was never hydrated
 * in this window. `updateSession` no-ops for unknown agents, so agent-session
 * writes (push-applied preview fields, digest/lastToolUse clears) would be
 * silently dropped rather than just deferred. `ensureAgentSession` is async
 * (it fetches + hydrates the store), so `apply` runs immediately when the
 * session is already known, otherwise it is deferred until hydration settles
 * — `ensureAgentSession` coalesces concurrent calls per read owner. A preview
 * must still belong to that workspace and read lifetime when it is applied:
 * hydration can settle after another workspace replaces the row, or after a
 * newer read takes ownership without having published its replacement yet.
 * A failed fetch leaves no session to update.
 */
function withHydratedSession(
  agentId: string,
  workspaceId: string | undefined,
  apply: () => void,
): void {
  const session = appStore.state.agentSessions?.byAgentId[agentId];
  if (
    (workspaceId !== undefined && session && session.workspaceId !== workspaceId) ||
    !isAgentReadWorkspaceCurrent(agentId, workspaceId)
  ) {
    return;
  }
  if (session) {
    apply();
    return;
  }
  const generation = agentRefreshGeneration;
  const ownership = claimAgentReadOwnership(agentId, workspaceId);
  void ensureAgentSession(agentId, workspaceId).then(() => {
    const hydrated = appStore.state.agentSessions?.byAgentId[agentId];
    if (
      generation === agentRefreshGeneration &&
      ownership.isCurrent() &&
      hydrated &&
      (workspaceId === undefined || hydrated.workspaceId === workspaceId)
    ) {
      apply();
    }
  });
}

/**
 * `agent:stream:activity` (PROTOCOL §7) is the content-free liveness ping —
 * no raw transcript content, leading-edge throttled per agent (first ping of
 * a turn immediate, then ≤1/s until the turn ends). The standing
 * `chat.subscribe` delta stream (§7.1) is the transcript writer. Two jobs
 * remain: chat-state bookkeeping (the `receivedFirstChunk` flip that
 * auto-appends the "Streaming response…" status entry once response text
 * exists, plus the stall-detection timestamps) and the push-applied
 * live-preview fields (`lastAgentResponse`/`digest`, intentd#792, plus
 * `lastToolUse` for tool-only stretches) so a non-viewed watched agent's
 * footer preview advances mid-turn without a fetch. The preview fields are
 * omitted until derivable (pre-first-token / pre-first-tool) — an omission
 * means "nothing to preview yet this turn", so the ping only refreshes
 * timestamps. The wire guard mirrors the §7 payload (`agentId`/`messageId`,
 * both required non-empty strings) so malformed events stay inert.
 */
function handleStreamActivityEvent(event: WorkspaceEvent, workspaceId: string): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const agentId = data.agentId;
  const messageId = data.messageId;
  if (
    typeof agentId !== 'string' ||
    agentId.length === 0 ||
    typeof messageId !== 'string' ||
    messageId.length === 0
  ) {
    return;
  }
  // Drop an ended-turn straggler outright: a ping for the turn whose terminal
  // `agent:stream:end` already applied — or for an even earlier turn
  // (messageId is a UUIDv7, so lexicographic order mirrors turn order, same
  // as `handleStreamEndEvent`'s guard) — carries nothing valid. The terminal
  // event already applied the turn's final preview fields, so letting the
  // straggler through would re-open liveness (`liveTurnOpen`, or a
  // `lastToolUse.status: "running"` that `isAgentRunningState` reads as
  // active evidence) and, for an older turn, masquerade as a new turn and
  // clear the current digest.
  const previewKey = JSON.stringify([workspaceId, agentId]);
  const endedMessageId = previewTurnEndedMessageIdByAgent.get(previewKey);
  if (endedMessageId !== undefined && messageId <= endedMessageId) {
    return;
  }
  const lastAgentResponse =
    typeof data.lastAgentResponse === 'string' ? data.lastAgentResponse : undefined;
  const digest = typeof data.digest === 'string' ? data.digest : undefined;
  // Meaningful `lastAgentResponse` text means the turn has streamed response
  // text — the signal for the "Streaming response…" flip; a pre-text ping
  // only refreshes timestamps. The predicate mirrors the empty/whitespace
  // drop in `applyStreamPreviewFields` so the bookkeeping never advances into
  // the text-streaming path without a preview actually applying.
  const hasResponseText = lastAgentResponse !== undefined && lastAgentResponse.trim().length > 0;
  appStore.dispatch(streamActivityReceived(agentId, hasResponseText));
  // First ping of a new turn (fresh messageId): drop the previous turn's
  // digest so it can't masquerade as this turn's summary (monorepo#1327), and
  // the previous turn's `lastToolUse` for the same reason — the wire omits it
  // before this turn's first tool call, so an omission cannot be distinguished
  // from "older daemon" and a carried-over tool would render as live. Values
  // carried on this very ping are re-applied right below; idle agents keep
  // their last digest as the preview fallback because no ping arrives until
  // the next turn starts. The map write itself is synchronous bookkeeping
  // (no store dependency) — only the resulting agent-session dispatches below
  // wait on hydration.
  const isNewTurn = previewTurnMessageIdByAgent.get(previewKey) !== messageId;
  if (isNewTurn) {
    previewTurnMessageIdByAgent.set(previewKey, messageId);
  }
  // The ping itself proves a turn is in flight (the daemon only emits it
  // mid-turn), so open the sticky `liveTurnOpen` bit — the same one the
  // `agent:status-changed` running fold sets — stamping the event's own
  // daemon timestamp as the ordering signal. Without this, a delegated agent
  // whose running edge predates hydration (or was missed) never reads as
  // live even while pings stream in. `updatedAt` is daemon-owned and left
  // untouched. (Ended-turn stragglers never reach here — dropped above.)
  const eventTimestamp = (event as { timestamp?: unknown }).timestamp;
  withHydratedSession(agentId, event.workspaceId, () => {
    // Re-check at execution time: `withHydratedSession` defers this callback
    // across an async hydration fetch when the session isn't known yet, and
    // the turn's terminal `agent:stream:end` may stamp the ended-turn map
    // (synchronously) in that window — a then-stale ping must not re-open
    // the liveness the terminal fold just closed.
    const endedAtDispatch = previewTurnEndedMessageIdByAgent.get(previewKey);
    if (endedAtDispatch !== undefined && messageId <= endedAtDispatch) {
      return;
    }
    if (isNewTurn) {
      appStore.dispatch(updateAgentDigest(workspaceId, agentId, null));
      appStore.dispatch(updateSession(agentId, { lastToolUse: undefined }));
    }
    appStore.dispatch(
      updateSession(agentId, {
        liveTurnOpen: true,
        ...(typeof eventTimestamp === 'string' ? { liveTurnOpenedAt: eventTimestamp } : {}),
      }),
    );
    applyStreamPreviewFields(agentId, lastAgentResponse, digest, readLastToolUse(data.lastToolUse));
  });
}

function handleStreamChunkEvent(event: WorkspaceEvent, workspaceId: string): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const agentId = data.agentId;
  const messageId = data.messageId;
  const blockIndex = data.blockIndex;
  const blockId = data.blockId;
  const blockType = data.blockType;
  const content = data.content;
  if (
    typeof agentId !== 'string' ||
    typeof messageId !== 'string' ||
    typeof blockIndex !== 'number'
  ) {
    return;
  }
  const state = ensureStream(agentId, messageId, workspaceId);

  if (blockType === 'text' && typeof content === 'string') {
    const prior = state.blocksByIndex.get(blockIndex);
    const priorText = prior && prior.type === 'text' ? (prior.text ?? prior.content ?? '') : '';
    const next: ContentBlock = {
      type: 'text',
      ...(typeof blockId === 'string' ? { id: blockId } : {}),
      text: priorText + content,
    };
    state.blocksByIndex.set(blockIndex, next);
  } else if (content && typeof content === 'object') {
    state.blocksByIndex.set(blockIndex, content as ContentBlock);
  } else {
    return;
  }

  dispatchStreamUpdate(agentId, state, 'chunk');
}

function handleToolCallEvent(event: WorkspaceEvent, workspaceId: string): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const agentId = data.agentId;
  const messageId = data.messageId;
  const blockIndex = data.blockIndex;
  const blockId = data.blockId;
  const toolCallId = data.toolCallId;
  const toolName = data.toolName;
  const toolKind = data.toolKind;
  const status = data.status;
  const input = data.input;
  if (
    typeof agentId !== 'string' ||
    typeof messageId !== 'string' ||
    typeof blockIndex !== 'number' ||
    typeof toolCallId !== 'string'
  ) {
    return;
  }
  const state = ensureStream(agentId, messageId, workspaceId);

  // Merge subsequent `agent:tool:call` events for the same tool_use block
  // (identified by `blockIndex`, which the daemon holds constant across a
  // toolCallId's lifetime — see `crates/intent-services/agent_session.rs`
  // `record_tool`). The daemon's `map_tool_call_update` (crates/intent-acp)
  // maps a partial ACP `tool_call_update` into `MappedToolCall` by defaulting
  // any unset field (`title` → "", `kind` → "other", `raw_input` → null); on
  // the wire only `status` (and sometimes `output`) is authoritative for a
  // progress-only tick. Mirror the daemon-side `record_tool` merge policy so
  // the tool_use block retains the initial name/input/toolKind and the
  // classifier keeps a rich label instead of collapsing to a generic "Run".
  const prior = state.blocksByIndex.get(blockIndex) as
    (ContentBlock & { toolCallId?: string }) | undefined;
  const priorIsSameToolUse = prior?.type === 'tool_use' && prior.toolCallId === toolCallId;
  // A non-empty `toolName` on the wire signals an authoritative update
  // (the daemon's `map_tool_call_update` only supplies a `title` when the
  // upstream ACP update carries one); an empty string is the mapper's default
  // for a status-only tick, in which case we preserve every non-status field
  // on the prior block. This mirrors the persisted transcript on the daemon
  // side (`record_tool` only patches `metadata.status` on repeats).
  const isProgressOnlyUpdate =
    priorIsSameToolUse && (typeof toolName !== 'string' || toolName.length === 0);
  const priorMetadata =
    priorIsSameToolUse && typeof (prior as { metadata?: unknown }).metadata === 'object'
      ? ((prior as { metadata?: Record<string, unknown> }).metadata ?? {})
      : {};
  const nextName = isProgressOnlyUpdate
    ? ((prior as { name?: string }).name ?? '')
    : typeof toolName === 'string'
      ? toolName
      : '';
  const nextInput = isProgressOnlyUpdate
    ? ((prior as { input?: Record<string, unknown> | undefined }).input ?? undefined)
    : input !== undefined && input !== null
      ? (input as Record<string, unknown>)
      : undefined;
  const nextToolKind = isProgressOnlyUpdate
    ? (priorMetadata as { toolKind?: string }).toolKind
    : typeof toolKind === 'string' && toolKind.length > 0
      ? toolKind
      : undefined;

  const toolUseBlock: ContentBlock = {
    type: 'tool_use',
    ...(typeof blockId === 'string' ? { id: blockId } : {}),
    name: nextName,
    input: nextInput,
    toolCallId,
    metadata: {
      ...(typeof nextToolKind === 'string' ? { toolKind: nextToolKind } : {}),
      ...(typeof status === 'string' ? { status } : {}),
    },
  } as ContentBlock;
  state.blocksByIndex.set(blockIndex, toolUseBlock);

  dispatchStreamUpdate(agentId, state, 'content-blocks');

  // Surface live file edit/write tool calls immediately into the Live Edits stream
  // (including `old_string` / `new_string` snippets for animated find + live typing),
  // reconciling speculative pending entries when the tool completes or fails.
  const isTerminalFailure = status === 'error' || status === 'failed' || status === 'cancelled';
  const isTerminalSuccess = status === 'completed';

  if (isTerminalFailure) {
    appStore.dispatch(liveToolEditSettled(workspaceId, toolCallId, 'failed'));
  } else if (nextInput && typeof nextInput === 'object') {
    const ws = selectWorkspaceById.select(appStore.state, workspaceId);
    const workspacePath = ws?.worktreePath || ws?.repositoryPath || undefined;
    const extracted = extractToolFileEdits({
      toolName: nextName,
      toolKind: nextToolKind,
      input: nextInput,
      workspacePath,
    });
    if (extracted.length > 0) {
      const parsedTs =
        typeof event.timestamp === 'string' && event.timestamp.length > 0
          ? Date.parse(event.timestamp)
          : NaN;
      const timestampMs = Number.isFinite(parsedTs) && parsedTs > 0 ? parsedTs : Date.now();
      const agentName = event.actor?.name;
      const toolStatus = isTerminalSuccess ? 'applied' : 'pending';
      for (const edit of extracted) {
        appStore.dispatch(
          liveToolEditReceived(workspaceId, {
            toolCallId,
            operationIndex: edit.operationIndex,
            toolStatus,
            filePath: edit.filePath,
            action: edit.action,
            timestampMs,
            agentId,
            agentName,
            oldSnippet: edit.oldSnippet,
            newSnippet: edit.newSnippet,
            oldContent: edit.oldContent,
            newContent: edit.newContent,
            additions: edit.additions,
            deletions: edit.deletions,
          }),
        );
      }
    } else if (isTerminalSuccess) {
      appStore.dispatch(liveToolEditSettled(workspaceId, toolCallId, 'applied'));
    }
  } else if (isTerminalSuccess) {
    appStore.dispatch(liveToolEditSettled(workspaceId, toolCallId, 'applied'));
  }

  // Status hint: track the actual tool-execution window so the "Calling tool"
  // entry's duration in `computeCompletedEvents` ends at the tool's terminal
  // event rather than at the next text chunk (which can arrive much later if
  // the model pauses before streaming again).
  //
  // - On `status=started` (first time for this toolCallId): append the
  //   "Calling tool" entry and re-arm the chunk reducer so the next text
  //   chunk after the tool completes appends a fresh "Streaming response…"
  //   entry. Mirrors the reference acp-provider-streaming.ts
  //   `onStatus('tool-call', 'Calling tool')` behaviour.
  // - On `status=completed`/`error` (following a `started` for the same tool):
  //   append a follow-up "Awaiting tool response" entry so the "Calling tool"
  //   entry closes at this moment. `resetFirstChunk: true` keeps the streaming
  //   re-arm intact if interleaved text already flipped the flag.
  //
  // Repeated ticks for the same `toolCallId` are deduped against the prior
  // recorded metadata status so progress-only updates (daemon emits one
  // `agent:tool:call` per ACP `tool_call_update`) never spam duplicates.
  const priorStatus = priorIsSameToolUse
    ? ((priorMetadata as { status?: unknown }).status as string | undefined)
    : undefined;
  if (status === 'started' && priorStatus !== 'started') {
    appStore.dispatch(
      streamStatusReceived(
        agentId,
        {
          phase: 'tool-call',
          message: m.events_bridge_callingTool_status(),
          level: 'info',
          timestamp: Date.now(),
        },
        true,
      ),
    );
  } else if ((status === 'completed' || status === 'error') && priorStatus === 'started') {
    appStore.dispatch(
      streamStatusReceived(
        agentId,
        {
          phase: 'tool-waiting',
          message:
            status === 'error'
              ? m.events_bridge_toolCallFailed_status()
              : m.events_bridge_awaitingToolResponse_status(),
          level: status === 'error' ? 'error' : 'info',
          timestamp: Date.now(),
        },
        true,
      ),
    );
  }
}

/**
 * `agent:stream:status` (PROTOCOL §6.5 / §7 pre-first-token hints) carries the
 * self-sufficient `{ agentId, workspaceId, phase, message, level, timestamp }`
 * payload the daemon emits while a turn is starting (`launch` / `init` /
 * `session-create` / `session-load` / `prompt`). Map it to
 * `streamStatusReceived` so the chat spinner surfaces the current phase —
 * "Sent prompt…" and friends — before the first `agent:stream:chunk` arrives.
 *
 * Phase, message, level, and timestamp round-trip verbatim. The renderer uses
 * the machine-readable phase only to select motion and never infers or rewrites
 * the daemon-authored message.
 *
 * `resetFirstChunk` is `false`: startup hints are cleared by the chunk /
 * stream:end / failed reducer paths (see file header §3), not by the status
 * event itself.
 */
function handleStreamStatusEvent(event: WorkspaceEvent): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const agentId = data.agentId;
  const phase = data.phase;
  if (typeof agentId !== 'string' || agentId.length === 0 || typeof phase !== 'string') {
    return;
  }
  const message = typeof data.message === 'string' ? data.message : '';
  if (message.length === 0) return;
  const levelRaw = data.level;
  const level: 'info' | 'warn' | 'error' =
    levelRaw === 'warn' || levelRaw === 'error' ? levelRaw : 'info';
  const timestamp = typeof data.timestamp === 'number' ? data.timestamp : Date.now();
  // `stalled` events carry the additive `silentMs` (monorepo#3402): the
  // silence already measured at emission, so the UI can anchor its live
  // counter at `timestamp - silentMs` instead of understating by the
  // detection threshold.
  const silentMs =
    typeof data.silentMs === 'number' && Number.isFinite(data.silentMs) && data.silentMs >= 0
      ? data.silentMs
      : undefined;
  appStore.dispatch(
    streamStatusReceived(
      agentId,
      silentMs !== undefined
        ? { phase, message, level, timestamp, silentMs }
        : { phase, message, level, timestamp },
      false,
    ),
  );
}

/**
 * `agent:stream:start` (PROTOCOL §6.6 / §7) announces an implicit
 * agent-initiated turn: `{ agentId, messageId, reason: "harness-wake" }`.
 * Prompt (user-initiated) turns never emit this event — for those,
 * `chatSendStarted` is dispatched by the send path itself. A wake turn has no
 * send, so the bridge dispatches it here to open the same streaming UI
 * (Thinking indicator, busy state, active Stop/interrupt via the
 * `isStreaming`/`isProcessing` session flags) WITHOUT an optimistic user
 * message row — `chatSendStarted` only flips flags; the user row is added by
 * the lifecycle send path, which never runs for a wake turn.
 *
 * The accumulator is primed under the wake turn's `messageId` and a `started`
 * stream update creates the in-flight assistant placeholder, mirroring the
 * user-initiated flow in `agent-stream-lifecycle.sendMessage`. A stale
 * prior-turn accumulator is finalized as-is first (mirroring
 * `handleStreamEndEvent`) so the old in-flight assistant message does not stay
 * `isStreaming` until the next `agents.getConversation` reconcile. A duplicate
 * delivery for the same `messageId` (at-least-once, e.g. across a reconnect)
 * is a no-op: re-dispatching `chatSendStarted` mid-turn would wipe
 * `statusEvents`/`receivedFirstChunk` and restart the Thinking elapsed timer.
 * Subsequent `agent:stream:chunk` / `agent:tool:call` events carry the same
 * `messageId` and grow that message in place; `agent:stream:end` +
 * `agent:idle` finalize and clear the flags through the existing paths.
 */
function handleStreamStartEvent(event: WorkspaceEvent, workspaceId: string): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const agentId = data.agentId;
  const messageId = data.messageId;
  if (
    typeof agentId !== 'string' ||
    agentId.length === 0 ||
    typeof messageId !== 'string' ||
    messageId.length === 0
  ) {
    return;
  }
  const prior = streamsByAgent.get(agentId);
  if (prior && prior.messageId === messageId) return;
  if (prior) {
    dispatchStreamUpdate(agentId, prior, 'complete');
    streamsByAgent.delete(agentId);
  }
  ensureStream(agentId, messageId, workspaceId);
  appStore.dispatch(chatSendStarted(agentId, workspaceId, undefined, messageId));
  appStore.dispatch(
    agentStreamUpdateReceived({
      workspaceId,
      agentId,
      handlerSessionId: agentId,
      source: 'sendMessage',
      eventType: 'started',
      assistantMessageId: messageId,
      createInitialPlaceholder: true,
    }),
  );
  reportStreamLifecycle({
    stage: 'bridge',
    event: 'stream-start-dispatched',
    turnCorrelation: streamTurnCorrelation(messageId),
    callbackResult: 'dispatched',
    blockCount: 0,
  });
}

function handleStreamEndEvent(event: WorkspaceEvent, workspaceId: string): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  const agentId = data?.agentId;
  if (typeof agentId !== 'string') return;
  // Optional interrupt marker (PROTOCOL §7): `agent.stop` mid-turn emits the
  // terminal `agent:stream:end` with `stopReason: "interrupted"` (+ the turn's
  // `messageId`); absence means a normal turn end.
  const stopReason = typeof data?.stopReason === 'string' ? data.stopReason : undefined;
  // Record the turn's interruption before any busy flag clears, and whether
  // or not a row was persisted: the queue-drain prediction must not treat a
  // stopped turn (which leaves the queue untouched) as a drain.
  appStore.dispatch(chatTurnEnded(agentId, stopReason === 'interrupted'));
  // Optional abnormal finish reason (PROTOCOL §7.3): the turn-worker terminal
  // emit carries `finishReason` when the turn completed with a non-`end_turn`
  // ACP stop reason (`refusal` | `max_tokens` | `max_turn_requests`, or
  // `cancelled` when the provider cancelled a turn the daemon never asked to
  // cancel and its one silent redrive did not recover it); absent on normal
  // completions. The same value is persisted on the assistant row
  // as `metadata.finishReason`, so stamping it here just makes the notice
  // render live without waiting for a reconcile.
  const finishReason = typeof data?.finishReason === 'string' ? data.finishReason : undefined;
  // Interrupt cause + sender attribution (PROTOCOL §7.2): the interrupt-path
  // emit always carries `interruptReason` (`user_stop` | `preempted_by_message`)
  // and `interruptedBy` on an attributable preemption. Both mirror the
  // persisted row's metadata, so stamping them here makes the reason-specific
  // Stopped label ("Interrupted by <agent>" …) resolve live instead of the
  // generic "Stopped" until the transcript reloads.
  const interruptReason =
    typeof data?.interruptReason === 'string' ? data.interruptReason : undefined;
  const interruptedBy = readInterruptedBy(data?.interruptedBy, agentId);
  const endMetadata: StreamEndMetadata = {
    stopReason,
    finishReason,
    interruptReason,
    interruptedBy,
  };
  const messageId = typeof data?.messageId === 'string' ? data.messageId : undefined;
  // `trailingBlocks` (PROTOCOL §7) — the standalone resource blocks the daemon
  // appended to the turn's final assistant message after the text stream
  // finished (Agent Q&A questions today). Their CONTENT reaches the transcript
  // through the standing chat.subscribe §7.1 reconcile, never through this
  // bridge; here they only mark the terminal event as transcript-bearing (so a
  // question-only turn with no local stream state still finalizes its
  // placeholder) and size the lifecycle reports.
  const trailingBlocks = Array.isArray(data?.trailingBlocks)
    ? (data.trailingBlocks.filter((b) => b !== null && typeof b === 'object') as ContentBlock[])
    : [];
  // Terminal live-preview values (intentd#792, PROTOCOL §7): every
  // transcript-bearing terminal emit re-derives `lastAgentResponse`/`digest`
  // from the turn's full streamed text (no newline clipping, unlike the
  // throttled mid-turn ping), so push-applying it here lands the preview on
  // the turn's true final state without an `agent.get` refetch. `lastToolUse`
  // describes a running turn only — clear it now that the turn is over.
  //
  // Ordering guard: the turn's assistant `messageId` is a UUIDv7 (minted at
  // turn start, `Uuid::now_v7()` in agent_session.rs), so lexicographic
  // comparison mirrors chronological turn order. A `messageId`-bearing
  // `stream:end` for a turn OLDER than the one `previewTurnMessageIdByAgent`
  // already tracks (a delayed/out-of-order terminal delivery) must not
  // clobber the newer turn's live preview/lastToolUse — skip the preview
  // writes and let the newer turn's own state stand; an unstamped/older
  // (falsy-comparison) terminal or one with no messageId still applies
  // (matches pre-existing behavior for daemons that omit messageId).
  const previewKey = JSON.stringify([workspaceId, agentId]);
  const trackedMessageId = previewTurnMessageIdByAgent.get(previewKey);
  const isStaleTerminalForPreview =
    messageId !== undefined && trackedMessageId !== undefined && messageId < trackedMessageId;
  if (!isStaleTerminalForPreview) {
    if (messageId !== undefined) {
      previewTurnMessageIdByAgent.set(previewKey, messageId);
      // Record the ended turn so a straggler same-turn (or older-turn)
      // activity ping cannot re-open the sticky liveTurnOpen bit the
      // terminal choreography closes — see handleStreamActivityEvent.
      previewTurnEndedMessageIdByAgent.set(previewKey, messageId);
    }
    withHydratedSession(agentId, event.workspaceId, () => {
      applyStreamPreviewFields(
        agentId,
        typeof data?.lastAgentResponse === 'string' ? data.lastAgentResponse : undefined,
        typeof data?.digest === 'string' ? data.digest : undefined,
      );
      appStore.dispatch(updateSession(agentId, { lastToolUse: undefined }));
    });
  }
  const state = streamsByAgent.get(agentId);
  reportStreamLifecycle({
    stage: 'bridge',
    event: 'agent-stream-end-received',
    turnCorrelation: streamTurnCorrelation(messageId ?? state?.messageId),
    callbackResult: 'received',
    blockCount: trailingBlocks.length,
  });
  if (state && (!messageId || state.messageId === messageId)) {
    // The terminal metadata (stopReason / finishReason / interrupt
    // attribution) mirrors the persisted row the event names. A terminal
    // WITHOUT `messageId` persisted no row (PROTOCOL §7.2: an interrupt that
    // landed during turn startup, before any live-turn slot existed) — it
    // still closes the accumulator, but stamping its interrupt marker onto
    // the accumulated turn would flag a row the daemon never marked
    // (intent-hq/intent#5380: stale "Interrupted by a new message" under a
    // normally completed turn).
    dispatchStreamUpdate(agentId, state, 'complete', messageId ? endMetadata : undefined);
    streamsByAgent.delete(agentId);
    return;
  }
  if (state) {
    // Accumulator holds a DIFFERENT turn's message: finalize it as-is and
    // fall through so the terminal bookkeeping lands under its own messageId.
    // The stopReason/finishReason/interrupt attribution belong to THIS
    // event's messageId — do not stamp the Stopped badge / finish notice onto
    // the unrelated accumulated turn.
    dispatchStreamUpdate(agentId, state, 'complete');
    streamsByAgent.delete(agentId);
  }
  // No local stream state for this turn (pre-first-token): the daemon
  // persisted an assistant row under `messageId` anyway — a synthetic empty
  // interrupted row on `agent.stop`, a zero-output abnormal turn (refusal /
  // token-limit marker row carrying `finishReason`), or a turn whose ONLY
  // content is the trailing blocks (e.g. questions with no streamed text).
  // Finalize a matching placeholder so the Stopped indicator / finish notice
  // appears live; the terminal §7.1 reconcile delivers the row's content
  // (including the drained question blocks) and replaces the placeholder by
  // message id. BOOKKEEPING-ONLY: no `contentBlocks` ride this dispatch.
  if (messageId && (trailingBlocks.length > 0 || stopReason === 'interrupted' || finishReason)) {
    appStore.dispatch(
      agentStreamUpdateReceived({
        workspaceId,
        agentId,
        handlerSessionId: agentId,
        source: 'sendMessage',
        eventType: 'complete',
        assistantMessageId: messageId,
        ...streamEndMetadataFields(endMetadata),
      }),
    );
    reportStreamLifecycle({
      stage: 'bridge',
      event: 'stream-complete-dispatched',
      turnCorrelation: streamTurnCorrelation(messageId),
      callbackResult: 'dispatched',
      blockCount: trailingBlocks.length,
    });
    return;
  }
  if (trailingBlocks.length > 0) {
    // Daemon/FE version skew: PROTOCOL §7 pairs trailingBlocks with messageId,
    // so a bare delivery has nowhere to land. Log instead of dropping silently.
    logger.debug('Dropping agent:stream:end trailingBlocks without a messageId', {
      agentId,
      trailingBlockCount: trailingBlocks.length,
    });
  }
  reportStreamLifecycle({
    stage: 'bridge',
    event: 'agent-stream-end-ignored',
    turnCorrelation: streamTurnCorrelation(messageId),
    callbackResult: 'ignored',
    blockCount: trailingBlocks.length,
  });
}

function handleAgentFailedStream(event: WorkspaceEvent, workspaceId: string): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  const agentId = data?.agentId;
  const error = hostExecutionAuthorizationMessage(data?.executionAuthorization) ?? data?.error;
  if (typeof agentId !== 'string') return;

  const state = streamsByAgent.get(agentId);
  const turnId = typeof data?.turnId === 'string' ? data.turnId : undefined;
  const turnCorrelation = streamTurnCorrelation(state?.messageId);
  const turnIdCorrelation = streamTurnCorrelation(turnId);
  const failureCorrelation =
    turnCorrelation || turnIdCorrelation
      ? {
          ...(turnCorrelation ? { turnCorrelation } : {}),
          ...(turnIdCorrelation ? { turnIdCorrelation } : {}),
        }
      : undefined;
  reportStreamLifecycle({
    stage: 'bridge',
    event: 'agent-failed-received',
    ...failureCorrelation,
    correlationBasis: turnCorrelation
      ? 'assistant-message'
      : turnIdCorrelation
        ? 'turn'
        : 'unjoinable',
    callbackResult: 'received',
  });
  if (state) {
    dispatchStreamUpdate(agentId, state, 'error');
    streamsByAgent.delete(agentId);
  }

  // Set chat error when agent:failed arrives so the StreamingStatus component
  // displays the failure message and Retry button. Dispatch this even when no
  // stream state exists (e.g., agent spawn failed before streaming started).
  // The failure also lands in the cross-workspace aggregation registry so the
  // failure toast layer can surface it. A payload with a non-empty
  // `parentAgentId` (PROTOCOL §6.5) goes to the registry's delegated list
  // instead: a delegated agent's failure is the parent's to handle, so it
  // never gets a toast (monorepo#1991), but a bulk provider switch moves it
  // with its coordinator. Gate strictly on the payload field; absent → toast
  // shows, which keeps older daemons working. The entry records the
  // provider and model the agent failed on, so a later manual switch drops
  // it (`agent:updated`). The daemon's turn-correlation id (PROTOCOL §6.6)
  // rides along when present so the failure can be attributed to the exact
  // turn (monorepo#1057).
  if (typeof error === 'string' && error.length > 0) {
    const parentAgentId = data?.parentAgentId;
    const hasParent = typeof parentAgentId === 'string' && parentAgentId.length > 0;
    const session = appStore.state.agentSessions?.byAgentId[agentId];
    const failure = {
      agentId,
      workspaceId,
      error,
      ...(typeof data?.errorCode === 'string' ? { errorCode: data.errorCode } : {}),
      ...(typeof data?.providerId === 'string' && data.providerId.length > 0
        ? { eventProviderId: data.providerId }
        : {}),
      ...(session?.provider ? { provider: session.provider } : {}),
      ...(session && session.model !== undefined ? { model: session.model } : {}),
    };
    const entry = hasParent
      ? recordDelegatedAgentFailure({ ...failure, parentAgentId })
      : recordAgentFailure(failure);
    if (!session?.provider) void fillAgentFailureIdentity(entry);
    // Structured quota classification (`errorCode: "quota-exceeded"`): the
    // daemon tells us the turn died on a provider usage limit rather than
    // leaving the FE to regex the rendered prose the way the auth banner
    // has to. Both fields must be present and non-empty to count — a
    // pre-#4455 daemon sends neither, which lands as `undefined` and keeps
    // exactly today's behavior.
    const errorCode = data?.errorCode;
    const quotaProviderId = data?.providerId;
    const quotaExceeded =
      errorCode === 'quota-exceeded' &&
      typeof quotaProviderId === 'string' &&
      quotaProviderId.length > 0
        ? { providerId: quotaProviderId }
        : undefined;
    appStore.dispatch(chatSendFailed(agentId, error, turnId, failureCorrelation, quotaExceeded));
    reportStreamLifecycle({
      stage: 'bridge',
      event: 'agent-failed-dispatched',
      ...failureCorrelation,
      correlationBasis: turnCorrelation
        ? 'assistant-message'
        : turnIdCorrelation
          ? 'turn'
          : 'unjoinable',
      callbackResult: 'dispatched',
    });
  } else if (!state) {
    reportStreamLifecycle({
      stage: 'bridge',
      event: 'agent-failed-ignored',
      ...failureCorrelation,
      correlationBasis: turnCorrelation
        ? 'assistant-message'
        : turnIdCorrelation
          ? 'turn'
          : 'unjoinable',
      callbackResult: 'ignored',
    });
  }
}

/**
 * `agent:created` (§5.5 / §6.5) fires after `agent.create` persists a new
 * session — including the mid-session case where `agent.delegate` or any
 * `agent.create` from a running turn spawns a sibling. The payload is lite
 * (`{ agentId, name }`), so the bridge hydrates the sidebar via the
 * transcript-preserving `ensureAgentSession` read-service path (which fetches
 * `agent.get` and dispatches `bulkUpsertSessions` + `upsertSession`), the same
 * mechanism the AgentCard mount effect uses. Without this handler the
 * Delegated agent card only appears after a reload.
 */
function handleAgentCreatedEvent(event: WorkspaceEvent, workspaceId: string): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const agentId = data.agentId;
  if (typeof agentId !== 'string' || agentId.length === 0) return;
  // Bin-count nudge (`scopeCounts`, §5.5 row scope): the payload does not
  // classify the row, so classify the fetched session once it lands. Each
  // created id is counted once per bridge lifetime — keyed on the id, not on
  // whether the session is already held locally: a create this client
  // issued itself upserts the row from the `agent.create` response before
  // the event lands yet is still uncounted, while a duplicate delivery (or
  // two in flight at once) must not count twice. The nudge is also dropped
  // when an authoritative `agent.list` baseline (`setScopeCounts`) landed
  // while the read was in flight: that baseline already counts the row.
  const countThisCreate = !scopeCountedCreatedAgentIds.has(agentId);
  scopeCountedCreatedAgentIds.add(agentId);
  const baselineGeneration = scopeCountsGenerationOf(workspaceId);
  void ensureAgentSession(agentId, workspaceId).then(() => {
    if (!countThisCreate) return;
    const session = appStore.state.agentSessions?.byAgentId[agentId];
    if (!session || session.retiredAt) return;
    if (scopeCountsGenerationOf(workspaceId) !== baselineGeneration) return;
    adjustBinCounts(workspaceId, session, 1);
  });
}

function scopeCountsGenerationOf(workspaceId: string): number {
  return appStore.state.workspaceAgents?.byWorkspaceId[workspaceId]?.scopeCountsGeneration ?? 0;
}

/**
 * Nudge a non-retired row's `scopeCounts` bin and — for a delegated row — its
 * parent's `delegatedCounts.byParent` total by the same delta, so
 * `Σ byParent[*].total` stays in lockstep with `scopeCounts.delegated`
 * (§5.5). Running counts are not nudged: they re-baseline on the next
 * hydration read, and loaded rows are authoritative once hydrated. Neither is
 * `delegatedCounts.orphaned` — whether a row is an orphan is a daemon-side
 * parent lookup no lifecycle event carries, so it too waits for the next read;
 * {@link rebaselineOrphanedCounts} requests that read when the row LEAVES the
 * live set (delete / retire / restore), since that is what can turn its
 * children into orphans (or back).
 */
function adjustBinCounts(workspaceId: string, session: StoredAgentSession, delta: 1 | -1): void {
  const bin = classifyAgentScope(session);
  appStore.dispatch(adjustScopeCount(workspaceId, bin, delta));
  if (bin !== 'delegated') return;
  const parentAgentId = agentDelegationParentOf(session);
  if (parentAgentId) {
    appStore.dispatch(adjustDelegatedParentCount(workspaceId, parentAgentId, delta));
  }
}

/**
 * Re-baseline the daemon-owned `delegatedCounts.orphaned` count and the
 * Delegated bin's orphan membership after a KNOWN row's liveness changed
 * (deleted, retired, restored — including each row of a cascading retire). A
 * row leaving the live set orphans its non-retired children and a restored
 * row un-orphans them; neither is inferred locally, so ride the single-flight,
 * trailing-coalesced hydrate (`agent.list`, which serves the fresh count and
 * re-reads the loaded orphan subset). No-op on a daemon that does not serve
 * `orphaned` (older daemon): there is no orphan count to keep current, and the
 * local bin nudges remain the whole story.
 */
function rebaselineOrphanedCounts(workspaceId: string): void {
  if (!appStore.state.workspaceAgents?.byWorkspaceId[workspaceId]?.delegatedCounts?.orphaned) {
    return;
  }
  appStore.dispatch(hydrateAgentsRequested(workspaceId));
}

/**
 * `agent:retired` / `agent:restored` (§6.5) move a row between its
 * `scopeCounts` bin and the retired bin. A locally held row classifies
 * directly (the bin does not depend on `retiredAt`); an id with no local
 * session is a row of a collapsed bin this client never loaded, so
 * re-baseline both counts from the daemon via a hydrate — the same recovery
 * the `agent:deleted` handler uses for unknown ids. A known row's transition
 * also changes which of its children the daemon counts as orphans, so when
 * the daemon serves `delegatedCounts.orphaned` that count re-baselines via
 * the same hydrate ({@link rebaselineOrphanedCounts}). No-op while this
 * workspace holds no `scopeCounts` (older daemon, or not hydrated yet): there
 * is no bin count to keep current.
 */
function adjustScopeCountForRetireTransition(
  workspaceId: string,
  agentId: string,
  delta: 1 | -1,
): void {
  if (!appStore.state.workspaceAgents?.byWorkspaceId[workspaceId]?.scopeCounts) return;
  const session = appStore.state.agentSessions?.byAgentId[agentId];
  if (session) {
    adjustBinCounts(workspaceId, session, delta);
    rebaselineOrphanedCounts(workspaceId);
  } else {
    appStore.dispatch(hydrateAgentsRequested(workspaceId));
  }
}

/**
 * Count-nudge idempotency for the retire/restore pair: a re-delivered
 * `agent:retired` (or `agent:restored`) must not move the counts again, so
 * each agent's last APPLIED transition is remembered and an event repeating
 * it is count-neutral (the metadata refresh still runs). Tracked by
 * transition rather than by the local row's `retiredAt`: a restore this
 * client issued clears `retiredAt` locally before the event lands, and the
 * counts still owe that transition. Reset on `agent:deleted`.
 */
function claimRetireTransition(agentId: string, transition: 'retired' | 'restored'): boolean {
  if (lastAppliedRetireTransitionByAgent.get(agentId) === transition) return false;
  lastAppliedRetireTransitionByAgent.set(agentId, transition);
  return true;
}

/**
 * `agent:renamed` (§5.5 / §6.5) carries `{ agentId, name, nameExplicitlySet }` —
 * the daemon's `agent.rename` (and a name-only `agent.update`) emits it after
 * persisting the new name. Dispatching `renameSession` updates the session's
 * `name` and mirrors the daemon's flag (Assistant thread titles switch from the
 * first-message preview only once it is explicit) without touching the
 * transcript. Older daemons omit the flag; absent means `true`.
 */
function handleAgentRenamedEvent(event: WorkspaceEvent): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const agentId = data.agentId;
  const name = data.name;
  if (typeof agentId !== 'string' || agentId.length === 0) return;
  if (typeof name !== 'string') return;
  // An absent flag defaults inside `renameSession` (older daemons).
  const nameExplicitlySet =
    typeof data.nameExplicitlySet === 'boolean' ? data.nameExplicitlySet : undefined;
  appStore.dispatch(renameSession(agentId, name, nameExplicitlySet));
}

/** Apply self-sufficient metadata mutations; keep scoped reads for partial invalidations. */
function projectAgentMetadata(
  event: WorkspaceEvent,
  agentId: string,
  data: Record<string, unknown>,
): boolean {
  const session = appStore.state.agentSessions?.byAgentId[agentId];
  if (!session || session.workspaceId !== event.workspaceId || isAgentDeletionPending(agentId))
    return false;
  const updates: AgentSessionUpdate = {};
  const metadataPatch: AgentMetadataPatch = {};
  const consumed = new Set(['agentId']);
  for (const key of [
    'pendingQuestionsMessageId',
    'dismissedQuestionsMessageId',
    'lastSeenMessageId',
  ]) {
    if (typeof data[key] === 'string') {
      metadataPatch[key] = { op: 'set', value: data[key] };
      consumed.add(key);
    }
  }
  if (
    Array.isArray(data.pendingProposals) &&
    data.pendingProposals.every(
      (item) =>
        item &&
        typeof item === 'object' &&
        typeof item.proposalId === 'string' &&
        typeof item.messageId === 'string',
    )
  ) {
    metadataPatch.pendingProposals = { op: 'set', value: data.pendingProposals };
    consumed.add('pendingProposals');
  }
  const resolutions = data.proposalResolutions;
  if (
    resolutions &&
    typeof resolutions === 'object' &&
    !Array.isArray(resolutions) &&
    Object.values(resolutions).every((value) => value === 'applied' || value === 'dismissed')
  ) {
    metadataPatch.proposalResolutions = {
      op: 'set',
      value: resolutions as Record<string, 'applied' | 'dismissed'>,
    };
    consumed.add('proposalResolutions');
  }
  const secretResolutions = data.secretRequestResolutions;
  if (
    secretResolutions &&
    typeof secretResolutions === 'object' &&
    !Array.isArray(secretResolutions) &&
    Object.values(secretResolutions).every((value) => value === 'provided' || value === 'declined')
  ) {
    metadataPatch.secretRequestResolutions = {
      op: 'set',
      value: secretResolutions as Record<string, 'provided' | 'declined'>,
    };
    consumed.add('secretRequestResolutions');
  }
  const createdWorkspaces = data.proposalCreatedWorkspaces;
  if (
    createdWorkspaces &&
    typeof createdWorkspaces === 'object' &&
    !Array.isArray(createdWorkspaces) &&
    Object.values(createdWorkspaces).every((value) => typeof value === 'string')
  ) {
    metadataPatch.proposalCreatedWorkspaces = {
      op: 'set',
      value: createdWorkspaces as Record<string, string>,
    };
    consumed.add('proposalCreatedWorkspaces');
  }
  if (data.completionReportCleared === true) {
    metadataPatch.completionReport = { op: 'clear' };
    metadataPatch.completionReportTimestamp = { op: 'clear' };
    consumed.add('completionReportCleared');
  }
  if (data.attentionRequestCleared === true) {
    for (const key of [
      'attentionRequestKind',
      'attentionRequestReason',
      'attentionRequestTimestamp',
    ] as const) {
      updates[key] = undefined;
      metadataPatch[key] = { op: 'clear' };
    }
    metadataPatch.attentionRequestReasonTruncated = { op: 'clear' };
    consumed.add('attentionRequestCleared');
  }
  if (
    (event.type as string) === 'agent:attention-requested' &&
    (data.kind === 'discussion' || data.kind === 'blocker') &&
    typeof data.reason === 'string'
  ) {
    updates.attentionRequestKind = data.kind;
    updates.attentionRequestReason = data.reason;
    updates.attentionRequestTimestamp =
      typeof data.timestamp === 'string' ? data.timestamp : event.timestamp;
    metadataPatch.attentionRequestKind = { op: 'set', value: updates.attentionRequestKind };
    metadataPatch.attentionRequestReason = { op: 'set', value: updates.attentionRequestReason };
    metadataPatch.attentionRequestTimestamp = {
      op: 'set',
      value: updates.attentionRequestTimestamp,
    };
    // The event carries the full reason, so a list row's shortened-copy flag
    // no longer describes the stored value.
    metadataPatch.attentionRequestReasonTruncated = { op: 'clear' };
    for (const key of Object.keys(data)) consumed.add(key);
  }
  // Conversation goal (`agent:updated { agentId, goal, goalSetBy }`): a
  // string sets it, `null` removes it, and the attribution travels with it.
  // The payload is self-sufficient, so no `agent.get`.
  const goal = goalFromAgentUpdated(data);
  if (goal.present) {
    updates.goal = goal.goal;
    updates.goalSetBy = goal.goalSetBy;
    consumed.add('goal');
    consumed.add('goalSetBy');
  }
  // Agent steer (`agent:updated { agentId, steerable }`): a handshake or
  // process stop changed whether the live session can take a steer.
  if (typeof data.steerable === 'boolean') {
    updates.steerable = data.steerable;
    consumed.add('steerable');
  }
  if (consumed.size === 1) return false;
  const metadata = applyAgentMetadataPatch(session.metadata, metadataPatch);
  updates.metadataPatch = metadataPatch;
  updates.hasUnread = deriveAgentHasUnread({ ...session, metadata });
  appStore.dispatch(updateSession(agentId, updates));
  // modelId alone lacks the changed provider; completionReportLength lacks
  // the report; id-only recovery events also still require an agent.get.
  return Object.keys(data).every((key) => consumed.has(key));
}

/**
 * Fill a failure entry's provider, model and name from `agent.get` when the
 * agent has no session in the store (a workspace never opened this session),
 * so grouping and the bulk switch work without hydration. Never throws.
 */
async function fillAgentFailureIdentity(entry: AgentFailureEntry): Promise<void> {
  try {
    const { appClient } = await import('$lib/client');
    const agent = await appClient.agents.get(entry.agentId, entry.workspaceId);
    if (!agent) return;
    updateAgentFailureIdentity(entry, {
      ...(agent.provider ? { provider: agent.provider } : {}),
      ...(agent.model !== undefined ? { model: agent.model } : {}),
      ...(agent.name ? { agentName: agent.name } : {}),
    });
  } catch (error) {
    logger.warn('agent.get failed while resolving a failed agent', {
      agentId: entry.agentId,
      error,
    });
  }
}

/** agentId → whether another `agent:updated` landed during the read. */
const switchChecksInFlight = new Map<string, boolean>();

/**
 * `agent:updated` is id-only, so a tracked failed agent is re-read with
 * `agent.get`: when its provider or model moved off the one it failed on
 * (switched manually while still in error), it leaves its failure group.
 * An update during the read re-runs it, so the last read is never stale.
 */
async function dropSwitchedAgentFailure(agentId: string): Promise<void> {
  const tracked = () => getAgentFailureEntry(agentId) ?? getDelegatedAgentFailureEntry(agentId);
  if (!tracked()?.provider) return;
  if (switchChecksInFlight.has(agentId)) {
    switchChecksInFlight.set(agentId, true);
    return;
  }
  switchChecksInFlight.set(agentId, false);
  try {
    const { appClient } = await import('$lib/client');
    do {
      switchChecksInFlight.set(agentId, false);
      const entry = tracked();
      if (!entry?.provider) return;
      const agent = await appClient.agents.get(agentId, entry.workspaceId);
      if (agent && tracked() === entry) {
        removeAgentFailureIfSwitched(agentId, { provider: agent.provider, model: agent.model });
      }
    } while (switchChecksInFlight.get(agentId));
  } catch (error) {
    logger.warn('agent.get failed while checking a failed agent for a switch', { agentId, error });
  } finally {
    switchChecksInFlight.delete(agentId);
  }
}

function handleAgentUpdatedEvent(event: WorkspaceEvent): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const agentId = data.agentId;
  if (typeof agentId !== 'string' || agentId.length === 0) return;
  if ((event.type as string) === 'agent:updated' && data.attentionRequestCleared === true) {
    // The daemon owns request clearing; consume it even for an unhydrated agent
    // in another workspace, and invalidate any toast still loading its imports.
    void dismissAgentAttentionToast(agentId);
  }
  const ownerWorkspace = appStore.state.agentSessions?.byAgentId[agentId]?.workspaceId;
  if (event.workspaceId && ownerWorkspace && event.workspaceId !== ownerWorkspace) return;
  if (pendingQuestionMarkersFromWorkspaceEvent(event) !== null) {
    notePendingQuestionMarkerProjection(agentId, event.workspaceId);
  }
  void dropSwitchedAgentFailure(agentId);
  if (
    isAgentReadWorkspaceCurrent(agentId, event.workspaceId) &&
    !projectAgentMetadata(event, agentId, data)
  )
    void refreshAgentSessionAfterEvent(agentId, event.workspaceId);
  // Cross-window InterruptedAgentsModal reconciliation (§5.35):
  // agent.resolveInterrupted emits agent:updated per resolved agent, so an
  // open modal listing this agent re-checks agent.listInterrupted (debounced;
  // no-op when the modal is closed or the agent is not listed). Startup
  // recovery failures additionally discover retryable rows after reservation release.
  notifyInterruptedAgentUpdated(
    agentId,
    (event.type as string) === 'agent:updated' && data.startupRecoveryFailed === true,
  );
}

/**
 * Parse the persisted `lastToolUse` preview carried on `agent:last-message`
 * (§6.5) / `AgentLite` (§5.5): `{ name, input?, inputTruncated?, inputBytes? }`
 * with `input` bounded by the slim-projection budget. `name` is required and
 * non-empty; a payload diverging from the documented shape is rejected whole.
 */
function readPersistedLastToolUse(
  value: unknown,
):
  | { name: string; input?: Record<string, unknown>; inputTruncated?: boolean; inputBytes?: number }
  | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { name, input, inputTruncated, inputBytes } = value as {
    name?: unknown;
    input?: unknown;
    inputTruncated?: unknown;
    inputBytes?: unknown;
  };
  if (typeof name !== 'string' || name.trim().length === 0) return undefined;
  if (
    input !== undefined &&
    (typeof input !== 'object' || input === null || Array.isArray(input))
  ) {
    return undefined;
  }
  if (inputTruncated !== undefined && typeof inputTruncated !== 'boolean') return undefined;
  if (inputBytes !== undefined && typeof inputBytes !== 'number') return undefined;
  return {
    name,
    ...(input !== undefined ? { input: input as Record<string, unknown> } : {}),
    ...(inputTruncated !== undefined ? { inputTruncated } : {}),
    ...(inputBytes !== undefined ? { inputBytes } : {}),
  };
}

/**
 * `agent:last-message` (§6.5, additive) — the content-bearing companion the
 * daemon emits alongside EVERY `agent:message`, carrying the persisted
 * preview projections the write just computed (the same values the §5.5
 * `AgentLite` projection serves). A user/assistant row's echo carries
 * `lastMessageRole` + `lastMessageId` plus its role-specific preview —
 * `lastAgentResponse` (assistant) or `lastUserMessage` (user) — and
 * `lastToolUse`, whose ABSENCE means the persisted preview is now cleared
 * (the newest message carries no tool call). The role-specific preview has
 * the same absence-means-cleared semantics: the daemon overwrites the
 * persisted preview column unconditionally on every user/assistant append,
 * deriving the payload field from the appended row itself, so an assistant
 * echo WITHOUT `lastAgentResponse` (a tool-only / text-free row) means the
 * persisted preview is now empty — clear it so a stale previous response
 * cannot outrank the fresh tool chip (same outcome as the `agent.get`
 * replace-ingest path). The OTHER role's preview column was not touched by
 * the append, so it is left alone. System (and other) rows keep the
 * base id-only echo shape (the preview columns were not touched). The apply
 * is a metadata-only `updateSession` merge — ZERO follow-up RPCs, and a loaded transcript is
 * never clobbered (`updateSession` leaves `messages` untouched). `hasUnread`
 * is re-derived from the freshness fields so the unread badge converges
 * without an `agent.get` (same derivation as wire ingest, monorepo#1597).
 */
function handleAgentLastMessageEvent(event: WorkspaceEvent): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const agentId = data.agentId;
  if (typeof agentId !== 'string' || agentId.length === 0) return;
  const role = data.role;
  if (role !== 'user' && role !== 'assistant') return;
  const updates: AgentSessionUpdate = {
    lastToolUse: readPersistedLastToolUse(data.lastToolUse),
  };
  if (data.lastMessageRole === 'user' || data.lastMessageRole === 'assistant') {
    updates.lastMessageRole = data.lastMessageRole;
  }
  if (typeof data.lastMessageId === 'string' && data.lastMessageId.length > 0) {
    updates.lastMessageId = data.lastMessageId;
  }
  if (role === 'assistant') {
    updates.lastAgentResponse =
      typeof data.lastAgentResponse === 'string' ? data.lastAgentResponse : undefined;
  } else {
    updates.lastUserMessage =
      typeof data.lastUserMessage === 'string' ? data.lastUserMessage : undefined;
  }
  withHydratedSession(agentId, event.workspaceId, () => {
    const session = appStore.state.agentSessions?.byAgentId[agentId];
    if (!session) return;
    appStore.dispatch(
      updateSession(agentId, {
        ...updates,
        hasUnread: deriveAgentHasUnread({
          lastMessageRole: updates.lastMessageRole ?? session.lastMessageRole,
          lastMessageId: updates.lastMessageId ?? session.lastMessageId,
          isBackground: session.isBackground,
          notificationsMuted: session.notificationsMuted,
          metadata: session.metadata,
        }),
      }),
    );
  });
}

/**
 * `agent:queue:updated` (§5.5 / §6.5) carries the **current** queue snapshot
 * `{ agentId, queue: QueuedMessage[] }` — self-sufficient per the §6.7
 * event-design rule — so the renderer mirrors the BE queue directly without a
 * follow-up `agent.getQueue`. The reducer's recently-removed-id tombstone
 * suppresses messages the user just deleted but the BE has not yet self-drained
 * out of the snapshot, preventing flicker. The chat-state reducer also syncs
 * still-present entries' daemon-authoritative content into their parked retry
 * records (#1011); retry-record promotion rides `agent:queue:processing`
 * instead (monorepo#1057).
 */
function handleQueueUpdatedEvent(event: WorkspaceEvent): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const agentId = data.agentId;
  const queue = data.queue;
  if (typeof agentId !== 'string' || !Array.isArray(queue)) return;
  const ownerWorkspace = appStore.state.agentSessions?.byAgentId[agentId]?.workspaceId;
  if (event.workspaceId && ownerWorkspace && event.workspaceId !== ownerWorkspace) return;
  if (!isAgentReadWorkspaceCurrent(agentId, event.workspaceId)) return;
  observeSubmissionEvidence(agentId, event.workspaceId, 'queue', queue as QueuedMessage[]);
  appStore.dispatch(replaceAgentQueue(agentId, queue as QueuedMessage[], event.workspaceId));
  // Mark the snapshot so an in-flight hydrate fetch that started before this
  // event discards its (now stale) response instead of overwriting it.
  noteAgentQueueEventSnapshotApplied(agentId, event.workspaceId);
}

/**
 * Processing identifies the admitted provider turn, including persisted redrives
 * that skip a user-message echo. Optional queuedMessages contains every consumed
 * entry in order, with each entry's own identity and complete retry payload.
 * Queue snapshots and enqueue acknowledgements cannot override that authority.
 * Legacy events without the array retain turn-based best-effort promotion.
 */
/**
 * A processing/terminal edge can outlive a dropped queue snapshot. Re-read the
 * daemon rather than inferring membership from persisted transcript IDs: a
 * partially persisted batch may be restored under those same IDs. The shared
 * reader coalesces bursts and fences late reads against newer snapshots/owners.
 */
function reconcileQueueAfterLifecycle(event: WorkspaceEvent, agentId: string): void {
  const ownerWorkspace = appStore.state.agentSessions?.byAgentId[agentId]?.workspaceId;
  if (event.workspaceId && ownerWorkspace && event.workspaceId !== ownerWorkspace) return;
  if (!isAgentReadWorkspaceCurrent(agentId, event.workspaceId)) return;
  const entry = appStore.state.agentQueue?.byAgentId[agentId];
  if (!entry || getItems(entry.messages).length === 0) return;
  void hydrateAgentQueue(agentId, event.workspaceId ?? ownerWorkspace);
}

function handleQueueProcessingEvent(event: WorkspaceEvent): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const agentId = data.agentId;
  if (typeof agentId !== 'string' || typeof data.messageId !== 'string') return;
  const turnId = typeof data.turnId === 'string' ? data.turnId : undefined;
  const rows = data.queuedMessages;
  if (rows !== undefined) {
    // Reject malformed authority instead of upgrading a partial payload to truth.
    if (
      !Array.isArray(rows) ||
      !rows.length ||
      typeof turnId !== 'string' ||
      rows.some(
        (row) =>
          !row ||
          typeof row !== 'object' ||
          typeof row.id !== 'string' ||
          typeof row.turnId !== 'string' ||
          typeof row.content !== 'string' ||
          typeof row.queuedAt !== 'string' ||
          typeof row.position !== 'number',
      ) ||
      rows[0].id !== data.messageId ||
      new Set(rows.map((row) => row.id)).size !== rows.length
    )
      return;
    observeSubmissionEvidence(agentId, event.workspaceId, 'processing', rows as QueuedMessage[]);
    appStore.dispatch(chatQueueProcessingReceived(agentId, turnId, rows as QueuedMessage[]));
  } else appStore.dispatch(chatQueueProcessingReceived(agentId, turnId));
  openDrainedTurn(event, agentId);
  reconcileQueueAfterLifecycle(event, agentId);
}

/**
 * Mark a queue-drained prompt turn live as soon as it starts. Such a turn emits
 * no `agent:stream:start` (PROTOCOL §6.6), and an end-of-turn drain arrives
 * right after the previous turn's `agent:stream:end` cleared the busy flags,
 * with no `agent:status-changed` running edge in between. Without this the
 * drained user row renders with no Thinking indicator until the turn's first
 * `agent:stream:activity` ping opens liveness, which happens only on the model's
 * first output.
 *
 * Open the same sticky `liveTurnOpen` bit that the running status fold and
 * that first ping set, stamped with this frame's daemon timestamp. The
 * chat-subscribe snapshot guard reads that timestamp: an old-turn terminal
 * snapshot that lands after the drain predates it and cannot close the new
 * turn. This is daemon-owned evidence, not a local send, so nothing here
 * touches the send-path bookkeeping (`chatSendStarted`, the Thinking timer).
 * `agent:idle`, `agent:failed` and the turn's own terminal close it as usual.
 * Idempotent, so replayed or re-admitted frames are harmless.
 */
function openDrainedTurn(event: WorkspaceEvent, agentId: string): void {
  const eventTimestamp = (event as { timestamp?: unknown }).timestamp;
  withHydratedSession(agentId, event.workspaceId, () => {
    // The previous turn's completion may already have settled the session to
    // idle. The daemon reports the drained turn as active but emits no running
    // status edge, so promote it here; otherwise any later re-store of this
    // session reads the stale idle status and closes the live turn again.
    const status = appStore.state.agentSessions?.byAgentId[agentId]?.status;
    const settledIdle = status === AgentStatus.RuntimeIdle || status === 'Idle';
    appStore.dispatch(
      updateSession(agentId, {
        liveTurnOpen: true,
        ...(typeof eventTimestamp === 'string' ? { liveTurnOpenedAt: eventTimestamp } : {}),
        ...(settledIdle ? { status: AgentStatus.Active, isActive: true } : {}),
      }),
    );
  });
}

/**
 * `agent:process:queued` (§6.5) carries `{ agentId, used, cap, reason }` —
 * emitted when an agent spawn is queued waiting for admission: a free process
 * slot (maxConcurrent limit, reason `"slots"`) or memory headroom under the
 * aggregate budget (reason `"memory-budget"`, intent-hq/intentd#1196). The
 * payload is self-sufficient per §6.7, so the renderer sets the hint directly
 * without a follow-up read. An absent `reason` (older daemons) is normalized
 * to `"slots"`, the pre-#1196 behavior; a present-but-unrecognized value (a
 * hypothetical future constraint) also falls back to `"slots"` but logs a
 * warning so the divergence is observable rather than silently absorbed.
 *
 * The Redux reducer's updateSessionFields is a no-op when the session doesn't
 * exist yet, but during normal operation the agent:created or agent:updated
 * event will have already hydrated the session before agent:process:queued
 * arrives. If the event arrives during reconnect before the session is in Redux,
 * the hint will be silently dropped (acceptable — the hint is transient UI state
 * and will resolve once the agent resumes).
 */
function handleProcessQueuedEvent(event: WorkspaceEvent): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const agentId = data.agentId;
  const used = data.used;
  const cap = data.cap;
  if (typeof agentId !== 'string' || typeof used !== 'number' || typeof cap !== 'number') {
    return;
  }
  if (data.reason !== undefined && data.reason !== 'slots' && data.reason !== 'memory-budget') {
    logger.warn('agent:process:queued with unrecognized reason; falling back to slots', {
      agentId,
      reason: data.reason,
    });
  }
  const reason = data.reason === 'memory-budget' ? 'memory-budget' : 'slots';
  appStore.dispatch(setProcessQueueHint(agentId, used, cap, reason));
}

/**
 * `agent:process:resumed` (§6.5) carries `{ agentId, used, cap, reason }` —
 * emitted when a queued agent spawn resumes (a slot freed / memory freed);
 * `reason` echoes the constraint the spawn originally queued under. The
 * renderer clears the hint so the UI no longer shows the waiting message.
 */
function handleProcessResumedEvent(event: WorkspaceEvent): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const agentId = data.agentId;
  if (typeof agentId !== 'string') return;
  appStore.dispatch(clearProcessQueueHint(agentId));
}

/**
 * `workspace:tokenUsage-changed` (§5.23 / §6.5) carries the full recomputed
 * `{ workspaceId, tokenUsage }` rollup — self-sufficient per §6.7 — so the
 * renderer mirrors it straight into the tokenUsage slice without a follow-up
 * `workspace.getTokenUsage` read.
 */
function handleTokenUsageChangedEvent(event: WorkspaceEvent): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const dataWorkspaceId = data.workspaceId;
  const workspaceId =
    typeof dataWorkspaceId === 'string' && dataWorkspaceId.length > 0
      ? dataWorkspaceId
      : workspaceIdOf(event);
  if (!workspaceId) return;
  const tokenUsage = safeParseTokenUsage(data.tokenUsage);
  if (!tokenUsage) return;
  appStore.dispatch(tokenUsageReceived(workspaceId, tokenUsage));
}

/**
 * `presence:changed` (§5.46) carries the workspace's whole online roster —
 * a full replacement, never a diff — so it is mirrored straight into the
 * presence slice; a payload off the documented shape is dropped. A focus
 * change can also move the workspace's unpinned browser route.
 */
function handlePresenceChangedEvent(event: WorkspaceEvent): void {
  const data = (event as { data?: unknown }).data;
  if (!isPresenceRoster(data)) return;
  appStore.dispatch(presenceRosterReceived(data));
  appStore.dispatch(browserRouteInputChanged(data.workspaceId, { kind: 'presence' }));
}

/**
 * `workspace:context-changed` (§5.1 / §6.5) carries the full recomputed
 * `{ workspaceId, items: ContextItem[] }` — self-sufficient per §6.7 — so the
 * renderer mirrors it straight into the context slice via `hydrateContextItems`
 * without a follow-up `workspace.getContext` read.
 */
function handleContextChangedEvent(event: WorkspaceEvent): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const dataWorkspaceId = data.workspaceId;
  const workspaceId =
    typeof dataWorkspaceId === 'string' && dataWorkspaceId.length > 0
      ? dataWorkspaceId
      : workspaceIdOf(event);
  const items = data.items;
  if (!workspaceId || !Array.isArray(items)) return;
  // The context slice keys items by `id` and discriminates variants by `type`,
  // so filter out rows that lack either — they would silently corrupt the
  // Collection. Provider-specific fields still round-trip verbatim per §5.1.
  const filtered = items.filter((item): item is ContextItem => {
    if (!item || typeof item !== 'object') return false;
    const record = item as { id?: unknown; type?: unknown };
    return (
      typeof record.id === 'string' &&
      record.id.length > 0 &&
      typeof record.type === 'string' &&
      record.type.length > 0
    );
  });
  appStore.dispatch(hydrateContextItems(workspaceId, filtered));
}

/**
 * `git:clone:progress` / `git:clone:done` (§5.1 / §6.5) — provisioning
 * progress for an in-flight `workspace.create` that carried an FE-minted
 * `progressId`, echoed back on `data.progressId`. Correlation is by
 * progressId only (the envelope `workspaceId` is server-minted mid-create and
 * unknown to the FE until the RPC returns, and standalone `git.clone` frames
 * carry an empty one), so these route BEFORE the workspace-id gate. Frames
 * without a `progressId` (plain `git.clone`, older daemons) are left for the
 * requestId-correlated legacy consumers.
 */
function handleCloneProgressEvent(event: WorkspaceEvent, type: string): boolean {
  const data = (event as { data?: Record<string, unknown> }).data;
  const progressId = data?.progressId;
  if (typeof progressId !== 'string' || progressId.length === 0) return false;
  if (type === 'git:clone:progress') {
    const phase = data?.phase;
    const percent = data?.percent;
    if (typeof phase !== 'string' || typeof percent !== 'number') return true;
    appStore.dispatch(
      workspaceCreateProgressReceived(progressId, {
        phase,
        percent,
        message: typeof data?.message === 'string' ? data.message : undefined,
        transfer: phase === 'receiving' ? parseCreateProgressTransfer(data?.transfer) : undefined,
      }),
    );
    return true;
  }
  appStore.dispatch(
    workspaceCreateProgressDone(progressId, {
      ok: data?.ok === true,
      error: typeof data?.error === 'string' ? data.error : undefined,
      errorCode: typeof data?.errorCode === 'string' ? data.errorCode : undefined,
    }),
  );
  return true;
}

/**
 * `task:agent-linked` (§5.4 / §6.5) carries the self-sufficient
 * `{ workspaceId, noteId, taskKey, link: TaskAgentLink }` payload. We
 * normalize the wire row into the renderer `TaskAgentAssociation` and
 * dispatch the daemon-authoritative `applyTaskAgentLinked` action, which the
 * mutation middleware ignores (avoiding an echo back to `task.linkAgent`).
 */
function handleTaskAgentLinkedEvent(event: WorkspaceEvent, workspaceId: string): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const noteId = data.noteId;
  const link = data.link;
  if (typeof noteId !== 'string' || !link || typeof link !== 'object') return;
  const raw = link as Record<string, unknown>;
  const taskKey = raw.taskKey;
  const taskText = raw.taskText;
  const agentId = raw.agentId;
  const createdAt = raw.createdAt;
  if (
    typeof taskKey !== 'string' ||
    typeof taskText !== 'string' ||
    typeof agentId !== 'string' ||
    typeof createdAt !== 'number'
  ) {
    return;
  }
  const association: TaskAgentAssociation = {
    noteId,
    taskKey,
    taskText,
    agentId,
    createdAt,
  };
  appStore.dispatch(applyTaskAgentLinked(workspaceId, noteId, association));
}

/**
 * `task:agent-unlinked` (§5.4 / §6.5) carries `{ workspaceId, noteId, taskKey }`.
 * Dispatched as `applyTaskAgentUnlinked` so the mutation middleware does not
 * echo the removal back to `task.unlinkAgent`.
 */
function handleTaskAgentUnlinkedEvent(event: WorkspaceEvent, workspaceId: string): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const noteId = data.noteId;
  const taskKey = data.taskKey;
  if (typeof noteId !== 'string' || typeof taskKey !== 'string') return;
  appStore.dispatch(applyTaskAgentUnlinked(workspaceId, noteId, taskKey));
}

/**
 * `settings:changed` (§6.5) carries `{ changes: [{ path, value }] }` — the
 * applied subset of the most recent `settings.update` call (§5.12), with
 * sensitive values pre-redacted by the BE. We hand it straight to the shared
 * `applySettingsChanges` helper so settings panels converge from the SAME
 * routing the boot hydration uses; the helper also emits the typed
 * `settingsChanged` action for any consumer that watches it directly.
 */
/**
 * `agent:permission:request` (PROTOCOL §8) carries the normalized
 * `PermissionRequestData` -- `{ requestId, sessionId, title, description?,
 * options[], agentName?, riskLevel?, timestamp }` -- exactly the shape the
 * `PermissionRequest` slice type declares. Coerce the wire payload into the
 * slice type and dispatch `permissionRequestReceived` so the inline chat
 * prompt renders. The BE is the source of truth for `requestId` (used by
 * `agent.respondPermission` to route the answer back).
 */
const PERMISSION_OPTION_KINDS = ['allow_once', 'allow_always', 'reject_once', 'reject_always'];
const PERMISSION_OPTION_SCOPES = ['chat', 'workspace', 'allWorkspaces'];
function isPermissionOptionKind(
  value: unknown,
): value is NonNullable<PermissionRequest['options'][number]['kind']> {
  return typeof value === 'string' && PERMISSION_OPTION_KINDS.includes(value);
}
function isPermissionOptionScope(
  value: unknown,
): value is NonNullable<PermissionRequest['options'][number]['scope']> {
  return typeof value === 'string' && PERMISSION_OPTION_SCOPES.includes(value);
}

function handlePermissionRequestEvent(event: WorkspaceEvent): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const requestId = data.requestId;
  const sessionId = data.sessionId;
  const title = data.title;
  if (
    typeof requestId !== 'string' ||
    requestId.length === 0 ||
    typeof sessionId !== 'string' ||
    sessionId.length === 0 ||
    typeof title !== 'string'
  ) {
    return;
  }
  const rawOptions = Array.isArray(data.options) ? data.options : [];
  const options: PermissionRequest['options'] = [];
  for (const raw of rawOptions) {
    if (!raw || typeof raw !== 'object') continue;
    const id = (raw as { id?: unknown }).id;
    const label = (raw as { label?: unknown }).label;
    if (typeof id !== 'string' || typeof label !== 'string') continue;
    const description = (raw as { description?: unknown }).description;
    const destructive = (raw as { destructive?: unknown }).destructive;
    const kind = (raw as { kind?: unknown }).kind;
    const scope = (raw as { scope?: unknown }).scope;
    options.push({
      id,
      label,
      ...(typeof description === 'string' ? { description } : {}),
      ...(typeof destructive === 'boolean' ? { destructive } : {}),
      ...(isPermissionOptionKind(kind) ? { kind } : {}),
      ...(isPermissionOptionScope(scope) ? { scope } : {}),
    });
  }
  const description = data.description;
  const agentName = data.agentName;
  const riskLevelRaw = data.riskLevel;
  const timestamp = data.timestamp;
  const request: PermissionRequest = {
    requestId,
    ...(event.workspaceId ? { workspaceId: event.workspaceId } : {}),
    sessionId,
    title,
    description: typeof description === 'string' || description === null ? description : undefined,
    options,
    ...(typeof agentName === 'string' ? { agentName } : {}),
    ...(riskLevelRaw === 'low' || riskLevelRaw === 'medium' || riskLevelRaw === 'high'
      ? { riskLevel: riskLevelRaw }
      : {}),
    timestamp: typeof timestamp === 'number' ? timestamp : Date.now(),
  };
  appStore.dispatch(permissionRequestReceived(request));
}

/**
 * `agent:permission:resolved` (PROTOCOL §8) carries `{ requestId, outcome }`
 * once the BE has forwarded the chosen outcome to the blocked provider (either
 * because a client answered via `agent.respondPermission` or because the
 * 5-minute timeout elapsed and cancelled the prompt). Clear the local entry so
 * the inline prompt disappears; a reducer no-op is safe if the FE already
 * removed it optimistically.
 */
function handlePermissionResolvedEvent(event: WorkspaceEvent): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const requestId = data.requestId;
  if (typeof requestId !== 'string' || requestId.length === 0) return;
  appStore.dispatch(removePermissionRequest(requestId));
}

/**
 * `agent:attention-requested` (§6.5) carries the self-sufficient payload
 * `{ workspaceId, agentId, agentName, kind, reason }` — an agent raised a
 * discussion request or blocker report via `ws.agent.requestDiscussion` /
 * `reportBlocker`. Route it to the attention-toast service, which shows a
 * STICKY kind-flavored toast with a "Switch To" action that navigates to the
 * reporting workspace and focuses that agent's conversation. Deliberately NOT
 * gated on the focused workspace: the bridge firehose spans every workspace,
 * so attention requests surface no matter what is on screen.
 *
 * IS gated on the payload's optional `parentAgentId` (PROTOCOL §6.5): a
 * delegated agent's attention request wakes its parent, which handles it and
 * escalates to the user itself if needed — so no sticky toast. The gate reads
 * strictly the payload field (no local session lookups); absent → toast shows,
 * which keeps older daemons working. The caller still falls through to the
 * activity-timeline dispatch and the session refetch either way.
 */
function handleAttentionRequestedEvent(event: WorkspaceEvent, workspaceId: string): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const agentId = data.agentId;
  const agentName = data.agentName;
  const kind = data.kind;
  const reason = data.reason;
  if (
    typeof agentId !== 'string' ||
    agentId.length === 0 ||
    typeof agentName !== 'string' ||
    (kind !== 'discussion' && kind !== 'blocker') ||
    typeof reason !== 'string' ||
    reason.length === 0
  ) {
    logger.warn('agent:attention-requested with malformed payload', { data });
    return;
  }
  const parentAgentId = data.parentAgentId;
  if (typeof parentAgentId === 'string' && parentAgentId.length > 0) {
    return;
  }
  // Prefer the payload's own workspaceId (self-sufficient per the contract),
  // falling back to the envelope's workspace scope.
  const targetWorkspaceId =
    typeof data.workspaceId === 'string' && data.workspaceId.length > 0
      ? data.workspaceId
      : workspaceId;
  // Prefer the payload's own timestamp, falling back to the event envelope's.
  // An empty/whitespace payload timestamp is treated as missing so the
  // envelope timestamp can still be used instead of dropping it.
  const rawTimestamp =
    typeof data.timestamp === 'string' && data.timestamp.trim().length > 0
      ? data.timestamp
      : event.timestamp;
  const timestamp =
    typeof rawTimestamp === 'string' && rawTimestamp.trim().length > 0 ? rawTimestamp : undefined;
  void showAgentAttentionToast({
    workspaceId: targetWorkspaceId,
    agentId,
    agentName,
    kind,
    reason,
    timestamp,
    // §5.5 per-agent mute stamp (present only when true) — the toast service
    // suppresses muted agents; forwarded verbatim, absent stays absent.
    ...(data.notificationsMuted === true ? { notificationsMuted: true } : {}),
  });
}

/** Note metadata is pushed; only visible mounted body consumers read content. */
function handleNoteEvent(
  event: WorkspaceEvent,
  workspaceId: string,
  type: 'note:created' | 'note:updated' | 'note:deleted',
): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  const noteId = data?.noteId;
  if (typeof noteId !== 'string' || noteId.length === 0) return;
  const note = data?.note as Omit<Note, 'content'> | undefined;
  if (note && String(note.id) === noteId && String(note.workspaceId) === workspaceId) {
    appStore.dispatch(noteMetadataPushed(workspaceId, note));
  }
  appStore.dispatch(noteEventReceived(workspaceId, noteId, type));
}

/**
 * Current task metadata is authoritative over the legacy transition fields,
 * which may describe an earlier commit than the attached note projection.
 * Task rows converge through task:updated; older daemons use the status fallback.
 */
function handleTaskStatusChangedEvent(event: WorkspaceEvent, workspaceId: string): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const noteId = data.noteId;
  const newStatus = data.newStatus;
  if (typeof noteId !== 'string' || typeof newStatus !== 'string') return;
  const note = data.note as Omit<Note, 'content'> | undefined;
  if (note && String(note.id) === noteId && String(note.workspaceId) === workspaceId) {
    appStore.dispatch(noteMetadataPushed(workspaceId, note));
    return;
  }
  appStore.dispatch(applyNoteTaskStatusChanged(workspaceId, noteId, newStatus as TaskStatus));
  appStore.dispatch(applyTaskStatusChanged(workspaceId, noteId, newStatus as TaskStatus));
}

/**
 * `comment:added` (§6.5, `{ noteId, commentId }`) and `comment:resolved`
 * (`{ noteId, threadId, resolved }`) are wire pings — the payload only carries
 * identifiers, so the actual comment/thread is refetched by the
 * workspace-notes saga on `commentEventReceived`. It diffs the affected note's
 * fresh comment list against the global slice and dispatches per-comment
 * add/update/remove actions so other notes' comments stay untouched.
 */
function handleCommentEvent(
  event: WorkspaceEvent,
  workspaceId: string,
  kind: 'added' | 'resolved',
): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  const noteId = data?.noteId;
  if (typeof noteId !== 'string' || noteId.length === 0) return;
  appStore.dispatch(commentEventReceived(workspaceId, noteId, kind));
}

/**
 * `pr:linked` (§7.6) carries `{ workspaceId, prNumber, prUrl, prStatus,
 * activePullRequest, pullRequests }`; `pr:updated` carries the same shape
 * minus `prUrl`; and `pr:unlinked` carries only `{ workspaceId }`. All three
 * converge into a single `updateWorkspaceEntity` dispatch so the sidebar PR
 * pill / PR list / progress card refresh live without waiting for the
 * workspace list to refetch. `pullRequests` is the daemon-owned per-branch PR
 * list (§6.5); the event payload carries the *stored* (unmerged) list, so the
 * slice URL-unions it with the entity's current pool instead of replacing —
 * background cards keep git-root / monitor PRs the daemon only folds into
 * `workspace.list` (§6.9; monorepo#2951). `pr:unlinked` does not touch it —
 * the daemon owns the array and retains merged/closed history across unlinks. This
 * replaces the legacy `relayLegacyIpcEvent` `workspace:updated` re-emit for
 * PR events — Redux is now the single source of truth for PR pill state.
 */
function handlePrEvent(
  event: WorkspaceEvent,
  workspaceId: string,
  type: 'pr:linked' | 'pr:updated' | 'pr:unlinked',
): void {
  const data = (event as { data?: Record<string, unknown> }).data ?? {};
  const changes: Partial<Workspace> =
    type === 'pr:unlinked'
      ? ({
          prNumber: undefined,
          prUrl: undefined,
          prStatus: undefined,
          activePullRequest: null,
        } as Partial<Workspace>)
      : {};
  if (type !== 'pr:unlinked') {
    if (typeof data.prNumber === 'number') changes.prNumber = data.prNumber;
    if (typeof data.prUrl === 'string') changes.prUrl = data.prUrl;
    if (typeof data.prStatus === 'string') changes.prStatus = data.prStatus as PullRequestStatus;
    if (data.activePullRequest !== undefined) {
      changes.activePullRequest = data.activePullRequest as PullRequestInfo | null;
    }
    if (Array.isArray(data.pullRequests)) {
      changes.pullRequests = data.pullRequests as PullRequestInfo[];
    }
    if (Object.keys(changes).length === 0) return;
  }
  // `updateWorkspaceEntity` has no standalone reducer case — the workspace
  // slice folds it through `bulkUpdateWorkspaceEntities`, which is the shared
  // path for partial merges (see workspace-slice `.with(bulkUpdateWorkspaceEntities, ...)`).
  appStore.dispatch(bulkUpdateWorkspaceEntities([updateWorkspaceEntity(workspaceId, changes)]));
  // Invalidate any gitRoot re-read already in flight: its snapshot may
  // predate this event's PR fields ({@link refreshWorkspacePrPoolFromGitRoot}).
  prEventRevisionByWorkspace.set(
    workspaceId,
    (prEventRevisionByWorkspace.get(workspaceId) ?? 0) + 1,
  );
}

/**
 * `gitRoot:*` (§6.5) — a secondary git root's PR change (status, merge-queue
 * entry) emits only `gitRoot:updated`, never `pr:updated`, and a root's
 * removal only `gitRoot:unregistered`. The Home row renders the daemon's
 * MERGED pool (workspace + git-root + monitor PRs, §5.1), whose same-URL
 * canonicalization, lifecycle and ordering rules live only in intentd, so
 * re-read `workspace.get` (the authoritative merged pool, linked PR fields
 * included) instead of re-deriving the fold here, and apply ONLY its PR
 * fields ({@link workspacePullRequestsRefreshed}) so newer event-applied
 * fields are never rolled back. The read is issued directly rather than
 * through the shared `fetchWorkspaceDetail` single-flight: joining a read
 * already in flight could return a pool served before this root changed.
 * Only rows already in this window's store refresh — this never adds a
 * workspace. Single-flighted per workspace with one trailing follow-up for
 * events arriving mid-read; a routing dispose drops in-flight results. A
 * `pr:*` event landing mid-read bumps the workspace's PR revision: the read
 * may predate it, so its result is discarded and re-read instead of
 * overwriting the newer PR fields (or restoring an unlinked active PR).
 */
const prEventRevisionByWorkspace = new Map<string, number>();
const gitRootPoolRefreshInFlight = new Set<string>();
const gitRootPoolRefreshFollowUp = new Set<string>();
let gitRootPoolRefreshGeneration = 0;

async function refreshWorkspacePrPoolFromGitRoot(workspaceId: string): Promise<void> {
  if (!selectWorkspaceById.select(appStore.state, workspaceId)) return;
  if (gitRootPoolRefreshInFlight.has(workspaceId)) {
    gitRootPoolRefreshFollowUp.add(workspaceId);
    return;
  }
  const generation = gitRootPoolRefreshGeneration;
  const prRevision = prEventRevisionByWorkspace.get(workspaceId) ?? 0;
  gitRootPoolRefreshInFlight.add(workspaceId);
  try {
    const { backendRequest } = await import('$lib/client/live/backend-transport');
    const response = (await backendRequest('workspace.get', { workspaceId })) as
      { workspace?: Workspace } | undefined;
    const workspace = response?.workspace;
    if (workspace && generation === gitRootPoolRefreshGeneration) {
      if ((prEventRevisionByWorkspace.get(workspaceId) ?? 0) === prRevision) {
        appStore.dispatch(workspacePullRequestsRefreshed(workspaceId, workspace));
      } else {
        gitRootPoolRefreshFollowUp.add(workspaceId);
      }
    }
  } catch {
    // Deleted workspace or transport error: the next list/event converges.
  } finally {
    if (generation === gitRootPoolRefreshGeneration) {
      gitRootPoolRefreshInFlight.delete(workspaceId);
      if (gitRootPoolRefreshFollowUp.delete(workspaceId)) {
        void refreshWorkspacePrPoolFromGitRoot(workspaceId);
      }
    }
  }
}

/**
 * `changes:agent-locks` (§6.5) carries the self-sufficient
 * daemon-computed agent-lock snapshot `{ workspaceId, autoCommitEnabled,
 * lockedAgentIds: string[], lockedFilePaths: string[] }` — which agents' files
 * must not be manually staged/reverted (agent actively working + auto-commit
 * enabled). The wire arrays fold into the slice's `Record<string, true>`
 * lookup shape and dispatch straight into the agent-lock slice; the payload's
 * own `data.workspaceId` wins over the envelope id when present (same
 * convention as the tokenUsage/context handlers). Hydration on workspace
 * switch goes through the same-shaped `file-tracking.getAgentLocks` read
 * (§5.19, `hydrateAgentLocks` in file-tracking.client).
 */
function handleAgentLocksEvent(event: WorkspaceEvent, envelopeWorkspaceId: string): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const dataWorkspaceId = data.workspaceId;
  const workspaceId =
    typeof dataWorkspaceId === 'string' && dataWorkspaceId.length > 0
      ? dataWorkspaceId
      : envelopeWorkspaceId;
  if (!Array.isArray(data.lockedAgentIds) || !Array.isArray(data.lockedFilePaths)) return;
  appStore.dispatch(
    setAgentLockState(
      workspaceId,
      toLockRecord(data.lockedAgentIds),
      toLockRecord(data.lockedFilePaths),
    ),
  );
}

/**
 * `workspace:activity-changed` (PROTOCOL §6.5 / §10.1) carries the
 * self-sufficient payload `{ workspaceId, activity }` — the daemon emits this
 * only on the `Idle ↔ AgentRunning` edge (count `0 ↔ 1` transitions), so the
 * FE mirrors the new value directly into the workspace entity without a
 * follow-up `workspace.get`. The wire value matches the FE type exactly
 * (`"idle" | "agent_running"`), so no mapping is needed.
 */
function handleActivityChangedEvent(event: WorkspaceEvent, workspaceId: string): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const activity = data.activity;
  if (activity !== 'idle' && activity !== 'agent_running') return;
  appStore.dispatch(
    bulkUpdateWorkspaceEntities([updateWorkspaceEntity(workspaceId, { activity })]),
  );
}

/**
 * `workspace:displayStatus-changed` (intent-hq/intentd#600) carries the
 * self-sufficient transition payload `{ workspaceId, displayStatus }` — the
 * daemon emits it only when its BE-owned current-cycle rollup changes, so the
 * FE mirrors the new value directly into the workspace entity without a
 * follow-up `workspace.get`. The wire values are snake_case and match the FE
 * type exactly, so no mapping is needed. Like the tokenUsage/context handlers,
 * the payload's own `data.workspaceId` wins over the envelope id when present.
 */
function handleDisplayStatusChangedEvent(event: WorkspaceEvent, envelopeWorkspaceId: string): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const dataWorkspaceId = data.workspaceId;
  const workspaceId =
    typeof dataWorkspaceId === 'string' && dataWorkspaceId.length > 0
      ? dataWorkspaceId
      : envelopeWorkspaceId;
  const displayStatus = data.displayStatus;
  if (!isWorkspaceDisplayStatus(displayStatus)) return;
  appStore.dispatch(
    bulkUpdateWorkspaceEntities([updateWorkspaceEntity(workspaceId, { displayStatus })]),
  );
  // The partial merge is a silent no-op when the entity is not hydrated yet —
  // recover the dropped delta via a targeted workspace.get (see
  // {@link hydrateWorkspaceEntityIfMissing}).
  void hydrateWorkspaceEntityIfMissing(workspaceId);
}

/**
 * `workspace:attention-changed` (PROTOCOL §6.5 / §9.9) carries the
 * self-sufficient payload `{ workspaceId, attention }` — the daemon emits it
 * only on an actual change, so the FE mirrors the new value directly into the
 * workspace entity without a follow-up `workspace.get`. The wire values are
 * snake_case and match the FE type exactly, so no mapping is needed. The
 * HUD consumes this same event through its own subscription
 * (`hud-subscription.ts`) with independent bucket semantics — this handler
 * only feeds the workspace entity store. Like the tokenUsage/context/
 * displayStatus handlers, the payload's own `data.workspaceId` wins over the
 * envelope id when present.
 */
function handleAttentionChangedEvent(event: WorkspaceEvent, envelopeWorkspaceId: string): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const dataWorkspaceId = data.workspaceId;
  const workspaceId =
    typeof dataWorkspaceId === 'string' && dataWorkspaceId.length > 0
      ? dataWorkspaceId
      : envelopeWorkspaceId;
  const attention = data.attention;
  if (!isWorkspaceAttention(attention)) return;
  appStore.dispatch(
    bulkUpdateWorkspaceEntities([updateWorkspaceEntity(workspaceId, { attention })]),
  );
  // The partial merge is a silent no-op when the entity is not hydrated yet —
  // recover the dropped delta via a targeted workspace.get (see
  // {@link hydrateWorkspaceEntityIfMissing}).
  void hydrateWorkspaceEntityIfMissing(workspaceId);
  // An unread raise is NOT auto-cleared for the workspace on screen: unread is
  // daemon-derived from per-agent seen markers (§5.1) and only reading each
  // agent's conversation clears it. When the raising agent's conversation is
  // the visible tab of a focused window, the per-agent turn-finish trigger
  // (`agent.markSeen`, see mark-agent-seen.ts) already marks it seen; a raise
  // for any other agent keeps the badge up by design.
}

/**
 * `workspace:waiting-changed` (PROTOCOL §5.1 / §6.5) carries the
 * self-sufficient payload `{ workspaceId, waiting }` — the daemon emits it
 * only on an actual transition of the orthogonal waiting flag (agents purely
 * waiting on hooks / PR monitors / watched agents), so the FE mirrors the new
 * boolean directly into the workspace entity without a follow-up
 * `workspace.get`. Like the attention/displayStatus handlers, the payload's
 * own `data.workspaceId` wins over the envelope id when present — and because
 * the payload is self-sufficient, an envelope whose `workspaceId` was
 * stripped by a relay still applies (routed before the envelope gate with
 * `envelopeWorkspaceId: null`).
 */
function handleWaitingChangedEvent(
  event: WorkspaceEvent,
  envelopeWorkspaceId: string | null,
): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const dataWorkspaceId = data.workspaceId;
  const workspaceId =
    typeof dataWorkspaceId === 'string' && dataWorkspaceId.length > 0
      ? dataWorkspaceId
      : envelopeWorkspaceId;
  const waiting = data.waiting;
  if (!workspaceId || typeof waiting !== 'boolean') return;
  appStore.dispatch(bulkUpdateWorkspaceEntities([updateWorkspaceEntity(workspaceId, { waiting })]));
  // The partial merge is a silent no-op when the entity is not hydrated yet —
  // recover the dropped delta via a targeted workspace.get (see
  // {@link hydrateWorkspaceEntityIfMissing}).
  void hydrateWorkspaceEntityIfMissing(workspaceId);
}

/**
 * `workspace:scriptsRunning-changed` and
 * `workspace:backgroundTasksRunning-changed` (PROTOCOL §5.1 / §6.5) carry the
 * self-sufficient `{ workspaceId, <flag> }` payload for an orthogonal running
 * flag (command scripts / agent background tasks); merge it like
 * `workspace:waiting-changed`.
 */
const RUNNING_FLAG_EVENTS = {
  'workspace:scriptsRunning-changed': 'scriptsRunning',
  'workspace:backgroundTasksRunning-changed': 'backgroundTasksRunning',
} as const satisfies Record<string, keyof Workspace>;

function isRunningFlagEventType(type: string): type is keyof typeof RUNNING_FLAG_EVENTS {
  return Object.hasOwn(RUNNING_FLAG_EVENTS, type);
}

function handleRunningFlagChangedEvent(
  type: keyof typeof RUNNING_FLAG_EVENTS,
  event: WorkspaceEvent,
  envelopeWorkspaceId: string | null,
): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const dataWorkspaceId = data.workspaceId;
  const workspaceId =
    typeof dataWorkspaceId === 'string' && dataWorkspaceId.length > 0
      ? dataWorkspaceId
      : envelopeWorkspaceId;
  const flag = RUNNING_FLAG_EVENTS[type];
  const value = data[flag];
  if (!workspaceId || typeof value !== 'boolean') return;
  appStore.dispatch(
    bulkUpdateWorkspaceEntities([updateWorkspaceEntity(workspaceId, { [flag]: value })]),
  );
  void hydrateWorkspaceEntityIfMissing(workspaceId);
}

/**
 * Recover a dropped partial merge when the target workspace entity is not in
 * this window's store. The `bulkUpdateWorkspaceEntities` reducer is a no-op
 * for unknown ids, so a self-sufficient transition payload
 * (`workspace:attention-changed` / `workspace:waiting-changed` /
 * `workspace:displayStatus-changed`) arriving before the entity hydrates
 * (workspace created by another client on the same daemon, or the event
 * racing the initial `workspace.list`) would otherwise be silently lost until
 * an unrelated refetch. When the entity is missing, fetch `workspace.get` and
 * seed the full entity via `setWorkspaceEntity` — the fresh projection
 * carries the flag the dropped delta announced. Single-flighted with trailing
 * coalesce per workspaceId (AGENTS.md "Event-driven refetches — single-flight
 * and coalesced"): a burst of deltas for one missing workspace produces at
 * most one immediate fetch plus at most one trailing follow-up. Workspaces
 * with a pending local deletion are skipped so a tombstoned row is not
 * resurrected.
 */
const missingEntityFetchInFlightByWorkspace = new Set<string>();
const missingEntityFetchFollowUpWantedByWorkspace = new Set<string>();

async function runHydrateMissingWorkspaceEntityFetch(workspaceId: string): Promise<void> {
  const { backendRequest } = await import('$lib/client/live/backend-transport');
  try {
    const response = (await backendRequest('workspace.get', { workspaceId })) as
      { workspace?: Workspace } | undefined;
    const workspace = response?.workspace;
    if (workspace) {
      const { setWorkspaceEntity } =
        await import('$store/renderer/slices/workspace/workspace-slice');
      // `workspace.get` is authoritative: apply it as a detail read so a
      // presence-detected flag it omits (`scriptsRunning`, `waiting` — false
      // on the wire, PROTOCOL §5.1) clears a value an earlier read stored
      // instead of surviving a shallow upsert.
      appStore.dispatch(setWorkspaceEntity(workspace, { detailRead: true }));
    }
  } catch (_error) {
    // Workspace might have been deleted or transport error; no-op is safe.
  } finally {
    // Trailing coalesce: one or more triggers arrived while this fetch was in
    // flight — run exactly one follow-up fetch to pick up the latest state,
    // regardless of how many triggers piled up. The in-flight marker stays
    // set across the trailing fetch so triggers arriving during it keep
    // coalescing instead of starting a parallel fetch; it is only cleared
    // when no follow-up is pending.
    if (missingEntityFetchFollowUpWantedByWorkspace.delete(workspaceId)) {
      void runHydrateMissingWorkspaceEntityFetch(workspaceId);
    } else {
      missingEntityFetchInFlightByWorkspace.delete(workspaceId);
    }
  }
}

async function hydrateWorkspaceEntityIfMissing(workspaceId: string): Promise<void> {
  const { getItem } = await import('@themislib/themis/utils/collections/collection-utils');
  const state = appStore.state as {
    workspace: { workspaces: unknown; pendingDeletions: Record<string, boolean> };
  };
  if (state.workspace.pendingDeletions[workspaceId]) return;
  // The in-flight check runs BEFORE the entity-presence check: if another
  // path (e.g. a workspace.list response) hydrated the entity while a
  // missing-entity fetch is still in flight, a delta arriving now merges into
  // the present entity but the older fetch can resolve last and overwrite the
  // merged flag with its stale projection — queuing a trailing fetch (whose
  // projection postdates this delta) guarantees convergence.
  if (missingEntityFetchInFlightByWorkspace.has(workspaceId)) {
    missingEntityFetchFollowUpWantedByWorkspace.add(workspaceId);
    return;
  }
  if (getItem(state.workspace.workspaces as never, workspaceId as never)) return;
  missingEntityFetchInFlightByWorkspace.add(workspaceId);
  await runHydrateMissingWorkspaceEntityFetch(workspaceId);
}

/**
 * Reconcile workspace.activity when a missed edge is detected. The daemon only
 * emits `workspace:activity-changed` on the 0↔1 edge; for coordinator-only
 * workspaces that edge can fire before the FE bridge subscribed or before the
 * workspace entity exists, leaving it stuck at `idle` even while the
 * coordinator is mid-turn. When we observe busy-implying agent events
 * (`agent:status-changed` with isResponding/isStreaming, `agent:stream:*`)
 * and the cached entity's activity is not `agent_running`, refetch
 * `workspace.get` and merge the fresh activity value. On `agent:idle` we
 * always refetch — the daemon knows if other agents remain busy.
 */
/**
 * Single-flight + trailing-coalesce state for
 * {@link reconcileWorkspaceActivity}, keyed per workspaceId (AGENTS.md
 * "Event-driven refetches — single-flight and coalesced"). An N-event agent
 * burst for one workspace (e.g. an `agent:idle` burst when a multi-agent
 * delegation group settles, or per-agent `agent:stream:*` liveness pings
 * while the entity is stale) must produce at most one immediate
 * `workspace.get` plus at most one trailing follow-up — never one
 * independent fetch per event, since unordered resolution could let a stale
 * response that resolves last overwrite a newer `activity` value.
 */
const activityFetchInFlightByWorkspace = new Set<string>();
const activityFetchFollowUpWantedByWorkspace = new Set<string>();

async function runReconcileWorkspaceActivityFetch(workspaceId: string): Promise<void> {
  const { backendRequest } = await import('$lib/client/live/backend-transport');
  try {
    const response = (await backendRequest('workspace.get', { workspaceId })) as
      { workspace?: Workspace } | undefined;
    const workspace = response?.workspace;
    if (!workspace) return;

    const fetchedActivity = workspace.activity;
    if (fetchedActivity !== 'idle' && fetchedActivity !== 'agent_running') return;
    // Type narrowing: fetchedActivity is now 'idle' | 'agent_running'
    const activity: 'idle' | 'agent_running' = fetchedActivity;

    // If the entity already exists, use bulkUpdateWorkspaceEntities for a
    // partial merge. Otherwise, seed the full workspace entity with
    // setWorkspaceEntity so future events can merge into it. Re-read the
    // store here (not at trigger time) so the trailing fetch sees the
    // current entity state.
    const { getItem } = await import('@themislib/themis/utils/collections/collection-utils');
    const state = appStore.state as { workspace: { workspaces: unknown } };
    const current = getItem(state.workspace.workspaces as never, workspaceId as never);
    if (current) {
      appStore.dispatch(
        bulkUpdateWorkspaceEntities([updateWorkspaceEntity(workspaceId, { activity })]),
      );
    } else {
      const { setWorkspaceEntity } =
        await import('$store/renderer/slices/workspace/workspace-slice');
      appStore.dispatch(setWorkspaceEntity(workspace));
    }
  } catch (_error) {
    // Workspace might have been deleted or transport error; no-op is safe.
  } finally {
    // Trailing coalesce: one or more triggers arrived while this fetch was in
    // flight — run exactly one follow-up fetch to pick up the latest state,
    // regardless of how many triggers piled up. The in-flight marker stays
    // set across the trailing fetch so triggers arriving during it keep
    // coalescing instead of starting a parallel fetch; it is only cleared
    // when no follow-up is pending.
    if (activityFetchFollowUpWantedByWorkspace.delete(workspaceId)) {
      void runReconcileWorkspaceActivityFetch(workspaceId);
    } else {
      activityFetchInFlightByWorkspace.delete(workspaceId);
    }
  }
}

async function reconcileWorkspaceActivity(
  workspaceId: string,
  impliesBusy: boolean,
): Promise<void> {
  const { getItem } = await import('@themislib/themis/utils/collections/collection-utils');
  const state = appStore.state as { workspace: { workspaces: unknown } };
  const current = getItem(state.workspace.workspaces as never, workspaceId as never) as
    { activity?: 'idle' | 'agent_running' } | undefined;

  // If the entity doesn't exist yet, or if we see a busy signal and activity
  // isn't already agent_running, or if we see an idle signal (always refetch
  // on idle — the daemon's live count is authoritative), fetch workspace.get
  // and merge the fresh activity. Single-flighted with trailing coalesce per
  // workspaceId (see {@link activityFetchInFlightByWorkspace}): the leading
  // edge fetches immediately, and any triggers that arrive while that fetch
  // is in flight collapse into at most one trailing follow-up.
  if (!current || (impliesBusy && current.activity !== 'agent_running') || !impliesBusy) {
    if (activityFetchInFlightByWorkspace.has(workspaceId)) {
      activityFetchFollowUpWantedByWorkspace.add(workspaceId);
      return;
    }
    activityFetchInFlightByWorkspace.add(workspaceId);
    await runReconcileWorkspaceActivityFetch(workspaceId);
  }
}

/**
 * Single-flight + trailing-coalesce state for
 * {@link reconcileWorkspaceAggregates}, keyed per workspaceId (AGENTS.md
 * "Event-driven refetches — single-flight and coalesced"). A burst of
 * `agent:deleted` events for the same workspace (e.g. a multi-agent cleanup)
 * must produce at most one immediate `workspace.get` plus at most one
 * trailing follow-up — never one independent fetch per event, since
 * unordered resolution could let a stale response that resolves last
 * restore an already-deleted agent into `agentSummary`.
 */
const aggregateFetchInFlightByWorkspace = new Set<string>();
const aggregateFetchFollowUpWantedByWorkspace = new Set<string>();

async function runReconcileWorkspaceAggregatesFetch(workspaceId: string): Promise<void> {
  const { backendRequest } = await import('$lib/client/live/backend-transport');
  try {
    const response = (await backendRequest('workspace.get', { workspaceId })) as
      { workspace?: Workspace } | undefined;
    const workspace = response?.workspace;
    if (workspace) {
      const { setWorkspaceEntity } =
        await import('$store/renderer/slices/workspace/workspace-slice');
      appStore.dispatch(setWorkspaceEntity(workspace));
    }
  } catch (_error) {
    // Workspace might have been deleted or transport error; no-op is safe.
  } finally {
    // Trailing coalesce: one or more triggers arrived while this fetch was in
    // flight — run exactly one follow-up fetch to pick up the latest state,
    // regardless of how many triggers piled up. Keep the in-flight marker
    // through trailing reads so another burst cannot start a parallel fetch.
    if (aggregateFetchFollowUpWantedByWorkspace.delete(workspaceId)) {
      void runReconcileWorkspaceAggregatesFetch(workspaceId);
    } else {
      aggregateFetchInFlightByWorkspace.delete(workspaceId);
    }
  }
}

/**
 * Refresh daemon-owned workspace aggregates via the existing `workspace.get`
 * projection (§5.1). Agent deletion carries no replacement agent summary. `setWorkspaceEntity` updates HUD/card entities and seeds task stats
 * for unloaded or stale lists without hydrating their detailed rows.
 * Single-flight with one trailing read per burst, scoped to the affected workspace.
 */
async function reconcileWorkspaceAggregates(workspaceId: string): Promise<void> {
  if (aggregateFetchInFlightByWorkspace.has(workspaceId)) {
    aggregateFetchFollowUpWantedByWorkspace.add(workspaceId);
    return;
  }
  aggregateFetchInFlightByWorkspace.add(workspaceId);
  await runReconcileWorkspaceAggregatesFetch(workspaceId);
}

/**
 * `workspace:updated` (PROTOCOL §6.5 / §7) carries `{ workspaceId, changes }`
 * where `changes` is the applied `WorkspaceUpdate` delta — the fields the
 * caller actually asked to mutate, with `Option::is_none` fields skipped in
 * serialization (see `crates/intent-core/src/model.rs::WorkspaceUpdate` and
 * `crates/intentd/tests/uds_events.rs::workspace_update_emits_workspace_updated_with_delta`).
 * Reference-parity with `watchWorkspaceUpdatedSaga` in the legacy
 * `workspace-ipc-saga.ts`: dispatch a merge onto the workspace entity so the
 * sidebar/header react synchronously (agent `workspace.setTitle` was the
 * regression that motivated this — the legacy relay fires
 * `WorkspaceProgressCard`'s `listenSync`, but never touched Redux).
 *
 * The wire delta is whitelisted against the applied-delta shape rather than
 * blind-spread, so unknown fields are dropped rather than leaking into the
 * entity (`attention` is deliberately absent from the whitelist — its changes
 * arrive via the dedicated `workspace:attention-changed` event). Field
 * names match FE `Workspace` camelCase 1:1 with the daemon struct.
 *
 * The legacy `relayLegacyIpcEvent` re-emit (case `"workspace:updated"`) stays
 * untouched — `WorkspaceProgressCard` still listens on the mock-IPC channel.
 */
function handleWorkspaceUpdatedEvent(event: WorkspaceEvent, workspaceId: string): void {
  const data = (event as { data?: Record<string, unknown> }).data ?? {};
  const wireChanges = (data as { changes?: unknown }).changes;
  if (!wireChanges || typeof wireChanges !== 'object') return;
  const raw = wireChanges as Record<string, unknown>;
  // `mcpServerToggled` (§5.22 per-workspace disable) is a non-column delta —
  // a self-sufficient notification of a workspace-scoped `mcp.servers.toggle`,
  // never a `Workspace` field — so it routes to the mcp-settings slice and is
  // excluded from the entity whitelist below. Resolve serverId → name via the
  // current server list (same pattern as `mcp.servers:status-changed`); when
  // the list has not loaded the id yet, drop the update — the sidebar's
  // hydrate on mount converges the state.
  handleWorkspaceMcpServerToggled(raw, workspaceId);
  if (handleWorkspaceMembershipRemoved(raw, workspaceId)) return;
  const changes: Partial<Workspace> = {};
  if (typeof raw.title === 'string') changes.title = raw.title;
  if (typeof raw.statusMessage === 'string') changes.statusMessage = raw.statusMessage;
  // `statusImageAssetId` is clearable on the wire (PROTOCOL §5.1): a present
  // string sets the status screenshot, an explicit JSON null clears it, and a
  // missing key leaves it untouched. Same merge semantics as `archivedAt`.
  if (typeof raw.statusImageAssetId === 'string') {
    changes.statusImageAssetId = raw.statusImageAssetId;
  } else if (raw.statusImageAssetId === null) {
    changes.statusImageAssetId = undefined;
  }
  // `label` is clearable the same way (PROTOCOL §5.1 "Workspace labels"):
  // a string sets it, an explicit JSON null clears it, missing is untouched.
  if (typeof raw.label === 'string') {
    changes.label = raw.label;
  } else if (raw.label === null) {
    changes.label = undefined;
  }
  // Auto-archive opt-out (PROTOCOL §5.1): a boolean sets it; the entity keeps
  // the wire shape, so `false` is stored as absent.
  if (typeof raw.autoArchiveDisabled === 'boolean') {
    changes.autoArchiveDisabled = raw.autoArchiveDisabled || undefined;
  }
  // Workspace homes (PROTOCOL nodes.md): `home` arrives whole on every
  // change. A value outside the contract is not applied (the stored home
  // stays) and is logged as a wire mismatch, never patched.
  if ('home' in raw) {
    const home = parseWorkspaceHome(raw.home);
    if (home) changes.home = home;
    else logger.warn('workspace:updated carried a home outside the contract', { workspaceId });
  }
  if (typeof raw.branch === 'string') changes.branch = raw.branch;
  if (typeof raw.baseRef === 'string') changes.baseRef = raw.baseRef;
  if (typeof raw.baseCommitSha === 'string') changes.baseCommitSha = raw.baseCommitSha;
  if (
    typeof raw.status === 'string' &&
    (Object.values(WorkspaceStatus) as string[]).includes(raw.status)
  ) {
    changes.status = raw.status as WorkspaceStatus;
  }
  if (Array.isArray(raw.tags) && raw.tags.every((t) => typeof t === 'string')) {
    changes.tags = raw.tags as string[];
  }
  if (typeof raw.path === 'string') changes.path = raw.path;
  if (typeof raw.repositoryPath === 'string') changes.repositoryPath = raw.repositoryPath;
  if (typeof raw.repositoryOwner === 'string') changes.repositoryOwner = raw.repositoryOwner;
  if (typeof raw.repositoryName === 'string') changes.repositoryName = raw.repositoryName;
  if (typeof raw.worktreePath === 'string') changes.worktreePath = raw.worktreePath;
  if (typeof raw.scope === 'string') changes.scope = raw.scope;
  // `skipIsolation` is the canonical wire name for the skip toggle in the
  // `workspace.update` delta (PROTOCOL §5.1); `skipWorktree` is the deprecated
  // pre-CoW alias emitted by older daemons. The FE `Workspace` entity field
  // keeps its `skipWorktree` name, matching the daemon's persisted column.
  if (typeof raw.skipIsolation === 'boolean') {
    changes.skipWorktree = raw.skipIsolation;
  } else if (typeof raw.skipWorktree === 'boolean') {
    changes.skipWorktree = raw.skipWorktree;
  }
  if (typeof raw.setupScript === 'string') changes.setupScript = raw.setupScript;
  if (typeof raw.isRemote === 'boolean') changes.isRemote = raw.isRemote;
  if (typeof raw.defaultModel === 'string') changes.defaultModel = raw.defaultModel;
  if (typeof raw.prNumber === 'number') changes.prNumber = raw.prNumber;
  if (typeof raw.prUrl === 'string') changes.prUrl = raw.prUrl;
  if (typeof raw.lastActivity === 'string') changes.lastActivity = raw.lastActivity;
  // Membership-changing deltas (invite redeem, member remove/leave — PROTOCOL
  // §5.1, multiplayer w4) carry the post-change `memberCount` so the roster
  // summary on the entity stays current without a refetch.
  if (raw.members === true) {
    appStore.dispatch(presenceMembershipChanged(workspaceId));
    appStore.dispatch(discussionMembershipInvalidated(workspaceId));
  }
  if (typeof raw.memberCount === 'number' && Number.isFinite(raw.memberCount)) {
    changes.memberCount = raw.memberCount;
  }
  if (typeof raw.openInviteCount === 'number' && Number.isFinite(raw.openInviteCount)) {
    changes.openInviteCount = raw.openInviteCount;
  }
  // The same deltas flag `members: true` / `invites: true` (also an invite
  // create/revoke, which leaves `memberCount` alone): the Share dialog
  // re-reads its roster + invites when it targets this workspace, so every
  // client converges without a manual refresh. The row's own membership
  // summary is re-read too — invite deltas carry no `openInviteCount` today,
  // and the single archive/delete warning gates on that stored count.
  if (raw.members === true || raw.invites === true) {
    appStore.dispatch(shareMembershipChanged({ workspaceId }));
    appStore.dispatch(refreshWorkspaceMembershipRequested(workspaceId));
  }
  if (typeof raw.archived === 'boolean') changes.archived = raw.archived;
  // `archivedAt` is nullable on the wire: archive sends the persisted ISO
  // timestamp, unarchive sends an explicit JSON null. Keep the key present on
  // null so the entity merge (`{ ...existing, ...changes }`) drops the stale
  // timestamp instead of retaining it.
  if (typeof raw.archivedAt === 'string') {
    changes.archivedAt = raw.archivedAt;
  } else if (raw.archivedAt === null) {
    changes.archivedAt = undefined;
  }
  // `retiredAt` (PROTOCOL §5.1 Retired workspaces) uses the same nullable
  // merge: retire sends the timestamp, revive an explicit JSON null.
  if (typeof raw.retiredAt === 'string') {
    changes.retiredAt = raw.retiredAt;
  } else if (raw.retiredAt === null) {
    changes.retiredAt = undefined;
  }
  // `browserClientId` (REV-2 pin, §5.17) is nullable on the wire the same way:
  // `workspace.setBrowserClient { clientId }` sends the pinned id, clearing
  // sends an explicit JSON null. Apply the saved selection immediately; a
  // failed resolution read must not retain the old checkmark. The change also
  // moves the resolved driving client, so re-read `workspace.getBrowserClient` for
  // this one workspace (targeted, never a per-workspace fan-out).
  if (typeof raw.browserClientId === 'string' || raw.browserClientId === null) {
    changes.browserClientId = raw.browserClientId ?? undefined;
    appStore.dispatch(workspaceBrowserClientPinReceived(workspaceId, raw.browserClientId));
  }
  if (Object.keys(changes).length === 0) return;
  // Same reducer path as `handlePrEvent` — `updateWorkspaceEntity` has no
  // standalone case; the slice folds it through `bulkUpdateWorkspaceEntities`.
  appStore.dispatch(bulkUpdateWorkspaceEntities([updateWorkspaceEntity(workspaceId, changes)]));

  // Tab-bar sync: the daemon `workspace:updated` event is the single driver
  // for archive transitions. Archived → close the tab unconditionally (the
  // reducer no-ops when it is not open) and navigate away only when the
  // archived workspace is on screen; Active/unarchive → restore the tab in
  // the background (no focus steal). Deltas carrying neither field leave tab
  // state untouched — `changes` only holds fields the wire delta explicitly
  // carried.
  if (changes.status === WorkspaceStatus.Archived || changes.archived === true) {
    closeWorkspaceTabAndNavigateAway(workspaceId).catch((error) => {
      logger.warn('closeWorkspaceTabAndNavigateAway failed after workspace:updated archive', error);
    });
    appStore.dispatch(recentAgentsWorkspaceArchived(workspaceId));
    // Workspace archive discards all tabs (protocol §5.9, monorepo#2857):
    // destroy the agent-owned browser tabs — visible and hidden — whose
    // pinned webviews would otherwise stay mounted offscreen indefinitely,
    // and drop main's CDP/ownership registrations for their owners.
    const ownerAgentIds = collectOwnedTabAgentIds(workspaceId);
    appStore.dispatch(destroyOwnedTabsForWorkspace(workspaceId));
    for (const agentId of ownerAgentIds) {
      void invoke(IPC_CHANNELS.BROWSER.CLEAR_AGENT_TABS, { agentId }).catch((error: unknown) => {
        logger.warn('Failed to clear main-process registrations for archived workspace tabs', {
          workspaceId,
          agentId,
          error,
        });
      });
    }
  } else if (changes.status === WorkspaceStatus.Active || changes.archived === false) {
    appStore.dispatch(restoreWorkspaceTab(workspaceId));
  }

  // Auto-unarchive stamp: an additive field the daemon attaches to the
  // unarchive delta when an agent turn start unarchived the workspace
  // (absent on manual `workspace.unarchive` / `workspace.restore`). Surface
  // one transient toast naming the workspace and the agent that became
  // active; malformed or unknown-reason stamps are ignored.
  const autoUnarchive = raw.autoUnarchive;
  if (autoUnarchive && typeof autoUnarchive === 'object') {
    const stamp = autoUnarchive as Record<string, unknown>;
    if (
      stamp.reason === 'agent_activity' &&
      typeof stamp.agentId === 'string' &&
      typeof stamp.agentName === 'string'
    ) {
      void showWorkspaceAutoUnarchiveToast({
        workspaceId,
        agentId: stamp.agentId,
        agentName: stamp.agentName,
      });
    }
  }
}

/**
 * `removedPrincipalId` on a `workspace:updated` delta (multiplayer w4 unshare):
 * `workspace.members.remove` publishes `{ members: true, removedPrincipalId }`
 * and the daemon's membership gate delivers it to the removed member as its
 * FINAL event for that workspace (nothing follows — the workspace is
 * `NotFound` for it from here on). When the removed principal is the guest
 * session this window is bound to, tear the workspace down like a delete:
 * purge its Redux state and agent-owned browser tabs, close its tab (open or
 * in the background), route away when it is on screen, and say why in a
 * toast. Every other subscriber (the owner removing someone, another member)
 * sees a plain membership delta and falls through to the entity merge.
 */
function handleWorkspaceMembershipRemoved(
  raw: Record<string, unknown>,
  workspaceId: string,
): boolean {
  const removed = raw.removedPrincipalId;
  if (typeof removed !== 'string' || !removed) return false;
  const session = selectWindowGuestSession.select(appStore.state);
  if (!session || session.principalId !== removed) return false;
  const state = appStore.state as {
    agentSessions?: { agentIdsByWorkspace: Record<string, string[]> };
    workspace?: { workspaces: { map: Record<string, { title?: string }> } };
  };
  // Resolved BEFORE the purge drops the entity.
  const title = state.workspace?.workspaces.map[workspaceId]?.title;
  // A leave started in this window reads as "you left", not a removal. A leave
  // started from another window (e.g. Settings in the main window) is not tracked here.
  const selfInitiated = selectIsSelfLeftWorkspace.select(appStore.state, workspaceId);
  if (selfInitiated) appStore.dispatch(guestWorkspaceLeaveAnnounced(session.id, workspaceId));
  const agentIds = state.agentSessions?.agentIdsByWorkspace[workspaceId] ?? [];
  const ownerAgentIds = collectOwnedTabAgentIds(workspaceId);
  appStore.dispatch(destroyOwnedTabsForWorkspace(workspaceId));
  appStore.dispatch(workspaceDeleted(workspaceId, [...agentIds], 'unshared'));
  for (const agentId of ownerAgentIds) {
    void invoke(IPC_CHANNELS.BROWSER.CLEAR_AGENT_TABS, { agentId }).catch((error: unknown) => {
      logger.warn('Failed to clear main-process registrations for unshared workspace tabs', {
        workspaceId,
        agentId,
        error,
      });
    });
  }
  closeWorkspaceTabAndNavigateAway(workspaceId).catch((error) => {
    logger.warn('closeWorkspaceTabAndNavigateAway failed after membership removal', error);
  });
  void showWorkspaceAccessRemovedToast({
    workspaceId,
    title,
    hostLabel: formatGuestSessionLabel(session),
    selfInitiated,
  });
  return true;
}

/**
 * `mcpServerToggled` on a `workspace:updated` delta (PROTOCOL §5.22
 * per-workspace disable / §6.5): `{ serverId, workspaceDisabled }` — emitted
 * on every workspace-scoped `mcp.servers.toggle`, so other windows (and
 * agent-driven toggles) mirror the per-workspace state without a follow-up
 * `mcp.servers.list` read. The slice keys the map by server identity, so the
 * daemon id resolves via the current server list; an unresolvable id is
 * dropped (the sidebar's mount hydrate converges the state later).
 */
function handleWorkspaceMcpServerToggled(raw: Record<string, unknown>, workspaceId: string): void {
  const toggled = raw.mcpServerToggled;
  if (!toggled || typeof toggled !== 'object') return;
  const { serverId, workspaceDisabled } = toggled as Record<string, unknown>;
  if (typeof serverId !== 'string' || !serverId || typeof workspaceDisabled !== 'boolean') {
    return;
  }
  const name = selectWorkspaceMcpServerName.select(appStore.state, workspaceId, serverId);
  if (name === undefined) return;
  appStore.dispatch(setWorkspaceMcpServerDisabled(workspaceId, serverId, workspaceDisabled));
}

/**
 * `workspace:deleted` (PROTOCOL §7) — purge every trace of the deleted
 * workspace from Redux so a recreated same-slug workspace does not surface
 * ghost agents. The chat-state slice is keyed by `agentId`, so we resolve the
 * agent-id list from the agent-session workspace index *before* dispatching
 * and pass it in the payload. Also close its tab — open on screen OR in the
 * background (a guest's last shared workspace deleted while another tab is
 * current must not linger in the strip) — and route away when it is the one
 * on screen. This event path fires in both live and legacy modes, unlike the
 * workspace-list snapshot diff, which live-state suppresses post-boot
 * (intent-hq/monorepo#775; see the workspace-list saga).
 */
function handleWorkspaceDeletedEvent(workspaceId: string): void {
  const state = appStore.state as {
    agentSessions?: { agentIdsByWorkspace: Record<string, string[]> };
  };
  const agentIds = state.agentSessions?.agentIdsByWorkspace[workspaceId] ?? [];
  // Resolve owned-tab agents BEFORE the purge: `workspaceDeleted` drops the
  // whole panel-layout entry (destroying the pinned webviews), so main's
  // CDP/ownership registrations must be collected first (monorepo#2857).
  const ownerAgentIds = collectOwnedTabAgentIds(workspaceId);
  appStore.dispatch(workspaceDeleted(workspaceId, [...agentIds], 'deleted'));
  for (const agentId of ownerAgentIds) {
    void invoke(IPC_CHANNELS.BROWSER.CLEAR_AGENT_TABS, { agentId }).catch((error: unknown) => {
      logger.warn('Failed to clear main-process registrations for deleted workspace tabs', {
        workspaceId,
        agentId,
        error,
      });
    });
  }
  closeWorkspaceTabAndNavigateAway(workspaceId).catch((error) => {
    logger.warn('closeWorkspaceTabAndNavigateAway failed after workspace:deleted', error);
  });
}

/**
 * Owner agent IDs of the agent-owned browser tabs (visible and hidden) in a
 * workspace's panel layout — the set whose main-process CDP/ownership
 * registrations need clearing when the workspace's tabs are discarded on
 * archive/delete (monorepo#2857).
 */
function collectOwnedTabAgentIds(workspaceId: string): Set<string> {
  const layout = (
    appStore.state as {
      panelLayout?: {
        byWorkspaceId: Record<
          string,
          {
            panels: Record<string, { tabs: Array<{ type: string; ownerAgentId?: string }> }>;
          }
        >;
      };
    }
  ).panelLayout?.byWorkspaceId[workspaceId];
  const ownerAgentIds = new Set<string>();
  if (!layout) return ownerAgentIds;
  for (const panel of Object.values(layout.panels)) {
    for (const tab of panel.tabs) {
      if (tab.type === 'browser' && typeof tab.ownerAgentId === 'string') {
        ownerAgentIds.add(tab.ownerAgentId);
      }
    }
  }
  for (const tab of selectHiddenTabs.select(appStore.state, workspaceId)) {
    if (tab.type === 'browser' && typeof tab.ownerAgentId === 'string') {
      ownerAgentIds.add(tab.ownerAgentId);
    }
  }
  return ownerAgentIds;
}

/**
 * `workspace:created` (PROTOCOL §7) — recycled-ID guard. A create may reuse
 * the ID of a previously deleted workspace; if the store still carries
 * agent/chat state under that ID (e.g. the `workspace:deleted` event was
 * missed), purge it exactly like a delete would, then dispatch
 * `hydrateAgentsRequested` so the lifecycle-read-service refetches the
 * daemon's canonical agent list for the new workspace.
 * Either way, lift any deletion tombstone first: a recycled ID must not stay
 * blocked from the store for the remainder of the post-delete grace window.
 *
 * Unknown-ID convergence: when the created ID is absent from the workspace
 * collection (created/imported by ANOTHER client on the same daemon — the
 * originating window seeds its own entity from the `workspace.create`
 * response), dispatch `loadWorkspacesRequested` so the already-open window
 * refetches the list and the new row appears without a reload. The event
 * payload is not used as the row source — `workspace.list` stays the single
 * canonical shape. The lifecycle-read-saga services the action single-flight
 * with trailing coalesce, so a create arriving mid-fetch queues one follow-up
 * refetch instead of being dropped.
 */
function handleWorkspaceCreatedEvent(workspaceId: string): void {
  const tombstoneTimer = workspaceDeleteTombstoneTimers.get(workspaceId);
  if (tombstoneTimer) {
    clearTimeout(tombstoneTimer);
    workspaceDeleteTombstoneTimers.delete(workspaceId);
  }
  appStore.dispatch(clearWorkspacePendingDeletion(workspaceId));
  const state = appStore.state as {
    agentSessions?: { agentIdsByWorkspace: Record<string, string[]> };
    workspaceAgents?: { byWorkspaceId: Record<string, unknown> };
    workspace?: {
      workspaces: { ids: string[] };
      pendingCreations: Record<string, unknown>;
    };
  };
  const isKnownWorkspace =
    state.workspace === undefined ||
    state.workspace.workspaces.ids.includes(workspaceId) ||
    state.workspace.pendingCreations[workspaceId] !== undefined;
  if (!isKnownWorkspace) {
    appStore.dispatch(loadWorkspacesRequested());
  }
  const agentIds = state.agentSessions?.agentIdsByWorkspace[workspaceId] ?? [];
  const hasLocalState =
    agentIds.length > 0 || state.workspaceAgents?.byWorkspaceId[workspaceId] !== undefined;
  if (!hasLocalState) return;
  appStore.dispatch(workspaceDeleted(workspaceId, [...agentIds], 'replaced'));
  appStore.dispatch(hydrateAgentsRequested(workspaceId));
}

/**
 * How long a bridge-armed pending-delete tombstone outlives the daemon's
 * commit deadline, so stale `list`/`get` responses computed before the commit
 * cannot resurrect the row. Mirrors WORKSPACE_DELETION_TOMBSTONE_TTL_MS /
 * AGENT_DELETION_TOMBSTONE_TTL_MS in the owning sagas (kept local — the
 * bridge stays saga-import-free).
 */
const DELETE_TOMBSTONE_TTL_MS = 60_000;
/** Fallback window used when a schedule event carries no parsable deleteAt. */
const DELETE_GRACE_FALLBACK_MS = 15_000;

/** Bridge-armed tombstone-clear timers, keyed by workspaceId / agentId. */
const workspaceDeleteTombstoneTimers = new Map<string, ReturnType<typeof setTimeout>>();
const agentDeleteTombstoneTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** ms until `deleteAt` + the tombstone TTL (fallback window when unparsable). */
function tombstoneClearDelayMs(deleteAt: unknown): number {
  const deadline = typeof deleteAt === 'string' ? Date.parse(deleteAt) : Number.NaN;
  const untilDeadline = Number.isFinite(deadline)
    ? Math.max(0, deadline - Date.now())
    : DELETE_GRACE_FALLBACK_MS;
  return untilDeadline + DELETE_TOMBSTONE_TTL_MS;
}

/**
 * `workspace:delete-scheduled` (PROTOCOL §5.1 delete grace window) —
 * `{ workspaceId, deleteAt }`. In the originating window the operations saga
 * already hid the row and set the tombstone, so the dispatches below are
 * idempotent no-ops there; in OTHER windows/clients this is the only signal,
 * so hide the row and set the `pendingDeletions` tombstone — the tombstone is
 * what stops a stale `workspace.get`/`list` response (computed before the
 * schedule, arriving after) from resurrecting the row via
 * `setWorkspaceEntity` (monorepo#1977). Local agent/chat state is deliberately
 * NOT purged: a cancel must restore instantly, and the commit's
 * `workspace:deleted` performs the purge. The tombstone is cleared on
 * `workspace:delete-cancelled`, on `workspace:created` (recycled ID), or by
 * the timer at deleteAt + grace — the timer only lifts the tombstone (nothing
 * refetches here), so after a missed cancel event the row converges back on
 * the next workspace-list refetch rather than instantly.
 *
 * Late-delivery race: if the originating window's undo completes before this
 * event is delivered (slow delivery / reconnect replay), the row is
 * transiently re-hidden — but `delete-scheduled`/`delete-cancelled` are
 * ordered on the stream, so the cancelled event that must follow lifts the
 * tombstone and its refetch restores the row.
 */
function handleWorkspaceDeleteScheduledEvent(event: WorkspaceEvent, workspaceId: string): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  appStore.dispatch(removeWorkspaceEntity(workspaceId));
  appStore.dispatch(markWorkspacePendingDeletion(workspaceId));
  navigateAwayIfViewing(workspaceId).catch((error) => {
    logger.warn('navigateAwayIfViewing failed after workspace:delete-scheduled', error);
  });
  const existing = workspaceDeleteTombstoneTimers.get(workspaceId);
  if (existing) clearTimeout(existing);
  const expire = captureDeletionExpiry(workspaceId);
  const timer = setTimeout(() => {
    if (workspaceDeleteTombstoneTimers.get(workspaceId) === timer)
      workspaceDeleteTombstoneTimers.delete(workspaceId);
    expire();
  }, tombstoneClearDelayMs(data?.deleteAt));
  workspaceDeleteTombstoneTimers.set(workspaceId, timer);
}

/**
 * `workspace:delete-cancelled` (PROTOCOL §5.1 delete grace window) — `{ workspaceId }`. Lift
 * the tombstone and refetch the workspace so a window that hid the pending row
 * restores it promptly instead of waiting for the next unrelated refetch. The
 * payload carries no row, so reuse the single-flighted `workspace.get` →
 * `setWorkspaceEntity` fetch. In the originating window the undo saga already
 * restored its snapshot; the refetch simply reconciles.
 */
function handleWorkspaceDeleteCancelledEvent(workspaceId: string): void {
  const timer = workspaceDeleteTombstoneTimers.get(workspaceId);
  if (timer) {
    clearTimeout(timer);
    workspaceDeleteTombstoneTimers.delete(workspaceId);
  }
  appStore.dispatch(clearWorkspacePendingDeletion(workspaceId));
  void reconcileWorkspaceAggregates(workspaceId);
}

/**
 * `agent:delete-scheduled` (PROTOCOL §5.5 delete grace window) —
 * `{ agentId, workspaceId, deleteAt }`. In the originating window the agent
 * mutation saga already soft-hid the session and registered the pending entry
 * (before the RPC resolved, so before this event can arrive) — skip so the
 * saga's own snapshot/tombstone lifecycle stays authoritative. In OTHER
 * windows, mirror the saga's soft-hide and ALWAYS register a registry entry —
 * with a snapshot when the session is hydrated locally (instant restore on
 * cancel), and without one otherwise, so the id is still tombstoned against a
 * stale `agent.get`/`list` begun before the schedule (no `pendingDeleteAt` on
 * the row) that resolves after it; a snapshot-less entry restores via the
 * cancel handler's reconcile refetch. The bridge timer lifts the entry at
 * deleteAt + grace — after the commit's `agent:deleted` the entry is exactly
 * the stale-refetch tombstone, and if a cancel event was missed the agent
 * converges back on the next refetch once the entry lifts. Same
 * late-delivery race note as the workspace handler above: an undo completing
 * before this event lands transiently re-hides, and the ordered cancelled
 * event restores.
 */
function handleAgentDeleteScheduledEvent(event: WorkspaceEvent, workspaceId: string): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  const agentId = data?.agentId;
  if (typeof agentId !== 'string' || agentId.length === 0) return;
  if (isAgentDeletionPending(agentId)) return;
  const snapshot = appStore.state.agentSessions?.byAgentId[agentId];
  appStore.dispatch(removeAgent(workspaceId, agentId));
  appStore.dispatch(removeSession(agentId));
  appStore.dispatch(removeWatchedAgent(workspaceId, agentId));
  appStore.dispatch(pruneRecentlyClosed(workspaceId, { agentId }));
  // Always register the tombstone — even without a locally hydrated session.
  // An `agent.get`/`agent.list` begun before this event (no `pendingDeleteAt`
  // on the row) can resolve after it; without an entry that stale read would
  // resurrect the agent. Snapshot-less entries restore via the cancel
  // handler's reconcile refetch instead of an instant snapshot.
  registerAgentDeleteTombstone(
    workspaceId,
    agentId,
    tombstoneClearDelayMs(data?.deleteAt),
    snapshot,
  );
}

/**
 * Register (or replace) an agent's pending-deletion entry and arm the timer
 * that lifts it after `clearDelayMs`. Shared by the schedule handler above and
 * the immediate `agent:deleted` cleanup (which has no schedule event, so the
 * entry is the only tombstone against a stale `agent.get`/`list` begun before
 * the delete resolving after it).
 */
function registerAgentDeleteTombstone(
  workspaceId: string,
  agentId: string,
  clearDelayMs: number,
  snapshot?: StoredAgentSession,
): void {
  setPendingAgentDeletion({ wsId: workspaceId, agentId, snapshot });
  const existing = agentDeleteTombstoneTimers.get(agentId);
  if (existing) clearTimeout(existing);
  const entry = getPendingAgentDeletion(agentId);
  const timer = setTimeout(() => {
    agentDeleteTombstoneTimers.delete(agentId);
    // Only lift the exact entry this timer was armed for — a later
    // re-delete's fresh entry (own saga or a newer schedule event) must
    // keep its own lifecycle.
    if (getPendingAgentDeletion(agentId) === entry) {
      removePendingAgentDeletion(agentId);
    }
  }, clearDelayMs);
  agentDeleteTombstoneTimers.set(agentId, timer);
}

/**
 * `agent:delete-cancelled` (PROTOCOL §5.5 delete grace window) — `{ agentId, workspaceId }`.
 * Restore the soft-hidden session from the registry snapshot when one exists
 * (instant, mirrors the undo saga's `restoreHiddenSession`), then refetch the
 * canonical agent list — this also covers a window that filtered the pending
 * row out of a wire response before ever holding a snapshot. This event or
 * the originating undo saga may observe cancellation first; whichever still
 * owns the registry entry restores the snapshot. If the saga was first,
 * only the reconcile refetch runs here.
 */
function handleAgentDeleteCancelledEvent(event: WorkspaceEvent, workspaceId: string): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  const agentId = data?.agentId;
  if (typeof agentId !== 'string' || agentId.length === 0) return;
  const timer = agentDeleteTombstoneTimers.get(agentId);
  if (timer) {
    clearTimeout(timer);
    agentDeleteTombstoneTimers.delete(agentId);
  }
  const pending = getPendingAgentDeletion(agentId);
  if (pending) {
    removePendingAgentDeletion(agentId);
    if (pending.snapshot) {
      appStore.dispatch(restoreStoredSessions([pending.snapshot]));
      appStore.dispatch(refreshWorkspaceSubscriptionEntriesRequested(workspaceId));
    }
  }
  appStore.dispatch(hydrateAgentsRequested(workspaceId));
}

function handleSettingsChangedEvent(
  event: WorkspaceEvent,
  onSettingsChanges?: (changes: AppliedSettingChange[], revision?: number) => void,
): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const raw = (data as { changes?: unknown }).changes;
  if (!Array.isArray(raw)) return;
  const changes: AppliedSettingChange[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const path = (entry as { path?: unknown }).path;
    if (typeof path !== 'string' || path.length === 0) continue;
    const value = (entry as { value?: unknown }).value;
    changes.push({ path, value });
  }
  if (changes.length === 0) return;
  const revision = typeof data.revision === 'number' ? data.revision : undefined;
  if (onSettingsChanges) onSettingsChanges(changes, revision);
  else applySettingsChanges(changes);
  if (changes.some((change) => change.path === PERMISSION_POLICY_SETTING_PATH)) {
    refreshSessionsFollowingPermissionPolicyDefault();
  }
}

const PERMISSION_POLICY_SETTING_PATH = 'agents.permissionPolicy';

/**
 * A daemon-wide `agents.permissionPolicy` change emits only `settings:changed`
 * (no `agent:updated`), yet it moves `effectivePermissionPolicy` for every chat
 * without a per-chat override (`permissionPolicy === null`). Refetch those
 * loaded sessions so the chat menu's "Ask before using tools" switch matches
 * the policy the next turn runs under. The value is never derived client-side:
 * `INTENTD_PERMISSION_POLICY` on the daemon can override the setting.
 */
function refreshSessionsFollowingPermissionPolicyDefault(): void {
  const byAgentId = appStore.state.agentSessions?.byAgentId;
  if (!byAgentId) return;
  for (const [agentId, session] of Object.entries(byAgentId)) {
    if (session?.permissionPolicy !== null) continue;
    void refreshAgentSessionAfterEvent(agentId, session.workspaceId);
  }
}

/**
 * Per-script streaming UTF-8 decoders keyed by `workspaceId:scriptId`.
 * `decode(bytes, { stream: true })` carries a multibyte character split
 * across two `script:output` chunks over the boundary instead of emitting
 * U+FFFD for each half. Entries are dropped when the script leaves the
 * `running` state (PTY stream ended) and on test reset; a decoder holds at
 * most 3 buffered bytes, so the map stays negligible either way.
 */
const scriptOutputDecoders = new Map<string, TextDecoder>();
const savedScriptPurpose = { purpose: 'saved' } as const;

/**
 * Decode a base64 `chunk` (PROTOCOL §6.5 `script:output` payload) into a
 * UTF-8 string using the script's streaming decoder. Runs in the renderer,
 * so `atob` is available; the two-step conversion via `Uint8Array` preserves
 * multibyte characters that a naive `atob(...).split('')` would corrupt.
 */
function decodeBase64Chunk(
  decoderKey: string,
  chunk: string,
): { text: string; byteLength: number } | null {
  try {
    const binary = atob(chunk);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    let decoder = scriptOutputDecoders.get(decoderKey);
    if (!decoder) {
      decoder = new TextDecoder('utf-8');
      scriptOutputDecoders.set(decoderKey, decoder);
    }
    return { text: decoder.decode(bytes, { stream: true }), byteLength: bytes.length };
  } catch {
    return null;
  }
}

/**
 * `script:output` (§6.5) carries `{ scriptId, chunk }` where `chunk` is the
 * base64 of raw PTY bytes. The decoded text is appended to the scripts
 * slice verbatim — never line-split — so xterm can replay the exact PTY
 * stream (spinner `\r` redraws, ANSI sequences split across chunks, the
 * daemon's in-band restart separators). The daemon PTY is a single unified
 * stream (§5.8).
 */
function handleScriptOutputEvent(event: WorkspaceEvent, workspaceId: string): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const scriptId = data.scriptId;
  const chunk = data.chunk;
  if (typeof scriptId !== 'string' || typeof chunk !== 'string') return;
  const decoded = decodeBase64Chunk(`${workspaceId}:${scriptId}`, chunk);
  if (decoded === null || decoded.byteLength === 0) return;
  const position = parseScriptOutputPosition(data, decoded.byteLength);
  // A positioned chunk whose bytes only start a character still moves the
  // stream position, so it is kept even with no text.
  if (decoded.text === '' && !position) return;
  appStore.dispatch(
    appendScriptOutput(workspaceId, scriptId, {
      text: decoded.text,
      timestamp: new Date().toISOString(),
      ...(position ? { position, data: chunk } : {}),
    }),
  );
}

/**
 * `script:state` (§6.5) carries the recomputed `ScriptRuntimeState` plus a
 * `scriptId` — self-sufficient per §6.7 — so the renderer mirrors it into
 * the scripts slice via `updateRuntimeState` without a follow-up
 * `script.status` read. The reducer no-ops if the script hasn't been
 * hydrated yet by lifecycle hydration (matches the reference saga).
 */
function handleScriptStateEvent(event: WorkspaceEvent, workspaceId: string): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const { scriptId, ...rest } = data as { scriptId?: unknown } & Record<string, unknown>;
  if (typeof scriptId !== 'string') return;
  // PTY stream ended — drop the streaming decoder so a later run starts fresh.
  if (rest.status !== 'running') scriptOutputDecoders.delete(`${workspaceId}:${scriptId}`);
  // Runtime events are complete snapshots too: omitted optionals clear the
  // prior run, including future additive fields the renderer passes through.
  const runtime = scriptRuntimeSnapshot(rest);
  if (runtime) appStore.dispatch(updateRuntimeState(workspaceId, scriptId, runtime, true));
}

/** Remove an exited PTY from the transient terminal strip and release any live adapter. */
function handleTerminalExitEvent(event: WorkspaceEvent, workspaceId: string): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  const terminalId = data?.terminalId;
  if (typeof terminalId !== 'string' || terminalId.length === 0) return;

  appStore.dispatch(removeTerminal(workspaceId, terminalId));
  void import('$features/terminal/terminal-manager.svelte')
    .then(({ terminalManager }) => terminalManager.disposeExitedTerminal(terminalId))
    .catch((error: unknown) => {
      logger.warn('Failed to release exited terminal adapter', { terminalId, error });
    });
}

/**
 * Re-emit daemon events onto the legacy mock-IPC event channels components
 * still `listenSync`/`on` (see file header). Channel names are string
 * literals on purpose: the reconciliation suite statically scans
 * `emitMockIpcEvent` call sites to keep `EMITTED_MOCK_IPC_EVENT_CHANNELS`
 * honest. Payload shapes mirror what the legacy Electron main process sent:
 *
 * - `task:ready-tasks-changed` → WorkspaceProgressCard reads
 *   `payload.workspaceId` + `payload.data.readyTaskIds`; the daemon event
 *   envelope (§5.4 TS-parity payload) already has exactly that shape.
 * - `workspace:updated` → forwarded as `{ workspaceId, changes: data }`.
 *
 * `pr:linked`/`pr:updated`/`pr:unlinked` (§7.6) are no longer relayed here —
 * they are dispatched directly to the workspace slice via `handlePrEvent` in
 * `handleNotification`, replacing the legacy `workspace:updated` re-emit.
 */
function relayLegacyIpcEvent(type: string, event: WorkspaceEvent, workspaceId: string): void {
  const data = ((event as { data?: Record<string, unknown> }).data ?? {}) as Record<
    string,
    unknown
  >;
  switch (type) {
    case 'task:ready-tasks-changed':
      emitMockIpcEvent('task:ready-tasks-changed', event);
      return;
    case 'workspace:updated':
      emitMockIpcEvent('workspace:updated', { workspaceId, changes: data });
      return;
  }
}

/**
 * `mcp.servers:status-changed` (§6.5) — self-sufficient payload
 * `{ serverId, status: McpServerStatus }` where `status.state` is one of
 * `"stopped" | "starting" | "running" | "error"` (PROTOCOL §5.22). No
 * `workspaceId` envelope: the MCP-servers surface is global, so this handler
 * runs before the workspace-id gate in `handleNotification`. Resolve the
 * daemon-assigned `serverId` via the current `mcpSettings.servers` list
 * (`fromWireMcpConfig` carries `id` through), then
 * dispatch `setServerStatus` plus `setServerErrorMessage` /
 * `clearServerErrorMessage` keyed by server identity.
 * The daemon-state → badge mapping is the shared `mapDaemonMcpState` from
 * mcp-settings-normalization (also used by the load saga's status fetch).
 */

/**
 * `github:auth-changed` (§6.5) carries `data = { status }` on device-flow
 * terminal transitions and `github.revoke`. Global (empty `workspaceId`),
 * never carries a token or code. The github-auth middleware turns the
 * dispatched action into the state updates (fetch identity on `authorized`,
 * error on `expired`/`denied`/`error`, signed-out on `revoked`).
 */
function handleGitHubAuthChangedEvent(event: WorkspaceEvent): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  const status = data?.status;
  if (
    status === 'authorized' ||
    status === 'expired' ||
    status === 'denied' ||
    status === 'error' ||
    status === 'revoked'
  ) {
    appStore.dispatch(githubAuthChanged(status));
  }
}

/**
 * `sourceControl:auth-changed` carries `data = { provider, host, status }` on
 * every forge-auth transition. GitHub transitions still arrive as
 * `github:auth-changed` (handled above), so only the GitLab provider is routed
 * here — never a token or code.
 */
function handleSourceControlAuthChangedEvent(event: WorkspaceEvent): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (data?.provider !== 'gitlab') return;
  const status = data.status;
  if (
    status === 'authorized' ||
    status === 'expired' ||
    status === 'denied' ||
    status === 'error' ||
    status === 'revoked'
  ) {
    appStore.dispatch(
      gitlabAuthChanged(status, typeof data.host === 'string' ? data.host : undefined),
    );
  }
}

/**
 * `principal:identity-changed` carries `data = { principalId, identity | null }`
 * when the host's primary principal is re-keyed onto another forge (an
 * explicit `identity.provider` change) or unlinked. Global; the identity slice
 * follows the new triple's provider.
 */
function handleRemoteMachineChangedEvent(event: WorkspaceEvent): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  // `machineOrder: 1`: `{ order }` after each change of the ordered machine list,
  // plus `strategy` with `machineStrategy: 1`.
  const order = parseMachineOrder(data?.order);
  if (order) appStore.dispatch(machineOrderLoaded(order, parseMachineStrategy(data?.strategy)));
  if (data?.removed === true && typeof data.machineId === 'string' && data.machineId) {
    // `reason: "orchestrator"`: the runner left because it is now an
    // orchestrator. Its name is read before the row goes, for the notice.
    const name = appStore.state.remoteMachines.machines[data.machineId]?.name;
    appStore.dispatch(
      data.reason === 'orchestrator' && name
        ? remoteMachineRemoved(data.machineId, { reason: 'orchestrator', name })
        : remoteMachineRemoved(data.machineId),
    );
    return;
  }
  const machine = parseRemoteMachine(data?.machine);
  if (machine) appStore.dispatch(remoteMachineChanged(machine));
}

/**
 * `cloudMachine:changed` carries one of `{ provider }`, `{ providerId, removed }`,
 * `{ machine }` or `{ machineId, removed }` (PROTOCOL `methods/nodes.md` →
 * "Cloud machine rows"). Global; owner and member connections only.
 */
function handleCloudMachineChangedEvent(event: WorkspaceEvent): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  if (data.removed === true) {
    if (typeof data.machineId === 'string' && data.machineId)
      appStore.dispatch(cloudMachineRemoved(data.machineId));
    else if (typeof data.providerId === 'string' && data.providerId)
      appStore.dispatch(cloudProviderRemoved(data.providerId));
    return;
  }
  const provider = parseCloudMachineProvider(data.provider);
  if (provider) {
    appStore.dispatch(cloudProviderChanged(provider));
    return;
  }
  const machine = parseRemoteMachine(data.machine);
  if (machine?.cloud) appStore.dispatch(cloudMachineChanged(machine, Date.now()));
}

function handlePrincipalIdentityChangedEvent(event: WorkspaceEvent): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (typeof data?.principalId !== 'string' || !data.principalId.trim()) return;
  const identity = data?.identity;
  let triple: PrincipalIdentity | null = null;
  if (identity !== null) {
    if (!identity || typeof identity !== 'object' || Array.isArray(identity)) return;
    const { provider, host, externalUserId } = identity as Record<string, unknown>;
    if (
      (provider !== 'github' && provider !== 'gitlab') ||
      typeof host !== 'string' ||
      !host.trim() ||
      typeof externalUserId !== 'string' ||
      !externalUserId.trim()
    )
      return;
    triple = { provider, host, externalUserId };
  }
  const principal = appStore.state.principal;
  if (
    principal?.context &&
    principal.context === selectPrincipalConnectionContext.select(appStore.state) &&
    principal.boundPrincipalId === data.principalId
  )
    appStore.dispatch(principalIdentityChanged(data.principalId));
  // Keep the legacy primary-identity mirror and its profile refresh, including unlink.
  appStore.dispatch(identityChanged(triple));
}

/**
 * `client:connected` / `client:disconnected` (REV-2, §5.17) are global — the
 * daemon publishes `data = { clientId, name?, capabilities }` when a logical
 * client gains its first / loses its last live connection. The payload is a
 * transition, not a `client.list` row (no host triple, connection count or
 * `connectedAt`), so the bridge asks the browser-clients saga to re-read
 * `client.list`; the saga is single-flight with trailing coalesce, so a
 * reconnect burst costs at most one in-flight read plus one trailing read.
 */
function handleClientTransitionEvent(event: WorkspaceEvent): void {
  const data = (event as { data?: unknown }).data;
  if (!isLiveClientTransition(data)) {
    logger.warn('client:* event with malformed payload', { type: event.type, data });
    return;
  }
  appStore.dispatch(refreshLiveClientsRequested());
}

/**
 * `browser:tab-opened` / `browser:tab-updated` / `browser:tab-closed` (REV-2)
 * are workspace-scoped and self-sufficient: `data = { tab, changes? }` carries
 * the daemon registry row for the tab, so the row is forwarded as-is —
 * `browserTabUpserted` on opened/updated, `browserTabClosed` on closed — for
 * the panel-layout registry saga to apply, without a `browser.listTabs`
 * refetch; the browser-clients slice only advances its `tabsRevision`.
 */
function handleBrowserTabEvent(
  event: WorkspaceEvent,
  workspaceId: string,
  type: 'browser:tab-opened' | 'browser:tab-updated' | 'browser:tab-closed',
): void {
  const data = (event as { data?: { tab?: unknown } }).data;
  const tab = data?.tab;
  if (!isBrowserTab(tab)) {
    logger.warn(`${type} with malformed payload`, { workspaceId, data });
    return;
  }
  if (type === 'browser:tab-closed') appStore.dispatch(browserTabClosed(workspaceId, tab.tabId));
  else appStore.dispatch(browserTabUpserted(workspaceId, tab));
  // Only claim, release, re-home, and claimed-tab open/close can move the routed client.
  const changes = (data as { changes?: unknown }).changes;
  const rehomed =
    type === 'browser:tab-updated' &&
    typeof changes === 'object' &&
    changes !== null &&
    ('hostClientId' in changes || 'ownerAgentId' in changes);
  const change = rehomed
    ? 'rehomed'
    : type !== 'browser:tab-updated' && tab.ownerAgentId
      ? type === 'browser:tab-opened'
        ? 'opened'
        : 'closed'
      : null;
  if (change)
    appStore.dispatch(browserRouteInputChanged(workspaceId, { kind: 'tab', tab, change }));
}

function handleMcpServerStatusChangedEvent(event: WorkspaceEvent): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const serverId = data.serverId;
  const status = data.status as { state?: unknown; lastError?: unknown } | undefined;
  if (typeof serverId !== 'string' || !serverId || !status || typeof status !== 'object') {
    return;
  }
  const mapped = mapDaemonMcpState(status.state);
  if (mapped === null) return;

  // Resolve serverId via the local server list. When the FE has not
  // yet loaded `mcp.servers.list` (e.g. the settings panel was never opened)
  // or when the daemon emits for an id the FE never mirrored, drop the
  // update — the next `refreshMcpServers` will pick up the current state.
  const servers = appStore.state.mcpSettings.servers;
  const match = servers.find((s) => s.id === serverId);
  if (!match) return;

  appStore.dispatch(setServerStatus(getMcpServerKey(match), mapped));
  const lastError = status.lastError;
  if (
    (mapped === 'error' || mapped === 'auth_required') &&
    typeof lastError === 'string' &&
    lastError.length > 0
  ) {
    appStore.dispatch(setServerErrorMessage(getMcpServerKey(match), lastError));
  } else {
    appStore.dispatch(clearServerErrorMessage(getMcpServerKey(match)));
  }
}

/**
 * Daemon-sent highlight ids may be legacy hash aliases (e.g.
 * `quickActions.defaultModel`); resolve them to the registry target id the
 * DOM carries as `data-highlight-id`, like NavLink does, falling back to the
 * raw id when unresolved.
 */
function resolveHighlightId(highlightId: string): string {
  return resolveHashToTarget(highlightId)?.id ?? highlightId;
}

/**
 * `app:ui-navigate` (§6.5 Chief-workspace UI navigation) — carries
 * `{ route, workspaceId?, agentId?, highlightId?, durationMs? }`. Navigate the app UI to
 * the specified route and optionally pulse the highlight target with the given
 * duration. If highlightId is present, dispatch requestUiHighlight after
 * navigation settles.
 */
function handleAppUiNavigateEvent(event: WorkspaceEvent): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const rawRoute = data.route;
  if (typeof rawRoute !== 'string') return;
  const route = rawRoute.trim();
  if (route.length === 0) return;

  const rawHighlightId = typeof data.highlightId === 'string' ? data.highlightId.trim() : '';
  const highlightId = rawHighlightId ? resolveHighlightId(rawHighlightId) : '';
  const durationMs =
    typeof data.durationMs === 'number' && Number.isFinite(data.durationMs) && data.durationMs > 0
      ? data.durationMs
      : undefined;

  const options = {
    assistantContent: true,
    ...(typeof data.agentId === 'string' && data.agentId.trim()
      ? { assistantAgentId: data.agentId.trim() }
      : {}),
  };

  import('$lib/utils/navigation.client')
    .then(({ navigateToRoute }) => navigateToRoute(route, options))
    .then(() => {
      if (highlightId) {
        // Defer the highlight dispatch slightly so the target element has time
        // to render after navigation completes.
        requestAnimationFrame(() => {
          appStore.dispatch(
            requestUiHighlight(highlightId, durationMs ? { durationMs } : undefined),
          );
        });
      }
    })
    .catch((error: unknown) => {
      logger.warn('[app:ui-navigate] Navigation failed', { route, error });
    });
}

/**
 * `app:ui-highlight` (§6.5 Chief-workspace UI highlight) — carries
 * `{ id, workspaceId?, durationMs? }`. Pulse the specified highlight target
 * with the given duration. Dispatches requestUiHighlight action to the
 * ui-highlight slice.
 */
function handleAppUiHighlightEvent(event: WorkspaceEvent): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const id = data.id;
  if (typeof id !== 'string' || id.trim().length === 0) return;

  const highlightId = resolveHighlightId(id.trim());
  const durationMs =
    typeof data.durationMs === 'number' && Number.isFinite(data.durationMs) && data.durationMs > 0
      ? data.durationMs
      : undefined;

  appStore.dispatch(requestUiHighlight(highlightId, durationMs ? { durationMs } : undefined));
}

/**
 * `app:workspace-open` (§6.5 Chief-workspace workspace-open) — carries
 * `{ workspaceId, agentId?, openInNewWindow? }`. Open the specified workspace in the
 * current window (navigate to /workspace/:id) or in a new window if
 * openInNewWindow is true. Uses the IPC window.open-new channel when
 * openInNewWindow is set, falling back to in-window navigation on failure.
 */
function handleAppWorkspaceOpenEvent(event: WorkspaceEvent): void {
  const data = (event as { data?: Record<string, unknown> }).data;
  if (!data) return;
  const rawWorkspaceId = data.workspaceId;
  if (typeof rawWorkspaceId !== 'string') return;
  const workspaceId = rawWorkspaceId.trim();
  if (workspaceId.length === 0) return;

  const openInNewWindow = data.openInNewWindow === true;
  const route = `/workspace/${workspaceId}`;
  const options = {
    assistantContent: true,
    ...(typeof data.agentId === 'string' && data.agentId.trim()
      ? { assistantAgentId: data.agentId.trim() }
      : {}),
  };

  if (openInNewWindow) {
    // Try to open in new window via IPC, fall back to navigation if it fails
    invoke(IPC_CHANNELS.WINDOW.OPEN_NEW, { route, requestId: event.id })
      .then(async (result: unknown) => {
        // window:open-new resolves {success: false, error} on failure
        if (
          typeof result === 'object' &&
          result !== null &&
          'success' in result &&
          result.success === false
        ) {
          logger.warn('[app:workspace-open] New window open returned failure, navigating instead', {
            workspaceId,
            error: 'error' in result ? result.error : undefined,
          });
          const { navigateToRoute } = await import('$lib/utils/navigation.client');
          return navigateToRoute(route, options);
        }
      })
      .catch(async (error: unknown) => {
        logger.warn('[app:workspace-open] New window open rejected, navigating instead', {
          workspaceId,
          error,
        });
        const { navigateToRoute } = await import('$lib/utils/navigation.client');
        return navigateToRoute(route, options);
      })
      .catch(() => {
        // Ignore final goto failure - already logged
      });
  } else {
    import('$lib/utils/navigation.client')
      .then(({ navigateToRoute }) => navigateToRoute(route, options))
      .catch((error: unknown) => {
        logger.warn('[app:workspace-open] Navigation failed', { workspaceId, error });
      });
  }
}

export interface DaemonEventsRoutingOverrides {
  onSettingsChanges?: (changes: AppliedSettingChange[], revision?: number) => void;
}

export function routeDaemonEventsNotification(
  method: string,
  params: unknown,
  expectedSubscriptionIds: string | readonly string[] | undefined = undefined,
  overrides?: DaemonEventsRoutingOverrides,
): void {
  if (method !== 'events.event') return;
  // Fan-out scope gate (see file header): drop notifications delivered through
  // a different subscription on the same socket so chunk-append/queue/idle
  // handlers never apply the same event twice. The saga owns two leases
  // (firehose + scoped file:*), so the gate accepts a set of expected ids; a
  // bare string is still accepted for back-compat with older call sites.
  // Flat/legacy envelopes (no `subscriptionId` on params) always pass.
  const envelopeSubscriptionId = extractSubscriptionId(params);
  if (envelopeSubscriptionId !== undefined) {
    const expected =
      typeof expectedSubscriptionIds === 'string'
        ? [expectedSubscriptionIds]
        : (expectedSubscriptionIds ?? []);
    if (!expected.includes(envelopeSubscriptionId)) return;
  }
  const event = extractEvent(params);
  if (!event || typeof event !== 'object') return;
  const type = (event as { type?: unknown }).type;
  if (typeof type !== 'string') return;
  if (type.startsWith('desktop:')) {
    const desktop = parseDesktopEvent(event);
    if (desktop) appStore.dispatch(desktopEventReceived(desktop));
    if (desktop?.type === 'desktop:session-changed')
      appStore.dispatch(
        browserRouteInputChanged(desktop.data.workspaceId, { kind: 'desktop-session' }),
      );
    return;
  }

  if (
    [
      'settings:changed',
      'specialists:changed',
      'skills:changed',
      'mcp.servers:status-changed',
      'workspace:updated',
      'host:execution-context-changed',
      PROVIDER_PROFILES_CHANGED_EVENT,
    ].includes(type)
  ) {
    appStore.dispatch(workspaceCatalogEventReceived(event));
  }

  // `settings:changed` (§6.5) is global — no `workspaceId` envelope is
  // expected, so it must be routed BEFORE the workspace-id gate below.
  if (type === 'settings:changed') {
    handleSettingsChangedEvent(event, overrides?.onSettingsChanges);
    return;
  }

  // `providers:profiles-changed` (§5.54) is global and carries only the
  // profile revision/identity — never env keys or values.
  if (type === PROVIDER_PROFILES_CHANGED_EVENT) {
    const revision = (event as { data?: { revision?: unknown } }).data?.revision;
    if (typeof revision === 'number') appStore.dispatch(providerProfilesChanged(revision));
    return;
  }

  // `providers:auth-flow-changed` (§5.62) is global and carries redacted guided
  // sign-in flow snapshots — never secrets or OAuth codes.
  if (type === PROVIDER_AUTH_FLOW_CHANGED_EVENT) {
    const snapshot = parseProviderAuthFlowSnapshot((event as { data?: unknown }).data);
    if (snapshot) appStore.dispatch(claudeAuthFlowEventReceived(snapshot));
    return;
  }

  // Chief-workspace app-UI events (§6.5) — global control events emitted when
  // Chief agents call ws.app.ui.navigate/highlight or ws.app.workspaces.open.
  // These are routed before the workspace-id gate because they carry their
  // workspaceId inside `data` (if present) rather than in the event envelope.
  if (type === 'app:ui-navigate') {
    handleAppUiNavigateEvent(event);
    return;
  }
  if (type === 'app:ui-highlight') {
    handleAppUiHighlightEvent(event);
    return;
  }
  if (type === 'app:workspace-open') {
    handleAppWorkspaceOpenEvent(event);
    return;
  }

  // `workspace:tokenUsage-changed` (§5.23) carries its workspaceId inside
  // `data`, so it is routed before the envelope workspace-id gate too.
  if (type === 'workspace:tokenUsage-changed') {
    handleTokenUsageChangedEvent(event);
    return;
  }

  // `workspace:context-changed` (§5.1) carries `data.workspaceId`, so it
  // also runs before the envelope workspace-id gate below.
  if (type === 'workspace:context-changed') {
    handleContextChangedEvent(event);
    return;
  }

  // `workspace:waiting-changed` (§5.1 / §6.5) also carries a self-sufficient
  // `data.workspaceId`, so an envelope with a stripped workspaceId must not
  // be gated out. Envelope-carrying events fall through to the gated
  // side-effect route below (keeping the timeline fan-out); only the
  // envelope-less shape is handled here.
  if (type === 'workspace:waiting-changed' && !workspaceIdOf(event)) {
    handleWaitingChangedEvent(event, null);
    return;
  }
  if (isRunningFlagEventType(type) && !workspaceIdOf(event)) {
    handleRunningFlagChangedEvent(type, event, null);
    return;
  }

  // `mcp.servers:status-changed` (§6.5) is global — no `workspaceId` envelope
  // — so it must also run before the workspace-id gate below.
  if (type === 'mcp.servers:status-changed') {
    handleMcpServerStatusChangedEvent(event);
    return;
  }

  // `github:auth-changed` (§6.5) is global — no `workspaceId` envelope — so
  // it must also run before the workspace-id gate below.
  if (type === 'github:auth-changed') {
    handleGitHubAuthChangedEvent(event);
    return;
  }
  if (type === 'sourceControl:auth-changed') {
    handleSourceControlAuthChangedEvent(event);
    return;
  }
  if (type === 'principal:identity-changed') {
    handlePrincipalIdentityChangedEvent(event);
    return;
  }
  // `remoteMachine:changed` is global and owner-only: an exposed machine was
  // added, removed, changed state or reported new capabilities.
  if (type === 'remoteMachine:changed') {
    handleRemoteMachineChangedEvent(event);
    return;
  }
  if (type === 'cloudMachine:changed') {
    handleCloudMachineChangedEvent(event);
    return;
  }

  // `client:connected` / `client:disconnected` (REV-2, §5.17) are global — no
  // `workspaceId` envelope — so they must also run before the gate below.
  if (type === 'client:connected' || type === 'client:disconnected' || type === 'client:updated') {
    handleClientTransitionEvent(event);
    return;
  }

  if (type === 'host:execution-context-changed') {
    appStore.dispatch(hostExecutionInvalidated());
    return;
  }
  if (type === 'host:invites-changed') {
    const data = (event as { data?: unknown }).data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    const { inviteId, action } = data as { inviteId?: unknown; action?: unknown };
    if (
      typeof inviteId === 'string' &&
      inviteId.trim().length > 0 &&
      typeof action === 'string' &&
      ['created', 'revoked', 'redeemed'].includes(action)
    )
      appStore.dispatch(hostMembershipListsChanged());
    return;
  }
  if (type === 'host:members-changed') {
    const data = (event as { data?: unknown }).data;
    if (isHostMembershipChange(data)) {
      appStore.dispatch(hostMembershipChanged(data));
      appStore.dispatch(hostMembershipListsChanged());
    }
    return;
  }

  if (
    type === 'discussion:created' ||
    type === 'discussion:updated' ||
    type === 'discussion:deleted'
  ) {
    const data = (event as { data?: unknown }).data;
    const context = selectDiscussionContext.select(appStore.state);
    if (
      !context ||
      appStore.state.workspaceDiscussion.managementSupported !== true ||
      !isDiscussionDeletedEvent(data)
    )
      return;
    const envelopeWorkspaceId = workspaceIdOf(event);
    if (envelopeWorkspaceId && envelopeWorkspaceId !== data.workspaceId) return;
    if (type === 'discussion:deleted') {
      appStore.dispatch(
        discussionConversationDeleted(context, data.workspaceId, data.conversationId),
      );
    } else if (isDiscussionConversationEvent(data) && data.conversation.kind === 'workspace') {
      appStore.dispatch(discussionConversationReceived(context, data.conversation));
    }
    return;
  }

  if (type === 'discussion:activity') {
    const data = (event as { data?: unknown }).data;
    if (
      !isDiscussionAgentActivityEvent(data) ||
      appStore.state.workspaceDiscussion.agentActivitySupported !== true
    )
      return;
    const envelopeWorkspaceId = workspaceIdOf(event);
    if (envelopeWorkspaceId && envelopeWorkspaceId !== data.workspaceId) return;
    const target = selectDiscussionTarget.select(
      appStore.state,
      data.workspaceId,
      data.conversationId,
    );
    if (target)
      appStore.dispatch(discussionAgentActivityReceived(target, data.messageId, data.activity));
    return;
  }
  if (type === 'discussion:reaction') {
    const data = (event as { data?: unknown }).data;
    if (
      !isDiscussionReactionEvent(data) ||
      appStore.state.workspaceDiscussion.messageActionsSupported !== true
    )
      return;
    const envelopeWorkspaceId = workspaceIdOf(event);
    if (envelopeWorkspaceId && envelopeWorkspaceId !== data.workspaceId) return;
    const target = selectDiscussionTarget.select(
      appStore.state,
      data.workspaceId,
      data.conversationId,
    );
    if (target) appStore.dispatch(discussionReactionReceived(target, data));
    return;
  }

  // Discussion history belongs to its own slice, never the activity timeline.
  if (type === 'discussion:message') {
    const data = (event as { data?: unknown }).data;
    if (
      isDiscussionMessageEvent(data) &&
      (appStore.state.workspaceDiscussion.principalMentionsSupported !== true ||
        hasDiscussionPrincipalMentions(data.message)) &&
      (appStore.state.workspaceDiscussion.agentActivitySupported !== true ||
        (hasDiscussionAgentActivity(data.message) && hasDiscussionAgentMentions(data.message))) &&
      (appStore.state.workspaceDiscussion.messageActionsSupported !== true ||
        hasDiscussionMessageActions(data.message))
    ) {
      const envelopeWorkspaceId = workspaceIdOf(event);
      if (envelopeWorkspaceId && envelopeWorkspaceId !== data.workspaceId) return;
      const conversationId = data.conversationId ?? DEFAULT_DISCUSSION_ID;
      const context = selectDiscussionContext.select(appStore.state);
      if (!context) return;
      if (
        conversationId !== DEFAULT_DISCUSSION_ID &&
        (appStore.state.workspaceDiscussion.conversationsSupported === false ||
          (data.conversation?.kind !== 'workspace' &&
            !data.conversation?.participants.some(
              (p) => p.principalId === appStore.state.principal.snapshot?.principal.id,
            )))
      )
        return;
      if (data.conversation)
        appStore.dispatch(discussionConversationReceived(context, data.conversation));
      const target = selectDiscussionTarget.select(
        appStore.state,
        data.workspaceId,
        conversationId,
      );
      if (target) appStore.dispatch(discussionMessageReceived(target, data.message));
    }
    return;
  }

  // `presence:changed` (§5.46) carries a self-sufficient `data.workspaceId`
  // and is transient by contract, so it is folded into the presence slice
  // and never recorded on the activity timeline.
  if (type === 'presence:changed') {
    handlePresenceChangedEvent(event);
    return;
  }

  // `git:clone:progress` / `git:clone:done` frames carrying a `data.progressId`
  // correlate to an in-flight `workspace.create` by progressId, not by
  // workspaceId (server-minted mid-create, unknown to the FE), so they route
  // before the workspace-id gate. Frames without a progressId fall through to
  // the legacy requestId-correlated consumers below.
  if (
    (type === 'git:clone:progress' || type === 'git:clone:done') &&
    handleCloneProgressEvent(event, type)
  ) {
    return;
  }

  const workspaceId = workspaceIdOf(event);
  if (!workspaceId) return;

  if (
    (type.startsWith('note:') ||
      type === 'task:updated' ||
      type === 'workspace:task-stats-changed') &&
    typeof event.id === 'string'
  ) {
    const key = JSON.stringify([
      selectPrincipalConnectionContext.select(appStore.state),
      workspaceId,
      event.id,
    ]);
    if (seenNoteTaskEventIds.has(key)) return;
    seenNoteTaskEventIds.add(key);
    if (seenNoteTaskEventIds.size > 1024) {
      const oldest = seenNoteTaskEventIds.values().next().value;
      if (oldest) seenNoteTaskEventIds.delete(oldest);
    }
  }
  if ((type.startsWith('git:') || type.startsWith('changes:')) && typeof event.id === 'string') {
    const key = JSON.stringify([
      selectPrincipalConnectionContext.select(appStore.state),
      workspaceId,
      event.id,
    ]);
    if (seenChangesEventIds.has(key)) return;
    seenChangesEventIds.add(key);
    if (seenChangesEventIds.size > 1024) {
      const oldest = seenChangesEventIds.values().next().value;
      if (oldest) seenChangesEventIds.delete(oldest);
    }
  }

  // Accept-status invalidation is deliberately narrow: repository mutations
  // (`git:*`), linked-PR changes (`pr:*`), and the daemon's authoritative
  // accept-status snapshot edge (`changes:git-status`). The owning saga gates
  // the follow-up read on active consumer visibility and coalesces bursts.
  if (
    isAcceptChangesStatusEvent(type) &&
    !event.data?.gitRootId &&
    !(type === 'changes:git-status' && isPushedAcceptChangesStatus(event.data?.status))
  ) {
    appStore.dispatch(acceptChangesStatusInvalidated(workspaceId));
  }

  // Workspace lifecycle: purge every Redux trace of the deleted workspace so a
  // recreated same-slug workspace does not surface ghost agents (§7).
  if (type === 'workspace:deleted') {
    handleWorkspaceDeletedEvent(workspaceId);
    return;
  }
  if (type === 'workspace:created') {
    handleWorkspaceCreatedEvent(workspaceId);
    // §6.5 `data.origin`: a proposal-created workspace opens as a
    // background tab beside the conversation that proposed it.
    const origin = event.data?.origin;
    if (origin?.kind === 'proposal' && typeof origin.sourceWorkspaceId === 'string') {
      appStore.dispatch(proposalWorkspaceCreated(workspaceId, origin.sourceWorkspaceId));
    }
    // fall through so the activity timeline records the creation.
  }
  // Delete grace window (§5.1/§5.5 `pendingDeleteAt`): schedule events hide the pending
  // row in every window (the originating one already did — idempotent), and
  // cancel events restore it promptly instead of waiting for the next
  // refetch (monorepo#1977).
  if (type === 'workspace:delete-scheduled') {
    handleWorkspaceDeleteScheduledEvent(event, workspaceId);
    return;
  }
  if (type === 'workspace:delete-cancelled') {
    handleWorkspaceDeleteCancelledEvent(workspaceId);
    return;
  }
  if (type === 'agent:delete-scheduled') {
    activeStreamsTracker.applyEvent(event);
    handleAgentDeleteScheduledEvent(event, workspaceId);
    return;
  }
  if (type === 'agent:delete-cancelled') {
    handleAgentDeleteCancelledEvent(event, workspaceId);
    return;
  }
  // `workspace:updated` (§6.5) — merge the applied delta onto the workspace
  // entity so agent-driven `workspace.setTitle` / `workspace.update` writes
  // reflect in the sidebar/header live. Side effect, never an early return:
  // `relayLegacyIpcEvent` below still fans out to the mock-IPC channel that
  // `WorkspaceProgressCard` listens on, and the timeline dispatch below still
  // records the update.
  if (type === 'workspace:updated') {
    handleWorkspaceUpdatedEvent(event, workspaceId);
  }
  // `workspace:activity-changed` (§6.5 / §10.1) — merge the new activity
  // value onto the workspace entity so the sidebar running indicator / grouping
  // updates live without a refetch. Side effect, never an early return.
  if (type === 'workspace:activity-changed') {
    handleActivityChangedEvent(event, workspaceId);
  }
  // `workspace:displayStatus-changed` (intent-hq/intentd#600) — merge the
  // BE-owned current-cycle status onto the workspace entity so the sidebar
  // status grouping updates live without a refetch. Side effect, never an
  // early return.
  if (type === 'workspace:displayStatus-changed') {
    handleDisplayStatusChangedEvent(event, workspaceId);
  }
  // `workspace:attention-changed` (§6.5 / §9.9) — merge the BE-owned
  // dismissible attention flag onto the workspace entity so unread indicators
  // update live without a refetch. Side effect, never an early return.
  if (type === 'workspace:attention-changed') {
    handleAttentionChangedEvent(event, workspaceId);
  }
  // `workspace:waiting-changed` (§5.1 / §6.5) — merge the BE-derived orthogonal
  // waiting flag onto the workspace entity so waiting indicators update live
  // without a refetch. Side effect, never an early return.
  if (type === 'workspace:waiting-changed') {
    handleWaitingChangedEvent(event, workspaceId);
  }
  // `workspace:scriptsRunning-changed` / `workspace:backgroundTasksRunning-changed`
  // (§5.1 / §6.5) — same merge for the orthogonal running flags. Side effect,
  // never an early return.
  if (isRunningFlagEventType(type)) {
    handleRunningFlagChangedEvent(type, event, workspaceId);
  }
  // `browser:tab-*` (REV-2) — patch the daemon tab-registry mirror for this
  // workspace from the self-sufficient `{ tab, changes? }` payload. Side
  // effect, never an early return: the timeline dispatch below still records
  // the tab activity.
  if (
    type === 'browser:tab-opened' ||
    type === 'browser:tab-updated' ||
    type === 'browser:tab-closed'
  ) {
    handleBrowserTabEvent(event, workspaceId, type);
  }

  // Legacy mock-IPC re-emit (side effect, never an early return) — components
  // still listening on the legacy channels get the daemon event too.
  relayLegacyIpcEvent(type, event, workspaceId);

  // Completion-watch lifecycle subset (side effect, never an early return):
  // Read only parents affected by this watch change. Lifecycle child events
  // do not invalidate unrelated cached views, including hidden agents.
  if (SUBSCRIPTION_REFRESH_EVENT_TYPES.has(type)) {
    const agentId = (event as { data?: { agentId?: unknown } }).data?.agentId;
    if (type === 'agent:subscriptions-changed' && typeof agentId === 'string' && agentId) {
      // This event names the parent whose watch set changed. Child lifecycle
      // events are scoped by known watch/group membership in the saga.
      appStore.dispatch(refreshWorkspaceSubscriptionEntriesRequested(workspaceId, agentId));
    } else {
      appStore.dispatch(
        refreshWorkspaceSubscriptionEntriesRequested(
          workspaceId,
          undefined,
          typeof agentId === 'string' ? agentId : undefined,
        ),
      );
    }
  }

  // Known sessions fold lifecycle fields synchronously in eventReceived.
  // Only unknown entities need metadata hydration; gaps/reconnects retain
  // their separate authoritative recovery paths.
  if (type === 'agent:status-changed' || type === 'agent:idle') {
    const data = (event as { data?: Record<string, unknown> }).data;
    const agentId = data?.agentId;
    if (typeof agentId === 'string' && agentId.length > 0) {
      if (
        !appStore.state.agentSessions?.byAgentId[agentId] &&
        isAgentReadWorkspaceCurrent(agentId, event.workspaceId)
      ) {
        // An absent row cannot consume deltas while its initial read is pending.
        // Coalesce that burst into one trailing read so a stale busy snapshot
        // cannot swallow an idle event. Known rows stay push-only below.
        void refreshAgentSessionAfterEvent(agentId, event.workspaceId);
      } else if (
        type === 'agent:status-changed' &&
        typeof data?.status === 'string' &&
        appStore.state.agentSessions?.byAgentId[agentId]?.workspaceId === event.workspaceId &&
        isAgentReadWorkspaceCurrent(agentId, event.workspaceId)
      ) {
        // persist_status stamps both the row update and event with the same
        // daemon timestamp; AgentLite derives lastActivity from updated_at.
        appStore.dispatch(
          updateSession(agentId, { updatedAt: event.timestamp, lastActivity: event.timestamp }),
        );
      }
    } else {
      appStore.dispatch(hydrateAgentsRequested(workspaceId));
    }
  }

  // Failure-registry lifecycle: drop an agent from the failure aggregation
  // registry when its status leaves error/failed (recovered or retried) or
  // when it is deleted, so the grouped-failure toast reflects live failures
  // only. A status-less payload with `isActive: true` counts as leaving the
  // error state too — the same edge the stale-banner clear below accepts —
  // so the grouped toast and the inline banner never diverge on it. Side
  // effects, never early returns — both events fall through to the timeline
  // dispatch below.
  if (type === 'agent:status-changed') {
    const data = (event as { data?: Record<string, unknown> }).data;
    const agentId = data?.agentId;
    const status = data?.status;
    const leavesError =
      typeof status === 'string'
        ? status !== 'error' && status !== 'failed'
        : data?.isActive === true;
    if (typeof agentId === 'string' && leavesError) {
      removeAgentFailure(agentId);
    }
  }
  if (type === 'agent:deleted') {
    const data = (event as { data?: Record<string, unknown> }).data;
    if (typeof data?.agentId === 'string') {
      removeAgentFailure(data.agentId);
      // Keep the lazy Retired bin's count (`retiredCount`) consistent with deletion:
      // a known retired row nudges the count down in lockstep with its
      // removal below; an id with no local session at all may be a retired
      // row this client never lazily loaded (deleted by another client), so
      // re-baseline from the daemon-served `retiredCount` via a hydrate —
      // the local removals below would otherwise change nothing and the
      // count-first toggle would go stale.
      // The same lockstep holds for the `scopeCounts` bins (§5.5 row scope):
      // a known non-retired row nudges its bin down. Deleting a live row also
      // orphans its non-retired children (a daemon-side lookup), so the
      // daemon-served orphan count + membership re-baseline via a hydrate
      // when the daemon serves them.
      const deletedSession = appStore.state.agentSessions?.byAgentId[data.agentId];
      if (deletedSession?.retiredAt) {
        appStore.dispatch(adjustRetiredCount(workspaceId, -1));
      } else if (deletedSession) {
        adjustBinCounts(workspaceId, deletedSession, -1);
        rebaselineOrphanedCounts(workspaceId);
      } else {
        appStore.dispatch(hydrateAgentsRequested(workspaceId));
      }
      lastAppliedRetireTransitionByAgent.delete(data.agentId);
      // Drop the local slice state for the deleted agent — mirroring
      // `handleAgentDeleteScheduledEvent` — so an immediate delete (no
      // `agent:delete-scheduled` grace window) converges without waiting for
      // a refetch.
      appStore.dispatch(removeAgent(workspaceId, data.agentId));
      appStore.dispatch(removeSession(data.agentId));
      appStore.dispatch(removeWatchedAgent(workspaceId, data.agentId));
      appStore.dispatch(pruneRecentlyClosed(workspaceId, { agentId: data.agentId }));
      // Owned browser tabs die with their agent (monorepo#2857): the
      // deletion COMMIT (not the schedule — agent.cancelDelete during the
      // grace window restores tabs intact) destroys visible and hidden owned
      // tabs, then clears main's CDP/ownership registrations.
      appStore.dispatch(destroyTabsByOwnerAgent(workspaceId, data.agentId));
      void invoke(IPC_CHANNELS.BROWSER.CLEAR_AGENT_TABS, { agentId: data.agentId }).catch(
        (error: unknown) => {
          logger.warn('Failed to clear main-process registrations for deleted agent tabs', {
            agentId: data.agentId,
            error,
          });
        },
      );
      // Tombstone the id so an `agent.get`/`agent.list` begun before this
      // event (returning the pre-delete row) cannot resurrect it after the
      // removals above. An immediate delete has no schedule event, so no
      // pending entry exists yet; a scheduled delete's existing entry is
      // replaced, which re-arms its lift timer for the post-commit grace.
      registerAgentDeleteTombstone(
        workspaceId,
        data.agentId,
        DELETE_TOMBSTONE_TTL_MS,
        getPendingAgentDeletion(data.agentId)?.snapshot,
      );
    }
    // Refresh the workspace entity's BE-owned `agentSummary` aggregate so the
    // HUD card rows drop the deleted agent immediately — the `agent.list`
    // hydration above does not touch it. Fire-and-forget side effect, falls
    // through to the timeline dispatch below.
    void reconcileWorkspaceAggregates(workspaceId);
  }

  // monorepo#1106/#1989: a redrive that bypasses chat-send-service —
  // coordinator `agent.sendMessage`, another client's `agent.retry`, or this
  // FE's own failure-toast Retry (also `agent.retry`, which never routes
  // through the send lifecycle) — starts a new turn without the #1044
  // enqueue-success clear, so the previous turn's failure banner persists
  // over the live turn ("errored" and "processing" simultaneously). Keyed
  // off the turn-start status edges here (with `agent:stream:start` /
  // `agent:queue:processing` as the other turn-start clears), NOT the send
  // path, so every redrive shape is covered. Clear the stale `chatError` /
  // `modelUnavailable` when the agent leaves the error state for a
  // turn-starting one. Two wire shapes cover the redrive family:
  //   - `agent.sendMessage` on an errored agent goes straight error→active;
  //   - `agent.retry` persists Pending BEFORE draining (persist_retry_status),
  //     so the FE sees error→pending (isActive:false) first — that edge
  //     consumes the error prior status, so `pending` must clear too or the
  //     follow-up pending→active tick reads priorStatus 'pending' and never
  //     fires. An empty-queue retry goes error→idle instead, which correctly
  //     keeps the banner (nothing was redriven).
  // Gated on the PRIOR session status (read before the `eventReceived`
  // dispatch below applies the transition) so a mid-turn status tick — e.g.
  // an isStreaming flag change while an enqueue-failure banner is up — never
  // wipes a banner set while the agent was already active (#1044/#999
  // semantics preserved). Retry records stay parked: their promotion remains
  // turnId-exact via `agent:queue:processing` (monorepo#1057). Side effect
  // only — falls through to the timeline dispatch below.
  if (type === 'agent:status-changed') {
    const data = (event as { data?: Record<string, unknown> }).data;
    const agentId = data?.agentId;
    const status = typeof data?.status === 'string' ? data.status : undefined;
    const startsTurn =
      data?.isActive === true ||
      status === 'active' ||
      status === 'responding' ||
      status === 'pending';
    if (typeof agentId === 'string' && status !== 'error' && status !== 'failed' && startsTurn) {
      const priorStatus: string | undefined =
        appStore.state.agentSessions.byAgentId[agentId]?.status;
      if (priorStatus === 'error' || priorStatus === 'failed') {
        const chatAgent = appStore.state.chatState?.byAgentId[agentId];
        if (chatAgent?.error) {
          appStore.dispatch(chatErrorCleared(agentId));
        }
        if (chatAgent?.modelUnavailable) {
          appStore.dispatch(chatModelUnavailableCleared(agentId));
        }
      }
    }
  }

  // Activity reconciliation: busy-implying agent events may indicate a missed
  // `workspace:activity-changed` edge (coordinator-only workspace starting
  // before the bridge subscribed). On busy signals (status-changed with
  // isResponding/isStreaming, stream activity/status), reconcile activity to
  // agent_running if stale. On agent:idle, always refetch — the daemon knows
  // if other agents remain busy.
  if (type === 'agent:status-changed') {
    const data = (event as { data?: Record<string, unknown> }).data;
    const isBusy = data?.isResponding === true || data?.isStreaming === true;
    if (isBusy) {
      void reconcileWorkspaceActivity(workspaceId, true);
    }
  }
  if (type === 'agent:idle') {
    void reconcileWorkspaceActivity(workspaceId, false);
  }
  if (
    type === 'agent:stream:start' ||
    type === 'agent:stream:activity' ||
    type === 'agent:stream:status'
  ) {
    void reconcileWorkspaceActivity(workspaceId, true);
  }

  // Note domain events (§7 workspace-scoped) live-apply to the
  // workspace-notes slice so agent-side note writes (add_to_note etc.) show
  // up in the notes panel without a manual refresh.
  if (type === 'note:created' || type === 'note:updated' || type === 'note:deleted') {
    handleNoteEvent(event, workspaceId, type);
    return;
  }

  // Task/comment/PR domain events converge into their owning slices so the
  // task pane, inline comment thread, and workspace PR pill refresh without a
  // reload.
  if (type === 'task:created') {
    const note = event.data?.note as Omit<Note, 'content'> | undefined;
    if (note && String(note.workspaceId) === workspaceId) {
      appStore.dispatch(noteMetadataPushed(workspaceId, note));
    }
    // Retain the activity timeline entry below.
  }
  if (type === 'task:updated') {
    const data = event.data as { tasks?: WorkspaceTask[]; removedIds?: string[] };
    if (Array.isArray(data?.tasks) && Array.isArray(data?.removedIds)) {
      appStore.dispatch(workspaceTasksPushed(workspaceId, data.tasks, data.removedIds));
    }
    return;
  }
  if (type === 'workspace:task-stats-changed') {
    const data = event.data as { taskStats?: WorkspaceTaskStats };
    if (data?.taskStats) appStore.dispatch(workspaceTaskStatsPushed(workspaceId, data.taskStats));
    return;
  }
  if (type === 'task:status-changed') {
    handleTaskStatusChangedEvent(event, workspaceId);
    return;
  }
  if (type === 'task:agent-linked') {
    handleTaskAgentLinkedEvent(event, workspaceId);
    return;
  }
  if (type === 'task:agent-unlinked') {
    handleTaskAgentUnlinkedEvent(event, workspaceId);
    return;
  }
  if (type === 'comment:added') {
    handleCommentEvent(event, workspaceId, 'added');
    return;
  }
  if (type === 'comment:resolved') {
    handleCommentEvent(event, workspaceId, 'resolved');
    return;
  }
  if (type === 'pr:linked' || type === 'pr:updated' || type === 'pr:unlinked') {
    handlePrEvent(event, workspaceId, type);
    return;
  }
  if (
    type === 'gitRoot:registered' ||
    type === 'gitRoot:updated' ||
    type === 'gitRoot:unregistered'
  ) {
    void refreshWorkspacePrPoolFromGitRoot(workspaceId);
    return;
  }

  // `changes:agent-locks` (§6.5) — the daemon-computed
  // agent-lock snapshot. Self-sufficient payload, folded straight into the
  // agent-lock slice; no timeline value, so no eventReceived dispatch.
  if (type === 'changes:agent-locks') {
    handleAgentLocksEvent(event, workspaceId);
    return;
  }

  // Forward admitted payloads once. The read owner separates working files
  // from history and defers missing-detail reads until the workspace is visible.
  if (
    type.startsWith('git:') ||
    type === 'changes:git-status' ||
    type === 'changes:tracked' ||
    (type === 'workspace:updated' &&
      ['baseRef', 'baseCommitSha', 'branch'].some((key) =>
        Object.hasOwn(event.data?.changes ?? {}, key),
      ))
  ) {
    appStore.dispatch(changesEventReceived(workspaceId, type, event.data ?? {}));
  }

  // Live stream family — accumulate per-agent and grow the in-flight assistant
  // message. `agent:failed` flows through both paths: it finalizes any
  // in-flight stream AND forwards the lifecycle to `eventReceived` so the
  // session status transitions to "failed".
  const submissionAgentId = event.data?.agentId;
  if (typeof submissionAgentId === 'string') {
    if (type === 'agent:message' && event.data?.role === 'user')
      announceSubmissionDelivery(submissionAgentId, workspaceId, [
        event.data as import('$store/renderer/slices/pending-submissions/pending-submissions-types').SubmissionEvidence,
      ]);
    if (type === 'agent:idle' || type === 'agent:failed' || type === 'agent:stream:end')
      observeSubmissionLifecycle(submissionAgentId, workspaceId, false);
    if (type === 'agent:stream:start')
      observeSubmissionLifecycle(submissionAgentId, workspaceId, true);
    if (type === 'agent:idle' || type === 'agent:failed' || type === 'agent:stream:end')
      reconcileQueueAfterLifecycle(event, submissionAgentId);
  }
  if (type === 'agent:stream:start') {
    handleStreamStartEvent(event, workspaceId);
    return;
  }
  if (type === 'agent:stream:activity') {
    handleStreamActivityEvent(event, workspaceId);
    return;
  }
  if (type === 'agent:stream:chunk') {
    handleStreamChunkEvent(event, workspaceId);
    return;
  }
  if (type === 'agent:tool:call') {
    handleToolCallEvent(event, workspaceId);
    return;
  }
  if (type === 'agent:stream:status') {
    handleStreamStatusEvent(event);
    return;
  }
  if (type === 'agent:stream:end') {
    handleStreamEndEvent(event, workspaceId);
    return;
  }
  if (type === 'agent:queue:updated') {
    handleQueueUpdatedEvent(event);
    return;
  }
  if (type === 'agent:queue:processing') {
    handleQueueProcessingEvent(event);
    return;
  }
  if (type === 'agent:permission:request') {
    handlePermissionRequestEvent(event);
    // fall through to the storage dispatch below so the activity timeline
    // records the prompt alongside the slice update.
  }
  if (type === 'agent:permission:resolved') {
    handlePermissionResolvedEvent(event);
    // fall through to the storage dispatch below so the activity timeline
    // records the outcome.
  }
  if (type === 'agent:attention-requested') {
    handleAttentionRequestedEvent(event, workspaceId);
    // fall through to the storage dispatch below so the activity timeline
    // records the attention request alongside the sticky toast.
  }
  if (type === 'script:changed' || type === 'script:state' || type === 'script:output') {
    const data = (event as { data?: Record<string, unknown> }).data;
    const scriptId = typeof data?.scriptId === 'string' ? data.scriptId : '';
    if (type === 'script:changed' && data?.action === 'guest-access-revoked') {
      // This event withdraws only guest access; host readers keep their output
      // and in-flight hydration across the definition's purpose change.
      if (
        scriptId &&
        selectUsesGuestScriptScope.select(appStore.state, workspaceId) &&
        selectCanReadScriptDefinition.select(appStore.state, workspaceId, savedScriptPurpose)
      ) {
        if (typeof event.id === 'string') {
          if (seenScriptEventIds.has(event.id)) return;
          seenScriptEventIds.add(event.id);
        }
        appStore.dispatch(removeScript(workspaceId, scriptId));
      }
      return;
    }
    const definition =
      type === 'script:changed'
        ? scriptChangeSnapshot(data?.script, workspaceId, scriptId)
        : undefined;
    const cached = appStore.state.scripts?.byWorkspaceId[workspaceId]?.scripts[scriptId];
    // A removal may precede the initial list response; keep it in the read
    // journal even when the retired definition is not cached yet.
    const removedSaved =
      type === 'script:changed' && data?.action === 'removed' && data.purpose === 'saved'
        ? savedScriptPurpose
        : undefined;
    if (
      !selectCanReadScriptDefinition.select(
        appStore.state,
        workspaceId,
        removedSaved ?? definition ?? cached,
      )
    )
      return;
  }
  if ((type === 'script:changed' || type === 'script:state') && typeof event.id === 'string') {
    if (seenScriptEventIds.has(event.id)) return;
    seenScriptEventIds.add(event.id);
  }

  // Complete changes apply directly; legacy invalidations still reconcile.
  // Output feeds the live buffer and state replaces only the runtime.
  if (type === 'script:changed') {
    const data = (event as { data?: Record<string, unknown> }).data;
    if (data?.action === 'removed' && typeof data.scriptId === 'string') {
      appStore.dispatch(removeScript(workspaceId, data.scriptId));
    } else {
      const script =
        data?.action === 'created' || data?.action === 'updated'
          ? scriptChangeSnapshot(data.script, workspaceId, data.scriptId)
          : undefined;
      if (script) appStore.dispatch(scriptSnapshotReceived(workspaceId, script));
      else appStore.dispatch(refreshScripts(workspaceId));
    }
    // fall through so the activity timeline records the mutation
  }
  if (type === 'script:output') {
    handleScriptOutputEvent(event, workspaceId);
    // Chunks are noise for the activity timeline (one per PTY read); skip
    // the storage dispatch so we do not fill the 100-event cap with them.
    return;
  }
  if (type === 'script:state') {
    handleScriptStateEvent(event, workspaceId);
    // fall through to the lifecycle dispatch below
  }
  if (type === 'terminal:exit') {
    handleTerminalExitEvent(event, workspaceId);
    // fall through so the activity timeline records the exit
  }
  if (type === 'agent:failed') {
    handleAgentFailedStream(event, workspaceId);
    // fall through to the lifecycle dispatch below
  }
  // Session-mutation lifecycle (§5.5): keep the sidebar/agents index in sync
  // as new agents are created and existing ones renamed/updated mid-session.
  // Each handler falls through so `eventReceived` still records the event in
  // the activity timeline.
  if (type === 'agent:created') {
    handleAgentCreatedEvent(event, workspaceId);
  }
  if (type === 'agent:renamed') {
    handleAgentRenamedEvent(event);
  }
  if (type === 'agent:updated') {
    handleAgentUpdatedEvent(event);
  }
  // `agent:retired` / `agent:restored` (§6.5) — retire is a soft archive: the
  // row survives with `retiredAt` set, restore clears it. Both are pure
  // metadata mutations on a live row, so the same metadata-only `agent.get`
  // refresh converges `retiredAt` on the session (transcript preserved) and
  // the sidebar moves the agent into/out of the Retired bin without a
  // whole-list refetch. The retired-row count (`retiredCount`, lazy Retired bin) is
  // nudged in lockstep so the collapsed toggle stays consistent even before
  // the lazy retired-only read runs; hydration re-baselines it from the
  // daemon-served `retiredCount`. The row's `scopeCounts` bin moves the
  // opposite way (retire leaves the bin, restore re-enters it).
  // Both nudges are applied once per transition (`claimRetireTransition`): a
  // re-delivered event refreshes the row's metadata but leaves the counts alone.
  if (type === 'agent:retired' || type === 'agent:restored') {
    const retiring = type === 'agent:retired';
    const data = (event as { data?: Record<string, unknown> }).data;
    const agentId =
      typeof data?.agentId === 'string' && data.agentId.length > 0 ? data.agentId : null;
    const countsOwed =
      agentId === null || claimRetireTransition(agentId, retiring ? 'retired' : 'restored');
    if (countsOwed && agentId !== null) {
      adjustScopeCountForRetireTransition(workspaceId, agentId, retiring ? -1 : 1);
    }
    handleAgentUpdatedEvent(event);
    if (countsOwed) appStore.dispatch(adjustRetiredCount(workspaceId, retiring ? 1 : -1));
  }
  // `agent:attention-requested` (requestDiscussion / reportBlocker) — the
  // daemon persists the attention-request fields on the session and also
  // emits `agent:updated`, but re-fetch here too so the sidebar/footer
  // indicator appears even if that companion event is missed. Same
  // metadata-only refresh as handleAgentUpdatedEvent (transcript preserved).
  if (type === 'agent:attention-requested') {
    handleAgentUpdatedEvent(event);
  }
  // `agent:last-message` (§6.5, additive) — content-bearing companion of
  // every `agent:message`: applies the persisted preview projections straight
  // off the payload (ZERO follow-up RPCs). Retain the companion for People
  // previews; activity lists hide it as a separate action.
  if (type === 'agent:last-message') {
    handleAgentLastMessageEvent(event);
    if (event.data?.role === 'user') appStore.dispatch(bulkEventsReceived(workspaceId, [event]));
    return;
  }
  // The supported daemon emits agent:last-message for persisted previews,
  // and chat.subscribe owns transcript delivery. The id-only agent:message
  // is timeline evidence, never a metadata/transcript invalidation.
  // Process-queue events (§6.5): agent:process:queued sets the hint,
  // agent:process:resumed clears it, agent:process:evicted clears it. These are
  // transient UI hints and should not clutter the activity timeline, so they
  // return early rather than falling through to eventReceived.
  if (type === 'agent:process:queued') {
    handleProcessQueuedEvent(event);
    return;
  }
  if (type === 'agent:process:resumed') {
    handleProcessResumedEvent(event);
    return;
  }
  if (type === 'agent:process:evicted') {
    // Evicted means the process was parked, NOT that the agent ended (§6.5):
    // dropped from the spawn queue before resuming, or reaped by the idle TTL
    // sweep (reason "idle-ttl", intent-hq/intentd#1356) — the session row
    // survives and the next send transparently respawns it. The daemon only
    // evicts idle processes, so clear the queue hint AND any stale optimistic
    // busy flags that would otherwise render a phantom "Thinking" indicator,
    // and demote a stale RUNNING status to idle (monorepo#3040).
    const data = (event as { data?: Record<string, unknown> }).data;
    if (data && typeof data.agentId === 'string') {
      appStore.dispatch(processEvicted(data.agentId));
    }
    return;
  }

  // Storage + fan-out: every workspace-scoped event flows into
  // `workspaceEvents` (activity timeline) and, for the agent-lifecycle subset
  // (`agent:idle`, `agent:failed`, `agent:session-completed`,
  // `agent:status-changed`, `agent:session-updated`, `agent:user-message:sent`,
  // `agent:message`), through the `agentSession` reducer's
  // `canonicalFieldsFromWorkspaceEvent` path wired to the same `eventReceived`
  // action.
  appStore.dispatch(eventReceived(workspaceId, event));
}

/**
 * Event types the bridge firehose subscribes to. Kept as a module constant so
 * the initial install and the post-reconnect replay use the same filter list
 * (RESUB-1) — a divergence here would silently drop event families after a
 * daemon restart.
 */
export const DAEMON_EVENTS_SUBSCRIBE_TYPES = [
  'desktop:*',
  'agent:*',
  'hub:checkpoint',
  // `file:*` is deliberately ABSENT: system-actor watcher bursts from every
  // open workspace would otherwise reach every window. The daemon-events-saga
  // carries file events on a separate subscription scoped to the active
  // workspace (`workspaceId` + `replaceGroup`, §6.1 — monorepo#1853).
  'note:*',
  'comment:*',
  // `script:output` is deliberately ABSENT: one event per PTY read from every
  // running script would reach every window. The daemon-events-saga carries it
  // on per-workspace leases opened only while an output viewer is mounted.
  'script:changed',
  'script:state',
  // Narrowed to `terminal:exit` only (not the full `terminal:*` firehose):
  // `terminal:data` fires on every byte of terminal output and would flood
  // the 100-entry activity-timeline buffer (workspace-events-slice.ts),
  // evicting unrelated events. `terminal:exit` is the only terminal event
  // this bridge currently handles (handleTerminalExitEvent below).
  'terminal:exit',
  'settings:changed',
  // Named provider profile mutations (§5.54); global, revision-only refetch trigger.
  'providers:profiles-changed',
  // Guided provider sign-in flow transitions (§5.62); global, owner-only.
  'providers:auth-flow-changed',
  'workspace:tokenUsage-changed',
  // `workspace:context-changed` (§5.1 / §6.5) — chat-context attachment
  // list migrated off FE localStorage; the daemon emits the full new items
  // list so the FE folds it via `hydrateContextItems` in the bridge.
  'workspace:context-changed',
  // `workspace:activity-changed` (§6.5 / §10.1) — self-sufficient activity
  // state changes (idle ↔ agent_running) so the FE can update the workspace
  // entity without a refetch.
  'workspace:activity-changed',
  // `workspace:displayStatus-changed` (intent-hq/intentd#600) — BE-owned
  // current-cycle display status transitions so the sidebar grouping updates
  // without a refetch.
  'workspace:displayStatus-changed',
  // `workspace:attention-changed` (§6.5 / §9.9) — self-sufficient dismissible
  // attention flag changes so unread indicators update without a refetch.
  'workspace:attention-changed',
  // `workspace:waiting-changed` (§5.1 / §6.5) — self-sufficient orthogonal
  // waiting flag transitions so waiting indicators update without a refetch.
  'workspace:waiting-changed',
  // `workspace:scriptsRunning-changed` (§5.1 / §6.5) — self-sufficient
  // command-script flag transitions so Home's Running group updates live.
  'workspace:scriptsRunning-changed',
  // `workspace:backgroundTasksRunning-changed` (§5.1 / §6.5) — self-sufficient
  // agent background-task flag transitions, same Home Running group.
  'workspace:backgroundTasksRunning-changed',
  'workspace:updated',
  'workspace:task-stats-changed',
  'workspace:created',
  'workspace:deleted',
  // Delete grace window (§5.1 `pendingDeleteAt`): schedule/cancel events keep the hidden
  // pending row consistent across windows (monorepo#1977). The agent-side
  // counterparts are covered by the `agent:*` wildcard above.
  'workspace:delete-scheduled',
  'workspace:delete-cancelled',
  // Daemon filter is exact-match unless the pattern ends in `:*`; a bare
  // `task:ready-tasks-changed` therefore silently drops `task:status-changed`
  // and every other task family the bridge's reducers act on. Use the
  // wildcard so any future `task:*` event added on the BE reaches the FE
  // without another subscribe change.
  'task:*',
  // Taxonomy parity with the reference `WorkspaceEventType` — the daemon
  // emits `git:commit` / `git:pull` (and future `git:*` events) as workspace
  // activity, and the bridge's activity-timeline reducer already handles
  // them; without a matching subscribe filter the daemon never routes them.
  'git:*',
  'changes:git-status',
  'changes:tracked',
  // `changes:agent-locks` (§6.5) — the daemon-computed
  // agent-lock snapshot folded into the agent-lock slice; without the
  // subscribe filter the gating in FileChangesSection never engages live.
  'changes:agent-locks',
  'pr:*',
  // `gitRoot:*` (§6.5) — a submodule PR's status / merge-queue change only
  // arrives as `gitRoot:updated`; without it Home badges for root-tracked PRs
  // stay stale until the next `workspace.list` (only `displayStatus` moved).
  'gitRoot:*',
  'mcp.servers:status-changed',
  // `github:auth-changed` (§6.5) — device-flow terminal transitions and
  // `github.revoke`; global, so the connect UX converges without polling.
  'github:auth-changed',
  // `sourceControl:auth-changed` — provider-generic forge-auth transitions
  // (`{ provider, host, status }`); routes the GitLab connect UX.
  'sourceControl:auth-changed',
  // `principal:identity-changed` — the host's identity forge was re-keyed
  // (`{ principalId, identity | null }`); global, folded into the identity slice.
  'principal:identity-changed',
  // `remoteMachine:changed` — the current backend's exposed machines
  // (`{ machine }` or `{ machineId, removed: true }`); owner connections only.
  'remoteMachine:changed',
  // `cloudMachine:changed` — the E2B provider and live sandboxes; owner and members.
  'cloudMachine:changed',
  // REV-2 browser-client routing (§5.17): global logical-client transitions
  // (re-read `client.list`) and the workspace-scoped daemon tab-registry
  // change events (`{ tab, changes? }`, patched into the browser-clients
  // mirror). The `workspace:updated` subscription above already carries the
  // `browserClientId` pin delta.
  'client:updated',
  'client:connected',
  'client:disconnected',
  'browser:tab-opened',
  'browser:tab-updated',
  'browser:tab-closed',
  // Chief-workspace app-UI control events (§6.5 daemon emission) — the daemon
  // emits these when Chief agents call ws.app.ui.navigate/highlight or
  // ws.app.workspaces.open, bridged here into the FE's routing + highlight
  // systems. Without the subscription the FE never sees them.
  'app:ui-navigate',
  'app:ui-highlight',
  'app:workspace-open',
  // `presence:changed` (§5.46, multiplayer w5) — the transient who-is-here
  // roster of a member workspace, a full replacement folded into the
  // presence slice. Workspace-scoped on the daemon side, so the membership
  // gate narrows it like any other row.
  'presence:changed',
  'discussion:message',
  'discussion:reaction',
  'discussion:activity',
  'discussion:created',
  'discussion:updated',
  'discussion:deleted',
  'host:members-changed',
  'host:invites-changed',
  'host:execution-context-changed',
] as const;

export async function refreshDaemonEventsAfterReconnect(
  activeWorkspaceId: string | null,
): Promise<void> {
  agentRefreshGeneration += 1;
  const state = appStore.state as {
    scripts?: { byWorkspaceId: Record<string, unknown> };
    workspaceAgents?: {
      byWorkspaceId: Record<string, { activeAgentId?: string | null }>;
    };
  };
  // Recover missed active-list changes on reconnect for workspaces holding scripts.
  for (const workspaceId of new Set([
    ...Object.keys(state.scripts?.byWorkspaceId ?? {}),
    ...(activeWorkspaceId ? [activeWorkspaceId] : []),
  ])) {
    appStore.dispatch(refreshScripts(workspaceId));
  }
  if (activeWorkspaceId) {
    appStore.dispatch(hydrateAgentsRequested(activeWorkspaceId));
    const activeAgentId =
      state.workspaceAgents?.byWorkspaceId[activeWorkspaceId]?.activeAgentId ?? null;
    if (activeAgentId) {
      // NO transcript fetch here: the standing `chat.subscribe` registration
      // re-registers on the same reconnect signal and its fresh seq-0
      // snapshot (§7.1) IS the reconciled transcript — an eager
      // `agent.getConversation` page walk would duplicate that transfer on
      // every reconnect. Queue rows drained while the connection was down
      // never re-emit `agent:queue:updated`; reconcile the mirror from
      // `agent.getQueue` (monorepo#1749).
      void hydrateAgentQueue(activeAgentId, activeWorkspaceId);
    }
  }
  // Sharing rows converge via live `workspace:updated` membership deltas
  // only; an invite or member change during the missed-event window leaves
  // the open Share dialog and any tracked hover roster stale. One
  // invalidation per workspace holding sharing state — the share saga
  // coalesces it into one read (and one trailing read at most).
  for (const workspaceId of sharedWorkspaceIdsToRefresh()) {
    appStore.dispatch(shareMembershipChanged({ workspaceId }));
  }
  // The failure registry converges via live `agent:deleted` /
  // `agent:status-changed` events only; deletions during the missed-event
  // window leave stale entries whose toast offers Retry against a deleted
  // agent forever (monorepo#2806). Reconcile survivors against the daemon.
  await reconcileAgentFailureRegistry();
}

function sharedWorkspaceIdsToRefresh(): string[] {
  const share = (
    appStore.state as {
      workspaceShare?: {
        open?: boolean;
        workspaceId?: string | null;
        byWorkspaceId?: Record<string, unknown>;
      };
    }
  ).workspaceShare;
  const ids = new Set(Object.keys(share?.byWorkspaceId ?? {}));
  if (share?.open && share.workspaceId) ids.add(share.workspaceId);
  return [...ids];
}

/**
 * Drop failure-registry entries whose agent no longer exists on the daemon.
 * One `agent.get` point read per entry — the registry is keyed by agentId, so
 * that is one read per agent, never a whole-workspace `agent.list` frame
 * (intent#5531; the registry holds a handful of ids, so this is bounded by
 * the failures, not the workspace). An entry is dropped ONLY on the STRICT
 * structured not-found rejection (`isStructuredAgentNotFoundError`: numeric
 * `rpcCode === -32602` AND `data.code === "not-found"`, §9) — deliberately
 * NOT the lenient `isAgentNotFoundError`, whose `rpcCode` + message fallback
 * accepts errors that lost the discriminator; fine for closing a stale tab,
 * but here a match DELETES a failure entry. Any other failure keeps the entry
 * (unverifiable ≠ deleted — live events converge it later).
 * Only the exact entry snapshotted BEFORE
 * the read, still identical in the registry (the same identity-guard
 * convention as retryAgent in the toast saga), is dropped: a failure
 * recorded or replaced while the read was in flight predates nothing the
 * stale result can prove, so it is kept. Never throws, so the reconnect
 * refresh can await it safely.
 */
async function reconcileAgentFailureRegistry(): Promise<void> {
  const entries = listAgentFailureEntries();
  if (entries.length === 0) return;
  const { backendRequest } = await import('$lib/client/live/backend-transport');
  await Promise.all(
    entries.map(async (entry) => {
      const { agentId, workspaceId } = entry;
      try {
        await backendRequest('agent.get', { agentId, workspaceId });
        return;
      } catch (error) {
        if (!isStructuredAgentNotFoundError(error)) {
          logger.warn('agent.get failed during failure-registry reconciliation — keeping entry', {
            agentId,
            workspaceId,
            error,
          });
          return;
        }
      }
      // Identity guard: only drop the exact entry snapshotted before the
      // read. Removed mid-flight (live agent:deleted) → already gone;
      // replaced mid-flight (re-failure) → the fresh entry postdates the
      // read result, which proves nothing about it — keep it.
      if (getAgentFailureEntry(agentId) !== entry) return;
      logger.warn('Dropping failure entry for agent no longer on the daemon', {
        agentId,
        workspaceId,
      });
      removeAgentFailure(agentId);
    }),
  );
}

const seenNoteTaskEventIds = new Set<string>();
const seenScriptEventIds = new Set<string>();
const seenChangesEventIds = new Set<string>();

/**
 * Forget the streaming UTF-8 decoders of one workspace's scripts after its
 * live `script:output` stream stopped, so a later chunk never joins a
 * partial character from before the gap.
 */
export function resetScriptOutputDecoders(workspaceId: string): void {
  const prefix = `${workspaceId}:`;
  for (const key of [...scriptOutputDecoders.keys()]) {
    if (key.startsWith(prefix)) scriptOutputDecoders.delete(key);
  }
}

export function disposeDaemonEventsRoutingState(): void {
  seenNoteTaskEventIds.clear();
  seenScriptEventIds.clear();
  seenChangesEventIds.clear();
  agentRefreshGeneration += 1;
  streamsByAgent.clear();
  previewTurnMessageIdByAgent.clear();
  previewTurnEndedMessageIdByAgent.clear();
  scopeCountedCreatedAgentIds.clear();
  lastAppliedRetireTransitionByAgent.clear();

  for (const timer of workspaceDeleteTombstoneTimers.values()) {
    clearTimeout(timer);
  }
  workspaceDeleteTombstoneTimers.clear();
  for (const timer of agentDeleteTombstoneTimers.values()) {
    clearTimeout(timer);
  }
  agentDeleteTombstoneTimers.clear();
  scriptOutputDecoders.clear();
  aggregateFetchInFlightByWorkspace.clear();
  aggregateFetchFollowUpWantedByWorkspace.clear();
  activityFetchInFlightByWorkspace.clear();
  activityFetchFollowUpWantedByWorkspace.clear();
  missingEntityFetchInFlightByWorkspace.clear();
  missingEntityFetchFollowUpWantedByWorkspace.clear();
  gitRootPoolRefreshInFlight.clear();
  gitRootPoolRefreshFollowUp.clear();
  gitRootPoolRefreshGeneration += 1;
  prEventRevisionByWorkspace.clear();
}

/** Test-only — reset stream accumulators and debounce state. */
export function __resetDaemonEventsBridgeForTests(): void {
  disposeDaemonEventsRoutingState();
}
