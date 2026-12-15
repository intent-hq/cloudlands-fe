import { expect, it, vi } from 'vitest';
import { navigateToAppRoute, openAndShowWorkspace } from '$lib/utils/show-workspace';
import { deliverBenchCommand, listenForBenchCommands } from './bench-bridge';

vi.mock('$lib/utils/show-workspace', () => ({
  navigateToAppRoute: vi.fn(),
  openAndShowWorkspace: vi.fn(),
}));

it('opens a workspace directly from Settings', async () => {
  await deliverBenchCommand({ type: 'openWorkspace', workspaceId: 'ws', agentId: 'a' });
  expect(openAndShowWorkspace).toHaveBeenCalledWith('ws', { query: { bench: '1', agent: 'a' } });
});

it('delivers only the latest destination after leaving Settings', async () => {
  const handler = vi.fn();
  const first = deliverBenchCommand({ type: 'setView', view: 'inbox' });
  const second = deliverBenchCommand({ type: 'setView', view: 'assistant' });
  const unsubscribe = listenForBenchCommands(handler);
  try {
    await Promise.all([first, second]);
    expect(navigateToAppRoute).toHaveBeenCalledWith('/?bench=1');
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({ type: 'setView', view: 'assistant' });
  } finally {
    unsubscribe();
  }
});
