import { m } from '$shared/paraglide/messages.js';

type RefusedMachine = { name: string; online: boolean; agents: number };

function refusedMachines(value: unknown): RefusedMachine[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const machines: RefusedMachine[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') return null;
    const { name, online, agents } = entry as Record<string, unknown>;
    if (typeof name !== 'string' || typeof online !== 'boolean') return null;
    if (typeof agents !== 'number' || !Number.isInteger(agents) || agents < 1) return null;
    machines.push({ name, online, agents });
  }
  return machines;
}

function machineSentence({ name, online, agents }: RefusedMachine): string {
  if (online) {
    return agents === 1
      ? m.workspace_ops_purgeRefusedMachine_one({ count: agents, name })
      : m.workspace_ops_purgeRefusedMachine_many({ count: agents, name });
  }
  return agents === 1
    ? m.workspace_ops_purgeRefusedMachineOffline_one({ count: agents, name })
    : m.workspace_ops_purgeRefusedMachineOffline_many({ count: agents, name });
}

/**
 * Why the daemon refused to purge a standalone checkout's folder, in the
 * user's language, from a `retire-refused` error (PROTOCOL §5.1 Retired
 * workspaces: `error.data = { code: "retire-refused", reason, work |
 * machines }`). `null` for any other error, or data that does not match the
 * contract, so the caller shows its generic failure.
 */
export function purgeRefusalReason(
  errorCode: string | undefined,
  errorData: Record<string, unknown> | undefined,
): string | null {
  if (errorCode !== 'retire-refused' || !errorData) return null;
  if (errorData.reason === 'local-work') {
    switch (errorData.work) {
      case 'uncommitted':
        return m.workspace_ops_purgeRefusedUncommitted_description();
      case 'unpushed':
        return m.workspace_ops_purgeRefusedUnpushed_description();
      case 'stash':
        return m.workspace_ops_purgeRefusedStash_description();
      case 'external-worktree':
        return m.workspace_ops_purgeRefusedExternalWorktree_description();
      case 'unknown':
        return m.workspace_ops_purgeRefusedUnknown_description();
      default:
        return null;
    }
  }
  if (errorData.reason === 'remote-agents') {
    const machines = refusedMachines(errorData.machines);
    if (!machines) return null;
    const advice = machines.some((machine) => !machine.online)
      ? m.workspace_ops_purgeRefusedRetryOffline_description()
      : m.workspace_ops_purgeRefusedRetry_description();
    return [...machines.map(machineSentence), advice].join(' ');
  }
  return null;
}
