import { tick } from 'svelte';
import { openAndShowWorkspace, navigateToAppRoute } from '$lib/utils/show-workspace';
import type { BenchFrameCommand } from '$shared/types/bench';

// Commands are one-shot events. A retained shell must never replay a previous click.
const handlers = new Set<(command: BenchFrameCommand) => void>();
export function listenForBenchCommands(handler: (command: BenchFrameCommand) => void) {
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
  };
}

let latest = 0;
/** A shell can mount a little after its route settles. */
const SHELL_MOUNT_MS = 10_000;

async function waitForShell(isLatest: () => boolean): Promise<void> {
  const deadline = Date.now() + SHELL_MOUNT_MS;
  while (!handlers.size && isLatest() && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 50));
}

/** Resolves true when the command reached a Bench shell or opened its workspace. */
export async function deliverBenchCommand(command: BenchFrameCommand): Promise<boolean> {
  const request = ++latest;
  // The native sidebar outlives the home/workspace shell on routes like Settings.
  if (!handlers.size) {
    if (command.type === 'openWorkspace') {
      const agent = command.agentId;
      await openAndShowWorkspace(command.workspaceId, {
        query: agent ? { bench: '1', agent } : { bench: '1' },
      });
      return true;
    }
    if (!['setView', 'newWorkspace', 'toggleVoice'].includes(command.type)) return false;
    await navigateToAppRoute('/?bench=1');
    await tick();
    await waitForShell(() => request === latest);
    if (request !== latest) return false;
  }
  for (const handler of [...handlers]) handler(command);
  return handlers.size > 0;
}
