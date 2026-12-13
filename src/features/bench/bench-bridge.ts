import type { BenchFrameCommand } from '$shared/types/bench';

// Commands are one-shot events. A retained shell must never replay a previous click.
const handlers = new Set<(command: BenchFrameCommand) => void>();
export function listenForBenchCommands(handler: (command: BenchFrameCommand) => void) {
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
  };
}

export function deliverBenchCommand(command: BenchFrameCommand) {
  for (const handler of [...handlers]) handler(command);
}
