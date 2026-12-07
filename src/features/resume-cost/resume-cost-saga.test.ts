/**
 * The hand-off kickoff reads the old agent's user messages over
 * `agent.listUserMessages` (newest-first paging, PROTOCOL `methods/agents.md`):
 * the newest page at the later-message preview length, the walk back with
 * minimal previews, and only the page holding the earliest message at full
 * length. The earliest message is the original request only when the walk
 * reached the start of the history.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  // Inline images are placed as attachment references before the wire call.
  toImageReferenceBlocks: vi.fn(
    async (_wsId: string, blocks: Array<{ attachmentId?: string; mimeType?: string }>) =>
      blocks.map((block, i) => ({
        type: 'image' as const,
        attachmentId: block.attachmentId ?? `placed-${i}`,
        ...(block.mimeType ? { mimeType: block.mimeType } : {}),
      })),
  ),
}));
vi.mock('$lib/components/chat/input/image-attachment-placement', () => ({
  toImageReferenceBlocks: mocks.toImageReferenceBlocks,
}));
vi.mock('$lib/components/patterns/notify', () => ({ notify: { warning: vi.fn() } }));
vi.mock('$lib/client/live/backend-transport', async () =>
  (await import('../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    backendRequest: mocks.request,
    backendSubscribe: async () => ({ subscriptionId: 'resume-cost-test' }),
    backendUnsubscribe: async () => {},
    onBackendNotification: () => () => {},
    onBackendReconnected: () => () => {},
  }),
);

import { store as appStore } from '$store/renderer/store';
import { resumeCostSaga } from './resume-cost-saga';
import {
  agentCompactRequested,
  agentHandOffRequested,
  handOffKickoffRequested,
} from './resume-cost-slice';

const WS = 'ws-resume-cost';
const AGENT = 'agent-old';

type Row = { id: string; text: string; metadata?: Record<string, unknown> };
type Params = { previewChars?: number; limit?: number; nextToken?: string };

/** A daemon holding `pages` (newest first), served by the documented cursor. */
function serve(pages: Row[][], endless = false) {
  mocks.request.mockImplementation(async (method: string, params: Params) => {
    // agent.get fails, so the kickoff falls back to the stored row.
    if (method !== 'agent.listUserMessages') throw new Error(`unexpected ${method}`);
    const index = params.nextToken ? Number(params.nextToken.slice(1)) : 0;
    const rows = pages[Math.min(index, pages.length - 1)];
    const chars = params.previewChars ?? 300;
    return {
      agentId: AGENT,
      items: rows.slice(-(params.limit ?? 100)).map((row) => ({
        id: row.id,
        preview: row.text.slice(0, chars),
        createdAt: '2026-12-06T10:00:00Z',
        ...(row.metadata ? { metadata: row.metadata } : {}),
      })),
      total: rows.length,
      nextToken: endless || index + 1 < pages.length ? `p${index + 1}` : null,
    };
  });
}

const listCalls = () =>
  mocks.request.mock.calls
    .filter(([method]) => method === 'agent.listUserMessages')
    .map(([, params]) => params as Params);

let stops: Array<() => void>;
beforeEach(() => {
  mocks.request.mockReset();
  stops = [appStore.init()];
  stops.push(appStore.runSaga(resumeCostSaga));
});
afterEach(() => {
  stops.reverse().forEach((stop) => stop());
});

describe('hand-off kickoff history read', () => {
  it('walks back cheaply and reads only the earliest page in full', async () => {
    const original = 'Fix the flaky login test. '.repeat(30);
    serve([
      [
        { id: 'm3', text: 'Also cover the expired session path.' },
        { id: 'w1', text: 'Hook woke', metadata: { source: 'system', type: 'hook' } },
      ],
      [{ id: 'm2', text: 'Open a PR when done.' }],
      [
        { id: 'w0', text: 'Workspace setup', metadata: { source: 'system', type: 'setup' } },
        { id: 'm1', text: original },
      ],
    ]);

    const kickoff = await appStore.dispatch(handOffKickoffRequested(WS, AGENT));

    const calls = listCalls();
    // Newest page at the later-message length, then the walk with minimal previews.
    expect(calls[0]).toMatchObject({ previewChars: 500, limit: 500 });
    expect(calls[0]).not.toHaveProperty('nextToken');
    expect(calls.slice(1, 3)).toEqual([
      expect.objectContaining({ previewChars: 1, nextToken: 'p1' }),
      expect.objectContaining({ previewChars: 1, nextToken: 'p2' }),
    ]);
    // Only the earliest page is read again at full length.
    expect(calls.slice(3)).toEqual([
      expect.objectContaining({ previewChars: 2_000, nextToken: 'p2', limit: 2 }),
    ]);
    expect(kickoff).toContain(`Original request:\n> ${original.trim()}`);
    expect(kickoff).toContain('- Also cover the expired session path.');
  });

  it('does not call the earliest message read the original request when the walk stops early', async () => {
    serve(
      [[{ id: 'm9', text: 'Latest ask' }], [{ id: 'm5', text: 'An older ask' }]],
      /* endless */ true,
    );

    const kickoff = await appStore.dispatch(handOffKickoffRequested(WS, AGENT));

    expect(kickoff).not.toContain('Original request');
    expect(kickoff).toContain('> An older ask');
  });
});

describe('hand-off request', () => {
  it('places inline images before agent.handOff and sends references', async () => {
    mocks.request.mockImplementation(async (method: string) => {
      if (method === 'agent.handOff')
        return {
          agentId: 'agent-new',
          agentName: 'New',
          retired: true,
          transferred: { prMonitors: 0, watches: 0 },
        };
      return {};
    });

    const outcome = await appStore.dispatch(
      agentHandOffRequested({
        workspaceId: WS,
        fromAgentId: AGENT,
        message: 'Kickoff',
        imageBlocks: [
          { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' },
          { type: 'image', attachmentId: 'already', mimeType: 'image/jpeg' },
        ],
        noteIds: ['note-1'],
      }),
    );

    expect(outcome.ok).toBe(true);
    const handOff = mocks.request.mock.calls.filter(([method]) => method === 'agent.handOff');
    expect(handOff).toHaveLength(1);
    expect(handOff[0][1]).toMatchObject({
      imageBlocks: [
        { type: 'image', attachmentId: 'placed-0', mimeType: 'image/png' },
        { type: 'image', attachmentId: 'already', mimeType: 'image/jpeg' },
      ],
      noteIds: ['note-1'],
    });
    expect(JSON.stringify(handOff[0][1])).not.toContain('aGVsbG8=');
  });

  it('passes already-placed screen evidence composites and clips straight to agent.handOff', async () => {
    mocks.toImageReferenceBlocks.mockClear();
    mocks.request.mockImplementation(async (method: string) => {
      if (method === 'agent.handOff')
        return {
          agentId: 'agent-new',
          agentName: 'New',
          retired: true,
          transferred: { prMonitors: 0, watches: 0 },
        };
      return {};
    });

    const outcome = await appStore.dispatch(
      agentHandOffRequested({
        workspaceId: WS,
        fromAgentId: AGENT,
        message: 'Kickoff\n\n[Screen evidence]',
        imageBlocks: [
          { type: 'image', attachmentId: 'evidence-comp-1', mimeType: 'image/png' },
          { type: 'image', attachmentId: 'clip-frame-1', mimeType: 'image/jpeg' },
        ],
        fileBlocks: [
          {
            type: 'file',
            attachmentId: 'clip-mp4-1',
            fileName: 'recording.mp4',
            mimeType: 'video/mp4',
          },
        ],
        noteIds: ['note-1'],
      }),
    );

    expect(outcome.ok).toBe(true);
    expect(mocks.toImageReferenceBlocks).not.toHaveBeenCalled();
    const handOff = mocks.request.mock.calls.filter(([method]) => method === 'agent.handOff');
    expect(handOff).toHaveLength(1);
    expect(handOff[0][1]).toMatchObject({
      message: 'Kickoff\n\n[Screen evidence]',
      imageBlocks: [
        { type: 'image', attachmentId: 'evidence-comp-1', mimeType: 'image/png' },
        { type: 'image', attachmentId: 'clip-frame-1', mimeType: 'image/jpeg' },
      ],
      fileBlocks: [
        {
          type: 'file',
          attachmentId: 'clip-mp4-1',
          fileName: 'recording.mp4',
          mimeType: 'video/mp4',
        },
      ],
      noteIds: ['note-1'],
    });
  });

  it('does not hand off when an image cannot be placed', async () => {
    mocks.toImageReferenceBlocks.mockRejectedValueOnce(new Error('Image too large'));

    const outcome = await appStore.dispatch(
      agentHandOffRequested({
        workspaceId: WS,
        fromAgentId: AGENT,
        message: 'Kickoff',
        imageBlocks: [{ type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' }],
      }),
    );

    expect(outcome).toEqual({ ok: false, error: 'Image too large' });
    expect(mocks.request.mock.calls.some(([method]) => method === 'agent.handOff')).toBe(false);
  });
});

describe('standalone agent.compact saga', () => {
  it('calls agent.compact and returns compactionId on success', async () => {
    mocks.request.mockImplementation(async (method: string) => {
      if (method === 'agent.compact') return { success: true, compactionId: 'cmp-42' };
      return {};
    });

    const outcome = await appStore.dispatch(agentCompactRequested(WS, AGENT));

    expect(outcome).toEqual({ ok: true, compactionId: 'cmp-42' });
    expect(mocks.request).toHaveBeenCalledWith('agent.compact', {
      agentId: AGENT,
      workspaceId: WS,
    });
  });

  it('warns and returns ok:false when agent.compact fails', async () => {
    const { notify } = await import('$lib/components/patterns/notify');
    vi.mocked(notify.warning).mockClear();
    mocks.request.mockRejectedValueOnce(new Error('cannot compact'));

    const outcome = await appStore.dispatch(agentCompactRequested(WS, AGENT));

    expect(outcome.ok).toBe(false);
    expect(notify.warning).toHaveBeenCalledOnce();
  });
});
