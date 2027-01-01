import { describe, expect, it, vi } from 'vitest';
import {
  deliverLocalAssistantMessage,
  type LocalAssistantMessageDeps,
} from './local-assistant-message';

function deps(overrides: Partial<LocalAssistantMessageDeps> = {}) {
  let time = 0;
  return {
    showAssistant: vi.fn<LocalAssistantMessageDeps['showAssistant']>(
      overrides.showAssistant ?? (async () => true),
    ),
    currentThread: vi.fn<LocalAssistantMessageDeps['currentThread']>(
      overrides.currentThread ?? (() => 'thread'),
    ),
    fallbackThread: vi.fn<LocalAssistantMessageDeps['fallbackThread']>(
      overrides.fallbackThread ?? (() => null),
    ),
    submit: vi.fn<LocalAssistantMessageDeps['submit']>(overrides.submit ?? (async () => true)),
    now: () => time,
    sleep: vi.fn(async (ms: number) => {
      time += ms;
    }),
  };
}
const message = { text: 'Hello', deadline: 10_000 };

describe('deliverLocalAssistantMessage', () => {
  it('shows the Assistant before it submits once to the selected thread', async () => {
    const d = deps();
    expect(await deliverLocalAssistantMessage(message, d)).toBe(true);
    expect(d.submit).toHaveBeenCalledExactlyOnceWith('thread', 'Hello');
    expect(d.showAssistant.mock.invocationCallOrder[0]).toBeLessThan(
      d.submit.mock.invocationCallOrder[0],
    );
  });

  it('waits for a thread that the Assistant view is still creating', async () => {
    let reads = 0;
    const d = deps({ currentThread: () => (++reads > 5 ? 'created' : null) });
    expect(await deliverLocalAssistantMessage(message, d)).toBe(true);
    expect(d.submit).toHaveBeenCalledExactlyOnceWith('created', 'Hello');
  });

  it('uses an existing thread when the view selects none', async () => {
    const d = deps({ currentThread: () => null, fallbackThread: () => 'existing' });
    expect(await deliverLocalAssistantMessage(message, d)).toBe(true);
    expect(d.submit).toHaveBeenCalledExactlyOnceWith('existing', 'Hello');
  });

  it('never submits after the deadline', async () => {
    const d = deps({ currentThread: () => null });
    expect(await deliverLocalAssistantMessage(message, d)).toBe(false);
    expect(d.submit).not.toHaveBeenCalled();
    const slow = deps();
    slow.showAssistant.mockImplementation(async () => {
      await slow.sleep(20_000);
      return true;
    });
    expect(await deliverLocalAssistantMessage(message, slow)).toBe(false);
    expect(slow.submit).not.toHaveBeenCalled();
  });

  it('does not submit when another navigation replaced the Assistant', async () => {
    const d = deps({ showAssistant: async () => false });
    expect(await deliverLocalAssistantMessage(message, d)).toBe(false);
    expect(d.submit).not.toHaveBeenCalled();
  });

  it('reports a refused submission', async () => {
    const d = deps({ submit: vi.fn(async () => false) });
    expect(await deliverLocalAssistantMessage(message, d)).toBe(false);
    expect(d.submit).toHaveBeenCalledTimes(1);
  });
});
