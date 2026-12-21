import { isDaemonMode, type DaemonMode } from './connections';

/** Raw discovery reads from one acknowledged connection, before wire validation. */
export interface PrincipalDiscovery {
  hello: unknown;
  principal: unknown;
}

/** Connected caller and discovery contract (PROTOCOL §5.49). */
export type HostRole = 'owner' | 'member' | 'guest';

interface PrincipalMe {
  id: string;
  login: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  isAdministrator: boolean;
  identity?: { provider: 'github' | 'gitlab'; host: string; externalUserId: string };
  /** Absent on older daemons; never infer a member in that case. */
  hostRole?: HostRole;
  hostMembershipRevision?: number;
}

/** Individually supported server features, never the client's hello capability bag. */
interface HostCapabilities {
  gitlabCheckout?: boolean;
  submissionCorrelation?: 1;
  /** `workspace.findByPullRequest` support (PROTOCOL §5.1). */
  prWorkspaceLookup?: 1;
  /** `Workspace.label` + clearable `workspace.update` `label` (PROTOCOL §5.1). */
  workspaceLabels?: 1;
  /** Agent secret requests: secret-request cards and `secret.*` (PROTOCOL §5.56). */
  secretRequests?: 1;
  /** App-wide Agent Plugins: `plugin.*` methods (PROTOCOL §5.57). */
  agentPlugins?: 1;
  /** `Workspace.autoArchiveDisabled` + `workspace.update` toggle (PROTOCOL §5.1). */
  workspaceAutoArchiveOptOut?: 1;
  /** Capped `agent.getMessageBlock` pages + editAndRegenerate image block references (PROTOCOL §5.5). */
  messageBlockPages?: 1;
  /** A saved script lists remote agents' runs on their machines in `machineRuns` (PROTOCOL `methods/scripts.md`). */
  remoteScripts?: 1;
  /** `terminal.create` `target` + `terminal.targets` on an orchestrator (PROTOCOL `methods/nodes.md` "Terminal targets"). */
  terminalTargets?: 1;
  /** `skill.list` `agentId`: a remote agent's machine skills (PROTOCOL §5.34). */
  remoteAgentSkills?: 1;
  /** `agent.importableSessions.list` / `agent.importSession`: New Workspace → Import a session. */
  sessionImport?: 1;
  /** `specialist.list` `projectOnly: true`: project-tier specialists and diagnostics only (PROTOCOL §5.11). */
  specialistProjectOnly?: 1;
  /** Conversation goal: `/goal`, `agent.setGoal`, `goal` on sessions (PROTOCOL `methods/agents.md`). */
  conversationGoal?: 1;
  /** Agent steer: `priority: "steer"`, `AgentLite.steerable` (PROTOCOL `methods/agents.md` "Steering a running turn"). */
  agentSteer?: 1;
  /** `agent.retrySetup`: retry a remote agent's failed setup (PROTOCOL `methods/nodes.md`). */
  remoteSetupRetry?: 1;
  /** Resume cost: persisted `contextUsage.cacheExpiresAt`, `compactable`, `agent.compact` (PROTOCOL `methods/agents.md`). */
  agentCompact?: 1;
  /** Resume cost: `agent.handOff` and retired transcript reads (PROTOCOL `methods/agents.md`). */
  agentHandOff?: 1;
  /** `github.repos.owners/create` and, with `gitlabCheckout`, `sourceControl.checkout.namespaces/createProject`. */
  repoCreate?: 1;
  /** `Workspace.parentWorkspaceId` + `workspace.create { parentWorkspaceId }` (workspace lineage). */
  workspaceLineage?: 1;
  /** Single-RPC `workspace.create`: attachments, `importSession`, `prNumber`, `pullSourceBranch`, and `launch-failed` workspace. */
  workspaceCreateAtomic?: 1;
  /** Only the daemon stamps `lineage_message` sender metadata (PROTOCOL `methods/client-hello.md`). */
  lineageSenderVerified?: 1;
  /** Local Whisper transcription: `voice.provider: "whisper"` and `voice.whisperModels.*` (PROTOCOL §5.41). */
  localWhisper?: 1;
  /** Workspace guests open, sync and mirror browser tabs (`browser.tabs.*` admits collaborators). */
  guestBrowserTabs?: 1;
  /** Daemon-side condensed timeline pagination (`agent.getCondensedTimeline`, `agent.getCondensedGroup`, `chat.subscribe { timeline: "condensed" }`). */
  condensedTimeline?: 1;
  invitationAccountSearch?: boolean;
  workspaceGuestRoles?: boolean;
  hostMembership: boolean;
  collaborationIdentity: boolean;
  personalPairing: boolean;
  authenticatedDevices: boolean;
}

export interface PrincipalSnapshot {
  principal: PrincipalMe;
  capabilities: HostCapabilities;
  /**
   * The running mode the hello reports (`server.daemonMode`); absent when the
   * daemon omits it or reports a value this client does not know (unknown).
   */
  daemonMode?: DaemonMode;
}

export interface HostMembershipChange {
  revision: number;
  principalId: string;
  hostRole: 'member' | 'guest';
  action: 'added' | 'removed';
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;
const revision = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

export function isHostMembershipChange(value: unknown): value is HostMembershipChange {
  return (
    record(value) &&
    revision(value.revision) &&
    nonempty(value.principalId) &&
    ((value.action === 'added' && value.hostRole === 'member') ||
      (value.action === 'removed' && value.hostRole === 'guest'))
  );
}

/** Validate required wire fields; an advertised contract cannot fall back to legacy authority. */
export function parsePrincipalSnapshot(hello: unknown, value: unknown): PrincipalSnapshot | null {
  if (!record(hello) || !record(hello.server) || !record(value)) return null;
  const bag = record(hello.server.capabilities) ? hello.server.capabilities : {};
  const capabilities: HostCapabilities = {
    gitlabCheckout: bag.gitlabCheckout === 1,
    ...(bag.submissionCorrelation === 1 ? { submissionCorrelation: 1 as const } : {}),
    ...(bag.prWorkspaceLookup === 1 ? { prWorkspaceLookup: 1 as const } : {}),
    ...(bag.workspaceLabels === 1 ? { workspaceLabels: 1 as const } : {}),
    ...(bag.secretRequests === 1 ? { secretRequests: 1 as const } : {}),
    ...(bag.agentPlugins === 1 ? { agentPlugins: 1 as const } : {}),
    ...(bag.workspaceAutoArchiveOptOut === 1 ? { workspaceAutoArchiveOptOut: 1 as const } : {}),
    ...(bag.messageBlockPages === 1 ? { messageBlockPages: 1 as const } : {}),
    ...(bag.remoteScripts === 1 ? { remoteScripts: 1 as const } : {}),
    ...(bag.remoteAgentSkills === 1 ? { remoteAgentSkills: 1 as const } : {}),
    ...(bag.sessionImport === 1 ? { sessionImport: 1 as const } : {}),
    ...(bag.specialistProjectOnly === 1 ? { specialistProjectOnly: 1 as const } : {}),
    ...(bag.conversationGoal === 1 ? { conversationGoal: 1 as const } : {}),
    ...(bag.agentSteer === 1 ? { agentSteer: 1 as const } : {}),
    ...(bag.remoteSetupRetry === 1 ? { remoteSetupRetry: 1 as const } : {}),
    ...(bag.agentCompact === 1 ? { agentCompact: 1 as const } : {}),
    ...(bag.agentHandOff === 1 ? { agentHandOff: 1 as const } : {}),
    ...(bag.repoCreate === 1 ? { repoCreate: 1 as const } : {}),
    ...(bag.workspaceLineage === 1 ? { workspaceLineage: 1 as const } : {}),
    ...(bag.workspaceCreateAtomic === 1 ? { workspaceCreateAtomic: 1 as const } : {}),
    ...(bag.lineageSenderVerified === 1 ? { lineageSenderVerified: 1 as const } : {}),
    ...(bag.localWhisper === 1 ? { localWhisper: 1 as const } : {}),
    ...(bag.guestBrowserTabs === 1 ? { guestBrowserTabs: 1 as const } : {}),
    ...(bag.condensedTimeline === 1 ? { condensedTimeline: 1 as const } : {}),
    invitationAccountSearch: bag.invitationAccountSearch === 1,
    workspaceGuestRoles: bag.workspaceGuestRoles === 1,
    hostMembership: bag.hostMembership === 1,
    collaborationIdentity: bag.collaborationIdentity === 1,
    personalPairing: bag.personalPairing === 1,
    authenticatedDevices: bag.authenticatedDevices === 1,
  };
  if (!nonempty(value.id) || typeof value.isAdministrator !== 'boolean') return null;
  for (const key of ['login', 'displayName', 'avatarUrl']) {
    if (value[key] !== null && typeof value[key] !== 'string') return null;
  }
  if (
    value.identity !== undefined &&
    (!record(value.identity) ||
      !['github', 'gitlab'].includes(value.identity.provider as string) ||
      !nonempty(value.identity.host) ||
      !nonempty(value.identity.externalUserId))
  )
    return null;
  if (
    capabilities.hostMembership &&
    (!['owner', 'member', 'guest'].includes(value.hostRole as string) ||
      !revision(value.hostMembershipRevision) ||
      value.isAdministrator !== (value.hostRole === 'owner'))
  )
    return null;
  const daemonMode = hello.server.daemonMode;
  return {
    principal: value as unknown as PrincipalMe,
    capabilities,
    ...(isDaemonMode(daemonMode) ? { daemonMode } : {}),
  };
}
