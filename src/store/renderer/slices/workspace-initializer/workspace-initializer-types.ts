import type { Collection } from '@themislib/themis/utils/collections/collection-utils';
import type { OnboardingStep } from '../onboarding/onboarding-types';
import type { RepositoryCheckoutDraft } from '../repository-checkout/repository-checkout-types';
import type { RepositoryTarget } from '$shared/types/repository-context';
import type { CreateWorkspaceRequest, Workspace } from '$shared/types';
import type { KnownRepo } from '$shared/types/known-repo';
import type { CheckoutSelection } from '$shared/types/repository-checkout';
import type { SetupScriptNameSource } from '$features/setup-scripts/repo-config';
import type { BaseRefreshFailure } from '$shared/types/base-refresh-failure';
import type { SubmittedStartOn } from '$features/remote-machines/start-on';

type WorkspaceInitializerRepoType = 'local' | 'github' | 'remote';

export interface WorkspaceInitializerRemoteSetup {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  password?: string;
  keyPath?: string;
  useAgent?: boolean;
  workspacePath: string;
  lastUsedRepo?: string;
  lastUsed?: string;
  transport?: 'ssh' | 'websocket';
  wsUrl?: string;
  branch?: string;
}

export interface WorkspaceInitializerRepoSelection {
  path: string;
  type: WorkspaceInitializerRepoType;
  githubUrl?: string;
  isNewRepo?: boolean;
  isValidPath?: boolean;
  scope?: string;
  remoteSetup?: WorkspaceInitializerRemoteSetup;
  /**
   * A plain (non-git) folder remembered from the last create (Labs). The next
   * form re-checks the folder before restoring it as an existing plain folder.
   */
  plainFolder?: true;
}

export interface WorkspaceInitializerRecentRepo {
  path: string;
  type: 'local' | 'github';
  githubUrl?: string;
  name: string;
  owner?: string;
  /** Display identity only; null explicitly marks unqualified legacy metadata. */
  repositoryIdentity?: RepositoryTarget | null;
  /**
   * The folder of a plain-folder workspace row (Labs). A hint only: picking
   * the entry still probes the folder; the hint applies when the probe cannot run.
   */
  plainFolder?: true;
  /** ISO time the repo was last used (registry or newest workspace), when known. */
  lastUsedAt?: string;
}

export interface WorkspaceInitializerRecentRepoRefresh {
  id: string;
  requestId: string;
  admission: string;
  status: 'pending' | 'ready' | 'failed';
  repos: WorkspaceInitializerRecentRepo[];
  workspaces: Workspace[];
  registryRepos: KnownRepo[];
}

export interface WorkspaceInitializerDirectoryStatus {
  exists: boolean;
  isDirectory: boolean;
  isEmpty: boolean;
  isGitRepo: boolean;
  path: string;
  parentGitRoot?: string;
  relativePathFromGitRoot?: string;
  isSubdirectoryOfGitRepo?: boolean;
}

export interface WorkspaceInitializerDirectoryStatusCheck {
  id: string;
  requestId: string;
  admission: string;
  path: string;
  status: 'pending' | 'ready' | 'failed' | 'unsupported';
  result: WorkspaceInitializerDirectoryStatus | null;
}

export interface WorkspaceInitializerAgentSettings {
  selectedSpecialist?: string | null;
  /** Bare model id of an explicit pick, paired with `selectedProvider`. */
  selectedModel?: string;
  modelWasOverridden?: boolean;
  /** Absent inherits defaults; blank remembers an explicit clear. */
  selectedReasoningEffort?: string;
  isTeamMode?: boolean;
  /** Provider the persisted `selectedModel` belongs to. */
  selectedProvider?: string;
  /**
   * New Workspace → Start On: the machine the first agent starts on; absent or
   * blank for the current backend. Sent as `initialAgent.placement`.
   */
  startOnMachineId?: string;
}

export interface CompactWorkspaceInitializerFormState extends WorkspaceInitializerAgentSettings {
  repoPath?: string;
  repoType?: WorkspaceInitializerRepoType | 'gitlab';
  repositoryCheckoutDraft?: RepositoryCheckoutDraft;
  githubUrl?: string;
  branch?: string;
  isNewRepo?: boolean;
  isValidPath?: boolean;
  scope?: string;
  scopeRepoPath?: string;
  remoteSetup?: WorkspaceInitializerRemoteSetup | null;
  skipIsolation?: boolean;
}

export interface WorkspaceInitializerOnboardingFormState {
  projectSelection: {
    type?: WorkspaceInitializerRepoType | 'new';
    repoPath?: string;
    branch?: string;
    scope?: string;
    githubUrl?: string;
    projectName?: string;
    isValid?: boolean;
  } | null;
  skipIsolation?: boolean;
  /** User-picked bare model id for the initial Coordinator agent (step 3 picker). */
  selectedModel?: string;
  /** Whether the user explicitly overrode the model (vs the auto-resolved default). */
  modelWasOverridden?: boolean;
  /** Provider the picked `selectedModel` belongs to. */
  selectedProvider?: string;
  step?: OnboardingStep;
}

/**
 * GitHub issue/PR selected from a chat link action, pending insertion into the
 * new-workspace initializer prompt as a context mention. Transient (not persisted);
 * cleared as soon as the initializer consumes it.
 */
export interface WorkspaceInitializerPendingGitHubPrefill {
  owner: string;
  repo: string;
  number: number;
  kind: 'issue' | 'pr';
  url: string;
  /** Already-read PR branches; available on both browser and Electron Home. */
  sourceBranch?: string;
  targetBranch?: string;
  title?: string;
}

/**
 * Linear issue selected from a link action, pending insertion into the
 * new-workspace initializer prompt as a context mention. Transient (not persisted);
 * cleared as soon as the initializer consumes it.
 */
export interface WorkspaceInitializerPendingLinearPrefill {
  workspace?: string;
  identifier: string;
  url: string;
  title?: string;
}

export interface WorkspaceInitializerHydrationState {
  compactFormState?: CompactWorkspaceInitializerFormState | null;
  onboardingFormState?: WorkspaceInitializerOnboardingFormState | null;
  lastSelectedRepo?: WorkspaceInitializerRepoSelection | null;
  branchByRepo?: Record<string, string>;
  defaultParentPath?: string;
  recentRepos?: WorkspaceInitializerRecentRepo[];
  dismissedRecentRepoKeys?: Record<string, true>;
  remoteSetups?: WorkspaceInitializerRemoteSetup[];
  lastSubmittedAgent?: WorkspaceInitializerAgentSettings | null;
  /** Last created agent setup per repository (`agentSettingsRepoKey`), oldest first. */
  agentByRepo?: Record<string, WorkspaceInitializerAgentSettings>;
  /** Specialist ids used to create workspaces, most recent first. */
  recentSpecialistIds?: string[];
}

export interface WorkspaceInitializerDraftAttachment {
  id: string;
  type: string;
  label: string;
  description?: string;
  content?: string;
  path?: string;
  imageData?: string;
  imageMimeType?: string;
  attachmentId?: string;
  attachmentMimeType?: string;
  attachmentSize?: number;
  sourcePath?: string;
  placementStatus?: 'failed';
}

export interface WorkspaceInitializerDraftPayload {
  text: string;
  attachments?: WorkspaceInitializerDraftAttachment[];
}

export interface WorkspaceInitializerDraftRestore {
  id: string;
  requestId: string;
  status: 'pending' | 'restored' | 'empty' | 'error';
  text: string;
  attachments: WorkspaceInitializerDraftAttachment[];
}

export interface WorkspaceInitializerDraftClear {
  id: string;
  requestId: string;
  ownerRequestId?: string;
  status: 'pending' | 'success' | 'failure';
}

export type WorkspaceInitializationJson =
  | null
  | boolean
  | number
  | string
  | WorkspaceInitializationJson[]
  | { [key: string]: WorkspaceInitializationJson };

/** Serializable projection of a pre-workspace attachment/context item. */
export interface WorkspaceInitializationStagedItem {
  id: string;
  type: 'file' | 'note' | 'selection' | 'workspace' | 'memory' | 'personality' | 'folder';
  label: string;
  description?: string;
  content?: string;
  path?: string;
  metadata?: Record<string, WorkspaceInitializationJson>;
  imageData?: string;
  imageMimeType?: string;
  attachmentId?: string;
  attachmentMimeType?: string;
  attachmentSize?: number;
  placementStatus?: 'placing' | 'failed' | 'placed';
  placementProgress?: number;
  placementError?: string;
  sourcePath?: string;
  placementIdempotencyKey?: string;
  placementFileName?: string;
  placementAttachmentId?: string;
}

interface WorkspaceInitializationImageBlock {
  type: 'image';
  data?: string;
  mimeType?: string;
  attachmentId?: string;
  placementIdempotencyKey?: string;
  placementFileName?: string;
}

export interface WorkspaceInitializationConsumer {
  id: string;
  resourceId: string;
}

export interface WorkspaceInitializationHeldMessage {
  content: string;
  imageBlocks: WorkspaceInitializationImageBlock[];
  contextReferences: WorkspaceInitializationJson[];
}

export interface WorkspaceInitializationRequest {
  entrypoint: 'compact' | 'onboarding';
  admission: string;
  createRequest?: CreateWorkspaceRequest;
  resume?: {
    workspaceId: string;
    agentId?: string;
    workspacePath?: string;
    /**
     * The workspace was created but never installed (its follow-up read failed
     * after a remote `launch-failed`): read and install it before continuing.
     */
    install?: boolean;
  };
  pull?: { repositoryPath: string; branch: string };
  agentTitle: string;
  stagedItems: WorkspaceInitializationStagedItem[];
  heldMessage?: WorkspaceInitializationHeldMessage;
  /**
   * Deliver `heldMessage` (staged attachment placement + first `agent.sendMessage`)
   * in the background once the workspace is installed so the caller can dismiss
   * and open the workspace immediately instead of waiting on uploads or remote
   * home checkout setup.
   */
  deliverHeldMessageInBackground?: boolean;
  lastSubmittedAgent: WorkspaceInitializerAgentSettings;
  /** Repository (`agentSettingsRepoKey`) to remember `lastSubmittedAgent` for once created. */
  rememberAgentRepoKey?: string;
  /** Base branch to remember for the repository once the workspace is created. */
  rememberBranch?: { repoPath: string; branch: string };
  selectedPrNumber?: number;
  recentGitHubRepository?: { repository: string; name: string; owner: string; githubUrl: string };
  /** Last-used setup script recorded for the repository once the workspace is created. */
  setupScriptRecord?: WorkspaceInitializationSetupScriptRecord;
  /** Form completion applied once the workspace is created, before the success outcome. */
  completion?: WorkspaceInitializationCompletion;
  /** Set on a Continue create (`skipBaseRefresh`): warn on this computer once it succeeds. */
  staleBase?: WorkspaceInitializationStaleBase;
  /**
   * Import this existing session as the first agent (`agent.importSession`)
   * once the workspace exists, instead of creating an initial agent.
   */
  importSession?: WorkspaceInitializationImportSession;
  /**
   * Provider of an inline `workspace.create { importSession }` (`workspaceCreateAtomic: 1`)
   * so the saga can show the non-forked info toast from the create result without
   * any follow-up RPC.
   */
  importSessionProvider?: string;
}

interface WorkspaceInitializationImportSession {
  provider: string;
  sessionId: string;
  name?: string;
}

export interface WorkspaceInitializationSetupScriptRecord {
  repoPath: string;
  githubUrl?: string;
  name: string;
  content: string;
  nameSource: SetupScriptNameSource;
}

interface WorkspaceInitializationCompletion {
  draft?: { ownerId: string; restoreRequestId: string; clear: boolean };
  lastSelectedRepo?: WorkspaceInitializerRepoSelection;
  compactFormState?: CompactWorkspaceInitializerFormState;
  onboarding?: true;
}

/** Editor context mention (issue, PR, …) captured at submit. */
interface WorkspaceInitializationContextMention {
  itemType?: string;
  provider?: string;
  identifier: string;
  title: string;
  url?: string;
  description?: string;
  metadata?: string;
}

/** Editor file/terminal/script mention captured at submit. */
interface WorkspaceInitializationFileMention {
  type: string;
  id?: string;
  label?: string;
  uri?: string;
  meta?: Record<string, WorkspaceInitializationJson>;
}

export interface WorkspaceInitializationPreparationSnapshot {
  runtimeReferences: WorkspaceInitializationJson[];
  setupScript: string;
  setupScriptName: string;
  setupScriptNameSource: SetupScriptNameSource;
  repoConfigScript: string | null;
  repoConfigScriptRepo: string | null;
  repoConfigUnavailable?: boolean;
}

interface WorkspaceInitializationSubmissionBase {
  admission: string;
  /** One-shot component-local preparation registered outside serializable Redux state. */
  preparationId?: string;
  prompt: string;
  contextMentions: WorkspaceInitializationContextMention[];
  fileMentions: WorkspaceInitializationFileMention[];
  /** Terminal/script references resolved from widget snapshots at submit. */
  runtimeReferences: WorkspaceInitializationJson[];
  stagedItems: WorkspaceInitializationStagedItem[];
  setupScript: string;
  setupScriptName: string;
  setupScriptNameSource: SetupScriptNameSource;
  repoConfigScript: string | null;
  repoConfigScriptRepo: string | null;
  branchBehind: number;
  pullEnabled: boolean;
  skipIsolation: boolean;
  /**
   * Plain-folder create (Labs, PROTOCOL §5.1): `'existing'` works in an
   * existing non-git folder, `'new'` has the daemon create the folder. Absent
   * or null keeps today's git create.
   */
  plainFolder?: 'existing' | 'new' | null;
  selectedPrNumber: number | null;
  draft: NonNullable<WorkspaceInitializationCompletion['draft']>;
  /**
   * Continue from last-fetched after a `base-refresh-failed` create (PROTOCOL
   * §9.2): the same create is re-sent with `skipBaseRefresh: true`, and a
   * may-be-out-of-date toast names this base and remote once it succeeds.
   */
  continueFromLastFetched?: WorkspaceInitializationStaleBase;
}

/** The base a Continue create started from without refreshing it. */
export interface WorkspaceInitializationStaleBase {
  baseRef: string;
  remote: string;
}

export interface CompactWorkspaceInitializationSubmission extends WorkspaceInitializationSubmissionBase {
  entrypoint: 'compact';
  repoType: WorkspaceInitializerRepoType | 'gitlab';
  repoPath: string;
  githubUrl: string;
  branch: string;
  isNewRepo: boolean;
  isValidPath: boolean;
  scope: string;
  prefillTitle: string;
  remoteSetup: WorkspaceInitializerRemoteSetup | null;
  checkoutFormId: string;
  repositoryCheckout: CheckoutSelection | null;
  repositoryCheckoutDraft?: RepositoryCheckoutDraft;
  checkoutContextUrl: string | null;
  checkoutInstanceBaseUrl: string | null;
  selectedPRBranch: string;
  selectedPRTargetBranch: string;
  /** `startOnMachineId` is the resolved id to send (`selectSubmittedStartOn`), never a raw choice. */
  agent: Omit<WorkspaceInitializerAgentSettings, 'startOnMachineId'> & {
    startOnMachineId?: SubmittedStartOn;
  };
  /**
   * The Start On choice to remember ('' until the user picks), while
   * `agent.startOnMachineId` is the resolved row sent as the placement.
   */
  rememberStartOn?: string;
  rememberAgentRepoKey?: string;
  setupScriptExplicit: boolean;
  repoConfigError: boolean;
  /** The repo-config probe was still loading once settled. */
  repoConfigUnavailable: boolean;
  setupScriptProbeKey: string | null;
  setupScriptRepoKey: string | null;
  formPersistence: boolean;
  /** New Workspace → Import a session: the picked session, else absent. */
  importSession?: {
    provider: string;
    sessionId: string;
    title: string;
  } | null;
  /**
   * The parent chip's workspace (workspace lineage); absent or null for no parent. Sent as
   * `workspace.create { parentWorkspaceId }` only on a daemon with `workspaceLineage: 1`.
   */
  parentWorkspaceId?: string | null;
}

export interface OnboardingWorkspaceInitializationSubmission extends WorkspaceInitializationSubmissionBase {
  entrypoint: 'onboarding';
  project: {
    type: string;
    repoPath: string;
    githubUrl?: string;
    branch: string;
    scope?: string;
  };
  treatAsNewRepo: boolean;
  effectiveBranch: string;
  /** Onboarding → Sessions: the picked session becomes the first agent. */
  importSession?: {
    provider: string;
    sessionId: string;
    title: string;
  };
  selectedModel?: string;
  selectedProvider?: string;
  modelWasOverridden: boolean;
  defaultModelPreview?: { provider: string; model: string | undefined };
}

/** Pill state captured when retrying a retained post-create failure. */
export interface WorkspaceInitializationResumeInput {
  entrypoint: WorkspaceInitializationRequest['entrypoint'];
  admission: string;
  stagedItems: WorkspaceInitializationStagedItem[];
}

export type WorkspaceInitializationSubmission =
  CompactWorkspaceInitializationSubmission | OnboardingWorkspaceInitializationSubmission;

/** Request retained after a post-create failure so a retry resumes instead of re-creating. */
export interface WorkspaceInitializationResume {
  id: string;
  request: WorkspaceInitializationRequest;
}

/**
 * Recoverable background first-message delivery owned by the created workspace.
 * Stored before the initializer dialog clears its draft/composer so an attachment
 * placement or send failure never loses the user's prompt or placement identities.
 */
export interface WorkspaceBackgroundFirstMessageDelivery {
  workspaceId: string;
  agentId?: string;
  admission: string;
  status: 'sending' | 'failed';
  stage?: 'attachments' | 'first-message';
  error?: string;
  heldMessage: WorkspaceInitializationHeldMessage;
  stagedItems: WorkspaceInitializationStagedItem[];
  retryImageBlocks?: WorkspaceInitializationImageBlock[];
}

export interface WorkspaceInitializationResult {
  workspaceId: string;
  agentId?: string;
  workspacePath?: string;
}

export interface WorkspaceInitializationOutcome extends WorkspaceInitializationConsumer {
  seq: number;
  entrypoint: WorkspaceInitializationRequest['entrypoint'];
  status: 'pending' | 'success' | 'failure' | 'cancelled';
  stage?: 'prepare' | 'pull' | 'create' | 'post-create' | 'attachments' | 'first-message';
  workspaceId?: string;
  agentId?: string;
  workspacePath?: string;
  pullCompleted?: boolean;
  error?: string;
  errorCode?: string;
  /** Set with `errorCode: "base-refresh-failed"` (PROTOCOL §9.2). */
  baseRefreshFailure?: BaseRefreshFailure;
  stagedItems?: WorkspaceInitializationStagedItem[];
  retryImageBlocks?: WorkspaceInitializationImageBlock[];
  /** Set on a failure whose request was retained for resume. */
  resumable?: boolean;
  /** Set when the initiating dialog closed while the create stayed in flight. */
  detached?: boolean;
  /** Published on the pending outcome once a submission is prepared. */
  prepared?: WorkspaceInitializationPrepared;
}

export interface WorkspaceInitializationPrepared {
  pull: boolean;
  specialistId?: string | null;
  specialistName?: string;
}

export interface WorkspaceInitializerState {
  /** Transient probe lifetime; never part of the persisted form bag. */
  gitCheckRequest: number;
  gitCheck: { context: string; available: boolean | 'unknown' } | null;
  hydrated: boolean;
  compactFormState: CompactWorkspaceInitializerFormState | null;
  onboardingFormState: WorkspaceInitializerOnboardingFormState | null;
  lastSelectedRepo: WorkspaceInitializerRepoSelection | null;
  branchByRepo: Record<string, string>;
  defaultParentPath: string;
  recentRepos: Collection<WorkspaceInitializerRecentRepo, 'path'>;
  /** Uncapped source results awaiting initial settings hydration; never persisted. */
  pendingRecentRepos: Collection<WorkspaceInitializerRecentRepo, 'path'> | null;
  dismissedRecentRepoKeys: Record<string, true>;
  remoteSetups: Collection<WorkspaceInitializerRemoteSetup, 'id'>;
  lastSubmittedAgent: WorkspaceInitializerAgentSettings | null;
  /** Last created agent setup per repository (`agentSettingsRepoKey`), oldest first. */
  agentByRepo: Record<string, WorkspaceInitializerAgentSettings>;
  /** Specialist ids used to create workspaces, most recent first (single-agent mode only). */
  recentSpecialistIds: string[];
  /** Transient GitHub issue/PR prefill pending consumption by the initializer (not persisted). */
  pendingGitHubPrefill: WorkspaceInitializerPendingGitHubPrefill | null;
  /** Transient Linear issue prefill pending consumption by the initializer (not persisted). */
  pendingLinearPrefill: WorkspaceInitializerPendingLinearPrefill | null;
  recentRepoRefreshes: Collection<WorkspaceInitializerRecentRepoRefresh, 'id'>;
  directoryStatusChecks: Collection<WorkspaceInitializerDirectoryStatusCheck, 'id'>;
  initializationOutcomes: Collection<WorkspaceInitializationOutcome, 'id'>;
  initializationResumes: Collection<WorkspaceInitializationResume, 'id'>;
  backgroundFirstMessageDeliveries: Collection<
    WorkspaceBackgroundFirstMessageDelivery,
    'workspaceId'
  >;
  draftRestores: Collection<WorkspaceInitializerDraftRestore, 'id'>;
  draftClears: Collection<WorkspaceInitializerDraftClear, 'id'>;
}
