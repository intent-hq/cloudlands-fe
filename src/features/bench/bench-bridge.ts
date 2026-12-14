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

export async function deliverBenchCommand(command: BenchFrameCommand) {
  const request = ++latest;
  // The native sidebar outlives the home/workspace shell on routes like Settings.
  if (!handlers.size) {
    if (command.type === 'openWorkspace') {
      const agent = command.agentId;
      await openAndShowWorkspace(command.workspaceId, {
        query: agent ? { bench: '1', agent } : { bench: '1' },
      });
      return;
    }
    if (command.type !== 'setView' && command.type !== 'newWorkspace') return;
    await navigateToAppRoute('/?bench=1');
    await tick();
    if (request !== latest) return;
  }
  for (const handler of [...handlers]) handler(command);
}
