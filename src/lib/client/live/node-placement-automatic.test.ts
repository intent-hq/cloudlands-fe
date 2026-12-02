import { describe, expect, it, vi } from 'vitest';
import { prepareNodeRequest as prepareWithCapabilities } from './node-placement-policy';
function prepareNodeRequest(
  ...args: [string, unknown, (method: string, params?: unknown) => Promise<unknown>]
) {
  return prepareWithCapabilities(...args, () => args[2]('client.hello', {}));
}

const capabilities = { agentNodes: 1, localNodeIsolation: 1 };
function request(defaultAgentPlacement?: unknown) {
  return vi.fn(async (method: string) => {
    if (method === 'client.hello') return { server: { capabilities } };
    if (method === 'workspace.get') return { workspace: { defaultAgentPlacement } };
    throw new Error(`Unexpected ${method}`);
  });
}

describe('launch without a manual placement step', () => {
  it.each([
    ['agent.create', { workspaceId: 'ws', prompt: 'Build' }],
    ['agent.delegate', { workspaceId: 'ws', taskNoteId: 'task' }],
    ['agent.wakeOrCreate', { workspaceId: 'ws', name: 'Builder' }],
    ['workspace.create', { checkoutMode: 'cow', initialAgent: { prompt: 'Build' } }],
  ])('leaves omitted placement to the head for %s', async (method, input) => {
    await expect(prepareNodeRequest(method as string, input, request())).resolves.toEqual(input);
  });

  it('preserves legacy worktree intent instead of injecting a shared choice', async () => {
    const input = { workspaceId: 'ws', isolation: 'worktree' };
    await expect(prepareNodeRequest('agent.create', input, request())).resolves.toEqual(input);
  });

  it('preserves isolated intent without prompting', async () => {
    const placement = { target: 'local', checkout: 'isolated' };
    await expect(
      prepareNodeRequest('agent.create', { workspaceId: 'ws' }, request(placement)),
    ).resolves.toEqual({ workspaceId: 'ws', placement });
  });
});
