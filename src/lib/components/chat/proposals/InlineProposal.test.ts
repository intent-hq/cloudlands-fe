/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Proposal } from '$shared/types/proposal';
import { NOTIFY_DURATION } from '$lib/components/patterns/notify';

const state = vi.hoisted(() => ({
  pendingProposals: [] as Array<{ proposalId: string; messageId: string }>,
  proposalResolutions: {} as Record<string, 'applied' | 'dismissed'>,
  proposalCreatedWorkspaces: {} as Record<string, string>,
  lifecycle: {} as Record<
    string,
    {
      status: 'idle' | 'applying' | 'applied' | 'undoing' | 'failed' | 'dismissing' | 'dismissed';
      error?: string;
      completedAt?: number;
      result?: {
        workspaceId?: string;
        proposalOrigin?: { proposalId: string; outcome: string };
      };
    }
  >,
  cardStatus: 'idle' as 'idle' | 'applying' | 'applied' | 'undoing' | 'failed',
  cardError: null as string | null,
}));

const actionMocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  resolve: vi.fn(),
  applyWorkspace: vi.fn((payload) => ({ type: 'workspace/apply', payload: [payload] })),
  applySpecialist: vi.fn(() => false),
  applySettings: vi.fn(() => false),
  undoSpecialist: vi.fn(() => false),
  undoSettings: vi.fn(() => true),
  goto: vi.fn(),
  showWorkspace: vi.fn(async () => true),
  openCreated: vi.fn(async () => true),
  loadDraft: vi.fn(() => null),
  saveDraft: vi.fn(),
  clearDraft: vi.fn(),
}));

const subscriptions = vi.hoisted(() => new Set<() => void>());

function readable<T>(value: () => T) {
  return {
    subscribe(run: (current: T) => void) {
      const push = () => run(value());
      push();
      subscriptions.add(push);
      return () => subscriptions.delete(push);
    },
  };
}

// Re-deliver the mocked selector state, like a daemon `agent:updated` refresh.
function notifySubscribers(): void {
  for (const push of subscriptions) push();
}

// Start on reads the remote-machine store; its behavior is covered by proposal-start-on.ct.spec.ts.
vi.mock('./ProposalStartOn.svelte', async () => ({
  default: (await import('./__tests__/MockProposalStartOn.svelte')).default,
}));
vi.mock('$lib/components/chat/input/ModelPicker.svelte', async () => ({
  default: (await import('./__tests__/MockModelPicker.svelte')).default,
}));
vi.mock('$store/renderer/slices/agent-session/agent-session-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/agent-session/agent-session-selectors')
  >()),
  selectAgentSession: vi.fn(() =>
    readable(() => ({
      metadata: {
        pendingProposals: state.pendingProposals,
        proposalResolutions: state.proposalResolutions,
        proposalCreatedWorkspaces: state.proposalCreatedWorkspaces,
      },
    })),
  ),
  selectAgentMessageById: vi.fn(() => readable(() => undefined)),
}));
vi.mock(
  '$store/renderer/slices/proposal-lifecycle/proposal-lifecycle-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/proposal-lifecycle/proposal-lifecycle-selectors')
    >()),
    selectProposalLifecycleMap: vi.fn(() => readable(() => state.lifecycle)),
    selectProposalLifecycleEntry: vi.fn((id: string) =>
      readable(() => state.lifecycle[id] ?? null),
    ),
    selectProposalStatus: vi.fn(() => readable(() => state.cardStatus)),
    selectProposalError: vi.fn(() => readable(() => state.cardError)),
    selectProposalErrorCode: vi.fn(() => readable(() => null)),
    selectProposalResult: vi.fn(() => readable(() => null)),
  }),
);
vi.mock(
  '$store/renderer/slices/proposal-lifecycle/proposal-lifecycle-slice',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/proposal-lifecycle/proposal-lifecycle-slice')
    >()),
    agentScopedProposalKey: (agentId: string, proposalId: string) => `${agentId}::${proposalId}`,
    applyProposalRequested: (request: unknown) => ({
      type: 'proposalLifecycle/applyProposalRequested',
      payload: [request],
    }),
  }),
);
vi.mock('$store/renderer/slices/connections/connections-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/connections/connections-selectors')
  >()),
  selectConnections: vi.fn(() =>
    readable(() => [
      { id: 'source', label: 'Server' },
      { id: 'target', label: 'Laptop' },
    ]),
  ),
  selectCurrentConnection: vi.fn(() => readable(() => ({ id: 'source', label: 'Server' }))),
  selectCurrentConnectionId: vi.fn(() => readable(() => 'source')),
}));
vi.mock('$lib/utils/platform-capabilities', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/platform-capabilities')>()),
  isElectronPlatform: () => true,
}));
vi.mock('$store/renderer/slices/agent-session/agent-session-slice', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/agent-session/agent-session-slice')
  >()),
  agentProposalResolveRequested: (...args: unknown[]) => {
    actionMocks.resolve(...args);
    return { type: 'agent/resolve', payload: args, promise: Promise.resolve() };
  },
}));
vi.mock(
  '$store/renderer/slices/workspace-operations/workspace-operations-slice',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-operations/workspace-operations-slice')
    >()),
    applyWorkspaceProposal: actionMocks.applyWorkspace,
  }),
);
vi.mock('./proposal-draft-storage', () => ({
  loadProposalDraft: actionMocks.loadDraft,
  saveProposalDraft: actionMocks.saveDraft,
  clearProposalDraft: actionMocks.clearDraft,
}));
vi.mock('./settings-proposal-actions', () => ({
  applySettingsProposal: actionMocks.applySettings,
  undoSettingsProposal: actionMocks.undoSettings,
}));
vi.mock('./specialist-proposal-actions', () => ({
  applySpecialistProposal: actionMocks.applySpecialist,
  undoSpecialistProposal: actionMocks.undoSpecialist,
}));
vi.mock('$store/renderer/store', async () =>
  (await import('$store/renderer/utils/test-helpers/store-mock')).createAppStoreMockModule({
    dispatch: actionMocks.dispatch,
  }),
);
vi.mock('$app/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$app/navigation')>()),
  goto: actionMocks.goto,
}));
vi.mock('$lib/utils/show-workspace', () => ({
  openAndShowWorkspace: actionMocks.showWorkspace,
}));
vi.mock('./open-created-workspace', () => ({
  openCreatedWorkspace: actionMocks.openCreated,
}));
vi.mock('$lib/components/workspace/initializer/RepoAndBranchPicker.svelte', async () => ({
  default: (await import('../../workspace/sidebar/__tests__/mocks/MockRepoAndBranchPicker.svelte'))
    .default,
}));
vi.mock('$lib/components/chat/SpecialistDropdown.svelte', async () => ({
  default: (await import('../../workspace/sidebar/__tests__/mocks/MockSpecialistDropdown.svelte'))
    .default,
}));
vi.mock(
  '$store/renderer/slices/pr-branch-lookup/pr-branch-lookup-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/pr-branch-lookup/pr-branch-lookup-selectors')
    >()),
    selectPrBranchLookupEntries: vi.fn(() => readable(() => ({}))),
  }),
);
vi.mock(
  '$store/renderer/slices/provider-settings/provider-settings-selectors',
  async (importOriginal) => {
    const { createMockSelector } =
      await import('$store/renderer/utils/test-helpers/selector-runtime');
    return {
      ...(await importOriginal<
        typeof import('$store/renderer/slices/provider-settings/provider-settings-selectors')
      >()),
      selectEnabledProviders: createMockSelector({}),
      selectActiveProviderId: createMockSelector(''),
    };
  },
);
vi.mock('$store/renderer/slices/model/model-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/model/model-selectors')>()),
  selectProviderModels: () => readable(() => ({})),
  selectSelectedModel: () => readable(() => undefined),
}));
vi.mock('$features/providers/provider-availability.client', () => ({
  getProviderAvailability: vi.fn(() => new Promise(() => {})),
}));
vi.mock(
  '$store/renderer/slices/provider-models/provider-models-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/provider-models/provider-models-selectors')
    >()),
    selectProviderModelsCacheMap: () => ({
      subscribe: (run: (value: Record<string, unknown>) => void) => {
        run({});
        return () => {};
      },
    }),
  }),
);
vi.mock(
  '$store/renderer/slices/provider-catalog/provider-catalog-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/provider-catalog/provider-catalog-selectors')
    >()),
    selectProviderDisplayName: {
      select: vi.fn((_state: unknown, provider: string) =>
        provider === 'claude-code' ? 'Claude Code' : undefined,
      ),
    },
    selectProviderCatalogEntries: () => ({
      subscribe: (run: (value: unknown[]) => void) => {
        run([]);
        return () => {};
      },
    }),
    selectProviderCatalogProfiles: () => readable(() => []),
    selectEffectiveDefaultProviderId: () => readable(() => ''),
  }),
);
vi.mock(
  '$store/renderer/slices/workspace-initializer/workspace-initializer-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-initializer/workspace-initializer-selectors')
    >()),
    selectWorkspaceInitializerAgentByRepo: { select: vi.fn(() => ({})) },
    selectNewWorkspaceDefaultSpecialist: Object.assign(
      vi.fn(() => readable(() => null)),
      { select: vi.fn(() => null) },
    ),
    selectWorkspaceInitializerHydrated: Object.assign(
      vi.fn(() => readable(() => true)),
      { select: vi.fn(() => true) },
    ),
  }),
);
vi.mock('$store/renderer/slices/specialists/specialists-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/specialists/specialists-selectors')
  >()),
  selectSpecialists: Object.assign(
    vi.fn(() => readable(() => [])),
    { select: vi.fn(() => []) },
  ),
}));
vi.mock(
  '$store/renderer/slices/workspace-agents/workspace-agents-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-agents/workspace-agents-selectors')
    >()),
    selectWorkspaceAgentIds: vi.fn(() => readable(() => [])),
    selectWorkspaceAgentsLoading: vi.fn(() => readable(() => false)),
    selectIsWorkspaceAgentCreating: vi.fn(() => readable(() => false)),
    selectActiveAgentIdForWorkspace: vi.fn(() => readable(() => undefined)),
    selectAgentIdByInitialMessage: vi.fn(() => readable(() => undefined)),
  }),
);
vi.mock(
  '$store/renderer/slices/settings-proposal-history/settings-proposal-history-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/settings-proposal-history/settings-proposal-history-selectors')
    >()),
    selectProposalAppliedState: vi.fn(() => readable(() => null)),
  }),
);
vi.mock(
  '$store/renderer/slices/specialist-proposal-history/specialist-proposal-history-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/specialist-proposal-history/specialist-proposal-history-selectors')
    >()),
    selectSpecialistProposalAppliedState: vi.fn(() => readable(() => null)),
  }),
);

import InlineProposal from './InlineProposal.svelte';
import { getCardProposalId, getProposalId } from './proposal-id';

const AGENT_ID = 'agent-inline';
const WORKSPACE_ID = 'workspace-inline';

function makeBulkProposal(id: string, preview: Partial<Proposal['preview']> = {}): Proposal {
  return {
    kind: 'bulk-op',
    applyToolCallId: id,
    payload: { operation: 'workspace.bulkArchive', ids: ['workspace-a'] },
    preview: { title: `Archive from ${id}`, applyLabel: 'Archive', ...preview },
  };
}

function makeWorkspaceProposal(id: string): Proposal {
  return {
    kind: 'workspace-create',
    applyToolCallId: id,
    payload: { operation: 'workspace.create', params: {} },
    preview: { title: 'Create review workspace' },
  };
}

function renderProposal(proposal: Proposal, messageId = 'message-inline') {
  return render(InlineProposal, {
    props: { agentId: AGENT_ID, workspaceId: WORKSPACE_ID, messageId, proposal },
  });
}

beforeEach(() => {
  state.pendingProposals = [];
  state.proposalResolutions = {};
  state.proposalCreatedWorkspaces = {};
  state.lifecycle = {};
  state.cardStatus = 'idle';
  state.cardError = null;
  subscriptions.clear();
  vi.clearAllMocks();
  actionMocks.dispatch.mockImplementation(
    (action: { promise?: Promise<unknown> }) => action.promise ?? action,
  );
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.useRealTimers();
});

/** A dismissal reaches the daemon once it can no longer be undone. */
async function endUndoWindow(): Promise<void> {
  await vi.advanceTimersByTimeAsync(NOTIFY_DURATION.undoable);
}

describe('InlineProposal', () => {
  it('renders a metadata-pending ProposalCard and routes Apply and Dismiss', async () => {
    vi.useFakeTimers();
    const proposal = makeBulkProposal('tool-pending');
    state.pendingProposals = [{ proposalId: 'tool-pending', messageId: 'message-inline' }];
    renderProposal(proposal);

    await fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    expect(actionMocks.applyWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ proposal, selectedBulkItemIds: [] }),
    );

    await fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(actionMocks.resolve).not.toHaveBeenCalled();
    await endUndoWindow();
    expect(actionMocks.resolve).toHaveBeenCalledWith(AGENT_ID, WORKSPACE_ID, {
      proposalId: 'tool-pending',
      outcome: 'dismissed',
    });
  });

  it('keeps the draft on a rejected dismissal and lets a subsequent dismissal retry', async () => {
    vi.useFakeTimers();
    const proposalId = 'tool-dismiss-retry';
    state.pendingProposals = [{ proposalId, messageId: 'message-inline' }];
    actionMocks.dispatch
      .mockImplementationOnce((action) => action)
      .mockImplementationOnce((action) => action)
      .mockRejectedValueOnce(new Error('resolution failed'));
    renderProposal(makeBulkProposal(proposalId));

    await fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    await endUndoWindow();
    expect(actionMocks.resolve).toHaveBeenCalledOnce();
    expect(actionMocks.clearDraft).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    await endUndoWindow();
    expect(actionMocks.resolve).toHaveBeenCalledTimes(2);
    await vi.waitFor(() =>
      expect(actionMocks.clearDraft).toHaveBeenCalledWith(AGENT_ID, proposalId),
    );
  });

  it.each(['applied', 'dismissed', 'notResolved', 'launch-failed', 'wrong-origin', 'failed'])(
    'only opens a locally approved Bench workspace on success (%s)',
    async (outcome) => {
      const id = 'bench-create';
      if (outcome === 'applied') state.lifecycle = { [id]: { status: 'idle', completedAt: 5 } };
      const proposal = makeWorkspaceProposal(id);
      proposal.preview.applyLabel = 'Create workspace';
      state.pendingProposals = [{ proposalId: id, messageId: 'message-inline' }];
      const open = vi.fn();
      render(InlineProposal, {
        props: {
          agentId: AGENT_ID,
          workspaceId: '__chief__',
          messageId: 'message-inline',
          proposal,
        },
        context: new Map([['bench-workspace-created', () => open]]),
      });
      await fireEvent.click(await screen.findByRole('button', { name: /^Create workspace/ }));
      const key = getCardProposalId(proposal, AGENT_ID, 'message-inline');
      state.lifecycle = {
        [key]: {
          status:
            outcome === 'notResolved'
              ? 'idle'
              : outcome === 'dismissed' || outcome === 'failed'
                ? outcome
                : 'applied',
          completedAt: 10,
          result: {
            workspaceId: 'created',
            ...(outcome === 'launch-failed'
              ? { launchError: 'Unavailable' }
              : {
                  proposalOrigin:
                    outcome === 'wrong-origin'
                      ? { proposalId: 'different', outcome: 'applied' }
                      : { proposalId: id, outcome },
                }),
          },
        },
      };
      notifySubscribers();
      await tick();
      // A later refresh must not reuse the original navigation intent.
      state.lifecycle = {
        [key]: { status: 'applied', completedAt: 20, result: { workspaceId: 'later' } },
      };
      notifySubscribers();
      await tick();
      if (outcome === 'applied') expect(open).toHaveBeenCalledExactlyOnceWith('created');
      else expect(open).not.toHaveBeenCalled();
    },
  );

  it('renders an applied workspace outcome with a link to the created workspace', async () => {
    const proposal = makeWorkspaceProposal('tool-applied');
    state.pendingProposals = [{ proposalId: 'tool-applied', messageId: 'message-inline' }];
    state.lifecycle = {
      'tool-applied': {
        status: 'applied',
        completedAt: 10,
        result: { workspaceId: 'workspace-created' },
      },
    };
    renderProposal(proposal);

    expect(screen.getByText('Workspace created.')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Open workspace' });
    expect(link.getAttribute('href')).toBe('/workspace/workspace-created');
    await fireEvent.click(link);
    // A proposal-created workspace may have no tab yet; the helper opens it.
    expect(actionMocks.openCreated).toHaveBeenCalledWith('workspace-created');
    expect(actionMocks.resolve).toHaveBeenCalledWith(AGENT_ID, WORKSPACE_ID, {
      proposalId: 'tool-applied',
      outcome: 'applied',
      detail: 'Created workspace workspace-created.',
    });
  });

  it('opens the workspace of a follow-up card the agent applied (no local apply)', async () => {
    // A `ws.workspace.proposeSibling` card applied by the agent's own
    // `ws.workspace.applyProposal`: only the daemon metadata knows the outcome
    // and the created workspace.
    const proposal: Proposal = {
      ...makeWorkspaceProposal('workspace-create-sibling'),
      payload: {
        operation: 'workspace.create',
        params: { title: 'Follow up', idempotencyKey: 'sibling-workspace-key' },
      },
      preview: {
        title: 'Create workspace: Follow up',
        workspaceCreate: { mode: 'sibling', title: 'Follow up' },
      } as Proposal['preview'],
    };
    state.proposalResolutions = { 'workspace-create-sibling': 'applied' };
    state.proposalCreatedWorkspaces = { 'workspace-create-sibling': 'workspace-from-agent' };
    renderProposal(proposal);

    expect(screen.getByText('Workspace created.')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Open workspace' });
    expect(link.getAttribute('href')).toBe('/workspace/workspace-from-agent');
    await fireEvent.click(link);
    expect(actionMocks.openCreated).toHaveBeenCalledWith('workspace-from-agent');
    expect(actionMocks.applyWorkspace).not.toHaveBeenCalled();
  });

  it('never links a created workspace for a card that is not applied', () => {
    const proposal = makeWorkspaceProposal('workspace-create-dismissed');
    state.proposalResolutions = { 'workspace-create-dismissed': 'dismissed' };
    state.proposalCreatedWorkspaces = { 'workspace-create-dismissed': 'workspace-stale' };
    renderProposal(proposal);

    expect(screen.getByText('Dismissed.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Open workspace' })).toBeNull();
  });

  it('renders a daemon-reconciled dismissed outcome without actions', () => {
    const proposal = makeBulkProposal('tool-dismissed');
    state.lifecycle = {
      [`${AGENT_ID}::tool-dismissed`]: { status: 'dismissed', completedAt: 20 },
    };
    renderProposal(proposal);

    expect(screen.getByText('Dismissed.')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('renders a daemon-resolved outcome without a local lifecycle entry', () => {
    const proposal = makeBulkProposal('tool-daemon-dismissed');
    state.proposalResolutions = { 'tool-daemon-dismissed': 'dismissed' };
    renderProposal(proposal);

    expect(screen.getByText('Dismissed.')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('renders a daemon-originated apply as applied and clears the stored draft', async () => {
    const proposal = makeBulkProposal('tool-daemon-applied');
    actionMocks.loadDraft.mockReturnValueOnce({
      fieldValues: { reason: 'edited' },
      selectedBulkItemIds: ['workspace-a'],
    });
    state.proposalResolutions = { 'tool-daemon-applied': 'applied' };
    renderProposal(proposal);

    expect(screen.getByText('Applied.')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    await vi.waitFor(() => {
      expect(actionMocks.clearDraft).toHaveBeenCalledWith(AGENT_ID, 'tool-daemon-applied');
    });
    expect(actionMocks.saveDraft).not.toHaveBeenCalled();
    expect(actionMocks.resolve).not.toHaveBeenCalled();
  });

  it.each(['applied', 'dismissed'] as const)(
    'cancels a pending debounced draft save when the daemon resolves the proposal as %s',
    async (resolution) => {
      vi.useFakeTimers();
      const proposalId = `tool-daemon-late-${resolution}`;
      const proposal = makeBulkProposal(proposalId, {
        bulkItems: [{ id: 'workspace-a', title: 'Workspace A' }],
      });
      state.pendingProposals = [{ proposalId, messageId: 'message-inline' }];
      renderProposal(proposal);

      await fireEvent.click(screen.getByRole('checkbox', { name: 'Toggle Workspace A' }));
      expect(actionMocks.saveDraft).not.toHaveBeenCalled();

      state.proposalResolutions = { [proposalId]: resolution };
      notifySubscribers();
      await tick();

      expect(screen.getByText(resolution === 'applied' ? 'Applied.' : 'Dismissed.')).toBeTruthy();
      expect(screen.queryByRole('checkbox')).toBeNull();
      expect(actionMocks.clearDraft).toHaveBeenCalledWith(AGENT_ID, proposalId);

      await vi.advanceTimersByTimeAsync(1_000);
      expect(actionMocks.saveDraft).not.toHaveBeenCalled();
      expect(actionMocks.resolve).not.toHaveBeenCalled();
    },
  );

  it('lets a daemon-originated apply supersede a stale local apply failure', () => {
    const proposal = makeBulkProposal('tool-daemon-superseded');
    state.lifecycle = {
      'tool-daemon-superseded': { status: 'failed', error: 'Archive failed', completedAt: 30 },
    };
    state.cardStatus = 'failed';
    state.cardError = 'Archive failed';
    state.proposalResolutions = { 'tool-daemon-superseded': 'applied' };
    renderProposal(proposal);

    expect(screen.getByText('Applied.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('keeps title-keyed proposals agent-scoped and reconciles apply under the title', async () => {
    const title = 'Create title-keyed workspace';
    const proposal: Proposal = {
      kind: 'workspace-create',
      payload: { operation: 'workspace.create', params: {} },
      preview: { title, applyLabel: 'Create workspace' },
    };
    state.pendingProposals = [{ proposalId: title, messageId: 'message-inline' }];
    state.lifecycle = { [`agent-other::${title}`]: { status: 'dismissed', completedAt: 10 } };
    const view = renderProposal(proposal);

    expect(screen.queryByText('Dismissed.')).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: /^Create workspace/ }));
    expect(actionMocks.applyWorkspace).toHaveBeenCalledWith(expect.objectContaining({ proposal }));

    view.unmount();
    state.lifecycle = {
      [getCardProposalId(proposal, AGENT_ID, 'message-inline')]: {
        status: 'applied',
        completedAt: 20,
      },
    };
    renderProposal(proposal);
    await vi.waitFor(() => {
      expect(actionMocks.resolve).toHaveBeenCalledWith(AGENT_ID, WORKSPACE_ID, {
        proposalId: title,
        outcome: 'applied',
      });
    });
  });

  it('does not inherit an earlier identical id-less card applied outcome', async () => {
    const title = 'Create workspace: Same content';
    const proposal: Proposal = {
      kind: 'workspace-create',
      payload: { operation: 'workspace.create', params: { title: 'Same content' } },
      preview: { title },
    };
    state.pendingProposals = [{ proposalId: title, messageId: 'message-first' }];
    const first = renderProposal(proposal, 'message-first');
    await fireEvent.click(screen.getByRole('button', { name: /^Create workspace/ }));
    const firstApply = actionMocks.applyWorkspace.mock.calls[0]?.[0];
    const firstKey = firstApply.lifecycleId ?? getProposalId(firstApply.proposal);
    first.unmount();

    state.lifecycle = {
      [firstKey]: { status: 'applied', completedAt: 10, result: { workspaceId: 'ws-first' } },
    };
    state.pendingProposals = [{ proposalId: title, messageId: 'message-second' }];
    actionMocks.resolve.mockClear();
    actionMocks.applyWorkspace.mockClear();
    renderProposal({ ...proposal }, 'message-second');
    await tick();

    expect(screen.queryByText('Workspace created.')).toBeNull();
    expect(actionMocks.resolve).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole('button', { name: /^Create workspace/ }));
    const secondApply = actionMocks.applyWorkspace.mock.calls[0]?.[0];
    expect(secondApply.lifecycleId ?? getProposalId(secondApply.proposal)).not.toBe(firstKey);
  });

  it('keeps a daemon-declined card pending and interactive (intent-hq/intent#8086)', async () => {
    vi.useFakeTimers();
    const proposal = makeWorkspaceProposal('tool-declined');
    state.pendingProposals = [{ proposalId: 'tool-declined', messageId: 'message-inline' }];
    state.lifecycle = {
      'tool-declined': {
        status: 'idle',
        completedAt: 30,
        result: {
          workspaceId: 'ws-declined',
          proposalOrigin: { proposalId: 'tool-declined', outcome: 'notResolved' },
        },
      },
    };
    renderProposal(proposal);

    await fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    await endUndoWindow();
    expect(actionMocks.resolve).toHaveBeenCalledWith(AGENT_ID, WORKSPACE_ID, {
      proposalId: 'tool-declined',
      outcome: 'dismissed',
    });
  });

  it('keeps a failed pending proposal interactive and routes Retry through Apply', async () => {
    const proposal = makeBulkProposal('tool-failed');
    state.pendingProposals = [{ proposalId: 'tool-failed', messageId: 'message-inline' }];
    state.lifecycle = {
      'tool-failed': { status: 'failed', error: 'Archive failed', completedAt: 30 },
    };
    state.cardStatus = 'failed';
    state.cardError = 'Archive failed';
    renderProposal(proposal);

    expect(screen.getByRole('status').textContent).toContain('Archive failed');
    await fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(actionMocks.applyWorkspace).toHaveBeenCalledOnce();
  });

  it('offers Undo for applied proposal kinds with undo support', async () => {
    const proposal: Proposal = {
      kind: 'settings-change',
      applyToolCallId: 'tool-settings',
      payload: { changes: [] },
      preview: { title: 'Change theme' },
    };
    state.lifecycle = { 'tool-settings': { status: 'applied', completedAt: 40 } };
    renderProposal(proposal);

    await fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(actionMocks.undoSettings).toHaveBeenCalledWith('tool-settings');
  });
});

function makeTransferProposal(id: string): Proposal {
  return {
    kind: 'workspace-transfer',
    applyToolCallId: id,
    payload: {
      operation: 'workspace.transfer',
      workspaceId: 'project',
      sourceWorkspacePath: '/repo/project',
      destination: 'target',
    },
    preview: { title: 'Transfer project' },
  };
}

it('cancels an inline transfer directly, persists dismissal and never starts transfer work', async () => {
  vi.useFakeTimers();
  const proposal = makeTransferProposal('transfer-dismiss');
  state.pendingProposals = [{ proposalId: 'transfer-dismiss', messageId: 'message-inline' }];
  renderProposal(proposal);
  await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await endUndoWindow();
  expect(actionMocks.resolve).toHaveBeenCalledWith(AGENT_ID, WORKSPACE_ID, {
    proposalId: 'transfer-dismiss',
    outcome: 'dismissed',
  });
  expect(actionMocks.dispatch.mock.calls.map(([action]) => action.type)).toEqual([
    'proposalLifecycle/proposalDismissStarted',
    'proposalLifecycle/proposalDismissUndoEnded',
    'agent/resolve',
  ]);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('routes inline approval to transfer lifecycle and persists the successful outcome', async () => {
  const proposal = makeTransferProposal('transfer-apply');
  state.pendingProposals = [{ proposalId: 'transfer-apply', messageId: 'message-inline' }];
  renderProposal(proposal);
  await fireEvent.click(screen.getByRole('button', { name: 'Approve transfer' }));
  expect(actionMocks.dispatch).toHaveBeenCalledWith({
    type: 'proposalLifecycle/applyProposalRequested',
    payload: [
      {
        proposalId: 'transfer-apply',
        kind: 'workspace-transfer',
        detail: {
          proposal,
          editedFields: { destinationConnectionId: 'target', sourceConnectionId: 'source' },
          selectedBulkItemIds: [],
        },
      },
    ],
  });
  expect(actionMocks.resolve).not.toHaveBeenCalled();
  state.lifecycle = { 'transfer-apply': { status: 'applied', completedAt: 50 } };
  notifySubscribers();
  await tick();
  expect(actionMocks.resolve).toHaveBeenCalledWith(AGENT_ID, WORKSPACE_ID, {
    proposalId: 'transfer-apply',
    outcome: 'applied',
  });
  expect(screen.queryByRole('button', { name: 'Approve transfer' })).toBeNull();
});
