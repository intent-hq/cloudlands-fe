import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

vi.mock('../../shared/logger', () => ({
  Logger: class MockLogger {
    info = vi.fn();
    warn = vi.fn();
    error = vi.fn();
  },
}));

const tracker = vi.hoisted(() => ({
  trackCall: vi.fn(),
  trackSuccess: vi.fn(),
  trackValidationError: vi.fn(),
}));
vi.mock('../../shared/main/ipc-debug-tracker', () => ({ ipcDebugTracker: tracker }));

import { createSafeValidatedHandler, createValidatedHandler } from '../ipc-validation-middleware';

const schema = z.object({ workspaceId: z.string(), types: z.array(z.enum(['open'])).optional() });

beforeEach(() => {
  vi.clearAllMocks();
});

// intent-hq/intent#10481: main answered a malformed request with a
// `{ success: false }` value, and the window read it as an empty queue.
describe.each([
  ['createSafeValidatedHandler', createSafeValidatedHandler],
  ['createValidatedHandler', createValidatedHandler],
])('%s', (_name, create) => {
  it('rejects a malformed request instead of resolving a value', async () => {
    const run = vi.fn(async () => ({ actions: [] }));
    const handler = create(schema, run, 'deep-link:consume-pending');

    const result = handler({} as never, { types: ['settings'], secret: 'tok-123' });

    await expect(result).rejects.toMatchObject({
      name: 'IpcValidationError',
      channel: 'deep-link:consume-pending',
    });
    await expect(result).rejects.toThrow(/deep-link:consume-pending.*workspaceId: .*; types\.0: /);
    await expect(result).rejects.not.toThrow(/tok-123/);
    expect(run).not.toHaveBeenCalled();
    expect(tracker.trackValidationError).toHaveBeenCalledTimes(1);
  });

  it("resolves a valid request with the handler's own result unchanged", async () => {
    const reply = { success: false, error: 'workspace not found' };
    const handler = create(schema, async () => reply, 'workspace:get');

    await expect(handler({} as never, { workspaceId: 'ws-1' })).resolves.toBe(reply);
  });

  it('passes handler errors through untouched', async () => {
    const failure = new Error('daemon down');
    const handler = create(
      schema,
      async () => {
        throw failure;
      },
      'workspace:get',
    );

    await expect(handler({} as never, { workspaceId: 'ws-1' })).rejects.toBe(failure);
  });
});
