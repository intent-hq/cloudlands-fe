import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Contract between the renderer's deep-links saga and main's
 * `deep-link:consume-pending` handler: every request the saga sends must pass
 * the handler's validation. A rejected request delivered no link at all
 * (intent-hq/intent#10481: the saga's `node-invite` filter was not in the
 * schema, so no `intent://` link opened from v2.310.0).
 */

const handlers = vi.hoisted(() => new Map<string, (event: unknown, data: unknown) => unknown>());
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, data: unknown) => unknown) =>
      handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel),
  },
}));
vi.mock('../../../../main/window-backend', () => ({ getShownRendererWebContents: vi.fn() }));

import { registerDeepLinkHandlers } from '../deeplink.ipc';
import { __resetPendingDeepLinksForTesting, queueDeepLinkForRenderer } from '../pending-deep-links';
import {
  DEEP_LINK_ACTION_TYPES,
  DESKTOP_ONLY_DEEP_LINK_TYPES,
} from '$shared/deep-link-action-types';
import { DEEP_LINK_CHANNELS } from '$shared/ipc/channels';

const SENDER_ID = 7;
const sender = { id: SENDER_ID, send: vi.fn(), once: vi.fn() };

function consume(data: unknown) {
  const handler = handlers.get(DEEP_LINK_CHANNELS.CONSUME_PENDING);
  if (!handler) throw new Error('consume-pending handler not registered');
  return handler({ sender }, data);
}

function queueOneOfEachType() {
  for (const type of DEEP_LINK_ACTION_TYPES) {
    queueDeepLinkForRenderer(sender as never, { type, params: { id: type } });
  }
}

describe('deep-link:consume-pending', () => {
  beforeEach(() => {
    handlers.clear();
    __resetPendingDeepLinksForTesting();
    registerDeepLinkHandlers();
  });

  it("accepts the saga's desktop-only filter and leaves the rest queued", async () => {
    queueOneOfEachType();

    const first = await consume({ types: [...DESKTOP_ONLY_DEEP_LINK_TYPES] });
    expect(first).toEqual({
      actions: DESKTOP_ONLY_DEEP_LINK_TYPES.map((type) => ({ type, params: { id: type } })),
      remaining: DEEP_LINK_ACTION_TYPES.length - DESKTOP_ONLY_DEEP_LINK_TYPES.length,
    });

    const rest = (await consume({})) as { actions: { type: string }[]; remaining: number };
    expect(rest.remaining).toBe(0);
    expect(rest.actions.map((action) => action.type)).toContain('open');
  });

  it('accepts a filter on every action type main can queue', async () => {
    queueOneOfEachType();

    const result = await consume({ types: [...DEEP_LINK_ACTION_TYPES] });

    expect(result).toEqual({
      actions: DEEP_LINK_ACTION_TYPES.map((type) => ({ type, params: { id: type } })),
      remaining: 0,
    });
  });

  it('rejects an unknown type without draining the queue', async () => {
    queueOneOfEachType();

    await expect(consume({ types: ['open', 'bogus'] })).rejects.toThrow(
      "Invalid request for IPC channel 'deep-link:consume-pending': types.1:",
    );
    const rest = (await consume({})) as { remaining: number; actions: unknown[] };
    expect(rest.actions).toHaveLength(DEEP_LINK_ACTION_TYPES.length);
  });
});
