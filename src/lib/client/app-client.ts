import type { WorkspaceId } from '$shared/types/branded-ids';
import type { HandOffOutcome, HandOffRequest } from '$features/resume-cost/utils/hand-off';
import type { AgentCompactOutcome } from '$features/resume-cost/resume-cost-types';
import type {
  GoalCommandOutcome,
  SetGoalOutcome,
} from '$features/conversation-goal/utils/goal-command';
import type { MoveHomeTarget, WorkspaceHome } from '$shared/types/workspace-home';
import type { MessageBlockImageReference } from '$shared/types/wire-image-block';
import type {
  CondensedGroupHeadersOptions,
  CondensedGroupHeadersPage,
  CondensedGroupMessagesOptions,
  CondensedGroupMessagesPage,
  CondensedTimelinePage,
  CondensedTimelineRequestOptions,
  CondensedTimelineStreamEvent,
} from '$shared/types/condensed-timeline';
import type { MergeQueueEntry } from '$lib/utils/merge-queue';
import type { SubmissionCorrelation } from '$shared/types/agent-message';
import type { AgentPlacement } from '$shared/types/agent-node';
import type { AgentPermissionPolicy } from '$shared/types/agent-session';
import type { BaseRefreshFailure } from '$shared/types/base-refresh-failure';
import type { SecretAnswerResult, SecretListing } from '$shared/types/secret-request-resource';
import type { RpcProposalResolution } from '$shared/types/rpc-proposal';
import type {
  ScriptArchiveFilter,
  ScriptListPage,
  ScriptArchiveResult,
  ScriptRestoreResult,
} from '$features/scripts/types';
import type {
  NativeReviewOwner,
  NativeReviewInput,
  NativeReviewRetirement,
  NativeReviewSession,
} from '$shared/types/native-review-operation';
import type {
  RepositorySelectionEdit,
  RepositorySelectionSession,
  SelectionRetirement,
} from '$shared/types/repository-selection';
import type {
  RepositoryContextRequest,
  RepositoryContextResponse,
} from '$shared/types/repository-context';
/**
 * AppClient — the single boundary the renderer uses to reach "the backend".
 *
 * Domains mirror today's Redux slices and the existing `ws.*` shape. Each
 * domain exposes async query methods returning `Promise<T>`, reactive
 * `subscribe(handler) => Unsubscribe` streams, and mutation methods returning
 * `Promise<MutationResult>`. `MockAppClient` implements this now with in-memory
 * fixtures; a future `WebSocketAppClient` implements the same contract.
 *
 * All method types are anchored to the existing slice `*-types.ts` so the seam
 * stays aligned with the live store shape.
 */
import type {
  AgentDelegatedCounts,
  AgentListScope,
  AgentMessage,
  AgentScopeCounts,
  AgentSession,
  ContentBlock,
  CreateNoteRequest,
  CreateWorkspaceRequest,
  DiffChunk,
  FileGitStatus,
  FileNode,
  GitStatus,
  Note,
  NoteVersion,
  PullRequestInfo,
  PullRequestStatus,
  QueuedMessage,
  TaskStatus,
  UpdateWorkspaceRequest,
  Workspace,
  WorkspaceDiskUsage,
  WorkspaceTask,
  WorkspaceTaskStats,
  WorkspaceCreateProposalOutcome,
} from '$shared/types';
import type { CommitInfo, TrackedChange } from '$features/file-tracking/types';
import type { WorkspaceEvent } from '$features/events/types';
import type { TokenUsage } from '$features/token-usage/token-usage-types';
import type { ContextItem } from '$features/context/types';
import type {
  TaskAgentAssociation,
  TaskAgentAssociationsByTaskKey,
} from '$store/renderer/slices/task-agent-associations/task-agent-associations-types';
import type { TerminalTab } from '$store/renderer/slices/terminals/terminals-slice';
import type {
  ScriptRuntimeState,
  ScriptWithState,
  WorkspaceScript,
} from '$store/renderer/slices/scripts/scripts-types';
import type { ScriptMode, ScriptPurpose } from '$features/scripts/types';
import type { AgentSkills, SkillInfo } from '$store/renderer/slices/skills/skills-types';
import type { AuggieModel } from '$features/auggie/auggie-models.client';
import type { ProviderCatalogResult } from '$shared/provider-catalog';
import type {
  ProviderDefaultUpdateParams,
  ProviderDefaultUpdateResult,
  ProviderProfileCreateParams,
  ProviderProfileCreateResult,
  ProviderProfileDeleteResult,
  ProviderProfileReorderParams,
  ProviderProfileReorderResult,
  ProviderProfilesListResult,
  ProviderProfileUpdateParams,
  ProviderProfileUpdateResult,
} from '$shared/provider-profiles';
import type { RecentUrl } from '$store/renderer/slices/browser/browser-types';
import type {
  BrowserActionEnvelope,
  BrowserTab,
  BrowserTabInput,
  BrowserTabListing,
  LiveClient,
  WorkspaceBrowserClient,
} from '$shared/types/browser-clients';
import type {
  McpServerConfig,
  McpServerRuntimeStatus,
} from '$store/renderer/slices/mcp-settings/mcp-settings-types';
import type { UserPreferencesState } from '$store/renderer/slices/user-preferences/user-preferences-slice';
import type { ProviderSettingsState } from '$store/renderer/slices/provider-settings/provider-settings-slice';

/**
 * The daemon-persisted subset of provider settings (`model.defaultProvider` /
 * `providers.enabled`, PROTOCOL §5.12). `activeProviderId` carries the default
 * provider — the provider leg of the default model triple (the deprecated
 * `providers.active` key is no longer read or written). The remaining
 * ProviderSettingsState fields are registry snapshots hydrated from
 * `providers.catalog`, never persisted through this seam.
 */
export type PersistedProviderSettings = Pick<ProviderSettingsState, 'enabledProviders'> & {
  activeProviderId: string;
};
import type { SingleWorkspaceSettings } from '$store/renderer/slices/workspace-settings/workspace-settings-slice';
import type { BackgroundAgentSettingsState } from '$store/renderer/slices/background-agent-settings/background-agent-settings-slice';
import type { GitHubUser } from '$features/github-auth/types';
import type { LinearIssueResult } from '$features/linear-auth/renderer/linear-auth.client';
import type { SentryIssueResult } from '$features/sentry-auth/types';
import type { ReleaseNotes } from '$store/renderer/slices/release-notes/release-notes-types';
import type { SystemStatusState } from '$store/renderer/slices/system-status/system-status-slice';
import type { AutoUpdateState } from '$store/renderer/slices/auto-update/auto-update-types';
import type { CommentV2 } from '$store/renderer/slices/comments/comments-types';
import type { AuthorType, CommentType } from '$features/comments/comment-types-v2';
import type {
  EditableText,
  RestorableSnapshot,
  FileContentEntry,
} from '$store/renderer/slices/files/files-types';

/** Disposer returned by every `subscribe()` call. */
export type Unsubscribe = () => void;

/** Reactive subscription callback invoked with the latest snapshot. */
export type SubscriptionHandler<T> = (snapshot: T) => void;

/** Uniform result for mutation methods. */
export interface MutationResult extends SubmissionCorrelation {
  success: boolean;
  error?: string;
  /**
   * `agent.sendQueuedMessageNow { mode: "steer" }` was refused with
   * `steer-unsupported`: the entry is still queued and may be sent as an interrupt.
   */
  steerUnsupported?: true;
  /**
   * Canonical id of the entity the mutation created/affected, surfaced when the
   * daemon returns one (e.g. `task.createPrerequisite` returns a WorkspaceTask
   * per Rev 2 §7.9). Additive and optional: call sites that ignore it are
   * unaffected, so it stays backward-compatible across all domains.
   */
  id?: string;
  /**
   * Authoritative note revision echoed by the daemon after a mutation that
   * rewrites a note's content (e.g. `comment.add`'s anchor insertion, #638).
   * When present, callers MUST prefer it over inferring `rev + 1` locally.
   * Additive and optional: older daemons omit it and callers fall back to the
   * inference, so merge order across FE/BE does not matter.
   */
  noteRev?: number;
  /**
   * Authoritative post-write note content echoed by `note.setContent`
   * (`newContent`). The daemon merges a full-content write against concurrent
   * edits, so the persisted text can differ from what the caller sent; when
   * present, callers MUST apply it as the local content. Additive and optional.
   */
  newContent?: string;
  /**
   * Optimistic-concurrency conflict outcome (§11.4-D): present ONLY when the
   * daemon rejected the mutation with the conflict error (numeric `-32005` AND
   * `data.code === "conflict"`). Carries the authoritative server entity
   * (`data.current`, including its advanced `rev`) so the caller can
   * reload-to-latest. Additive: success and non-conflict error paths never set
   * it, so existing call sites are unaffected. The live clients normalize
   * `current` into the domain entity (`Note` / `WorkspaceTask`) before returning.
   */
  conflict?: { current: unknown };
  /**
   * The daemon accepted the call but wrote nothing (`skipped: true`), e.g. an
   * older daemon refusing a spec rename in `note.updateMetadata`.
   */
  skipped?: { reason?: string };
  /**
   * Whole-content write refused by the truncated-read write guard (§5.2
   * "Truncated note reads"): `-32602` with `data.code === "content-base-mismatch"`.
   * Nothing was written; the caller must re-read the note rather than retry.
   */
  contentBaseMismatch?: true;
  /**
   * Queued-message surface returned by `agents.queue` (`agent.queueMessage`,
   * §5.5). Surfaced on the uniform mutation result so the queue-on-send caller
   * can seed the local `agent-queue` slice from the server snapshot without an
   * extra `agent.getQueue` round-trip. Additive and optional: other mutation
   * paths never set it.
   */
  queuedMessage?: QueuedMessage;
  /** sendQueuedMessageNow may restore the entry instead of delivering it (§5.5). */
  queued?: boolean;
  quarantined?: boolean;
  /** IDs acknowledged by an explicit queued batch send. */
  messageIds?: string[];
  /**
   * Turn-correlation id (PROTOCOL §5.5/§6.6, monorepo#1022) surfaced when the
   * daemon returns one by the seam mutations that extract it: `queueMessage`
   * (top-level result `turnId`, falling back to the echoed
   * `queuedMessage.turnId`) and `sendQueuedMessageNow` (top-level field of
   * the delivered arm ONLY — no `queuedMessage` fallback, a slot-race restore
   * is not a delivery). `agent.retry` surfaces the same id on its own
   * `{ ok, redriven?, turnId? }` result, and the chat send flow bypasses the
   * `send()` seam, so `sendMessage` does not set it. Callers key retry
   * records by it for exact lifecycle-event attribution (monorepo#1057).
   * Additive and optional: older daemons omit it and other mutation paths
   * never set it.
   */
  turnId?: string;
}

/**
 * Request shape for creating an agent through the seam (PROTOCOL §5.5). The
 * widened P2-12a wire lets the FE hand the daemon everything it needs when it
 * stops spawning agent processes locally and routes creation through
 * `agent.create` instead. All new fields are optional and additive — omitted
 * fields fall back to the pre-widening behavior.
 *
 * - `prompt` maps to the wire `behaviorPrompt` (the seam field predates the
 *   §5.5 rename; kept as `prompt` here for caller ergonomics).
 * - `name` names the session at creation instead of the auto-generated
 *   `"Agent <hex>"` fallback.
 * - `agentId` is DEPRECATED: the daemon assigns the session id and returns it
 *   on the created agent. Callers must adopt the response id before any
 *   follow-up `agent.sendMessage`; a follow-up intentd change rejects
 *   client-supplied agent ids outright.
 * - `provider` / `agentType` / `metadata` / `workspacePath` / `workspaceContext`
 *   are the widened FE-facing spawn hints — the daemon persists `provider` on
 *   the session; the rest are accepted but not yet stored (deferred).
 * - `nameExplicitlySet` marks whether the supplied `name` was chosen by the
 *   user (strict boolean on the wire). Pass `false` for generated placeholder
 *   names so the daemon leaves the session self-renameable
 *   (`ws.workspace.setAgentName`); omitted, the daemon defaults to
 *   `name`-present ⇒ explicitly set.
 */
export interface AgentCreateRequest {
  placement?: AgentPlacement;
  workspaceId: string;
  prompt?: string;
  model?: string;
  /** Reasoning effort for the session's model (Option B session field, §5.5). */
  reasoningEffort?: string;
  specialist?: string | null;
  rememberSpecialist?: boolean;
  name?: string;
  nameExplicitlySet?: boolean;
  agentId?: string;
  provider?: string;
  agentType?: string;
  metadata?: Record<string, unknown>;
  workspacePath?: string;
  workspaceContext?: Record<string, unknown>;
}

/**
 * PROTOCOL §8 permission-response outcome carried by `agent.respondPermission`.
 * `selected` picks one of the request's `options[]` by id; `cancelled` unblocks
 * the agent without choosing any option.
 */
export type PermissionOutcome =
  { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' };

/**
 * `agent.respondPermission` outcome (PROTOCOL §8). The daemon returns
 * `{ resolved: bool }` — `false` when the prompt is already gone (timed out or
 * answered elsewhere). Folded onto MutationResult so callers can check
 * `success` uniformly with the other `agent.*` arms; `resolved` is surfaced
 * only when the daemon returned a value.
 */
export interface RespondPermissionResult extends MutationResult {
  resolved?: boolean;
}

/**
 * Agent interrupted by intentd restart (wire contract in spec).
 * Returned by `agent.listInterrupted`.
 */
export interface InterruptedAgent {
  agentId: string;
  workspaceId: string;
  workspaceName: string;
  agentName: string;
  prevStatus: string;
  interruptedAt: string;
}

/**
 * Result of resolving interrupted agents (`agent.resolveInterrupted`).
 * Carries resumed/abandoned IDs plus any per-agent failures.
 */
export interface ResolveInterruptedResult {
  resumed: string[];
  abandoned: string[];
  failed: Array<{ agentId: string; error: string }>;
}

/**
 * One lightweight user-message index item (`agent.listUserMessages`, §5.5).
 * `preview` is the daemon-extracted plain text of the message,
 * server-truncated (default 300 chars); `metadata` carries the persisted
 * `messageMetadata` classification fields (`type`, `source`, `fromAgentId`,
 * `fromPrincipalId`, `queueInfo` timing) when present (omitted when absent,
 * never null) so callers can keep filtering automated rows. Older daemons
 * sent the whole metadata object; the same fields read the same way.
 */
export interface UserMessageIndexItem {
  id: string;
  preview: string;
  createdAt: string;
  metadata?: Record<string, unknown>;
}

/**
 * Result of `agents.listUserMessages`. Failures are typed instead of thrown
 * so the navigator can silently degrade to its tail-derived items:
 * `unsupported: true` marks a daemon that predates the method (-32601
 * Method not found); any other transport/daemon failure keeps
 * `unsupported: false`.
 */
export type UserMessageIndexResult =
  | {
      ok: true;
      items: UserMessageIndexItem[];
      total: number;
      /**
       * The opaque cursor for the next older page, `null` once none remain.
       * Current daemons page every read; absent only from daemons that
       * predate default paging (which return the whole index unless `limit`
       * or `nextToken` is sent), so absent means "complete".
       */
      nextToken?: string | null;
    }
  | { ok: false; unsupported: boolean; error: string };

/** Optional newest-first paging for `agents.listUserMessages` (§5.5). */
export interface UserMessageIndexPageOptions {
  /** Newest rows per page (daemon-clamped into [1, 500]). */
  limit?: number;
  /** Cursor from a previous page's `nextToken`, passed back verbatim. */
  nextToken?: string;
}

/**
 * Post-refresh linkage state returned by `pr.refresh` (PROTOCOL §5.7
 * extension). `prNumber`/`prUrl`/`prStatus` are absent when no PR is linked
 * after the refresh; `pullRequests` is always an array (possibly empty) —
 * the daemon-owned per-branch PR list.
 */
export interface PrRefreshResult {
  outcome: 'skipped' | 'unchanged' | 'linked' | 'updated' | 'unlinked';
  prNumber?: number;
  prUrl?: string;
  prStatus?: PullRequestStatus;
  pullRequests: PullRequestInfo[];
}

/**
 * Branch listing for an arbitrary repo path (`git.getBranches`, §5.6). Mirrors
 * the daemon `GitBranches` shape: `branches` is the local branch list,
 * `remoteBranches` is the remote-only list (only populated when
 * `includeRemote=true`), and `currentBranch`/`defaultBranch` carry the
 * checkout/default names.
 */
export interface GitBranchesResult {
  branches: string[];
  remoteBranches: string[];
  currentBranch: string;
  defaultBranch: string;
}

/**
 * Branch status for an arbitrary repo path (`git.branchStatus`, §5.6). Mirrors
 * the daemon `GitBranchStatus` shape: ahead/behind of the queried branch's
 * upstream (`origin/<branchName>`), the worktree's currently-checked-out branch
 * with a derived `isCurrentBranch` flag, and a porcelain dirty-tree flag.
 */
export interface GitBranchStatusResult {
  branch: string;
  currentBranch: string;
  isCurrentBranch: boolean;
  ahead: number;
  behind: number;
  hasUncommittedChanges: boolean;
}

/** `workspace.update` outcome — carries the daemon's updated workspace on success. */
export interface WorkspaceUpdateResult extends MutationResult {
  workspace?: Workspace;
}

/**
 * `workspace.create` outcome — carries the daemon's created workspace on
 * success plus, when the request included an `initialAgent`, the daemon's
 * created agent projection (`AgentLite` shape, same as the `agent.create`
 * result's `agent`). The daemon assigns the agent id; callers must adopt
 * `initialAgent.id` instead of pre-minting one.
 */
export interface WorkspaceCreateResult extends MutationResult {
  workspace?: Workspace;
  initialAgent?: { id: string } & Record<string, unknown>;
  /** Summary of an imported initial session (`workspaceCreateAtomic: 1`). */
  importedSession?: import('$shared/types').WorkspaceCreateImportedSession;
  /** The daemon's handling of the request's `origin` (PROTOCOL §5.1). */
  proposalOrigin?: WorkspaceCreateProposalOutcome;
  /**
   * Machine-readable code for a failed create, surfaced from the transport
   * error's `data.code`. Only daemon-authored codes (e.g.
   * `"base-ref-unresolvable"` when the base ref cannot be resolved,
   * monorepo#761) are a stable contract (PROTOCOL §9); when the daemon sends
   * no explicit code, the FE transport bridge fills in a mapped string code
   * (`"INVALID_PARAMS"`, `"TRANSPORT_ERROR"`, ...) instead. Consumers must
   * exact-match the daemon codes they understand and never key behavior off
   * the bridge-mapped values.
   */
  errorCode?: string;
  /** Set with `errorCode: "launch-failed"`: the workspace was created anyway. */
  launchFailure?: WorkspaceCreateLaunchFailure;
  /** Set with `errorCode: "base-refresh-failed"` (PROTOCOL §9.2): the base fetch failed. */
  baseRefreshFailure?: BaseRefreshFailure;
}

/**
 * A `workspace.create` whose remote initial agent failed to start after the
 * workspace committed (PROTOCOL nodes.md "Placement subset", `launch-failed`):
 * `data.workspaceId`, `data.launch.agentId` and `data.cause.message`.
 */
export interface WorkspaceCreateLaunchFailure {
  workspaceId: string;
  agentId?: string;
  cause?: string;
  /** Kept workspace returned directly by daemons with `workspaceCreateAtomic: 1`. */
  workspace?: Workspace;
  /** Kept initial agent projection returned directly by daemons with `workspaceCreateAtomic: 1`. */
  initialAgent?: { id: string } & Record<string, unknown>;
}

/**
 * Result of the on-demand `workspace.diskUsage` poll (PROTOCOL §5.1).
 * `diskUsage` is omitted until the daemon's first walk completes and for
 * rows without a daemon-managed directory; `refreshing: true` means a
 * background walk is in flight so callers may poll again shortly.
 */
export interface WorkspaceDiskUsageResult {
  diskUsage?: WorkspaceDiskUsage;
  refreshing: boolean;
}

/**
 * `workspace.delete` outcome (§5.1). When the request carried
 * `undoDelayMs > 0` the daemon registers an in-memory pending deletion
 * (the daemon-owned delete grace window) and returns
 * `{ success: true, scheduled: true, deleteAt }` — `deleteAt` is the ISO
 * commit deadline. An immediate delete (no `undoDelayMs`) keeps the plain
 * `{ success: true }` shape, so both fields are additive and optional.
 */
export interface WorkspaceDeleteResult extends MutationResult {
  scheduled?: boolean;
  deleteAt?: string;
}

/**
 * `workspace.cancelDelete` outcome (§5.1, delete grace window). The daemon
 * returns `{ cancelled: bool }` — `false` when nothing is pending (already
 * committed, or never scheduled): a non-error, race-safe outcome. Folded onto
 * MutationResult so transport failures surface uniformly via `success`.
 */
export interface WorkspaceCancelDeleteResult extends MutationResult {
  cancelled?: boolean;
}

/** `workspace.retire` outcome (PROTOCOL §5.1 Retired workspaces). */
export interface WorkspaceRetireResult extends MutationResult {
  /** The refreshed retired row on success. */
  workspace?: Workspace;
  /** Daemon error discriminator, e.g. `"retire-unsupported"` or `"not-found"`. */
  errorCode?: string;
  /** The daemon's whole `error.data`, as sent, when it carries a `code`. */
  errorData?: Record<string, unknown>;
}

export type RepositoryContextUpdate =
  | { type: 'received'; response: RepositoryContextResponse }
  | { type: 'unavailable' | 'retired'; request: RepositoryContextRequest };

/** One `workspace.findByPullRequest` row (PROTOCOL §5.1 "Pull request workspace lookup"). */
export interface PullRequestWorkspace {
  id: WorkspaceId;
  title: string;
  archived: boolean;
  /** RFC 3339 time the daemon first linked this workspace to the PR. */
  linkedAt: string;
}

export interface WorkspacesClient {
  beginNativeReview(
    owner: NativeReviewOwner,
    input: NativeReviewInput,
    handler: (kind: NativeReviewRetirement) => void,
  ): Promise<NativeReviewSession>;
  beginRepositorySelectionEdit(
    request: RepositorySelectionEdit,
    handler: (kind: SelectionRetirement) => void,
  ): Promise<RepositorySelectionSession>;
  /** One inventory read, retaining its resource until retirement or unsubscribe. */
  observeRepositoryContext(
    request: RepositoryContextRequest,
    handler: (update: RepositoryContextUpdate) => void,
  ): Promise<Unsubscribe>;
  /** Retired rows are returned only with `includeRetired: true` (strict opt-in, §5.1). */
  list(options?: { includeArchived?: boolean; includeRetired?: boolean }): Promise<Workspace[]>;
  /**
   * Workspaces linked to a pull-request URL (`workspace.findByPullRequest`,
   * §5.1), most recently linked first, archived included. Callers must gate on
   * the `prWorkspaceLookup: 1` server capability. Rejects on transport errors
   * and on a malformed result.
   */
  findByPullRequest(url: string): Promise<PullRequestWorkspace[]>;
  get(id: string): Promise<Workspace | null>;
  /**
   * Open a workspace by id (route loader entry point). Returns the matching
   * workspace, or `null` when it cannot be resolved. The daemon exposes no
   * separate `workspace.open` RPC today — implementations resolve the workspace
   * via `workspace.get` and let the daemon own any side effects (watchers,
   * monitoring) that the legacy main-process handler used to start.
   */
  open(id: string): Promise<Workspace | null>;
  /**
   * Create a workspace (`workspace.create`, §5.1). The daemon returns
   * `{ workspace }` — surfaced as `workspace` so the legacy `workspace:create`
   * bridge can hand callers the created entity without a follow-up read.
   */
  create(request: CreateWorkspaceRequest): Promise<WorkspaceCreateResult>;
  /**
   * Update workspace fields (`workspace.update`, §5.1). The FE request `id`
   * maps to the wire `workspaceId`. On success the daemon's authoritative
   * updated `Workspace` is surfaced as `workspace` so callers can upsert it
   * without a follow-up `workspace.get`.
   */
  update(request: UpdateWorkspaceRequest): Promise<WorkspaceUpdateResult>;
  /**
   * Delete a workspace (`workspace.delete`, §5.1). Optional
   * `options.undoDelayMs > 0` requests the daemon-owned delete grace window:
   * the daemon schedules the commit at `now + undoDelayMs`
   * and returns `{ success: true, scheduled: true, deleteAt }`; the FE cancels
   * it via `cancelDelete`. Omitted/0 keeps the immediate-delete behavior.
   */
  delete(id: string, options?: { undoDelayMs?: number }): Promise<WorkspaceDeleteResult>;
  /**
   * Cancel a pending grace-window deletion (`workspace.cancelDelete`, §5.1).
   * `{ cancelled: false }` means nothing was pending (already committed, or
   * never scheduled) — a non-error, race-safe outcome.
   */
  cancelDelete(id: string): Promise<WorkspaceCancelDeleteResult>;
  /** Archive a workspace (`workspace.archive`, §5.1). */
  archive(id: string): Promise<MutationResult>;
  /** Unarchive a workspace (`workspace.unarchive`, §5.1) — the archive-undo path. */
  unarchive(id: string): Promise<MutationResult>;
  /**
   * Retire a workspace (`workspace.retire`, §5.1): deletes its folder on disk
   * while every database row stays readable. Unarchive revives it as a fresh
   * blank workspace.
   */
  retire(id: string): Promise<WorkspaceRetireResult>;
  /**
   * Mark a workspace seen (`workspace.markSeen`, §5.1) — clears the unread
   * `attention` flag only (unlike `workspace.dismissAttention`, which also
   * clears `review_required`). The daemon returns `{ workspace }` and emits
   * `workspace:attention-changed`, which drives the reactive UI clear.
   */
  markSeen(id: string): Promise<MutationResult>;
  setActive(id: string): Promise<MutationResult>;
  recentViews(): Promise<Record<string, number>>;
  /**
   * `workspace.getTokenUsage` (PROTOCOL §5.23): the daemon-owned usage rollup
   * for one workspace (the scan job itself is daemon-internal). Returns `null`
   * when the workspace is unknown. Updated rollups are pushed via the
   * `workspace:tokenUsage-changed` event (§6.5).
   */
  getTokenUsage(workspaceId: string): Promise<TokenUsage | null>;
  /**
   * `workspace.diskUsage` (PROTOCOL §5.1): on-demand cached footprint of the
   * workspace's daemon-managed directory — `{ diskUsage?, refreshing }`.
   * Never populated on list/get rows (monorepo#1396); clients fetch it here
   * when needed. Returns `null` when the daemon predates the method
   * (-32601 METHOD_NOT_FOUND) so callers can fall back gracefully.
   */
  diskUsage(workspaceId: string): Promise<WorkspaceDiskUsageResult | null>;
  /**
   * `workspace.getContext` (PROTOCOL §5.1): the daemon-owned chat-context
   * attachment list for one workspace (notes, linear / github / sentry issues,
   * browser URLs — the `ContextItem` union). Returns the items in the order
   * the daemon persists them, or an empty array when the workspace has none.
   * Updates are pushed via the `workspace:context-changed` event (§6.5).
   */
  getContext(workspaceId: string): Promise<ContextItem[]>;
  /**
   * `workspace.updateContext` (PROTOCOL §5.1): full-list replacement of the
   * workspace's chat-context items. The daemon returns the persisted list
   * verbatim so callers can reconcile without a follow-up `getContext`, and
   * emits a self-sufficient `workspace:context-changed { workspaceId, items }`
   * that the bridge folds into the context slice.
   */
  updateContext(workspaceId: string, items: ContextItem[]): Promise<ContextItem[]>;
  /**
   * `workspace.getBrowserClient` (REV-2, PROTOCOL §5.1): the workspace's
   * effective browser client — the persisted pin (`clientId` + `source:
   * "workspace"`, else `source: "default"`) plus `resolved`, the client an
   * agent `browser.exec` would reach right now (`null` when none).
   */
  getBrowserClient(workspaceId: string): Promise<WorkspaceBrowserClient>;
  /**
   * `workspace.setBrowserClient` (REV-2, PROTOCOL §5.1): persist (`clientId`)
   * or clear (`null`) the per-workspace browser-client pin. The daemon emits
   * `workspace:updated { changes: { browserClientId } }` and echoes the
   * `getBrowserClient` shape.
   */
  setBrowserClient(workspaceId: string, clientId: string | null): Promise<WorkspaceBrowserClient>;
  /**
   * `workspace.setHome` (PROTOCOL `methods/nodes.md` → "Moving the home"):
   * start moving the workspace's home to `to`. Resolves with the home in
   * `state: "moving"`; the move ends with `workspace:updated { changes: { home } }`.
   * Rejects with the backend's error (`data.code` names documented refusals).
   */
  setHome(workspaceId: string, to: MoveHomeTarget): Promise<WorkspaceHome>;
  subscribe(handler: SubscriptionHandler<Workspace[]>): Unsubscribe;
}

/**
 * Image content block attached to a message (PROTOCOL §5.5). Two arms,
 * exactly one of `data` / `attachmentId` per block (monorepo#3338):
 * inline `{ type: "image", data, mimeType }` carries base64 bytes; the
 * attachment-registry reference `{ type: "image", attachmentId, mimeType? }`
 * carries the UUID of a placed attachment (`file.placeAttachment` /
 * `file.attachmentUpload.*`) and the daemon resolves the bytes server-side.
 * Shared shape for the optional `imageBlocks` param on `agents.queue`.
 */
export interface ImageBlock {
  type: 'image';
  /** Base64 image bytes (inline arm). */
  data?: string;
  mimeType?: string;
  /** Attachment-registry UUID (reference arm — no bytes on the wire). */
  attachmentId?: string;
}

/**
 * One capped `agent.getMessageBlock` read (PROTOCOL §5.5 "Capped and paged
 * block reads", `messageBlockPages: 1`). `truncated: false` means `block` is
 * the complete stored block. Otherwise `block` is cut: a paged body
 * (`field`) is a string slice of its body text (`encoding`), an over-cap
 * image has no `data` (`dataTruncated` + `dataBytes`), and an unfittable
 * block keeps only `id` and `type`. `totalBytes` is the full body text size.
 */
export interface MessageBlockPage {
  block: ContentBlock;
  truncated: boolean;
  field: string | null;
  encoding: 'text' | 'json' | null;
  totalBytes: number | null;
  nextOffset: number | null;
}

/**
 * Attachment-reference file block attached to a message (PROTOCOL §5.5:
 * `{ type: "file", attachmentId, fileName, mimeType?, size? }`). Carries the
 * attachment-registry UUID plus chip-rendering metadata — never bytes or
 * paths. Shared shape for the optional `fileBlocks` param on `agents.queue`.
 */
export interface FileBlock {
  type: 'file';
  attachmentId: string;
  fileName: string;
  mimeType?: string;
  size?: number;
}

/**
 * `agent.delete` outcome (§5.5). When the request carried `undoDelayMs > 0`
 * the daemon registers an in-memory pending deletion (the daemon-owned delete
 * grace window) and returns `{ success: true, scheduled: true, deleteAt }` —
 * `deleteAt` is the ISO commit deadline. An immediate delete (no
 * `undoDelayMs`) keeps the plain `{ success: true }` shape, so both fields
 * are additive and optional.
 */
export interface AgentDeleteResult extends MutationResult {
  scheduled?: boolean;
  deleteAt?: string;
  /**
   * The daemon refused the delete with `-32003 Forbidden` (a collaborator
   * connection): not transient, so the caller renders a not-permitted sentence
   * instead of the raw transport message.
   */
  forbidden?: boolean;
}

/**
 * `agent.cancelDelete` outcome (§5.5, delete grace window). The daemon
 * returns `{ cancelled: bool }` — `false` when nothing is pending (already
 * committed, or never scheduled): a non-error, race-safe outcome. Folded onto
 * MutationResult so transport failures surface uniformly via `success`.
 */
export interface AgentCancelDeleteResult extends MutationResult {
  cancelled?: boolean;
}

/**
 * `agent.list` read options (§5.5). `retiredOnly` and a bin `scope` are
 * mutually exclusive daemon-side (retired sessions are their own bin).
 */
export interface AgentListOptions {
  retiredOnly?: boolean;
  /** Row scope (intent-hq/intent#5383): one bin of the non-retired sessions; `all` / absent is the default read. */
  scope?: AgentListScope;
  /**
   * Narrows a `scope: "delegated"` read to that parent's DIRECT sub-agents
   * (§5.5; the daemon rejects it with any other scope).
   */
  parentAgentId?: string;
  /**
   * Narrows a `scope: "delegated"` read to the ORPHANED delegated rows —
   * those whose parent is no longer a non-retired session of the workspace
   * (§5.5; the daemon rejects it with any other scope or alongside
   * `parentAgentId`). Older daemons ignore it, so callers gate on
   * `delegatedCounts.orphaned` presence.
   */
  orphanedOnly?: boolean;
}

export interface AgentListResult {
  agents: AgentSession[];
  retiredCount: number;
  /**
   * Per-bin counts (`scopeCounts`, §5.5 row scope) — present only when the
   * daemon serves them. An older daemon ignores `scope` and answers the
   * default (all-rows) read without this field.
   */
  scopeCounts?: AgentScopeCounts;
  /**
   * Per-parent delegated counts (`delegatedCounts`, §5.5) — present only when
   * the daemon serves them; workspace-wide even on a narrowed read.
   */
  delegatedCounts?: AgentDelegatedCounts;
}

export type AgentRetireResult =
  { success: true; retiredAt: string; alreadyRetired?: true } | { success: false; error: string };

export interface AgentsClient {
  /**
   * Agents of one workspace (`agent.list`, §5.5). Soft-retired sessions
   * (`retiredAt` set) are excluded from the default read daemon-side;
   * `options.retiredOnly: true` serves ONLY retired rows, each
   * carrying the presence-detected `retiredAt` ISO timestamp. `options.scope`
   * narrows the read to one bin of the non-retired sessions (§5.5 row scope).
   * Flags only ride the wire when supplied so the default read carries none.
   */
  list(workspaceId: string, options?: AgentListOptions): Promise<AgentSession[]>;
  /**
   * Same read as `list` plus response metadata: `retiredCount` (§5.5 soft retire) is the
   * number of soft-retired sessions in the workspace, served on every
   * `agent.list` variant (defaults to 0 if the field is absent); `scopeCounts`
   * is the per-bin count triple, absent on daemons predating `scope`.
   */
  listWithMeta(workspaceId: string, options?: AgentListOptions): Promise<AgentListResult>;
  get(agentId: string, workspaceId?: string): Promise<AgentSession | null>;
  /**
   * One page of an agent's retained transcript (`agent.getConversation`, §5.5).
   * Returns AgentMessage-granular messages (role/turn structure preserved) — the
   * source the conversation UI hydrates from, unlike `chat.history` (flattened
   * blocks). `limit` clamps to `[1,200]` (daemon default 50); the first page is
   * the newest slice. `nextToken` is opaque and walks backward to older pages
   * (`null` once the oldest message has been returned). Callers that want the
   * full transcript must page until `nextToken` is null.
   *
   * Seek (§5.5 `aroundMessageId`, additive): when given, it takes precedence
   * over any token and resolves to the page CONTAINING that message (an
   * unknown id is rejected daemon-side with -32602). Seek pages additionally
   * carry `prevToken` — an opaque FORWARD cursor toward the live tail (pass
   * it back as the `pageToken` input to fetch the next newer page); it is
   * normalized to `null` on legacy backward pages, which never carry the key.
   *
   * Ordinal seek (§5.5 `aroundIndex`, additive): the page containing the
   * 0-based ordinal from the OLDEST message. Out-of-range values clamp
   * daemon-side into `[0, totalMessages - 1]` (client estimates are
   * approximate); negatives and supplying both seek params are rejected
   * with -32602. Same dual-cursor page shape as `aroundMessageId`. Daemons
   * predating the param reject it with -32602 (`INVALID_PARAMS`) — callers
   * needing old-daemon compatibility must handle that rejection.
   */
  getConversation(
    agentId: string,
    limit?: number,
    pageToken?: string,
    aroundMessageId?: string,
    aroundIndex?: number,
    workspaceId?: string,
  ): Promise<{
    messages: AgentMessage[];
    truncated: boolean;
    totalMessages: number;
    nextToken: string | null;
    prevToken: string | null;
  }>;
  /**
   * Daemon-projected condensed timeline page (`agent.getCondensedTimeline`, §5.5;
   * gated by `server.capabilities.condensedTimeline === 1`).
   */
  getCondensedTimeline(
    agentId: string,
    options?: CondensedTimelineRequestOptions,
  ): Promise<CondensedTimelinePage>;
  /**
   * Level-1 headers for a collapsed `updates` stub (`agent.getCondensedGroup`,
   * `detail: "headers"`, §5.5; gated by `condensedTimeline === 1`).
   */
  getCondensedGroupHeaders(
    agentId: string,
    startSeq: number,
    endSeq: number,
    options?: CondensedGroupHeadersOptions,
  ): Promise<CondensedGroupHeadersPage>;
  /**
   * Level-2 messages for an update section, `omittedActivity`, or `omittedMessages`
   * range (`agent.getCondensedGroup`, `detail: "messages"`, §5.5; gated by
   * `condensedTimeline === 1`).
   */
  getCondensedGroupMessages(
    agentId: string,
    startSeq: number,
    endSeq: number,
    options?: CondensedGroupMessagesOptions,
  ): Promise<CondensedGroupMessagesPage>;
  /**
   * One FULL content block of one persisted message, by block id
   * (`agent.getMessageBlock`, §5.5) — the on-demand counterpart of the
   * slim conversation projection: a client holding a `*Truncated` slim block
   * fetches the complete body here. Block identity matches the served
   * conversation byte-for-byte (persisted assistant ids and serve-time
   * synthetic `{messageId}:{index}` ids both resolve), and the returned block
   * is the full, unprojected body — no `*Truncated`/`*Bytes` flags, images
   * carry the original `data`, never the thumbnail. Unknown message/block ids
   * reject with `-32602`; errors propagate as rejections.
   */
  getMessageBlock(
    agentId: string,
    messageId: string,
    blockId: string,
    workspaceId?: string,
  ): Promise<ContentBlock>;
  /**
   * The capped `agent.getMessageBlock` read with its page fields (PROTOCOL
   * §5.5 "Capped and paged block reads"). Call only when the daemon
   * advertises `server.capabilities.messageBlockPages === 1`. Without
   * `offset` it reads the first page (default 480,000-byte cap); `offset`
   * (a previous page's `nextOffset`) reads the next slice of a paged text
   * body. Errors propagate as rejections.
   */
  getMessageBlockPage(
    agentId: string,
    messageId: string,
    blockId: string,
    workspaceId?: string,
    offset?: number,
  ): Promise<MessageBlockPage>;
  /**
   * The user-message index of one agent (`agent.listUserMessages`, §5.5):
   * **user-role** messages as lightweight `{ id, preview, createdAt,
   * metadata? }` items, oldest→newest. Without `page` the whole index is
   * returned (the navigator filter needs the whole set client-side); with
   * `page.limit` / `page.nextToken` only the newest rows older than the
   * cursor are read and the result carries `nextToken`.
   * `previewChars` bounds the preview length (daemon default 300,
   * server-clamped into [1, 2000]). Never rejects: an old daemon lacking the
   * method surfaces as `{ ok: false, unsupported: true }` and any other
   * transport/daemon failure as `{ ok: false, unsupported: false, error }`,
   * so callers can ignore the failure and fall back to tail-derived items.
   */
  listUserMessages(
    agentId: string,
    previewChars?: number,
    workspaceId?: string,
    page?: UserMessageIndexPageOptions,
  ): Promise<UserMessageIndexResult>;
  /**
   * Create an agent session (`agent.create`, §5.5). The daemon returns the
   * full `AgentLite` projection of the newly persisted session (widened in
   * P2-12a from the earlier `{id, name}` snippet), which this method
   * normalizes into the renderer `AgentSession` shape and returns directly so
   * callers can upsert into the store without a follow-up `agent.get`.
   * Transport / daemon errors propagate as rejections.
   */
  create(request: AgentCreateRequest): Promise<AgentSession>;
  send(agentId: string, message: string, workspaceId?: string): Promise<MutationResult>;
  /**
   * Edit a past **user** message and regenerate from that point
   * (`agent.editAndRegenerate`, §5.5 catalog-parity extension). The daemon
   * validates `messageId` first (unknown / non-user ids reject with `-32602`,
   * transcript untouched), stops any in-flight turn, optionally switches the
   * session model, truncates the transcript to just BEFORE the edited message
   * (destructive — emits `agent:updated` with `{ truncatedCount,
   * remainingCount }`), and sends `content` as a fresh user message (normal
   * `agent:message` / `agent:stream:*` events follow). Transport / daemon
   * errors fold into `{ success: false, error }`.
   */
  editAndRegenerate(params: {
    agentId: string;
    workspaceId: string;
    messageId: string;
    content: string;
    model?: string;
    /** Block references need `messageBlockPages: 1` (see MessageBlockImageReference). */
    imageBlocks?: Array<ImageBlock | MessageBlockImageReference>;
    fileBlocks?: FileBlock[];
  }): Promise<MutationResult>;
  /**
   * Queue a message behind the agent's in-flight turn (`agent.queueMessage`,
   * §5.5). Optional `imageBlocks` / `fileBlocks` / `messageMetadata` are only
   * forwarded when supplied so queued attachments and the Q&A wizard's answer
   * tag survive queue-on-send. The daemon returns
   * `{ success, queuedMessage, turnId }`, surfaced as `queuedMessage` /
   * `turnId` on the MutationResult (the entry's turn-correlation id,
   * monorepo#1057 — falls back to `queuedMessage.turnId` when the top-level
   * field is absent). Transport / daemon errors fold into
   * `{ success: false, error }` — this method never throws.
   */
  queue(
    agentId: string,
    message: string,
    options?: {
      workspaceId?: string;
      /** Canonical submission identity, distinct from appMessageId. */
      messageId?: string;
      imageBlocks?: ImageBlock[];
      fileBlocks?: FileBlock[];
      messageMetadata?: Record<string, unknown>;
    },
  ): Promise<MutationResult>;
  /**
   * Edit a queued message in place (`agent.editQueuedMessage`, §5.5). The
   * daemon returns `{ success, queuedMessage }` (QueuedMessage shape as
   * `agent.queueMessage`), surfaced as `queuedMessage` on the MutationResult.
   * The optional `editing` flag (STAB-27) holds the message in the queue while
   * the user edits it (the daemon skips held entries during drain); it is only
   * forwarded when the caller supplies it. Transport / daemon errors fold into
   * `{ success: false, error }` — this method never throws.
   */
  editQueued(
    agentId: string,
    messageId: string,
    content: string,
    editing?: boolean,
    workspaceId?: string,
  ): Promise<MutationResult>;
  /**
   * Send a queued message immediately (`agent.sendQueuedMessageNow`, §5.5):
   * the daemon atomically dequeues the persisted entry and delivers its
   * content as an interrupt send — there is no client-side remove-then-send
   * window. Responds `{ success, queued: false, messageId }` on delivery; if
   * the send slot is unavailable (turn startup race) the daemon restores the
   * entry at the queue FRONT and responds `{ success: true, queued: true }` —
   * not delivered now, and the re-add reconciles via `agent:queue:updated`.
   * NOT idempotent: a missing entry (already drained/removed) rejects with
   * `-32602`, folded into `{ success: false, error }` like the other
   * mutations. The delivered arm carries `turnId` (the entry's preserved
   * turn-correlation id, §5.5). Admitted sends also emit `agent:queue:processing`
   * with the complete consumed entries; the response is a legacy promotion fallback,
   * surfaced on the MutationResult (monorepo#1057).
   */
  sendQueuedNow(params: {
    agentId: string;
    workspaceId: string;
    messageId: string;
    /** `"steer"` delivers under the steer rules (`agentSteer: 1`); omitted interrupts. */
    mode?: 'steer';
  }): Promise<MutationResult>;
  /** Send exactly the selected ready entries together in one interrupt turn. */
  sendQueuedMessagesNow(params: {
    agentId: string;
    workspaceId: string;
    messageIds: string[];
  }): Promise<MutationResult>;
  /**
   * Read the agent's persisted message queue (`agent.getQueue`, §5.5/§6.6).
   * Returns the daemon's `queue` array (QueuedMessage =
   * `{ id, content, queuedAt, position, imageBlocks?, fileBlocks?,
   * messageMetadata? }`) verbatim; `[]` when the queue is empty. Transport /
   * daemon errors propagate as rejections, like the other reads.
   */
  getQueue(agentId: string, workspaceId?: string): Promise<QueuedMessage[]>;
  /**
   * Remove a queued message (`agent.removeQueuedMessage`, §5.5). The daemon is
   * **idempotent** — it always returns `{ success: true }` even when the queue
   * is empty or the messageId is unknown — so callers MUST treat any thrown
   * error as a transport failure, never as a "not found" that should roll the
   * optimistic delete back. Emits `agent:queue:updated` (§6.5) only when the
   * queue actually changed.
   */
  removeQueued(agentId: string, messageId: string, workspaceId?: string): Promise<MutationResult>;
  /**
   * Cancel the agent's in-flight stream (`agent.stop`, §5.5). The response is
   * just an ack (`{ success: true }`); the daemon cancels the current turn
   * and emits the terminal `agent:stream:end` (§7), which is the signal that
   * converges the FE streaming state.
   */
  stop(agentId: string, workspaceId?: string): Promise<MutationResult>;
  /**
   * Cancel the agent's completion watches / delegation groups
   * (`agent.cancelSubscriptions`, §5.5). Unscoped (neither optional param)
   * cancels EVERYTHING the agent registered — all completion watches, all
   * delegation groups it parents, and all event subscriptions — and is
   * idempotent. Scoped: `subscriptionId` cancels exactly that completion
   * watch; `groupId` cancels that delegation group plus its grouped watches;
   * both may be combined (all-or-nothing — an unknown id rejects with
   * `-32602` before anything is removed, folded into
   * `{ success: false, error }`). Each scoped removal publishes the standard
   * `agent:subscriptions-changed` snapshot (§6.5), which drives the FE
   * refetch path — callers never hand-roll list mutation.
   */
  cancelSubscriptions(params: {
    agentId: string;
    workspaceId: string;
    subscriptionId?: string;
    groupId?: string;
  }): Promise<MutationResult>;
  /**
   * Dismiss the pending Agent Q&A question set (`agent.dismissQuestions`,
   * §5.5). The daemon persists `dismissedQuestionsMessageId` (the id of the
   * question-bearing assistant message) in session metadata — so the
   * dismissal survives reload — and emits `agent:updated`, which clears the
   * pending question set so the sticky wizard hides everywhere. Idempotent:
   * re-dismissing the same message succeeds. A nonexistent agent or a
   * workspace mismatch rejects (folded into `{ success: false, error }`).
   */
  dismissQuestions(params: {
    agentId: string;
    workspaceId: string;
    messageId: string;
  }): Promise<MutationResult>;
  /**
   * Names of one agent's memory-held secrets and its pending / answered
   * secret requests (`secret.list`, PROTOCOL §5.56). Never returns values.
   * `null` when the read fails.
   */
  secretList(params: { workspaceId: string; agentId: string }): Promise<SecretListing | null>;
  /**
   * Answer a pending secret request with its value (`secret.provide`,
   * §5.56). The value goes straight to the daemon, which holds it in memory
   * for the requesting agent only; callers must not store, log or echo it.
   */
  secretProvide(params: {
    workspaceId: string;
    requestId: string;
    value: string;
  }): Promise<SecretAnswerResult>;
  /** Decline a pending secret request (`secret.dismiss`, §5.56). */
  secretDismiss(params: { workspaceId: string; requestId: string }): Promise<SecretAnswerResult>;
  /**
   * Resolve one pending proposal (`agent.resolveProposal`, §5.5). The daemon
   * removes `proposalId` from the session-metadata `pendingProposals` set,
   * persists the resolution outcome, emits `agent:updated`, and delivers a
   * system-origin notice to the model for BOTH outcomes (applied/dismissed;
   * `detail` rides the applied notice, e.g. the created workspace id).
   * Idempotent on re-resolution. The Apply itself stays FE-driven — this
   * records the outcome and notifies. A nonexistent agent or a workspace
   * mismatch rejects (folded into `{ success: false, error }`).
   */
  resolveProposal(params: {
    agentId: string;
    workspaceId: string;
    proposalId: string;
    outcome: 'applied' | 'dismissed';
    detail?: string;
  }): Promise<MutationResult>;
  /**
   * Approve (the daemon runs the held calls in order) or reject an Assistant
   * `rpc-call` proposal (`agent.resolveRpcProposal`, §5.5). Owner only.
   */
  resolveRpcProposal(params: {
    agentId: string;
    workspaceId: string;
    proposalId: string;
    decision: 'approve' | 'reject';
  }): Promise<RpcProposalResolution>;
  /**
   * Advance the per-conversation seen marker (`agent.markSeen`, §5.5). The
   * daemon persists `lastSeenMessageId` in session metadata — served on
   * `AgentLite` and converging via `agent:updated`. The wire ack carries
   * `{ success: true, lastSeenMessageId }`, but this seam folds it into a
   * plain `MutationResult` — callers read the advanced marker from session
   * metadata, not from this result. Fired fire-and-forget by the viewport
   * trigger while the user is viewing the conversation at-bottom; callers
   * never await it for UI flow. A nonexistent agent or a workspace mismatch
   * rejects (folded into `{ success: false, error }`).
   */
  markSeen(params: {
    agentId: string;
    workspaceId: string;
    messageId: string;
  }): Promise<MutationResult>;
  /**
   * Set or clear the session-level reasoning effort (`agent.update`, §5.5 —
   * the partial-mutation writer; `reasoningEffort` joins the `changes`
   * whitelist with the Option B session field). A string sets the level, an
   * explicit `null` clears it back to the provider default. The daemon
   * persists the field (survives restarts), applies it on the next prompt
   * send, and emits `agent:updated` so other windows converge. Transport /
   * daemon errors fold into `{ success: false, error }`.
   */
  setReasoningEffort(params: {
    agentId: string;
    workspaceId: string;
    reasoningEffort: string | null;
  }): Promise<MutationResult>;
  /**
   * Set or clear the daemon-owned per-agent notification mute
   * (`agent.update { changes: { notificationsMuted } }`, §5.5). The daemon
   * persists the flag, serves it on `AgentLite.notificationsMuted`, and emits
   * `agent:updated` so every client converges. Transport / daemon errors
   * fold into `{ success: false, error }`.
   */
  setNotificationsMuted(params: {
    agentId: string;
    workspaceId: string;
    notificationsMuted: boolean;
  }): Promise<MutationResult>;
  /**
   * Pin or unpin an agent in the sidebar (`agent.update { changes: { pinned } }`,
   * §5.5). The daemon persists the flag without advancing `updatedAt`, serves
   * it on `AgentLite.pinned`, and emits `agent:updated`. Transport / daemon
   * errors fold into `{ success: false, error }`.
   */
  setPinned(params: {
    agentId: string;
    workspaceId: string;
    pinned: boolean;
  }): Promise<MutationResult>;
  /**
   * Send a `/goal` command (`agent.sendMessage` with `interpretCommands: true`;
   * PROTOCOL `methods/agents.md` "Conversation goal"). Only plain text rides
   * the request: no ids, attachments or metadata, so the daemon parses it.
   * `command: null` means the daemon delivered it as an ordinary message.
   */
  sendGoalCommand(params: {
    agentId: string;
    workspaceId: string;
    content: string;
  }): Promise<GoalCommandOutcome>;
  /**
   * Set, replace or remove (`null` / empty) the conversation goal
   * (`agent.setGoal`). The daemon emits `agent:updated { goal }` and a
   * `goal_command` notice row when it writes.
   */
  setGoal(params: {
    agentId: string;
    workspaceId: string;
    goal: string | null;
  }): Promise<SetGoalOutcome>;
  /**
   * Set or clear the per-chat permission policy override
   * (`agent.update { changes: { permissionPolicy } }`, §5.5). `null` resets to
   * the daemon default. The daemon persists it without advancing `updatedAt`,
   * applies it on the next turn, and emits `agent:updated`. Transport / daemon
   * errors fold into `{ success: false, error }`.
   */
  setPermissionPolicy(params: {
    agentId: string;
    workspaceId: string;
    permissionPolicy: AgentPermissionPolicy | null;
  }): Promise<MutationResult>;
  /** Persist foreground/background mode through the partial agent.update writer. */
  setBackground(params: {
    agentId: string;
    workspaceId: string;
    isBackground: boolean;
  }): Promise<MutationResult>;
  /** Persist a specialist picker change through the `agent.update` partial writer. */
  updateSpecialist(params: {
    agentId: string;
    workspaceId: string;
    specialist: string | null;
    rememberSpecialist?: boolean;
    model?: string | null;
    systemPrompt?: string | null;
  }): Promise<MutationResult>;
  /**
   * Rename an agent session (`agent.rename`, §5.5). The daemon persists the
   * new name and an applied rename emits `agent:renamed` (in
   * `AGENT_LIFECYCLE_EVENTS`), so the reactive `subscribe` refetch reconciles
   * other windows. `workspaceId` is accepted for caller parity with `delete`
   * but is not part of the wire contract — the daemon resolves the workspace
   * itself. `options.skipIfExplicitlySet` forwards the §5.5 rename guard for
   * automated renames (e.g. the chief first-message rename): the daemon
   * leaves a session whose name was explicitly set by the user untouched and
   * acks `{ success: true, skipped: true }`. User-initiated renames omit it.
   */
  rename(
    agentId: string,
    name: string,
    workspaceId?: string,
    options?: { skipIfExplicitlySet?: boolean },
  ): Promise<MutationResult>;
  /**
   * Permanently delete an agent session (`agent.delete`, §5.5). The daemon is
   * **idempotent** — it returns `{ success: true }` even when the agent is
   * already gone — and emits `agent:deleted` (in `AGENT_LIFECYCLE_EVENTS`), so
   * the reactive `subscribe` refetch reconciles the list. `workspaceId` is
   * optional per the contract; the daemon resolves the workspace itself.
   * Optional `options.undoDelayMs > 0` requests the daemon-owned delete grace
   * window: the daemon schedules the commit at
   * `now + undoDelayMs` and returns `{ success: true, scheduled: true,
   * deleteAt }`; the FE cancels it via `cancelDelete`. Omitted/0 keeps the
   * immediate-delete behavior. Scheduling does NOT stop the agent — the
   * deadline commit runs the ordinary teardown, which does.
   */
  delete(
    agentId: string,
    workspaceId?: string,
    options?: { undoDelayMs?: number },
  ): Promise<AgentDeleteResult>;
  /**
   * Cancel a pending grace-window deletion (`agent.cancelDelete`, §5.5).
   * `{ cancelled: false }` means nothing was pending (already committed, or
   * never scheduled) — a non-error, race-safe outcome.
   */
  cancelDelete(agentId: string, workspaceId?: string): Promise<AgentCancelDeleteResult>;
  /**
   * Un-retire a soft-retired session (`agent.restore`, §5.5 soft retire).
   * Clears `retiredAt` and emits `agent:restored`, which reconciles
   * the list. Idempotent — restoring an already-active agent succeeds.
   */
  restore(agentId: string, workspaceId?: string): Promise<MutationResult>;
  /** Retire directly without a model turn; preserves the conversation. */
  retire(agentId: string, workspaceId?: string): Promise<AgentRetireResult>;
  /** Explicit hello capability; independent of model peer-agent features. */
  supportsRetirement(connectionGeneration?: number): Promise<boolean>;
  /**
   * Hand off to a fresh top-level agent (`agent.handOff`, resume cost;
   * `agentHandOff: 1`): creates the successor with `message` as its first
   * turn, moves PR monitors, watches and the task, and retires the source
   * with no model turn. A refusal or transport failure resolves `ok: false`.
   */
  handOff(request: HandOffRequest): Promise<HandOffOutcome>;
  /**
   * Compact an idle agent's context (`agent.compact`, resume cost;
   * `agentCompact: 1`) without queueing a follow-up message.
   */
  compact(agentId: string, workspaceId: string): Promise<AgentCompactOutcome>;
  /**
   * Retry a failed agent spawn (`agent.retry`). Only valid when the agent
   * status is `error` (after spawn exhaustion); returns `{ ok: false, error }`
   * when the agent is not in error status or a transport error occurs. On
   * `ok: true`, `redriven` reports whether a queued message existed: `true` —
   * error cleared to pending, stale child torn down, queued message redriven;
   * `false` — the queue was empty, error cleared to idle, nothing to redrive
   * (undefined on older daemons that omit the field). Emits
   * `agent:status-changed` events (pending → active → idle/error depending on
   * the retry outcome). `turnId` (monorepo#1022/#1057) is present only with
   * `redriven: true`: the redriven head entry's turn-correlation id — the
   * SAME id the original send/enqueue RPC returned (preserved across the
   * terminal-failure requeue), so the redrive's lifecycle events correlate
   * with the record the client already keyed. `notFound: true` on an
   * `ok: false` result marks the daemon's not-found rejection (-32602,
   * data.code "not-found", §5.5) — the agent was deleted, so callers should
   * drop stale failure state instead of keeping a Retry affordance
   * (monorepo#2806).
   */
  retry(
    agentId: string,
    workspaceId: string,
  ): Promise<
    | { ok: true; redriven?: boolean; turnId?: string }
    | { ok: false; notFound?: boolean; error: string }
  >;
  /**
   * Resolve an outstanding interactive permission prompt
   * (`agent.respondPermission`, PROTOCOL §8). The daemon forwards the chosen
   * `outcome` to the blocked provider and emits `agent:permission:resolved`;
   * the result carries `resolved: false` when no matching pending prompt was
   * found (e.g. it already timed out or was answered elsewhere). Transport /
   * daemon errors fold into `{ success: false, error }` so callers can decide
   * whether to keep the prompt visible for a retry.
   */
  respondPermission(
    requestId: string,
    outcome: PermissionOutcome,
    workspaceId?: string,
  ): Promise<RespondPermissionResult>;
  /**
   * List agents that were interrupted by an intentd restart
   * (`agent.listInterrupted`, wire contract in spec). Returns agents that were
   * active/processing/waiting when the daemon last stopped. Supports older
   * daemons that lack this method (returns empty array on -32601).
   */
  listInterrupted(): Promise<InterruptedAgent[]>;
  /**
   * Resolve interrupted agents after reconnect (`agent.resolveInterrupted`).
   * Resume selected agents (deliver continuation turn), abandon the rest
   * (append interruption marker). Returns resumed/abandoned IDs plus any
   * failures. Daemon is idempotent — calling with already-resolved IDs is safe.
   */
  resolveInterrupted(params: {
    resume?: string[];
    abandon?: string[];
  }): Promise<ResolveInterruptedResult>;
  subscribe(handler: SubscriptionHandler<AgentSession[]>): Unsubscribe;
}

/**
 * Reconciled `chat.subscribe` transcript state emitted by the standing
 * subscription (PROTOCOL §7.1): the seq-0 message page reduced with every
 * block-granularity delta. `isStreaming` derives from the snapshot's
 * synthetic in-flight message / activity flags and the delta stream's
 * terminal `streamingComplete` frames.
 */
export interface InitialChatHistory {
  target: number;
  received: number;
  complete: boolean;
}

export interface ChatTranscript {
  initialHistory?: InitialChatHistory;
  /** Cumulative historical rows; never a live-message or replacement-snapshot signal. */
  fromHistory?: true;
  /** Exclusive older-page continuation from the authoritative snapshot. */
  nextToken?: string | null;
  messages: AgentMessage[];
  truncated: boolean;
  totalMessages: number;
  isStreaming: boolean;
  /**
   * Resume/reset disposition (PROTOCOL §7.1), forwarded on snapshot emits:
   * `true` means a post-anchor delta merged onto the retained baseline;
   * `false` means a newest-page reset after a missing resume anchor,
   * transcript edit/replacement, or lag recovery. Subscribers must discard
   * cached history on `false`, including mid-stream snapshots on registrations
   * that never requested resume. Absent on delta emits and snapshots whose
   * wire payload carries no disposition.
   */
  resumed?: boolean;
  /**
   * Local reconnect recovery: the full snapshot replaces cached canonical
   * history, but unacknowledged optimistic user rows remain until their echo.
   * Separate from the daemon's resume/reset disposition; never on a suffix
   * or delta, and consumed only on a fresh snapshot application.
   */
  resetCachedTranscript?: true;
  /**
   * Stamped `true` on the emit produced by applying any snapshot push
   * (initial hydration, re-registration, or mid-stream recovery/reset) —
   * absent on delta emits. Consumers use it to tell "the daemon just served
   * the authoritative newest page (with the in-flight assistant merged)"
   * apart from incremental delta reconciliation, e.g. the chat-subscribe
   * saga signals transcript hydration from it.
   */
  fromSnapshot?: boolean;
  /**
   * Present when the subscription is running in daemon-side condensed mode
   * (`timeline: "condensed"`, echoed by the daemon when `condensedTimeline: 1`).
   */
  condensedTimeline?: CondensedTimelineStreamEvent;
}

/**
 * Lifecycle phase of a standing `chat.subscribe` stream (Track B only — no
 * daemon-internal stages, no history-paging progress). Drives the per-agent
 * live-hydration indicator: `connecting` (subscribe sent, ack pending),
 * `awaiting-snapshot` (ack received, seq-0 snapshot pending), `live`
 * (snapshot applied — indicator hidden), `resyncing` (sequence gap, recovery
 * resnapshot in flight), `delayed` (subscribe failed or the seq-0 snapshot
 * timed out, retry pending).
 */
export type ChatLiveStreamPhase =
  'connecting' | 'awaiting-snapshot' | 'live' | 'resyncing' | 'delayed';

export interface ChatClient {
  /**
   * Standing per-agent `chat.subscribe` subscription (PROTOCOL §7.1). Keeps
   * the registration open and invokes `handler` with the reconciled
   * transcript on the seq-0 snapshot and after every applied block delta.
   * Self-healing: a sequence gap resnapshots via a fresh registration, a
   * transport reconnect re-registers, and pushes racing the subscribe reply
   * are buffered pre-ack. Returns the disposer (sends `chat.unsubscribe`).
   * Optional `onPhase` observes the stream's lifecycle phase transitions
   * (deduped; purely observational — it never alters subscription behavior).
   * Optional `options.sinceMessageId` requests a resume (§7.1): the seq-0
   * snapshot then carries only messages after that id with `resumed: true`,
   * or falls back to the standard newest-page snapshot with `resumed: false`
   * when the daemon no longer knows the id (see `ChatTranscript.resumed`).
   * Later reset snapshots can also carry `resumed: false`, regardless of
   * whether resume was requested; consumers must discard cached history.
   */
  subscribe(
    agentId: string,
    handler: (transcript: ChatTranscript) => void,
    onPhase?: (phase: ChatLiveStreamPhase) => void,
    options?: ChatSubscribeOptions,
  ): Unsubscribe;
}

/** Options for `ChatClient.subscribe` (PROTOCOL §7.1 resume & condensed timeline). */
export interface ChatSubscribeOptions {
  workspaceId?: string;
  /**
   * Resume anchor: the last known (fully persisted) message id. The daemon
   * replies with a delta snapshot (`resumed: true`) when it knows the id,
   * or the full newest page (`resumed: false`) when it does not.
   */
  sinceMessageId?: string;
  /** Opt into daemon-side condensed timeline streaming (gated by `condensedTimeline: 1`). */
  timeline?: 'raw' | 'condensed';
  /** Condensed-mode resume anchor (newest settled seq); mutually exclusive with `sinceMessageId`. */
  sinceSeq?: number;
  /** Optional item/message page limit (1..=100 in condensed mode, 1..=200 in raw mode). */
  limit?: number;
}

/** Parameters for `terminal.create` (PROTOCOL §5.13). `command` omitted ⇒ default shell. */
export interface TerminalCreateParams {
  workspaceId: string;
  cols: number;
  rows: number;
  cwd?: string;
  command?: string;
  /** Layered onto the daemon's inherited environment (later keys override). */
  env?: Record<string, string>;
}

/** Decoded `terminal:data` payload — `chunk` is the UTF-8 string the daemon base64-encoded. */
export interface TerminalDataEvent {
  terminalId: string;
  chunk: string;
}

/** `terminal:exit` payload. */
export interface TerminalExitEvent {
  terminalId: string;
  exitCode: number;
}

/** `terminal:cwd` payload. */
export interface TerminalCwdEvent {
  terminalId: string;
  cwd: string;
}

/** `terminal:title` payload. */
export interface TerminalTitleEvent {
  terminalId: string;
  title: string;
}

/** Per-terminal event sink registered via `TerminalsClient.subscribeEvents`. */
export interface TerminalEventHandlers {
  onData?(event: TerminalDataEvent): void;
  onExit?(event: TerminalExitEvent): void;
  onCwd?(event: TerminalCwdEvent): void;
  onTitle?(event: TerminalTitleEvent): void;
}

/**
 * `terminal.list` result envelope (PROTOCOL §5.13). `daemonBootId` identifies
 * the daemon boot that produced the snapshot, letting the store distinguish an
 * authoritative same-boot empty list (every PTY genuinely gone — converge to
 * zero tabs) from a post-restart empty (PTYs respawn via auto-reconnect —
 * preserve tabs). Absent when a legacy pre-envelope daemon returned a bare
 * array.
 */
export interface TerminalListResult {
  terminals: TerminalTab[];
  daemonBootId?: string;
}

export interface TerminalsClient {
  list(workspaceId: string): Promise<TerminalListResult>;
  /**
   * `terminal.create` (PROTOCOL §5.13). On success the daemon-assigned
   * terminalId is surfaced as `MutationResult.id`.
   */
  create(params: TerminalCreateParams): Promise<MutationResult>;
  /** `terminal.write` — `data` is plain text; the live client base64-encodes it. */
  write(terminalId: string, data: string, workspaceId?: string): Promise<MutationResult>;
  /** `terminal.resize`. */
  resize(
    terminalId: string,
    cols: number,
    rows: number,
    workspaceId?: string,
  ): Promise<MutationResult>;
  /** `terminal.kill` — signals the PTY; the daemon then emits `terminal:exit`. */
  kill(terminalId: string, workspaceId?: string): Promise<MutationResult>;
  /**
   * `terminal.getBuffer` — base64 scrollback for replay on (re)connect. The
   * live client decodes the base64 payload so callers receive a plain string.
   */
  getBuffer(terminalId: string, maxBytes?: number, workspaceId?: string): Promise<string>;
  /**
   * Ported `terminal.readOutput` — plaintext convenience read for MCP-style
   * callers. The daemon router (§5.13) requires `workspaceId` in addition to
   * `terminalId`; callers thread the owning workspace through, matching the
   * `terminal.*` mutation surface.
   */
  output(workspaceId: string, terminalId: string): Promise<string>;
  /** Subscribe to `terminal:*` events scoped to a single terminalId. */
  subscribeEvents(
    terminalId: string,
    handlers: TerminalEventHandlers,
    workspaceId?: string,
  ): Unsubscribe;
  subscribe(handler: SubscriptionHandler<TerminalTab[]>): Unsubscribe;
}

/**
 * Wire-level setting definition (PROTOCOL §5.12 `SettingDefinition`). The
 * `value` field is appended by `settings.list` / `settings.get` (the spec calls
 * this `SettingDefinitionWithValue`); sensitive entries surface a redacted
 * placeholder rather than the raw secret.
 */
export interface SettingDefinitionWithValue {
  path: string;
  label: string;
  description: string;
  category: string;
  type: 'boolean' | 'number' | 'string' | 'enum' | 'object';
  enumValues?: string[];
  min?: number;
  max?: number;
  defaultValue?: unknown;
  sensitive?: boolean;
  /**
   * Whether an Assistant chat settings-change card may change this setting.
   * Always present on daemons that support it; absent on older daemons, which
   * clients treat as not proposable for settings outside their own schema.
   */
  proposable?: boolean;
  /** Approximate prompt-token cost of the gated feature (e.g. "~620 tokens/session"); absent when unannotated. */
  tokenImpact?: string;
  value: unknown;
  /** Effective source for TOML-backed settings; absent for other stores. */
  origin?: 'default' | 'file' | 'flag';
  /** Daemon ordering watermark, present on settings.get results. */
  revision?: number;
}

/** Wire-level change entry for `settings.update` (PROTOCOL §5.12 `AppSettingChange`). */
export interface AppSettingChange {
  path: string;
  value: unknown;
  reason?: string;
}

/** Applied entry surfaced by `settings.update` / `settings:changed` (§5.12 / §6.5). */
export interface AppliedSettingChange {
  path: string;
  value: unknown;
  /** Effective source after the commit for TOML-backed settings. */
  origin?: 'default' | 'file' | 'flag';
}

export interface SettingsSnapshot {
  settings: SettingDefinitionWithValue[];
  revision: number;
}

export interface SettingsUpdateResult {
  applied: AppliedSettingChange[];
  revision: number;
}

/** One user-override rule as read via `rules.get` (§5.21). */
export interface UserRuleState {
  enabled: boolean;
  content: string;
  updatedAt: number;
}

export interface SettingsClient {
  /** `settings.list` (§5.12). Returns every BE-owned setting with its current value (sensitive values redacted). */
  list(workspaceId?: string): Promise<SettingDefinitionWithValue[]>;
  listSnapshot?(workspaceId?: string): Promise<SettingsSnapshot>;
  /** `settings.get` (§5.12). Returns the single setting + its definition; `null` when the daemon rejects the path. */
  get(path: string, workspaceId?: string): Promise<SettingDefinitionWithValue | null>;
  /** `settings.update` (§5.12). Atomic batch update; emits `settings:changed` on success. */
  update(changes: AppSettingChange[]): Promise<AppliedSettingChange[]>;
  updateSnapshot?(changes: AppSettingChange[]): Promise<SettingsUpdateResult>;
  /** `settings.reset` (§5.12). Restores one setting to its `defaultValue`. */
  reset(path: string): Promise<AppliedSettingChange | null>;
  /** `rules.get` (§5.21). Reads one global user-override rule type; `null` when the probe fails. */
  getUserRule(ruleType: string, workspaceId?: string): Promise<UserRuleState | null>;
  /** `rules.update` (§5.21). Upserts the global user-override body (+ `enabled`) for one rule type. */
  updateUserRule(ruleType: string, content: string, enabled?: boolean): Promise<MutationResult>;
  getUserPreferences(): Promise<UserPreferencesState | null>;
  setUserPreferences(prefs: Partial<UserPreferencesState>): Promise<MutationResult>;
  getProviderSettings(workspaceId?: string): Promise<PersistedProviderSettings | null>;
  setProviderSettings(settings: Partial<PersistedProviderSettings>): Promise<MutationResult>;
  getMcpServers(workspaceId?: string): Promise<McpServerConfig[]>;
  setMcpServers(servers: McpServerConfig[]): Promise<MutationResult>;
  /**
   * `mcp.servers.getStatus` (§5.22) fanned out per server id. Returns the
   * daemon-reported runtime statuses keyed by `serverId`; ids whose point read
   * fails are omitted (live updates arrive via `mcp.servers:status-changed`).
   */
  getMcpServerStatuses(
    serverIds: string[],
    workspaceId?: string,
  ): Promise<McpServerRuntimeStatus[]>;
  /** `mcp.servers.restart` (§5.22). Restarts/re-probes one daemon-owned server. */
  restartMcpServer(serverId: string): Promise<McpServerRuntimeStatus>;
  /**
   * Workspace-scoped `mcp.servers.list` (§5.22 per-workspace disable). Returns
   * the identity keys (ID, or legacy name) of servers whose entry carries `workspaceDisabled: true`; `null`
   * when the read fails (callers keep their current state).
   */
  getWorkspaceDisabledMcpServerKeys(workspaceId: string): Promise<string[] | null>;
  /**
   * Workspace-scoped `mcp.servers.toggle` (§5.22 per-workspace disable): sets
   * (`enabled: false`) or clears (`enabled: true`) the per-workspace disabled
   * marker only — the global config is untouched. Success carries the daemon's
   * resulting `workspaceDisabled`.
   */
  toggleWorkspaceMcpServer(
    workspaceId: string,
    serverId: string,
    enabled: boolean,
  ): Promise<MutationResult & { workspaceDisabled?: boolean }>;
  getWorkspaceSettings(workspaceId: string): Promise<SingleWorkspaceSettings | null>;
  setWorkspaceSettings(
    workspaceId: string,
    settings: Partial<SingleWorkspaceSettings>,
  ): Promise<MutationResult>;
  getBackgroundAgentSettings(workspaceId?: string): Promise<BackgroundAgentSettingsState | null>;
  setBackgroundAgentSettings(
    settings: Partial<BackgroundAgentSettingsState>,
  ): Promise<MutationResult>;
  subscribe(handler: SubscriptionHandler<UserPreferencesState | null>): Unsubscribe;
}

export interface FilesClient {
  list(workspaceId: string): Promise<FileContentEntry[]>;
  read(
    workspaceId: string,
    path: string,
    options?: { gitRootId: string },
  ): Promise<FileContentEntry | null>;
  /** Root node of the workspace file tree, or `null` when no tree is available. */
  explorerTree(workspaceId: string): Promise<FileNode | null>;
  /**
   * Immediate children of one directory (`file.list`), as tree nodes for the
   * explorer's lazy expand/refresh. Workspace-relative `path`; `""` lists the
   * workspace root. Resolves `[]` when the directory is empty or unavailable.
   */
  listDirectory(workspaceId: string, path: string): Promise<FileNode[]>;
  /** Per-file git status keyed by workspace-relative path, for the explorer overlay. */
  gitStatusMap(workspaceId: string): Promise<Record<string, FileGitStatus>>;
  /** Write file content (`file.write`); create-ish, so the live client attaches an idempotencyKey (§5.6). */
  write(
    workspaceId: string,
    path: string,
    content: EditableText | RestorableSnapshot,
  ): Promise<MutationResult>;
  /** Delete a file (`file.delete`). */
  delete(workspaceId: string, path: string): Promise<MutationResult>;
  /** Create a directory (`file.mkdir`); create, so the live client attaches an idempotencyKey (§5.6). */
  mkdir(workspaceId: string, path: string): Promise<MutationResult>;
  /** Rename/move a file (`file.rename`); carries a best-effort idempotencyKey. */
  rename(workspaceId: string, oldPath: string, newPath: string): Promise<MutationResult>;
}

/** Parameters for a `git.commit` mutation. `userRequested` MUST be true (§7.7). */
export interface GitCommitParams {
  message: string;
  files?: string[];
  amend?: boolean;
  /** Required `true`: the daemon rejects commits that are not explicitly user-requested. */
  userRequested: boolean;
}

/** Per-file `(additions, deletions)` entry on a `CommitDetailsResult`. */
export interface CommitFileDetail {
  path: string;
  additions: number;
  deletions: number;
}

/**
 * Flattened result of a `git.commitDetails` read (PROTOCOL §5.6) — metadata +
 * per-file stats for a single commit. `files` mirrors `fileDetails[].path` for
 * callers that only want the path list.
 */
export interface CommitDetailsResult {
  commitHash: string;
  author: string;
  authorEmail: string;
  date: string;
  message: string;
  files: string[];
  fileDetails: CommitFileDetail[];
}

/** Optional filters for the `git.diffs` read (PROTOCOL §5.6). */
export interface GitDiffsOptions {
  /** Filter the result to a single workspace-relative file path. */
  path?: string;
  /**
   * Narrow the result to exactly these workspace-relative file paths (literal
   * matching; the daemon prunes the walk). Unioned with `path` when both are
   * set. An empty array is treated like an absent `paths` (the client omits
   * it from the wire call), so narrowing then falls back to `path` when set,
   * or the full tree otherwise.
   */
  paths?: string[];
  /** When `true`, returns the HEAD→index (staged) diff; ignored if `commitHash` is set. */
  staged?: boolean;
  /** When set, returns the per-file hunks for `<commitHash>^..<commitHash>`. */
  commitHash?: string;
  /**
   * Scopes the read to a registered secondary git root (§5.6 git roots).
   * Omitted → primary-worktree behavior, byte-identical to an unscoped request.
   */
  gitRootId?: string;
}

export interface GitClient {
  /** Read the local origin only; no fetch or provider request. Null means no usable observation. */
  originUrl(repoPath: string): Promise<string | null>;
  /** `forceRefresh` bypasses client and daemon status caches for post-mutation reconciliation. */
  status(workspaceId: string, options?: { forceRefresh?: boolean }): Promise<GitStatus | null>;
  changes(workspaceId: string): Promise<GitStatus | null>;
  /**
   * `git.diffs` — per-file hunks. Defaults to the index→workdir (unstaged)
   * diff; `options.staged` selects HEAD→index; `options.commitHash` returns the
   * commit's own changes against its first parent (`<commitHash>^..<commitHash>`).
   */
  diffs(workspaceId: string, options?: GitDiffsOptions): Promise<DiffChunk[]>;
  /** Returns `null` when the tracked-change read fails; an empty array is a successful empty result. */
  trackedChanges(workspaceId: string): Promise<TrackedChange[] | null>;
  /**
   * `file-tracking.loadCommits` — workspace commits with agent attribution.
   * When `includeOlder` is true, fetches commits before and including the workspace boundary.
   */
  commits(workspaceId: string, includeOlder?: boolean): Promise<CommitInfo[]>;
  /**
   * `file-tracking.loadCommits` with full envelope — returns commits, boundarySha, and nextToken.
   * The `boundarySha` is the workspace boundary commit SHA or null when no boundary exists.
   * When `includeOlder` is true, fetches commits before and including the workspace boundary.
   * Rejects failed reads so consumers retain the prior history and can retry.
   */
  commitsWithBoundary(
    workspaceId: string,
    includeOlder?: boolean,
  ): Promise<{
    commits: CommitInfo[];
    boundarySha: string | null;
    nextToken: string | null;
    historyIdentity?: string;
  }>;
  /**
   * `git.commitDetails` — metadata + per-file `(additions, deletions)` for one
   * commit. Returns `null` on transport failure so callers degrade gracefully.
   * `opts.gitRootId` scopes the read to a registered secondary git root;
   * omitted → primary-worktree behavior (byte-identical request).
   */
  commitDetails(
    workspaceId: string,
    commitHash: string,
    opts?: { gitRootId?: string },
  ): Promise<CommitDetailsResult | null>;
  /**
   * `pr.refresh` (§5.7) — forces the daemon's PR discovery/refresh (link,
   * relink-after-merge, stale-link clearing) for one workspace on demand and
   * returns the post-refresh linkage state. An active PR is not required.
   * Automatic callers opt into daemon idle admission; omitted options preserve
   * explicit refresh semantics. Errors fold to `null`.
   */
  prRefresh(workspaceId: string, options?: { automatic: boolean }): Promise<PrRefreshResult | null>;
  /**
   * Path-based branch listing (`git.getBranches`, §5.6). Used by the
   * workspace initializer to populate the branch picker against an arbitrary
   * repo path BEFORE a workspace exists. Errors fold to `null` so callers can
   * surface a friendly fallback instead of crashing.
   */
  getBranches(
    repoPath: string,
    includeRemote: boolean,
    workspaceId?: string,
  ): Promise<GitBranchesResult | null>;
  /**
   * Path-based branch status (`git.branchStatus`, §5.6). Used by the
   * workspace-initializer `BranchSelector` to surface ahead/behind +
   * uncommitted-changes indicators against an arbitrary repo path BEFORE a
   * workspace exists. Errors fold to `null` so callers can surface a friendly
   * fallback without crashing on `result.success` against undefined.
   */
  branchStatus(
    repoPath: string,
    branchName: string,
    workspaceId?: string,
  ): Promise<GitBranchStatusResult | null>;
  /**
   * Path-based pull (`git.pull`, §5.6) — ports the legacy `git:pullBranch` IPC
   * used by the workspace-create auto-pull, which runs against an arbitrary
   * repo path BEFORE a workspace exists. Ordinary pull failures (conflicts,
   * unreachable remote, stash recovery) are the daemon's structured
   * `{ ok: false, error }` result, folded into `{ success: false, error }`;
   * transport/validation errors fold the same way. Never throws.
   */
  pull(repoPath: string, branchName: string, workspaceId?: string): Promise<MutationResult>;
  /**
   * Stage explicit paths (`git.stage`). Rejects all-files globs ('.'/'*'/'--all')
   * — staging requires explicit paths per contract.
   */
  stage(workspaceId: string, paths: string[]): Promise<MutationResult>;
  /**
   * Unstage explicit paths (`git.unstage`, §5.6 extensions) — the inverse of
   * `git.stage`. Same explicit-paths contract; idempotent on already-unstaged
   * paths.
   */
  unstage(workspaceId: string, paths: string[]): Promise<MutationResult>;
  /**
   * Discard working-tree changes for explicit paths (`git.discard`, §5.6
   * extensions). Same explicit-paths contract as `git.stage`. DESTRUCTIVE.
   */
  discard(workspaceId: string, paths: string[]): Promise<MutationResult>;
  /**
   * Create a commit (`git.commit`). REQUIRES `userRequested: true`; the live
   * client attaches an idempotencyKey (§5.6/§7.7). DESTRUCTIVE.
   */
  commit(workspaceId: string, params: GitCommitParams): Promise<MutationResult>;
}

/** Optional placement for a surgical `note.add`. */
export interface NoteAddOptions {
  heading?: string;
  /** `"start"`, `"end"`, or `"after:Heading"`. */
  position?: string;
}

/** Metadata fields a `note.updateMetadata` mutation may change. */
export interface NoteMetadataPatch {
  title?: string;
  tags?: string[];
}

/**
 * `note.restoreVersion` outcome — carries the daemon's restored note on
 * success so callers can refresh the editor without a follow-up `note.get`.
 * The daemon appends a new version capturing the restored state.
 */
export interface NoteRestoreResult extends MutationResult {
  note?: Note;
}

/** Options for `NotesClient.setContent` (`note.setContent`, §5.2). */
export interface NoteSetContentOptions {
  /**
   * Truncated-read write guard: the UTF-8 size of the exact base text the
   * draft was built from. Send only when `supportsTruncatedRead()` is true.
   */
  baseContentBytes?: number;
}

/** Options for `NotesClient.get` (`note.get`, §5.2). */
export interface NoteGetOptions {
  /**
   * Opt in to a truncated read ("Truncated note reads", §5.2): a note larger
   * than this many UTF-8 bytes comes back as a line-aligned prefix flagged
   * `contentTruncated`. Callers must send it only when
   * `NotesClient.supportsTruncatedRead()` is true (`noteTruncatedRead: 1`).
   */
  maxContentBytes?: number;
}

export interface NotesClient {
  /**
   * Notes of one workspace (`note.list`, §5.2). `options.projection: "slim"`
   * requests the content-free projection — rows carry `content: ""` plus
   * `contentPreview`/`contentLength` — for list surfaces that do not render
   * full bodies. Omitted (or `"full"`) keeps today's full rows; the param only
   * rides the wire when `"slim"` is requested so older daemons see an
   * unchanged request, and the live client falls back to a full list when a
   * daemon rejects the unknown param.
   */
  list(workspaceId: string, options?: { projection?: 'full' | 'slim' }): Promise<Note[]>;
  /**
   * Fetch one note. Optional `workspaceId` pins the read to the note's owning
   * workspace — note ids are not globally unique (every workspace has a `spec`
   * note), so callers that know the workspace MUST pass it rather than relying
   * on the live client's last-writer-wins resolver cache.
   */
  get(noteId: string, workspaceId?: string, options?: NoteGetOptions): Promise<Note | null>;
  /** Whether the daemon advertises truncated note reads (`noteTruncatedRead: 1`, §5.2). */
  supportsTruncatedRead(): Promise<boolean>;
  subscribe(handler: SubscriptionHandler<Note[]>): Unsubscribe;
  /** Create a note (`note.create`); the live client attaches an idempotencyKey (§5.6). */
  create(request: CreateNoteRequest): Promise<MutationResult>;
  /**
   * Full-replacement of a note's content (`note.setContent`). Optional
   * `expectedVersion` (§11.4-D) is forwarded ONLY when the caller knows the
   * current `rev`; omitted otherwise → last-writer-wins, exactly as today.
   * Optional `workspaceId` pins the mutation to the note's owning workspace —
   * note ids are not globally unique (every workspace has a `spec` note), so
   * callers that know the workspace MUST pass it rather than relying on the
   * live client's last-writer-wins resolver cache.
   */
  setContent(
    noteId: string,
    content: string,
    expectedVersion?: number,
    workspaceId?: string,
    options?: NoteSetContentOptions,
  ): Promise<MutationResult>;
  /** Surgical, append-safe insert (`note.add`). `expectedVersion` (§11.4-D) and `workspaceId` are optional. */
  add(
    noteId: string,
    content: string,
    options?: NoteAddOptions,
    expectedVersion?: number,
    workspaceId?: string,
  ): Promise<MutationResult>;
  /** Surgical search/replace of the first match (`note.edit`). `expectedVersion` (§11.4-D) and `workspaceId` are optional. */
  edit(
    noteId: string,
    oldText: string,
    newText: string,
    expectedVersion?: number,
    workspaceId?: string,
  ): Promise<MutationResult>;
  /** Inclusive line-range replace (`note.editLines`). `expectedVersion` (§11.4-D) and `workspaceId` are optional. */
  editLines(
    noteId: string,
    start: number,
    end: number,
    content: string,
    expectedVersion?: number,
    workspaceId?: string,
  ): Promise<MutationResult>;
  /** Delete a note (`note.delete`). `expectedVersion` (§11.4-D) and `workspaceId` are optional. */
  delete(noteId: string, expectedVersion?: number, workspaceId?: string): Promise<MutationResult>;
  /** Update a note's title/tags metadata (`note.updateMetadata`). `expectedVersion` (§11.4-D) and `workspaceId` are optional. */
  updateMetadata(
    noteId: string,
    metadata: NoteMetadataPatch,
    expectedVersion?: number,
    workspaceId?: string,
  ): Promise<MutationResult>;
  /**
   * Full version history for a note (`note.listVersions` + per-version
   * `note.getVersion`, PROTOCOL §5.2). Returns the ordered `NoteVersion[]` the
   * version-history UI renders (each entry carries the full content the diff
   * viewer needs). Errors propagate so callers can surface them.
   */
  listVersions(workspaceId: string, noteId: string): Promise<NoteVersion[]>;
  /**
   * Restore a note to a specific version (`note.restoreVersion`, PROTOCOL §5.2).
   * The daemon resets the note's content to version `versionId` and appends a
   * NEW version capturing the restored state; the response carries the updated
   * note so the editor can refresh without a follow-up `note.get`.
   */
  restoreVersion(
    workspaceId: string,
    noteId: string,
    versionId: string,
  ): Promise<NoteRestoreResult>;
}

/** Inline checkbox status vocabulary (`task.updateStatus` / `task.update`). */
export type TaskCheckboxStatus = 'todo' | 'in-progress' | 'done';

/** Fields a `task.update` mutation may change on a single checkbox line. */
export interface TaskUpdatePatch {
  text?: string;
  status?: TaskCheckboxStatus;
  expected?: string;
}

/** Options for converting a note into a task note (`task.markAsTask`). */
export interface MarkAsTaskOptions {
  acceptanceCriteria?: string[] | string;
  effort?: string;
  /** Seed/replace the task's `dependsOn` relation list (§5.4 task relations); omitted keeps existing. */
  dependsOn?: string[];
  /** Seed/replace the task's `conflictsWith` relation list (§5.4 task relations); omitted keeps existing. */
  conflictsWith?: string[];
}

/**
 * Per-list replace params for `task.setRelations` (PROTOCOL §5.4):
 * an omitted list keeps the existing one, `[]` clears it.
 */
export interface SetRelationsParams {
  dependsOn?: string[];
  conflictsWith?: string[];
}

/** Options for creating a prerequisite task dependency (`task.createPrerequisite`). */
export interface CreatePrerequisiteOptions {
  content?: string;
  status?: string;
}

export interface TasksClient {
  /**
   * `task.list` (PROTOCOL §5.4) → `{ tasks, stats }`. `stats` is the workspace-wide
   * rollup the BE owns (excludes `cancelled`; `complete` counts toward `completed`;
   * `in_progress` + `review_required` count toward `inProgress`). The FE renders
   * `stats` verbatim and never re-derives task progress from `note.list`.
   */
  list(workspaceId: string): Promise<{ tasks: WorkspaceTask[]; stats: WorkspaceTaskStats }>;
  get(taskId: string): Promise<WorkspaceTask | null>;
  subscribe(handler: SubscriptionHandler<WorkspaceTask[]>): Unsubscribe;
  /** Toggle a single checkbox by its task text (`task.updateStatus`). `expectedVersion` is optional (§11.4-D). */
  updateStatus(
    noteId: string,
    taskText: string,
    status: TaskCheckboxStatus,
    expectedVersion?: number,
  ): Promise<MutationResult>;
  /** Edit a single checkbox line by 1-based line number (`task.update`). `expectedVersion` is optional (§11.4-D). */
  update(
    noteId: string,
    line: number,
    patch: TaskUpdatePatch,
    expectedVersion?: number,
  ): Promise<MutationResult>;
  /** Update a task note's metadata status (`task.updateNoteStatus`). `expectedVersion` is optional (§11.4-D). */
  updateNoteStatus(
    noteId: string,
    status: TaskStatus,
    expectedVersion?: number,
  ): Promise<MutationResult>;
  /** Convert a note into a task note (`task.markAsTask`). `expectedVersion` is optional (§11.4-D). */
  markAsTask(
    noteId: string,
    status: TaskStatus,
    options?: MarkAsTaskOptions,
    expectedVersion?: number,
  ): Promise<MutationResult>;
  /**
   * Replace a task note's relation lists (`task.setRelations`, PROTOCOL §5.4
   * task relations). Replace semantics per list: an omitted param keeps the existing
   * list, `[]` clears it. The daemon validates ids (same-workspace task notes,
   * no self-edges) and rejects `dependsOn` cycles naming the cycle path.
   */
  setRelations(noteId: string, relations: SetRelationsParams): Promise<MutationResult>;
  /** Assign an existing agent to a task note (`task.assignAgent`). `expectedVersion` is optional (§11.4-D). */
  assignAgent(noteId: string, agentId: string, expectedVersion?: number): Promise<MutationResult>;
  /** Create a prerequisite task dependency (`task.createPrerequisite`); carries an idempotencyKey. */
  createPrerequisite(
    dependentNoteId: string,
    title: string,
    options?: CreatePrerequisiteOptions,
  ): Promise<MutationResult>;
  /**
   * `task.listAgentLinks` (PROTOCOL §5.4): daemon-owned `byNoteId → byTaskKey`
   * map answering "which agent is working on this checkbox?". Returns the map
   * already grouped so the FE can dispatch it straight into
   * `hydrateTaskAgentAssociations`. `task:agent-linked` /
   * `task:agent-unlinked` events (§6.5) drive incremental updates.
   */
  listAgentLinks(workspaceId: string): Promise<Record<string, TaskAgentAssociationsByTaskKey>>;
  /**
   * `task.linkAgent` (PROTOCOL §5.4): persist a task↔agent linkage row. The
   * daemon uses `taskKey ?? taskText` as the association key and echoes the
   * stored row back so the FE can dispatch the authoritative shape. Emits
   * `task:agent-linked` (§6.5).
   */
  linkAgent(
    workspaceId: string,
    noteId: string,
    association: TaskAgentAssociation,
  ): Promise<TaskAgentAssociation>;
  /**
   * `task.unlinkAgent` (PROTOCOL §5.4): drop the row keyed by `taskKey`.
   * Returns `true` when the daemon removed a row, `false` when no matching
   * row existed. Emits `task:agent-unlinked` on removal (§6.5).
   */
  unlinkAgent(workspaceId: string, noteId: string, taskKey: string): Promise<boolean>;
}

/** Parameters for creating a note-anchored comment (`comment.add`). */
export interface CommentAddParams {
  /**
   * The note's owning workspace. Note ids are NOT globally unique (every
   * workspace has a note literally named `spec`), so callers that know the
   * workspace MUST pass it; when absent the live client falls back to the
   * last-writer-wins `resolveNoteWorkspaceId` cache, which can target the
   * wrong workspace's same-id note.
   */
  workspaceId?: string;
  searchContext: string;
  commentTarget: string;
  comment: string;
  type?: CommentType;
  author?: string;
  /**
   * Optional wire `authorType` (`"user" | "agent"`). The daemon defaults to
   * `"agent"` when absent, so user-initiated adds MUST pass `"user"` for the
   * comment to persist with the right attribution.
   */
  authorType?: AuthorType;
  /**
   * Optional client-supplied comment id (a UUID, PROTOCOL §5.3 / intentd#514).
   * When present the daemon uses it as the canonical id — comment row,
   * `threadId`, anchor ids, and the embedded `<!--anchor:{id}:start/end-->`
   * markers — instead of minting a fresh UUID, so optimistic editor anchors
   * inserted under this id converge with the daemon's note rewrite. Non-UUID
   * values and collisions are rejected with `-32602`; omitting it keeps the
   * daemon's mint-a-UUID behavior.
   */
  commentId?: string;
}

/** Parameters for replying to a thread or comment (`comment.respond`). */
export interface CommentRespondParams {
  /** The note's owning workspace (see `CommentAddParams.workspaceId`). */
  workspaceId?: string;
  threadId?: string;
  commentId?: string;
  comment: string;
  type?: CommentType;
  /**
   * Optional wire `authorType` (`"user" | "agent"`). The daemon defaults to
   * `"agent"` when absent, so user-initiated replies MUST pass `"user"` for
   * the reply to persist with the right attribution.
   */
  authorType?: AuthorType;
  suggestionOriginal?: string;
  suggestionProposed?: string;
}

export interface CommentsClient {
  /** List a note's comments; pass `workspaceId` when known (note ids are not globally unique). */
  list(noteId: string, workspaceId?: string): Promise<CommentV2[]>;
  /**
   * Subscribe to a note's comments; pass `workspaceId` when known so refetches
   * pin to the owning workspace instead of the last-writer-wins resolver cache
   * (note ids are not globally unique — every workspace has a `spec` note).
   */
  subscribe(
    noteId: string,
    handler: SubscriptionHandler<CommentV2[]>,
    workspaceId?: string,
  ): Unsubscribe;
  /** Create a note-anchored comment (`comment.add`); the live client attaches an idempotencyKey (§5.6). */
  add(noteId: string, params: CommentAddParams): Promise<MutationResult>;
  /** Reply to a thread or comment (`comment.respond`). */
  respond(noteId: string, params: CommentRespondParams): Promise<MutationResult>;
  /** Delete a comment (`comment.delete`); pass `workspaceId` when known. */
  delete(noteId: string, commentId: string, workspaceId?: string): Promise<MutationResult>;
}

/** New-definition input for `script.create`; ID upserts belong to the reserved edit API. */
export interface ScriptCreateInput {
  /** Omit to use the daemon default; existing IDs retain their stored purpose. */
  purpose?: ScriptPurpose;
  name: string;
  command: string;
  mode: ScriptMode;
  healthUrl?: string;
  readyPattern?: string;
  cwd?: string;
  env?: Record<string, string>;
  category?: string;
  autoStart?: boolean;
  /** Existing definitions must use scriptsClient.update so edits reserve before reads. */
  scriptId?: never;
}

/** `script.create` outcome — carries the daemon's created definition on success. */
export interface ScriptCreateResult extends MutationResult {
  script?: WorkspaceScript;
}

/** `script.run` result envelope (PROTOCOL §5.8). */
export interface ScriptRunResult {
  exitCode?: number;
  output: string;
  timedOut?: boolean;
  warning?: string;
}

/** A remote agent's run of a saved script on its machine (`remoteAgentId`, PROTOCOL `methods/scripts.md`). */
export interface ScriptRunTarget {
  remoteAgentId: string;
}

/** A positioned `script.output` reply (PROTOCOL §5.8 output cursors). */
export type ScriptOutputCursorRead = {
  /** `null` when the script has no run yet. */
  runId: string | null;
  bootId: string;
  /** Base64 raw log bytes at `[start, end)`. */
  data: string;
  start: number;
  end: number;
  logStart: number;
  totalLines: number;
};

export interface ScriptsClient {
  supportsLifecycle?(): Promise<boolean>;
  /** capabilityVerified is only for a caller that just negotiated and revalidated its connection/authority. */
  archive?(
    workspaceId: string,
    scriptIds: string[],
    options?: { capabilityVerified: true },
  ): Promise<ScriptArchiveResult>;
  restore?(
    workspaceId: string,
    scriptIds: string[],
    options?: { capabilityVerified: true },
  ): Promise<ScriptRestoreResult>;
  /** `script.list` — definitions with merged runtime state. */
  list(
    workspaceId: string,
    options?: { archive?: ScriptArchiveFilter },
  ): Promise<ScriptWithState[]>;
  listPage(
    workspaceId: string,
    options?: { limit?: number; cursor?: string },
  ): Promise<ScriptListPage>;
  get(workspaceId: string, scriptId: string): Promise<ScriptWithState>;
  /** `script.create` — register a definition; returns the stored record. */
  create(workspaceId: string, input: ScriptCreateInput): Promise<ScriptCreateResult>;
  /** `script.start`. */
  start(workspaceId: string, scriptId: string): Promise<MutationResult>;
  /** `script.stop`; `run` addresses a remote agent's machine run (`remoteScripts: 1`). */
  stop(workspaceId: string, scriptId: string, run?: ScriptRunTarget): Promise<MutationResult>;
  /** `script.restart`; `run` restarts a machine run on its machine. */
  restart(workspaceId: string, scriptId: string, run?: ScriptRunTarget): Promise<MutationResult>;
  /** `script.output` — historical output-buffer text; `run` reads a machine run's buffer. */
  output(
    workspaceId: string,
    scriptId: string,
    maxLines?: number,
    run?: ScriptRunTarget,
  ): Promise<string>;
  /**
   * `script.output` with `cursor: true` (`scriptOutputCursor: 1`): the latest
   * run's newest log bytes with their stream positions. `null` when the daemon
   * does not offer it (read `output` instead); a string when it answered with
   * text. Rejects when the read fails.
   */
  outputCursor(
    workspaceId: string,
    scriptId: string,
    maxLines?: number,
  ): Promise<ScriptOutputCursorRead | string | null>;
  /** `script.status` — the script's runtime state, or null when unavailable. */
  status(workspaceId: string, scriptId: string): Promise<ScriptRuntimeState | null>;
  /** `script.run` — run a command-mode script to completion. */
  run(
    workspaceId: string,
    scriptId: string,
    options?: { maxLines?: number; timeoutSeconds?: number },
  ): Promise<ScriptRunResult | null>;
  subscribe(handler: SubscriptionHandler<ScriptWithState[]>): Unsubscribe;
}

/** Wire `SetupScript` record (PROTOCOL §5.25) — the per-workspace worktree setup script. */
export interface WorkspaceSetupScript {
  script: string;
  projectType?: string | null;
  updatedAt: number;
  generatedBy?: 'user' | 'agent';
}

export interface SetupScriptsClient {
  /** `workspace.getSetupScript` (§5.25). */
  get(workspaceId: string): Promise<WorkspaceSetupScript | null>;
  /** `workspace.saveSetupScript` (§5.25) — persists the body; returns the stored record. */
  save(workspaceId: string, script: string): Promise<WorkspaceSetupScript | null>;
  /** `workspace.detectProjectType` (§5.25) — null when no known manifest is found. */
  detectProjectType(workspaceId: string): Promise<string | null>;
  /** `workspace.generateSetupScript` (§5.25) — AI-assisted draft (not auto-saved). */
  generate(workspaceId: string): Promise<WorkspaceSetupScript | null>;
}

export interface SkillsClient {
  list(workspaceId: string): Promise<SkillInfo[]>;
  /** A remote agent's machine skills (`skill.list` with `agentId`, §5.34). */
  listForAgent(workspaceId: string, agentId: string): Promise<AgentSkills>;
  subscribe(handler: SubscriptionHandler<SkillInfo[]>): Unsubscribe;
}

/**
 * Wire `SpecialistDef` (`specialist.list`, PROTOCOL §5.11): the resolved view
 * of one definition. `source` is the winning tier (project > user > bundled)
 * and `path` the file it resolved from (omitted for `bundled`). The optional
 * frontmatter scalars (`codingAgent`/`model`/`roleReminder`/
 * `agentType`/`hidden`) are carried through verbatim when present;
 * `behaviorPrompt` mirrors `prompt` (the markdown body). `hidden: true`
 * excludes the specialist from picker surfaces (absent ⇒ not hidden).
 */
/** PROTOCOL §5.11 `SpecialistBaseline`: a built-in's content, never its model pin. */
export interface SpecialistBaseline {
  name: string;
  description: string;
  behaviorPrompt: string;
  roleReminder?: string;
  reasoningEffort?: string;
  modelOptions?: { provider?: string; model: string; hint: string; reasoningEffort?: string }[];
}

export interface SpecialistDef {
  runsOn?: AgentPlacement;
  /** Original Claude definition; read-only in Intent. */
  importedFrom?: 'claude-code';
  /** Unsupported settings that prevent launching this imported definition. */
  unsupportedFields?: string[];
  requiredSkills?: string[];
  missingSkills?: string[];
  id: string;
  name: string;
  description: string;
  codingAgent?: string;
  model?: string;
  roleReminder?: string;
  agentType?: string;
  hidden?: boolean;
  /**
   * Ordered delegation model options (additive, PROTOCOL §5.11): emitted on
   * `list`/`get` when the resolved list is non-empty, omitted otherwise
   * (never `null`/`[]` on the wire); accepted in `create`/`edit` spec bodies.
   */
  modelOptions?: { provider?: string; model: string; hint: string; reasoningEffort?: string }[];
  /**
   * Reasoning-effort level for the specialist's model (additive, PROTOCOL
   * §5.11): one of the model's catalog `effortLevels`. Omitted when the
   * specialist inherits the model default (never `null`/`""` on the wire).
   */
  reasoningEffort?: string;
  /**
   * Orchestration role (additive, PROTOCOL §5.11): 'orchestrator' power the
   * New Workspace modal's team card; 'internal' is excluded from the modal's
   * single-agent dropdown only. Omitted for standard specialists.
   */
  role?: 'orchestrator' | 'internal';
  /**
   * Specialist ids the orchestrator delegates to (additive, PROTOCOL §5.11).
   * Advisory/render-only; omitted when not declared.
   */
  teamAgents?: string[];
  /** Alternative ids that resolve to this specialist (PROTOCOL §5.11). */
  aliases?: string[];
  /**
   * Built-in avatar design id (additive, PROTOCOL §5.11). Free string on the
   * wire; unknown/absent values degrade to the client's fallback design.
   */
  icon?: string;
  prompt?: string;
  behaviorPrompt?: string;
  /**
   * Set by a paged `specialist.list` when this row's prompt alone exceeds the
   * page budget: `behaviorPrompt`/`prompt` are absent and `behaviorPromptBytes`
   * is their size (PROTOCOL §5.11 "Catalog list pages"). The client re-reads
   * the row with `specialist.get`; a row that still carries it must not be saved.
   */
  behaviorPromptOmitted?: boolean;
  behaviorPromptBytes?: number;
  source: 'project' | 'user' | 'bundled';
  isCustomized?: boolean;
  path?: string;
  /**
   * The base-tier (`bundled`) definition of the same id, on a user/project
   * override of a built-in (additive, PROTOCOL §5.11 `bundled` baseline).
   */
  bundled?: SpecialistBaseline;
  /** Set when a paged `specialist.list` dropped an oversized row's `bundled`. */
  bundledOmitted?: boolean;
  /**
   * Daemon-computed default-model preview (additive, PROTOCOL §5.11): the
   * model a no-model `agent.create` with this specialist would pin, resolved
   * by the daemon's single creation-time resolver in the request's `provider`
   * context. Both fields are omitted when resolution yields the provider CLI
   * default (clients render "Provider default").
   */
  resolvedModel?: string;
  resolvedProvider?: string;
  /** Effort from the matching model option or specialist, before Settings fallback. */
  resolvedReasoningEffort?: string;
}

export interface SpecialistImportDiagnostic {
  path: string;
  isDirectory?: boolean;
  source: 'user' | 'project';
  code: 'invalid' | 'unreadable' | 'broken-link' | 'too-large' | 'shadowed' | 'scan-limit';
  message: string;
  specialistId?: string;
  winnerPath?: string;
}

export interface SpecialistCatalog {
  specialists: SpecialistDef[];
  importDiagnostics?: SpecialistImportDiagnostic[];
}

export interface SpecialistsClient {
  /** Additive catalog view; legacy list/subscribe consumers keep their array API. */
  listCatalog?(
    provider?: string,
    workspaceId?: string,
    options?: { includeProject?: boolean; projectOnly?: boolean },
  ): Promise<SpecialistCatalog>;
  /**
   * Whether the daemon advertises `server.capabilities.specialistProjectOnly: 1` (PROTOCOL §5.11).
   * Returns `undefined` when the hello snapshot is transiently unavailable so callers do not pin
   * a pre-handshake fallback for the rest of the connection epoch.
   */
  supportsProjectOnly?(): Promise<boolean | undefined>;
  /** Drop any cached or in-flight unscoped global catalog read so the next caller starts fresh. */
  invalidateGlobalCatalog?(): void;
  subscribeCatalog?(handler: SubscriptionHandler<SpecialistCatalog>): Unsubscribe;
  /**
   * Merged bundled + user definitions (`specialist.list`, PROTOCOL
   * §5.11). The optional `provider` supplies the resolution context for the
   * `resolvedModel`/`resolvedProvider` preview fields (defaults to the
   * daemon's default provider; unknown provider → -32602).
   */
  list(provider?: string, workspaceId?: string): Promise<SpecialistDef[]>;
  subscribe(handler: SubscriptionHandler<SpecialistDef[]>): Unsubscribe;
  /**
   * Create a new specialist definition (`specialist.create`, PROTOCOL §5.11).
   * Errors if a specialist with the same id already exists in the target scope.
   */
  create(
    id: string,
    spec: SpecialistDef,
    scope?: 'project' | 'user',
    workspacePath?: string,
    workspaceId?: string,
  ): Promise<SpecialistDef>;
  /**
   * Edit an existing specialist definition (`specialist.edit`, PROTOCOL §5.11).
   * Errors if the specialist does not exist in the target scope.
   */
  edit(
    id: string,
    spec: SpecialistDef,
    scope: 'project' | 'user',
    workspacePath?: string,
    workspaceId?: string,
  ): Promise<SpecialistDef>;
  /**
   * Delete a specialist definition (`specialist.delete`, PROTOCOL §5.11).
   * Errors if the specialist does not exist in the target scope.
   * Bundled definitions are read-only and cannot be deleted.
   */
  delete(
    id: string,
    scope: 'project' | 'user',
    workspacePath?: string,
    workspaceId?: string,
  ): Promise<{ success: true }>;
}

export interface ModelsClient {
  list(providerId?: string, workspaceId?: string): Promise<AuggieModel[]>;
  subscribe(handler: SubscriptionHandler<AuggieModel[]>): Unsubscribe;
}

/**
 * Provider registry domain (`providers.catalog`, PROTOCOL §5.38).
 * Daemon-owned, with optional workspace routing context. Returns the full static provider registry
 * (gated-off rows included, in registry order).
 * THROWS on transport/daemon failure so the seeder can decide the fallback
 * (keep the last hydrated catalog rather than wiping it).
 */
export interface ProvidersClient {
  catalog(workspaceId?: string): Promise<ProviderCatalogResult>;
  /** `providers.profiles.*` (§5.54), administrator-only; call only when the catalog advertises `supportsProfiles`. */
  listProfiles(baseProviderId?: string): Promise<ProviderProfilesListResult>;
  createProfile(params: ProviderProfileCreateParams): Promise<ProviderProfileCreateResult>;
  updateProfile(params: ProviderProfileUpdateParams): Promise<ProviderProfileUpdateResult>;
  deleteProfile(profileId: string): Promise<ProviderProfileDeleteResult>;
  reorderProfiles(params: ProviderProfileReorderParams): Promise<ProviderProfileReorderResult>;
  /** `providers.profiles.updateDefault` (§5.54): the Default configuration's name and env. */
  updateDefault(params: ProviderDefaultUpdateParams): Promise<ProviderDefaultUpdateResult>;
}

/** Wire `period` mode for `stats.getUsage`. */
export type UsageStatsPeriod = '24h' | 'month' | 'year';

/**
 * The separate token counters for one `stats.getUsage` aggregation cell —
 * five disjoint buckets since intentd 0.8.20 (§5.23 / §5.36).
 */
export interface UsageTokenTotals {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  /**
   * Reasoning ("thought") tokens — a counter disjoint from `outputTokens`,
   * **omitted when zero or unreported** (§5.23), so an absent field means no
   * provider reported reasoning tokens.
   */
  thoughtTokens?: number;
}

/** Per-model rollup row (sorted desc by total tokens by the daemon). */
export interface UsageModelStats extends UsageTokenTotals {
  model: string;
  runs: number;
}

/** Per-provider rollup row (raw provider id; sorted desc by total tokens by the daemon). */
export interface UsageProviderStats extends UsageTokenTotals {
  provider: string;
  runs: number;
}

/** One of the 24 `byHourOfDay` cells (`hour` is the local-time hour label). */
export interface UsageHourStats extends UsageTokenTotals {
  hour: number;
}

/** One of the 12 `byMonth` cells (`month` is 1-based). */
export interface UsageMonthStats extends UsageTokenTotals {
  month: number;
}

/** One `byDay` cell: a local calendar day with any recorded activity. */
export interface UsageDayStats extends UsageTokenTotals {
  /** Local date, "YYYY-MM-DD". */
  date: string;
  runs: number;
}

/**
 * `stats.getUsage` result — aggregated usage for one period. The activity
 * fields (`toolCalls` … `activityTrackedSince`) are optional: an older daemon
 * omits them, which means "unknown", not zero.
 */
export interface UsageStatsResult {
  totals: UsageTokenTotals;
  runs: number;
  sessions: number;
  longestRunMs: number;
  linesAdded: number;
  linesDeleted: number;
  /** Tool calls that reached a terminal status. */
  toolCalls?: number;
  /** The subset of `toolCalls` that ended in an error. */
  toolCallsFailed?: number;
  /** Sum of completed-turn durations (agent time, not wall-clock time). */
  totalRunMs?: number;
  /** The subset of `sessions` created with a parent agent. */
  subAgentSessions?: number;
  /** Local days with activity, ascending; empty for 24h. */
  byDay?: UsageDayStats[];
  /** Local "YYYY-MM-DD" the activity counters started recording, or null. */
  activityTrackedSince?: string | null;
  byModel: UsageModelStats[];
  byProvider: UsageProviderStats[];
  byHourOfDay: UsageHourStats[];
  byMonth: UsageMonthStats[];
  /** Periods with any data at all (computed over ALL rows, not the request). */
  availablePeriods: { months: string[]; years: string[] };
}

export interface StatsClient {
  /**
   * Global usage-stats read (`stats.getUsage`) behind the agentic usage-stats
   * cards; no `workspaceId`. `key` ("YYYY-MM" / "YYYY") is required for
   * month/year and omitted for 24h; `tzOffsetMinutes` (minutes east of UTC)
   * shifts buckets into the client's local time before grouping. THROWS on
   * transport/daemon errors so the overlay can render an explicit error state.
   */
  getUsage(
    period: UsageStatsPeriod,
    key: string | undefined,
    tzOffsetMinutes: number,
  ): Promise<UsageStatsResult>;
}

/** Mounted volume snapshot returned by `storage.status` (PROTOCOL §5.61). */
export interface StorageVolumeSnapshot {
  mountPoint?: string;
  availableBytes: number;
  totalBytes: number;
  usedBytes: number;
  sampledAt: string;
}

/** Disk consumption rate and exhaustion prediction (`storage.status`, §5.61). */
export interface StorageRateSummary {
  consumptionBytesPerSec: number;
  windowHours: number;
  sampleCount: number;
  predictedTimeToFullSecs: number | null;
}

/** One persisted disk-space time-series point (`storage.status`, §5.61). */
export interface StorageDiskSample {
  sampledAt: string;
  availableBytes: number;
  totalBytes: number;
  consumptionBytesPerSec: number | null;
}

/** Reclaimable bytes aggregated by category (`storage.status`, §5.61). */
export interface StorageCategoryTotal {
  category: string;
  bytes: number;
  count: number;
}

export type StorageItemCategory =
  | 'orphaned_trash'
  | 'agent_tmp'
  | 'os_temp'
  | 'repo_cache'
  | 'tool_outputs'
  | 'daemon_script_output'
  | 'daemon_agent_logs'
  | 'daemon_old_logs'
  | 'build_artifact'
  | 'archived_workspace'
  | 'orphaned_workspace';

/** One prioritized reclaimable item (`storage.status`, §5.61). */
export interface StorageReclaimableItem {
  id: string;
  tier: number;
  category: StorageItemCategory | string;
  label: string;
  path: string;
  bytes: number;
  fileCount: number;
  idleDays: number;
  workspaceId: string | null;
  workspaceTitle: string | null;
  repository?: string | null;
  artifactType: string | null;
  autoEligible: boolean;
  reason: string;
}

/** Cached storage scan snapshot (`storage.status`, §5.61). */
export interface StorageInventorySnapshot {
  scannedAt: string | null;
  scanDurationMs: number | null;
  scanning: boolean;
  totalReclaimableBytes: number;
  activeWorkspacesBytes: number;
  protectedDirtyCount: number;
  protectedTrackedCount: number;
  byCategory: StorageCategoryTotal[];
  items: StorageReclaimableItem[];
}

/** Audit log entry for a completed deletion (`storage.status`, §5.61). */
export interface StorageCleanupLogEntry {
  id: string;
  deletedAt: string;
  path: string;
  category: string;
  tier: number;
  bytesFreed: number;
  trigger: 'manual' | 'auto_low_space' | 'auto_predicted' | string;
}

/** Full reply of `storage.status` (PROTOCOL §5.61). */
export interface StorageStatusResponse {
  volume: StorageVolumeSnapshot | null;
  rate: StorageRateSummary;
  history: StorageDiskSample[];
  inventory: StorageInventorySnapshot;
  recentCleanups: StorageCleanupLogEntry[];
}

/** Reply of `storage.scan` (PROTOCOL §5.61). */
export interface StorageScanResponse {
  scanning: boolean;
  started: boolean;
}

/** One deleted (or dry-run planned) storage item. */
export interface StorageCleanupItemResult {
  id: string;
  path: string;
  bytesFreed: number;
}

/** One item that could not be deleted. */
export interface StorageCleanupFailure {
  id: string;
  path: string;
  error: string;
}

/** Reply of `storage.delete` (PROTOCOL §5.61). */
export interface StorageDeleteResponse {
  deleted: StorageCleanupItemResult[];
  failed: StorageCleanupFailure[];
  totalBytesFreed: number;
}

/** Reply of `storage.runCleanup` (PROTOCOL §5.61). */
export interface StorageRunCleanupResponse {
  dryRun: boolean;
  deleted: StorageCleanupItemResult[];
  totalBytesFreed: number;
  remainingAvailableBytes: number | null;
}

/** Daemon-global storage monitoring and cleanup client (PROTOCOL §5.61). */
export interface StorageClient {
  status(rangeHours?: number): Promise<StorageStatusResponse>;
  scan(force?: boolean): Promise<StorageScanResponse>;
  delete(itemIds: string[]): Promise<StorageDeleteResponse>;
  runCleanup(options?: {
    dryRun?: boolean;
    includeArchivedWorkspaces?: boolean;
  }): Promise<StorageRunCleanupResponse>;
}

/** Optional domain-vocabulary hints for `voice.transcribe` (PROTOCOL §5.41). */
export interface VoiceTranscribeContext {
  /** Free-form style/context hint (OpenAI prompt; ignored by ElevenLabs). */
  prompt?: string;
  /** Domain keyterms (workspace title, branch, agent names, …). */
  keyterms?: string[];
}

/** Transcription providers `voice.transcribe` accepts per call (PROTOCOL §5.41). */
export type VoiceTranscribeProvider = 'elevenlabs' | 'openai' | 'fal' | 'whisper';

/** `voice.transcribe` result (PROTOCOL §5.41). */
export interface VoiceTranscribeResult {
  text: string;
  /** The provider that actually served the request. */
  provider: VoiceTranscribeProvider;
  /** Transcribed audio duration in ms; always present, `null` when unknown. */
  durationMs: number | null;
}

/** `voice.getWorkspaceVocabulary` result (PROTOCOL §5.41). */
export interface VoiceWorkspaceVocabularyResult {
  /** The auto-derived workspace terms only (user `voice.vocabulary` not merged in). */
  terms: string[];
}

/** Local Whisper model ids accepted by `voice.whisper.model` (PROTOCOL §5.41). */
export type VoiceWhisperModelId =
  'tiny' | 'base' | 'base.en' | 'small' | 'small.en' | 'large-v3-turbo-q5_0';

/** Download state of one local Whisper model (PROTOCOL §5.41). */
export type VoiceWhisperModelState = 'absent' | 'downloading' | 'ready';

/** One row of `voice.whisperModels.list` (PROTOCOL §5.41). */
export interface VoiceWhisperModel {
  id: VoiceWhisperModelId;
  sizeBytes: number;
  englishOnly: boolean;
  state: VoiceWhisperModelState;
  downloadedBytes: number;
  /** Last failed download; cleared by the next download or delete. */
  error: string | null;
}

/** `voice.whisperModels.list` result (PROTOCOL §5.41). */
export interface VoiceWhisperModelsListResult {
  models: VoiceWhisperModel[];
  /** The `voice.whisper.model` setting. */
  selected: VoiceWhisperModelId;
}

export interface VoiceWhisperModelsClient {
  /** `voice.whisperModels.list`: every curated model with its download state. */
  list(): Promise<VoiceWhisperModelsListResult>;
  /** `voice.whisperModels.download`: starts a background download (idempotent); poll `list` for progress. */
  download(model: VoiceWhisperModelId): Promise<{ state: 'downloading' | 'ready' }>;
  /** `voice.whisperModels.delete`: deletes the file and cancels a running download. */
  delete(model: VoiceWhisperModelId): Promise<{ deleted: boolean }>;
}

export interface VoiceClient {
  /**
   * Daemon-owned speech-to-text (`voice.transcribe`, PROTOCOL §5.41).
   * Base64-encodes the recorded audio and forwards it with the container
   * MIME type and optional context hints. Daemon-global — the optional
   * `workspaceId` (§5.41) opts the call into workspace-vocabulary injection
   * (tolerant server-side: a stale/unknown id is never an error).
   * THROWS on transport/daemon errors — including the descriptive
   * no-API-key `-32603` — so callers surface them explicitly.
   * `provider` pins the provider the audio format was chosen for; without
   * it the daemon uses its `voice.provider` setting. `requestId` is a
   * log-correlation ID the daemon writes on its own `voice.transcribe` lines.
   */
  transcribe(
    audio: Blob,
    mimeType: string,
    context?: VoiceTranscribeContext,
    workspaceId?: string,
    provider?: VoiceTranscribeProvider,
    requestId?: string,
  ): Promise<VoiceTranscribeResult>;
  /**
   * A workspace's auto-derived vocabulary (`voice.getWorkspaceVocabulary`,
   * PROTOCOL §5.41) — derived terms only, for client-side (OS-engine)
   * transcription biasing and Settings previews. `workspaceId` is required;
   * an unknown id is the standard not-found `-32602`.
   */
  getWorkspaceVocabulary(workspaceId: string): Promise<VoiceWorkspaceVocabularyResult>;
  /**
   * Local Whisper model management (PROTOCOL §5.41), OwnerOnly. Gate every
   * call on `server.capabilities.localWhisper`; older daemons lack the methods.
   */
  readonly whisperModels: VoiceWhisperModelsClient;
}

export interface BrowserClient {
  recentUrls(workspaceId: string): Promise<RecentUrl[]>;
  subscribe(handler: SubscriptionHandler<RecentUrl[]>): Unsubscribe;
  /*
   * Daemon tab registry (REV-2, `browser.*` tab methods). Tabs are
   * workspace-bound rows keyed by `tabId`; the reporting host is the
   * connection's hello'd `clientId`, never a wire parameter.
   */
  /** `browser.listTabs { workspaceId }` → the workspace's rows with host presence. */
  listTabs(workspaceId: string): Promise<BrowserTabListing[]>;
  /**
   * `browser.listTabs { hosted: true }` → every open row this connection's
   * hello'd client hosts, across workspaces; `null` on a daemon without it.
   */
  listHostedTabs(): Promise<BrowserTabListing[] | null>;
  /** `browser.upsertTab { workspaceId, tab }` (host only) → the stored row. */
  upsertTab(workspaceId: string, tab: Omit<BrowserTabInput, 'workspaceId'>): Promise<BrowserTab>;
  /** `browser.removeTab { tabId }` (host only): host-reported close. */
  removeTab(tabId: string): Promise<{ ok: true }>;
  /**
   * `browser.syncTabs { tabs }` (host only): full snapshot of this host's
   * tabs → `drop`, the tabIds the daemon rejected (stale / foreign rows) that
   * the host must close locally.
   */
  syncTabs(tabs: BrowserTabInput[]): Promise<{ drop: string[] }>;
  /**
   * `browser.navigateTab { tabId, url }` (any client): routed to the tab's
   * host → the `navigate` action's `{ action, success, result?, error? }` envelope.
   */
  navigateTab(tabId: string, url: string): Promise<BrowserActionEnvelope>;
  /**
   * `browser.closeTab { tabId, force? }` (any client). Without `force` the
   * host must be connected (typed error otherwise, no mutation); `force`
   * tombstones the row regardless of connectivity.
   */
  closeTab(tabId: string, options?: { force?: boolean }): Promise<{ ok: true }>;
}

/**
 * Connected-clients domain (REV-2, PROTOCOL §5.17). `list` is the daemon's
 * live logical-client registry; `ownClientId` is the identity THIS renderer's
 * connection presents on `client.hello`, so later consumers can compute
 * `isHost = hostClientId === ownClientId`.
 */
export interface ClientsClient {
  /** `client.list` → every connected logical client. */
  list(workspaceId?: string): Promise<LiveClient[]>;
  /** The stable `clientId` the daemon confirmed for this connection. */
  ownClientId(): Promise<string>;
}

/**
 * GitHub-URL branch listing (`github.branches.list` + `github.repos.get`,
 * §5.27) for a repo the user has not cloned yet: remote branch names plus the
 * repo's default branch when the metadata read succeeds.
 */
export interface GitHubBranchListing {
  branches: string[];
  defaultBranch?: string;
}

/**
 * Cached-refs branch listing (`github.branches.listCached`, §5.27): branch
 * names read from the daemon's local repo cache (`source: "cache"`) — or,
 * on a cache miss, from the daemon's one-round-trip `git ls-remote`
 * fallback (`source: "ls-remote"` with `cached: false`). A failed fallback
 * folds to the plain miss — `{ cached: false, branches: [] }` with `source`
 * omitted — the same shape pre-fallback daemons always return (`source` is
 * absent on older daemons).
 */
export interface GitHubCachedBranchListing {
  cached: boolean;
  branches: string[];
  defaultBranch?: string;
  source?: 'cache' | 'ls-remote';
}

/**
 * Remote repo-config read (`github.repoConfig.get`, §5.27) for a GitHub
 * repo with no local checkout: the committed `.intent/config.json` fetched
 * via the contents API. `config` is null when the file (or repo/ref) is
 * missing; a present but invalid file folds tolerantly to `{}` on the daemon.
 */
export interface GitHubRepoConfigResult {
  config: Record<string, unknown> | null;
  exists: boolean;
}

/**
 * Normalized single-value PR state (the wire carries `state` + `merged` +
 * `draft` + `isInMergeQueue`). `'queued'` is an open, non-draft PR sitting in
 * the merge queue (`isInMergeQueue: true`).
 */
export type GitHubPullRequestState = 'open' | 'closed' | 'merged' | 'draft' | 'queued';

/**
 * One pull request (`github.pulls.get`, §5.27) normalized for link previews:
 * the wire's `state` + `merged` + `draft` + `isInMergeQueue` collapse into a
 * single `state` (merged → `'merged'`, closed → `'closed'`, draft →
 * `'draft'`, `isInMergeQueue: true` → `'queued'`, else `'open'`).
 */
export interface GitHubPullRequestDetails {
  owner: string;
  repo: string;
  number: number;
  title: string;
  state: GitHubPullRequestState;
  /** `user.login` of the PR author. */
  author: string;
  createdAt: string;
  updatedAt: string;
  url: string;
  headRef: string;
  baseRef: string;
  /** Queue position and time-to-merge estimate; only on a `'queued'` PR whose daemon reports it. */
  mergeQueue?: MergeQueueEntry;
}

/** One issue (`github.issues.get`, §5.27) normalized for link previews. */
export interface GitHubIssueDetails {
  owner: string;
  repo: string;
  number: number;
  title: string;
  state: 'open' | 'closed';
  /** `user.login` of the issue author. */
  author: string;
  createdAt: string;
  updatedAt: string;
  url: string;
}

export interface IntegrationsClient {
  captureRepositoryCheckout(
    query: import('$shared/types/repository-checkout').CheckoutCaptureQuery,
  ): Promise<
    import('$shared/types/repository-checkout').CheckoutResult<
      import('$shared/types/repository-checkout').RepositoryCheckoutSession
    >
  >;
  /** Admitted GitLab details on the original workspace connection; never falls back. */
  captureRepositoryResource(
    workspaceId: string,
  ): Promise<import('$shared/types/repository-resource-read').RepositoryResourceSession>;
  githubUser(workspaceId?: string): Promise<GitHubUser | null>;
  /**
   * One pull request by number (`github.pulls.get`, §5.27). THROWS on
   * transport/daemon errors (e.g. "GitHub is not configured.") and when the
   * daemon reports no such PR, so the link hover card renders an explicit
   * URL-only fallback — never a fabricated card.
   */
  githubPullRequest(
    owner: string,
    repo: string,
    number: number,
    workspaceId?: string,
  ): Promise<GitHubPullRequestDetails>;
  /**
   * One issue by number (`github.issues.get`, §5.27). Same THROWS contract as
   * `githubPullRequest`.
   */
  githubIssue(
    owner: string,
    repo: string,
    number: number,
    workspaceId?: string,
  ): Promise<GitHubIssueDetails>;
  /**
   * Remote branch names for a GitHub repo (`github.branches.list`, §5.27),
   * with the default branch from `github.repos.get` (best-effort). Unlike the
   * issue reads this THROWS on transport/daemon errors (e.g. "GitHub is not
   * configured.") so the workspace-initializer BranchSelector can render an
   * explicit error/auth state — never a fabricated branch list. An optional
   * `prefix` narrows the listing server-side (GitHub's `refs/heads/{prefix}`
   * matching-refs semantics) so branches beyond the first page are findable.
   */
  githubBranches(
    owner: string,
    repo: string,
    prefix?: string,
    workspaceId?: string,
  ): Promise<GitHubBranchListing>;
  /**
   * Branch names from the daemon's local repo cache — or its `git ls-remote`
   * fallback on a cache miss (`github.branches.listCached`, §5.27) — purely
   * a fast first paint for the BranchSelector. NEVER throws: failures fold
   * to a cold-cache miss (`{ cached: false, branches: [] }`) so
   * `githubBranches` stays the only error authority.
   */
  githubBranchesCached(
    owner: string,
    repo: string,
    workspaceId?: string,
  ): Promise<GitHubCachedBranchListing>;
  /**
   * The repo's committed `.intent/config.json` (`github.repoConfig.get`,
   * §5.27) for a GitHub repo without a local checkout. `ref` defaults to
   * the repo's default branch on the daemon when omitted. THROWS on
   * transport/daemon errors (e.g. unauthenticated private repo); the
   * setup-script probe folds failures to "no script" at the call site.
   */
  githubRepoConfig(
    owner: string,
    repo: string,
    ref?: string,
    workspaceId?: string,
  ): Promise<GitHubRepoConfigResult>;
  linearIssues(workspaceId?: string): Promise<LinearIssueResult[]>;
  sentryIssues(workspaceId?: string): Promise<SentryIssueResult[]>;
  subscribe(handler: SubscriptionHandler<{ githubUser: GitHubUser | null }>): Unsubscribe;
}

export interface SystemClient {
  status(): Promise<SystemStatusState>;
  releaseNotes(): Promise<ReleaseNotes | null>;
  autoUpdate(): Promise<AutoUpdateState | null>;
  subscribe(handler: SubscriptionHandler<SystemStatusState>): Unsubscribe;
}

/** Pairing info for WebSocket API (server.pairingInfo, local-only UDS) */
export interface ServerPairingInfo {
  token: string;
  certFingerprint: string;
  port: number | null;
  path: string;
  localIps: string[];
  hostname: string;
  /**
   * Additive tailcat tunnel address (§5.2): present only when the tunnel is
   * enabled and up; absent on older daemons or while the tunnel is down.
   */
  tcAddress?: string;
  /**
   * Additive bind-candidate enumeration: the machine's non-loopback IPv4
   * addresses regardless of the current bind set (unlike `localIps`, which is
   * bind-filtered). Absent on older daemons.
   */
  availableIps?: string[];
}

export interface ServerClient {
  /** server.pairingInfo — local-only (UDS); returns pairing credentials. Throws on remote calls. */
  pairingInfo(): Promise<ServerPairingInfo>;
  /** server.rotateToken — local-only (UDS); mints a new token. Throws when INTENTD_AUTH_TOKEN is set. */
  rotateToken(): Promise<{ token: string }>;
}

/** `push.status` (PROTOCOL §5.58): this machine's push relay state for the caller. */
export interface PushStatus {
  enabled: boolean;
  relayUrl: string;
  daemonId: string | null;
  linked: boolean;
  /** Phones linked to this machine as last reported by the relay; null until it reports. */
  linkedDevices: number | null;
  publishing: boolean;
}

export interface PushClient {
  /** `push.status`; null when the daemon predates the method (-32601). */
  status(): Promise<PushStatus | null>;
}

/** Filter options for `event.query` (PROTOCOL §5.10); all optional. */
export interface EventQueryOptions {
  eventType?: string;
  actorType?: string;
  actorId?: string;
  path?: string;
  minutesAgo?: number;
  limit?: number;
}

/** Cursor options for the opt-in paginated `event.query` envelope. */
export interface EventQueryPageOptions extends EventQueryOptions {
  nextToken?: string;
}

/** One newest→oldest page returned by paginated `event.query`. */
export interface EventQueryPage {
  items: WorkspaceEvent[];
  nextToken: string | null;
}

export interface EventsClient {
  /** Boot snapshot of the workspace event stream, oldest→newest. */
  list(workspaceId: string): Promise<WorkspaceEvent[]>;
  /**
   * Historical `event.query` read (PROTOCOL §5.10). Returns matching events in
   * wire order (newest→oldest); the daemon defaults `limit` to 50.
   */
  query(workspaceId: string, options?: EventQueryOptions): Promise<WorkspaceEvent[]>;
  /** Paginated historical read; `nextToken` continues toward older events. */
  queryPage(workspaceId: string, options?: EventQueryPageOptions): Promise<EventQueryPage>;
  subscribe(workspaceId: string, handler: SubscriptionHandler<WorkspaceEvent[]>): Unsubscribe;
}

/**
 * Serialized draft attachment (opaque to the daemon; stored verbatim per
 * PROTOCOL §5.16 `drafts.*`). FE-authored projection of an image or
 * placed-attachment `ContextItem` — the non-serializable `File` handle is
 * dropped. Image items persist their base64 bytes; placed attachments
 * persist only the registry UUID + metadata.
 */
export interface DraftAttachment {
  id: string;
  type: string;
  label: string;
  description?: string;
  /** Opaque text carried by content-backed context items such as selections. */
  content?: string;
  path?: string;
  imageData?: string;
  imageMimeType?: string;
  attachmentId?: string;
  attachmentMimeType?: string;
  attachmentSize?: number;
  /** Absolute host path of a staged (not-yet-placed) non-image file. The
   * draft persists the path only — no bytes — and placement copies from it
   * at redemption; a path gone stale by then fails into a failed pill. */
  sourcePath?: string;
  /**
   * Only ever `'failed'`: a chat-input item persisted while its placement
   * was in flight or failed. The restore renders it as a blocking failed
   * pill whose retry re-places from `sourcePath` — never a silent drop.
   * Absent on pre-workspace staged items (placed at create redemption)
   * and on placed/image attachments.
   */
  placementStatus?: 'failed';
}

/** Drafts client for persistent chat input drafts (PROTOCOL §5.16). */
export interface DraftsClient {
  /** Get the calling client's draft for (workspaceId, agentId), or null if none */
  get(
    workspaceId: string,
    agentId: string,
  ): Promise<{ text: string; attachments?: DraftAttachment[]; updatedAt: string } | null>;

  /** Upsert the calling client's draft (empty text with no attachments clears it) */
  set(
    workspaceId: string,
    agentId: string,
    text: string,
    attachments?: DraftAttachment[],
  ): Promise<{ ok: true; updatedAt: string }>;

  /** Delete the calling client's draft (idempotent) */
  clear(workspaceId: string, agentId: string): Promise<{ ok: true }>;
}

/** The aggregate seam exposing every backend domain to the renderer. */
export interface AppClient {
  workspaces: WorkspacesClient;
  agents: AgentsClient;
  chat: ChatClient;
  terminals: TerminalsClient;
  settings: SettingsClient;
  files: FilesClient;
  git: GitClient;
  notes: NotesClient;
  tasks: TasksClient;
  comments: CommentsClient;
  scripts: ScriptsClient;
  setupScripts: SetupScriptsClient;
  skills: SkillsClient;
  specialists: SpecialistsClient;
  models: ModelsClient;
  providers: ProvidersClient;
  stats: StatsClient;
  storage: StorageClient;
  voice: VoiceClient;
  browser: BrowserClient;
  integrations: IntegrationsClient;
  system: SystemClient;
  server: ServerClient;
  push: PushClient;
  events: EventsClient;
  drafts: DraftsClient;
  clients: ClientsClient;
}
