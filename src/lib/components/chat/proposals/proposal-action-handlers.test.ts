import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceCreateProposal } from '$shared/types/proposal';

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn((action: any) => {
    // The daemon accepts every request.
    if (action?.asyncActionType) action.success(undefined);
    return action;
  }),
}));

vi.mock('$store/renderer/store', async () =>
  (await import('$store/renderer/utils/test-helpers/store-mock')).createAppStoreMockModule({
    dispatch: mocks.dispatch,
  }),
);

vi.mock('./proposal-draft-storage', () => ({ clearProposalDraft: vi.fn() }));

import { NOTIFY_DURATION } from '$lib/components/patterns/notify';
import { agentScopedProposalKey } from '$store/renderer/slices/proposal-lifecycle/proposal-lifecycle-slice';
import {
  applyProposal,
  dismissProposalWithUndo,
  reconcileAppliedProposals,
} from './proposal-action-handlers';

const proposal: WorkspaceCreateProposal = {
  kind: 'workspace-create',
  payload: {
    operation: 'workspace.create',
    params: {
      title: 'New space',
      repositoryPath: '/repo',
      baseRef: 'main',
      initialAgent: { prompt: 'Go', specialist: 'reviewer' },
    },
  },
  preview: { title: 'Create workspace' },
  applyToolCallId: 'dismiss-create',
};

describe('dismissProposalWithUndo', () => {
  beforeEach(() => mocks.dispatch.mockClear());

  it('resolves a dismissed workspace-create proposal without recording its specialist', async () => {
    vi.useFakeTimers();
    try {
      dismissProposalWithUndo({
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        ref: { proposalId: 'dismiss-create', messageId: 'message-1' },
        proposal,
      });
      await vi.advanceTimersByTimeAsync(NOTIFY_DURATION.undoable);
    } finally {
      vi.useRealTimers();
    }

    const types = mocks.dispatch.mock.calls.map(([action]) => (action as { type: string }).type);
    expect(types).toEqual([
      'proposalLifecycle/proposalDismissStarted',
      'proposalLifecycle/proposalDismissUndoEnded',
      'agentSessions/resolveProposalRequested',
    ]);
  });
});

describe('applyProposal', () => {
  beforeEach(() => mocks.dispatch.mockClear());

  const appliedPayload = () =>
    (mocks.dispatch.mock.calls[0]?.[0] as { payload: [Record<string, unknown>] }).payload[0];

  it('names the card as the workspace.create origin so the daemon resolves it (intent-hq/intent#8086)', () => {
    applyProposal('agent-1', { proposal, editedFields: { title: 'Edited' } });

    expect(mocks.dispatch).toHaveBeenCalledTimes(1);
    expect(appliedPayload()).toMatchObject({
      proposal,
      editedFields: { title: 'Edited' },
      origin: { kind: 'proposal', agentId: 'agent-1', proposalId: 'dismiss-create' },
    });
  });

  it('falls back to the preview title as the pending key when the proposal has no tool call id', () => {
    const { applyToolCallId: _drop, ...untitled } = proposal;
    applyProposal('agent-1', { proposal: untitled });

    expect(appliedPayload().origin).toEqual({
      kind: 'proposal',
      agentId: 'agent-1',
      proposalId: 'Create workspace',
    });
  });

  it('sends no origin when the pending key would fail the daemon id checks', () => {
    const { applyToolCallId: _drop, ...titled } = proposal;
    for (const title of ['   ', 'x'.repeat(257), 'é'.repeat(129)]) {
      applyProposal('agent-1', { proposal: { ...titled, preview: { title } } });
    }
    expect(mocks.dispatch).toHaveBeenCalledTimes(3);
    for (const [action] of mocks.dispatch.mock.calls) {
      expect((action as { payload: [Record<string, unknown>] }).payload[0]).not.toHaveProperty(
        'origin',
      );
    }
  });

  it('sends no origin without an agent id or for bulk proposals', () => {
    applyProposal('', { proposal });
    applyProposal('agent-1', {
      proposal: {
        kind: 'bulk-op',
        payload: { operation: 'workspace.bulkArchive', ids: ['ws-1'] },
        preview: { title: 'Bulk operation' },
        applyToolCallId: 'tc-bulk',
      },
    });

    for (const [action] of mocks.dispatch.mock.calls) {
      expect((action as { payload: [Record<string, unknown>] }).payload[0]).not.toHaveProperty(
        'origin',
      );
    }
  });
});

describe('reconcileAppliedProposals', () => {
  beforeEach(() => mocks.dispatch.mockClear());

  const resolveCalls = () =>
    mocks.dispatch.mock.calls
      .map(([action]) => action as { type: string; payload?: unknown })
      .filter((action) => action.type === 'agentSessions/resolveProposalRequested');

  const applied = (proposalId: string, result: Record<string, unknown>) => ({
    [agentScopedProposalKey('agent-1', proposalId)]: {
      status: 'applied' as const,
      completedAt: 1,
      result,
    },
  });

  it('skips the client fallback when the daemon reported the origin (intent-hq/intent#8086)', () => {
    for (const outcome of ['applied', 'notResolved']) {
      reconcileAppliedProposals({
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        refs: [{ proposalId: `card-${outcome}`, messageId: 'm-1' }],
        lifecycle: applied(`card-${outcome}`, {
          workspaceId: 'ws-new',
          proposalOrigin: { proposalId: `card-${outcome}`, outcome },
        }),
      });
    }
    expect(resolveCalls()).toEqual([]);
  });

  it('never resolves a card whose create returned launch-failed (intent#9074)', () => {
    reconcileAppliedProposals({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      refs: [{ proposalId: 'card-launch-failed', messageId: 'm-1' }],
      lifecycle: applied('card-launch-failed', {
        workspaceId: 'ws-kept',
        launchError: 'first agent failed to start',
      }),
    });
    expect(resolveCalls()).toEqual([]);
  });

  it('keeps the fallback for an older daemon that reports nothing', () => {
    reconcileAppliedProposals({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      refs: [{ proposalId: 'card-legacy', messageId: 'm-1' }],
      lifecycle: applied('card-legacy', { workspaceId: 'ws-new' }),
    });
    expect(resolveCalls()).toHaveLength(1);
  });
});
