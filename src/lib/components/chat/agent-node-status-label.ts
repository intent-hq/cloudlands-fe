import type { AgentSession } from '$shared/types';
import { m } from '$shared/paraglide/messages.js';
import { isCloudTarget } from '$shared/types/agent-node';
import { remoteAgentLaunching } from '$features/remote-machines/agent-location';

export function getAgentNodeStatusLabel(agent?: AgentSession | null): string | undefined {
  if (agent?.status === 'halted') return m.agent_node_halted_label();
  if (agent?.status === 'resuming') return m.agent_node_resuming_label();
  if (agent?.placement?.target === 'remote' || isCloudTarget(agent?.placement?.target)) {
    if (agent.placementError) return m.remoteAgent_status_failed();
    if (!remoteAgentLaunching(agent)) return undefined;
    if (agent.cloudStart) return m.remoteAgent_status_starting();
    if (agent.setup?.state === 'pending') return m.remoteAgent_status_preparingCheckout();
    if (agent.setup?.state === 'running') return m.remoteAgent_status_runningSetup();
    return m.remoteAgent_status_starting();
  }
  if (agent?.placement && agent.effectiveIsolation === 'pending') {
    return m.agent_node_provisioning_label();
  }
  return undefined;
}
