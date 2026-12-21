/**
 * Where a remote agent runs (PROTOCOL `methods/nodes.md` placed-agent
 * projection): the machine's name, platform and state for the agent row,
 * the panel header chip, the conversation notices and the locked model
 * picker. Local agents have no location.
 *
 * The agent's own fields (`nodeName`, `placement.os/arch`, `nodeState`) are
 * enough to show where existing work runs, so badges show without the machine
 * list. `remoteMachines.list` (when the backend has it) adds the
 * platform when the placement omits it and is the only source of "access
 * revoked": the agent's `nodeState` only says `offline`.
 */
import { m } from '$shared/paraglide/messages.js';
import { isCloudTarget } from '$shared/types/agent-node';
import { AgentStatus, type AgentSession } from '$shared/types';
import { isAgentRunningState, toAgentRuntimeStateInput } from '$shared/utils/agent-runtime-state';
import type { RemoteMachine } from '$shared/types/remote-machines';
import {
  cloudProviderName,
  cloudProviderOfEntryId,
  parseCloudMachineError,
  type CloudMachineErrorData,
} from '$shared/types/cloud-machines';

/** Where an agent on E2B is in its sandbox's life. */
type AgentCloudState = 'starting' | 'running' | 'paused' | 'resuming' | 'pausing' | 'stopping';

type AgentMachineState = 'ready' | 'unreachable' | 'revoked';

export interface AgentMachineLocation {
  nodeId: string;
  name: string;
  /** "macOS arm64"; null when neither the agent nor the machine reports it. */
  platform: string | null;
  state: AgentMachineState;
  /** Agents on E2B: the sandbox state; absent for other machines or when unknown. */
  cloud?: { state: AgentCloudState | null };
  /**
   * The machine is the backend's own local runner (`RemoteMachine.localRunner`):
   * the agent runs on the host itself, and `name` is the host's label.
   */
  host?: true;
}

/**
 * The name and flag of the host for `listed` when it is the backend's own
 * local runner, else null. `hostLabel` is the current backend's label.
 */
function hostLocation(
  listed: RemoteMachine | null,
  hostLabel: string | null | undefined,
): Pick<AgentMachineLocation, 'name' | 'host'> | null {
  if (!listed?.localRunner) return null;
  return { name: hostLabel?.trim() || m.layout_daemonStatus_localConnection_label(), host: true };
}

/** The agent row shows the machine badge: not for the host itself while nothing is wrong. */
export function showsMachineBadge(location: AgentMachineLocation): boolean {
  return !(location.host && location.state === 'ready');
}

/** The model button names the machine: never the host itself. */
export function showsMachineChip(location: AgentMachineLocation): boolean {
  return !location.host;
}

export type AgentPlacementNoticeKind =
  'starting' | 'failed' | 'unreachable' | 'revoked' | 'setup-failed' | 'setup-running';

// Product and architecture names are not translated.
const OS_LABELS: Record<string, string> = {
  macos: 'macOS', // i18n-ignore (product name)
  linux: 'Linux', // i18n-ignore (product name)
  windows: 'Windows', // i18n-ignore (product name)
};
const ARCH_LABELS: Record<string, string> = {
  aarch64: 'arm64', // i18n-ignore (architecture name)
  arm64: 'arm64', // i18n-ignore (architecture name)
  x86_64: 'x64', // i18n-ignore (architecture name)
  x64: 'x64', // i18n-ignore (architecture name)
};

export function machinePlatformLabel(os?: string, arch?: string): string | null {
  const parts = [os && (OS_LABELS[os] ?? os), arch && (ARCH_LABELS[arch] ?? arch)].filter(
    (part): part is string => !!part,
  );
  return parts.length ? parts.join(' ') : null;
}

/** True when the agent is placed on another machine. */
function isRemoteAgent(agent: AgentSession | null | undefined): boolean {
  return agent?.placement?.target === 'remote' || isCloudTarget(agent?.placement?.target);
}

const CLOUD_STATES = new Set<string>(['running', 'paused', 'resuming', 'pausing', 'stopping']);

/** The sandbox state of an agent on E2B, from its start fields or its sandbox row. */
function agentCloudState(
  agent: AgentSession,
  machine: RemoteMachine | null,
): AgentCloudState | null {
  if (agent.placementError) return null;
  if (agent.cloudStart) return 'starting';
  if (!agent.nodeId) return remoteAgentLaunching(agent) ? 'starting' : null;
  const state = machine?.cloud?.state;
  if (state && CLOUD_STATES.has(state)) return state as AgentCloudState;
  return remoteAgentLaunching(agent) ? 'starting' : null;
}

/**
 * Where `agent` runs, or null for a local agent. `machine` is the
 * `remoteMachines.list` row for the agent's `nodeId`, when loaded, and
 * `hostLabel` the current backend's label, which names its own local runner.
 */
export function agentMachineLocation(
  agent: AgentSession | null | undefined,
  machine?: RemoteMachine | null,
  hostLabel?: string | null,
): AgentMachineLocation | null {
  if (!agent || !isRemoteAgent(agent)) return null;
  const nodeId = agent.nodeId ?? agent.placement?.nodeId ?? '';
  const listed = machine && machine.id === nodeId ? machine : null;
  if (isCloudTarget(agent.placement?.target))
    return {
      nodeId,
      // The resolved target is always "e2b"; the entry (or its row) names the provider.
      name:
        agent.nodeName?.trim() ||
        cloudProviderName(
          listed?.cloud?.provider ?? cloudProviderOfEntryId(agent.placement?.cloudMachineId),
        ),
      platform: machinePlatformLabel(listed?.platform?.os, listed?.platform?.arch),
      // A paused sandbox drops its link on purpose: never "unreachable".
      state: 'ready',
      cloud: { state: agentCloudState(agent, listed) },
    };
  const platform =
    machinePlatformLabel(agent.placement?.os, agent.placement?.arch) ??
    machinePlatformLabel(listed?.platform?.os, listed?.platform?.arch);
  const state: AgentMachineState =
    listed?.state === 'revoked'
      ? 'revoked'
      : listed?.state === 'unreachable' || agent.nodeState === 'offline'
        ? 'unreachable'
        : 'ready';
  return {
    nodeId,
    name: agent.nodeName?.trim() || listed?.name || m.remoteAgent_location_unknownMachine(),
    platform,
    state,
    ...hostLocation(listed, hostLabel),
  };
}

/**
 * Where an agent that is not created yet will run: the machine chosen for it
 * (New Workspace → Start On), from its `remoteMachines.list` row. Null for none.
 */
export function machineLocation(
  nodeId: string,
  machine?: RemoteMachine | null,
  hostLabel?: string | null,
): AgentMachineLocation | null {
  if (!nodeId) return null;
  const listed = machine && machine.id === nodeId ? machine : null;
  return {
    nodeId,
    name: listed?.name || m.remoteAgent_location_unknownMachine(),
    platform: machinePlatformLabel(listed?.platform?.os, listed?.platform?.arch),
    state:
      listed?.state === 'revoked'
        ? 'revoked'
        : listed?.state === 'unreachable'
          ? 'unreachable'
          : 'ready',
    ...hostLocation(listed, hostLabel),
  };
}

/** "running", "paused", … for an agent on E2B; null when unknown. */
function cloudStateLabel(state: AgentCloudState | null | undefined): string | null {
  switch (state) {
    case 'starting':
      return m.cloudMachines_agent_starting();
    case 'running':
      return m.cloudMachines_agent_running();
    case 'paused':
      return m.cloudMachines_agent_paused();
    case 'resuming':
      return m.cloudMachines_agent_resuming();
    case 'pausing':
      return m.cloudMachines_agent_pausing();
    case 'stopping':
      return m.cloudMachines_agent_stopping();
    default:
      return null;
  }
}

/** "E2B · paused" for an agent on E2B, else the machine name. */
export function agentMachineChipLabel(location: AgentMachineLocation): string {
  const state = cloudStateLabel(location.cloud?.state);
  return state ? m.cloudMachines_agent_chip({ machine: location.name, state }) : location.name;
}

/** "Runs on Mac mini · macOS arm64", plus the machine state when it has one. */
export function agentMachineTooltip(location: AgentMachineLocation): string {
  if (location.cloud) {
    const state = cloudStateLabel(location.cloud.state);
    const where = m.remoteAgent_location_tooltipNoPlatform({ machine: location.name });
    return state ? m.remoteAgent_location_tooltipWithState({ location: where, state }) : where;
  }
  const where = location.platform
    ? m.remoteAgent_location_tooltip({ machine: location.name, platform: location.platform })
    : m.remoteAgent_location_tooltipNoPlatform({ machine: location.name });
  switch (location.state) {
    case 'unreachable':
      return m.remoteAgent_location_tooltipWithState({
        location: where,
        state: m.remoteMachines_state_unreachable_label(),
      });
    case 'revoked':
      return m.remoteAgent_location_tooltipWithState({
        location: where,
        state: m.remoteMachines_state_revoked_label(),
      });
    default:
      return where;
  }
}

/**
 * A remote agent whose start is under way. `effectiveIsolation: "pending"`
 * alone is not enough: a machine records an agent (a transferred one, or one
 * created without a message) and prepares its checkout only at its next turn.
 */
export function remoteAgentLaunching(agent: AgentSession): boolean {
  if (agent.cloudStart) return true;
  if (agent.effectiveIsolation !== 'pending') return false;
  const setupState = agent.setup?.state;
  if (setupState === 'pending' || setupState === 'running') return true;
  return isAgentRunningState(toAgentRuntimeStateInput(agent));
}

/** True once the remote checkout's setup phase has finished (`completed`, `skipped`, or `failed`). */
export function isRemoteSetupEnded(setup: AgentSession['setup'] | undefined): boolean {
  return setup?.state === 'completed' || setup?.state === 'skipped' || setup?.state === 'failed';
}

/**
 * What a remote agent's chat says about its machine: it could not start, its
 * machine revoked access or can't be reached (the conversation notice), it is
 * still starting, or its setup failed or runs again after it started (the
 * status bar). Null when it runs normally (and for local agents).
 */
export function agentPlacementNoticeKind(
  agent: AgentSession | null | undefined,
  location: AgentMachineLocation | null,
): AgentPlacementNoticeKind | null {
  if (!agent || !location) return null;
  if (agent.placementError) return 'failed';
  if (location.state === 'revoked') return 'revoked';
  if (location.state === 'unreachable') return 'unreachable';
  if (remoteAgentLaunching(agent)) return 'starting';
  if (agent.setup?.state === 'failed') return 'setup-failed';
  // A retried setup runs in the started agent's kept checkout.
  if (agent.setup?.state === 'running') return 'setup-running';
  return null;
}

export interface PlacementFailure {
  message: string;
  /** The machine or the backend must update Intent before an agent can start there. */
  updateRequired: boolean;
  /** Which side to update, when the error says. */
  update?: 'machine' | 'backend';
  /** A cloud machine error (E2B), when the failure carries one. */
  cloud?: CloudMachineErrorData;
  /**
   * The cloud error came with its typed data (reason, limit). False when only
   * the code is known: then `message` (the backend's detail) says why.
   */
  cloudDetailKnown?: boolean;
}

/**
 * The typed error data the backend appends to an error's text (`"<message>
 * {\"code\":…}"`), split off; null when the text has none.
 */
function splitErrorData(text: string): { message: string; data: Record<string, unknown> } | null {
  if (!text.endsWith('}')) return null;
  for (let at = text.indexOf(' {'); at >= 0; at = text.indexOf(' {', at + 1)) {
    try {
      const data: unknown = JSON.parse(text.slice(at + 1));
      if (data && typeof data === 'object' && typeof (data as { code?: unknown }).code === 'string')
        return { message: text.slice(0, at).trim(), data: data as Record<string, unknown> };
    } catch {
      // Not the data object; try the next brace.
    }
  }
  return null;
}

/**
 * How a remote agent's start failure reads: its detail without the appended
 * error data, and `machine-update-required` (PROTOCOL `methods/nodes.md`
 * "Remote machine errors") in the app's words when the machine can't prepare
 * the workspace's checkout.
 */
export function placementFailure(
  error: { code?: string; detail?: string },
  machine: string,
  providerName?: string | null,
): PlacementFailure {
  const detail = error.detail ?? '';
  const split = splitErrorData(detail);
  const updateRequired =
    error.code === 'machine-update-required' || split?.data.code === 'machine-update-required';
  if (updateRequired && split?.data.update === 'backend')
    return { updateRequired, update: 'backend', message: split.message || detail };
  if (updateRequired && split?.data.reason === 'prepared-checkout')
    return { updateRequired, message: m.remoteAgent_updateRequired_preparedCheckout({ machine }) };
  const typed = parseCloudMachineError(split?.data);
  const cloud = typed ?? (error.code ? parseCloudMachineError({ code: error.code }) : null);
  if (cloud)
    return { updateRequired, message: split?.message || detail, cloud, cloudDetailKnown: !!typed };
  const message = split?.message || detail;
  if (error.code === 'node-agent-start-failed') {
    const trimmed = message.trim();
    const provider = providerName?.trim();
    const alreadyNamesStart =
      /^the provider did not start\b/i.test(trimmed) ||
      (!!provider && trimmed.toLowerCase().startsWith(`${provider.toLowerCase()} did not start`));
    if (alreadyNamesStart) return { updateRequired, message: trimmed };
    return {
      updateRequired,
      message: provider
        ? trimmed
          ? m.remoteAgent_notice_providerStartFailed({ provider, detail: trimmed })
          : m.remoteAgent_notice_providerStartFailedNoDetail({ provider })
        : trimmed
          ? m.remoteAgent_notice_providerStartFailedGeneric({ detail: trimmed })
          : m.remoteAgent_notice_providerStartFailedGenericNoDetail(),
    };
  }
  return { updateRequired, message };
}

/**
 * The start failure of an agent on E2B with a cloud error while the agent is
 * parked in Error, or null. The chat shows it as the turn's failure card in
 * place of the generic one. A kept `placementError` after a retry started
 * (status no longer Error) is stale and yields null.
 */
export function agentCloudStartFailure(
  agent: AgentSession | null | undefined,
): PlacementFailure | null {
  if (
    !isCloudTarget(agent?.placement?.target) ||
    !agent.placementError ||
    agent.status !== AgentStatus.Error
  )
    return null;
  const failure = placementFailure(agent.placementError, '');
  return failure.cloud ? failure : null;
}

const ATTACHMENTS_TOO_LARGE_PREFIXES = [
  'attachments-too-large-for-machine:',
  'node-prompt-too-large:',
];
const REMOTE_AGENT_UNSUPPORTED_PREFIX = 'remote-agent-unsupported:';

function megabytes(bytes: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(bytes / 1048576);
}

/**
 * How a refused message with attachments to a remote agent reads (PROTOCOL
 * `workspace-routing.md` "Attachments"): too large for the machine link, or a
 * backend too old to send attachments to another machine. Null for any other
 * error, which the caller shows as it is.
 */
export function remoteAttachmentFailure(text: string): string | null {
  const message = splitErrorData(text)?.message ?? text;
  for (const prefix of ATTACHMENTS_TOO_LARGE_PREFIXES) {
    const at = message.indexOf(prefix);
    if (at < 0) continue;
    // The backend names the refused method first (`agent.sendMessage: …`).
    const detail = message
      .slice(at + prefix.length)
      .trim()
      .replace(/^[a-z][\w]*(?:\.[\w]+)+:\s*/i, '');
    const sizes = /come to (\d+) bytes\b.*?over its (\d+)-byte limit/.exec(detail);
    if (sizes)
      return m.remoteAgent_attachmentsTooLargeSized_error({
        size: megabytes(Number(sizes[1])),
        limit: megabytes(Number(sizes[2])),
      });
    return detail
      ? m.remoteAgent_attachmentsTooLarge_error({ detail })
      : m.remoteAgent_attachmentsTooLargeNoDetail_error();
  }
  const at = message.indexOf(REMOTE_AGENT_UNSUPPORTED_PREFIX);
  if (at >= 0 && /attachment/i.test(message.slice(at)))
    return m.remoteAgent_attachmentsUnsupported_error();
  return null;
}

/**
 * The agent's paused cloud machine (E2B) is resuming. The chat then shows the
 * wake line in the working row, in place of the turn's phase line.
 * `machine` is the agent's sandbox row (`cloudMachine:changed`).
 */
export function agentCloudWaking(
  agent: AgentSession | null | undefined,
  machine: RemoteMachine | null | undefined,
): boolean {
  if (!isCloudTarget(agent?.placement?.target)) return false;
  const location = agentMachineLocation(agent, machine);
  return (
    location?.cloud?.state === 'resuming' && agentPlacementNoticeKind(agent, location) === null
  );
}
