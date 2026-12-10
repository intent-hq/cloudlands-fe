/**
 * @vitest-environment jsdom
 *
 * AgentTabType — read-only "Harness vX.Y" entry in the panel actions (⋯)
 * menu (PROTOCOL §5.5 `harnessVersion` / `harnessFeatures`; monorepo#2459).
 * protocol-version-ok-file: "Harness v1.0" fixtures are `harnessVersion` values.
 *
 * Mirrors AgentCard-harness-version.test.ts for the tab menu: renders the
 * conversation, settings, lifecycle, and footer snippets through the real panel-header context and Menu
 * components, and asserts the item's visibility, that selecting it opens
 * the read-only harness-features modal, and that legacy/absent shapes
 * render sensibly.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';

const mockState = vi.hoisted(() => {
  type Subscriber<T> = (value: T) => void;
  function store<T>(initial: T) {
    let value = initial;
    const subscribers = new Set<Subscriber<T>>();
    return {
      get: () => value,
      set: (next: T) => {
        value = next;
        subscribers.forEach((run) => run(value));
      },
      subscribe: (run: Subscriber<T>) => {
        run(value);
        subscribers.add(run);
        return () => subscribers.delete(run);
      },
    };
  }

  return {
    workspace: store({ id: 'ws-1', path: '/tmp/ws-1', branchName: 'main' }),
    hidesAgentLifecycleActions: store(false),
    retirementSupported: store(true),
    presencePeople: store<unknown[]>([]),
    defaultModel: store('auggie:default'),
    dispatch: vi.fn(),
    agents: store<Record<string, any>>({}),
    panels: {} as Record<string, any>,
    hiddenTabs: [] as any[],
  };
});

vi.mock('$lib/components/chat/ChatPanel.svelte', async () => ({
  default: (await import('$lib/components/chat/__tests__/mocks/SlotOnly.svelte')).default,
}));
vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  const { agentMutationUiReducer } =
    await import('$store/renderer/slices/agent-mutation-ui/agent-mutation-ui-slice');
  let mutationState = agentMutationUiReducer.initialState;

  const module = createAppStoreMockModule({
    state: () => ({
      agents: mockState.agents.get(),
      agentMutationUi: mutationState,
      desktopControl: { generation: 0, byKey: {}, seenEvents: [] },
    }),
    dispatch: (action) => {
      mockState.dispatch(action);
      mutationState = agentMutationUiReducer(mutationState, action);
      module.store.emitState();
    },
  });
  return module;
});
vi.mock('$store/renderer/slices/workspace/workspace-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/workspace/workspace-selectors')
  >()),
  selectWorkspaceById: () => mockState.workspace,
  selectHidesAgentLifecycleActions: () => mockState.hidesAgentLifecycleActions,
}));
vi.mock('$store/renderer/slices/presence/presence-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/presence/presence-selectors')>()),
  selectAgentPresencePeople: () => mockState.presencePeople,
}));
vi.mock('$store/renderer/slices/daemon-health/daemon-health-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/daemon-health/daemon-health-selectors')
  >()),
  selectDaemonConnectionGeneration: () => ({
    subscribe: (run: (value: number) => void) => (run(0), () => {}),
  }),
}));
vi.mock(
  '$store/renderer/slices/workspace-agents/workspace-agents-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-agents/workspace-agents-selectors')
    >()),
    selectAgentRetirementSupported: () => mockState.retirementSupported,
    selectInitialAgentId: () => ({
      subscribe: (run: (value: string | null) => void) => (run(null), () => {}),
    }),
  }),
);
vi.mock('$store/renderer/slices/panel-layout/panel-layout-selectors', async (importOriginal) => {
  const readable = (getter: () => unknown) => ({
    subscribe: (run: (value: unknown) => void) => (run(getter()), () => {}),
  });
  const selectPanels = () => readable(() => mockState.panels);
  selectPanels.select = () => mockState.panels;
  const selectHiddenTabs = () => readable(() => mockState.hiddenTabs);
  selectHiddenTabs.select = () => mockState.hiddenTabs;
  return {
    ...(await importOriginal<
      typeof import('$store/renderer/slices/panel-layout/panel-layout-selectors')
    >()),
    selectPanels,
    selectHiddenTabs,
  };
});
vi.mock('$store/renderer/slices/agent-session/agent-session-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/agent-session/agent-session-selectors')
  >()),
  selectAgentSession: (
    agentIdStore: { subscribe: (run: (value: string) => void) => () => void } | string,
  ) => ({
    subscribe: (run: (value: any) => void) => {
      let currentAgentId = typeof agentIdStore === 'string' ? agentIdStore : '';
      const unsubs: Array<() => void> = [];
      if (typeof agentIdStore !== 'string') {
        unsubs.push(
          agentIdStore.subscribe((agentId) => {
            currentAgentId = agentId;
            run(mockState.agents.get()[currentAgentId]);
          }),
        );
      }
      unsubs.push(mockState.agents.subscribe((agents) => run(agents[currentAgentId])));
      if (typeof agentIdStore === 'string') run(mockState.agents.get()[currentAgentId]);
      return () => unsubs.forEach((unsub) => unsub());
    },
  }),
}));
vi.mock('$store/renderer/slices/model/model-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/model/model-selectors')>()),
  selectSelectedModel: () => mockState.defaultModel,
}));
vi.mock(
  '$store/renderer/slices/user-preferences/user-preferences-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/user-preferences/user-preferences-selectors')
    >()),
    selectAgentFontStyle: () => ({
      subscribe: (run: (value: string) => void) => (run('sans'), () => {}),
    }),
    selectChatContentWidth: () => ({
      subscribe: (run: (value: string) => void) => (run('full'), () => {}),
    }),
    selectChatAuroraEnabled: () => ({
      subscribe: (run: (value: boolean) => void) => (run(true), () => {}),
    }),
    selectCollapseToolRuns: () => ({
      subscribe: (run: (value: boolean) => void) => (run(false), () => {}),
    }),
    selectCollapseIntermediateOutput: () => ({
      subscribe: (run: (value: boolean) => void) => (run(false), () => {}),
    }),
    selectCondensedConversation: () => ({
      subscribe: (run: (value: boolean) => void) => (run(false), () => {}),
    }),
    selectAgentFontStyleLabel: () => ({
      subscribe: (run: (value: string) => void) => (run('Default'), () => {}),
    }),
    selectIsAgentMonospace: () => ({
      subscribe: (run: (value: boolean) => void) => (run(false), () => {}),
    }),
    selectShowReasoningBlocks: () => ({
      subscribe: (run: (value: boolean) => void) => (run(false), () => {}),
    }),
  }),
);
vi.mock('$store/renderer/slices/specialists/specialists-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/specialists/specialists-selectors')
  >()),
  selectSpecialists: () => ({
    subscribe: (run: (value: unknown[]) => void) => (run([]), () => {}),
  }),
  selectSpecialistName: {
    select: (_state: unknown, id: string) => (id === 'implementor' ? 'Implementor' : undefined),
  },
}));
vi.mock('$features/agent/browser', () => ({
  subscribeToAgent: (agentId: string, run: (session: any) => void) => {
    run(mockState.agents.get()[agentId]);
    return () => {};
  },
}));
vi.mock('$lib/utils/workspace-navigation', () => ({ navigateToNote: vi.fn() }));
vi.mock('$lib/utils/clipboard-formatters', () => ({
  formatAgentMessagesForClipboard: vi.fn(() => ''),
}));
vi.mock('$lib/utils/client-logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import AgentTabType from '../AgentTabType.svelte';
import MockTabTypeHeaderHarness from './mocks/MockTabTypeHeaderHarness.svelte';
import { setAgentNotificationsMutedRequested } from '$store/renderer/slices/workspace-agents/workspace-agents-slice';
import { store as appStore } from '$store/renderer/store';
import {
  agentMutationUiRequested,
  agentMutationUiFinished,
} from '$store/renderer/slices/agent-mutation-ui/agent-mutation-ui-slice';

function seedSession(overrides: Record<string, unknown> = {}) {
  mockState.agents.set({
    'agent-1': {
      id: 'agent-1',
      workspaceId: 'ws-1',
      name: 'Harnessed Agent',
      messages: [],
      ...overrides,
    },
  });
}

function renderTab() {
  render(MockTabTypeHeaderHarness, {
    props: {
      component: AgentTabType,
      tab: { id: 'tab-1', type: 'agent', title: 'Agent', agentId: 'agent-1' },
      workspaceId: 'ws-1',
      isActive: true,
    },
  });
}

async function openPanelActionsMenu() {
  const trigger = await screen.findByRole('button', { name: 'Panel actions' });
  await fireEvent.click(trigger);
  await screen.findByRole('menu');
}

describe('AgentTabType harness version panel-actions menu item', () => {
  beforeEach(() => {
    mockState.dispatch.mockClear();
    mockState.agents.set({});
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('opens the harness-features modal when clicked (features snapshot present)', async () => {
    seedSession({
      harnessVersion: '1.0',
      harnessFeatures: { structuredQuestions: true, taskGraph: false },
    });
    renderTab();
    await openPanelActionsMenu();

    const item = await screen.findByText('Harness v1.0');
    const menuItem = item.closest('[role="menuitem"]');
    expect(menuItem).not.toBeNull();
    // Enabled, plain command item (no flyout).
    expect(menuItem!.getAttribute('aria-disabled')).not.toBe('true');
    expect(menuItem!.getAttribute('aria-haspopup')).not.toBe('menu');

    await fireEvent.click(menuItem!);

    const dialog = await screen.findByRole('dialog', { name: 'Harness v1.0' });
    expect(dialog).toBeTruthy();
    // Settings-page labels, not raw keys; snapshot value wins.
    const list = dialog.querySelector('[data-testid="harness-features-list"]')!;
    expect(list).not.toBeNull();
    expect(screen.getByText('Structured questions')).toBeTruthy();
    const states = Array.from(
      dialog.querySelectorAll('[data-testid="harness-feature-state"]'),
    ) as HTMLElement[];
    const stateFor = (key: string) => states.find((el) => el.dataset.feature === key);
    expect(stateFor('structuredQuestions')!.dataset.enabled).toBe('true');
    expect(stateFor('taskGraph')!.dataset.enabled).toBe('false');
    // Catalog keys absent from the snapshot render OFF.
    expect(stateFor('backgroundHooks')!.dataset.enabled).toBe('false');
  });

  it('opens Font settings and the modal for a legacy session without a features snapshot (all OFF)', async () => {
    seedSession({ harnessVersion: '1.0' });
    renderTab();
    await openPanelActionsMenu();

    const fontTrigger = screen.getByRole('menuitem', { name: /^Font / });
    await fireEvent.keyDown(fontTrigger, { key: 'ArrowRight' });
    const sans = await screen.findByRole('menuitemradio', { name: 'Sans-serif' });
    expect(sans.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('menuitemradio', { name: /Mono/ })).toBeTruthy();
    await fireEvent.keyDown(sans, { key: 'ArrowLeft' });

    const item = await screen.findByText('Harness v1.0');
    const menuItem = item.closest('[role="menuitem"]');
    expect(menuItem!.getAttribute('aria-disabled')).not.toBe('true');
    await fireEvent.click(menuItem!);

    const dialog = await screen.findByRole('dialog', { name: 'Harness v1.0' });
    const states = Array.from(
      dialog.querySelectorAll('[data-testid="harness-feature-state"]'),
    ) as HTMLElement[];
    expect(states.length).toBeGreaterThan(0);
    expect(states.every((el) => el.dataset.enabled === 'false')).toBe(true);
  });

  it('renders the version verbatim (no reformatting)', async () => {
    seedSession({ harnessVersion: '2.3' });
    renderTab();
    await openPanelActionsMenu();

    expect(await screen.findByText('Harness v2.3')).toBeTruthy();
  });

  it('omits the item entirely when the session has no harnessVersion (older daemon)', async () => {
    seedSession();
    renderTab();
    await openPanelActionsMenu();

    // Menu is open (Delete agent present) but no harness entry.
    expect(await screen.findByText('Delete agent')).toBeTruthy();
    expect(screen.queryByText(/^Harness v/)).toBeNull();
  });

  it('withholds the Delete agent item in a guest / collaborator window', async () => {
    mockState.hidesAgentLifecycleActions.set(true);
    try {
      seedSession({ harnessVersion: '2.3' });
      renderTab();
      await openPanelActionsMenu();

      expect(await screen.findByText('Harness v2.3')).toBeTruthy();
      expect(screen.queryByText('Delete agent')).toBeNull();
    } finally {
      mockState.hidesAgentLifecycleActions.set(false);
    }
  });

  it('dismisses the modal with Escape', async () => {
    seedSession({ harnessVersion: '1.0', harnessFeatures: { structuredQuestions: true } });
    renderTab();
    await openPanelActionsMenu();

    await fireEvent.click(await screen.findByText('Harness v1.0'));
    const dialog = await screen.findByRole('dialog', { name: 'Harness v1.0' });

    await fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('AgentTabType specialist panel-actions menu item', () => {
  beforeEach(() => {
    mockState.dispatch.mockClear();
    mockState.agents.set({});
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('combines specialist and harness metadata into an action that opens details', async () => {
    seedSession({ harnessVersion: '1.0', metadata: { specialist: 'implementor' } });
    renderTab();
    await openPanelActionsMenu();

    const item = await screen.findByRole('menuitem', { name: 'Implementor · Harness v1.0' });
    expect(item.getAttribute('aria-disabled')).not.toBe('true');
    await fireEvent.click(item);
    expect(await screen.findByRole('dialog', { name: 'Harness v1.0' })).toBeTruthy();
  });

  it('shows passive specialist metadata when no harness version is present', async () => {
    seedSession({ metadata: { specialist: 'implementor' } });
    renderTab();
    await openPanelActionsMenu();

    const item = await screen.findByText('Implementor');
    expect(item.closest('[role="menuitem"]')).toBeNull();
    expect(screen.queryByText(/^Harness v/)).toBeNull();
  });

  it('falls back to the raw specialist id when the display-name lookup misses (AgentCard parity)', async () => {
    seedSession({ metadata: { specialist: 'mystery-specialist' } });
    renderTab();
    await openPanelActionsMenu();

    const item = await screen.findByText('mystery-specialist');
    expect(item.closest('[role="menuitem"]')).toBeNull();
  });

  it('omits the item entirely when the agent has no specialist', async () => {
    seedSession({ harnessVersion: '1.0' });
    renderTab();
    await openPanelActionsMenu();

    expect(await screen.findByText('Harness v1.0')).toBeTruthy();
    expect(screen.queryByText('Implementor')).toBeNull();
    expect(screen.queryByText('mystery-specialist')).toBeNull();
  });

  it('omits metadata when neither specialist nor harness version exists', async () => {
    seedSession();
    renderTab();
    await openPanelActionsMenu();

    expect(await screen.findByText('Delete agent')).toBeTruthy();
    expect(screen.queryByText('Implementor')).toBeNull();
    expect(screen.queryByText('mystery-specialist')).toBeNull();
    expect(screen.queryByText(/Harness v/)).toBeNull();
  });
});

describe('AgentTabType notification mute (PROTOCOL §5.5 notificationsMuted)', () => {
  const MUTE_ACTION = setAgentNotificationsMutedRequested.type;

  beforeEach(() => {
    mockState.dispatch.mockClear();
    mockState.agents.set({});
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('shows Notifications checked for an unmuted agent and dispatches the mute', async () => {
    seedSession();
    renderTab();
    await openPanelActionsMenu();

    const item = await screen.findByRole('menuitemcheckbox', { name: 'Notifications' });
    expect(item.getAttribute('aria-checked')).toBe('true');
    await fireEvent.click(item);

    const dispatchedAction = mockState.dispatch.mock.calls
      .map(([action]) => action)
      .find((action) => action?.type === MUTE_ACTION);
    expect(dispatchedAction).toBeDefined();
    expect(dispatchedAction.payload).toEqual(['ws-1', 'agent-1', true]);
  });

  it('shows Notifications unchecked for a muted agent and dispatches the unmute', async () => {
    seedSession({ notificationsMuted: true });
    renderTab();
    await openPanelActionsMenu();

    const item = await screen.findByRole('menuitemcheckbox', { name: 'Notifications' });
    expect(item.getAttribute('aria-checked')).toBe('false');
    await fireEvent.click(item);

    const dispatchedAction = mockState.dispatch.mock.calls
      .map(([action]) => action)
      .find((action) => action?.type === MUTE_ACTION);
    expect(dispatchedAction.payload).toEqual(['ws-1', 'agent-1', false]);
  });
});

vi.mock(
  '$store/renderer/slices/provider-catalog/workspace-catalog-selectors',
  async (importOriginal) => {
    const specialists = await import('$store/renderer/slices/specialists/specialists-selectors');
    return {
      ...(await importOriginal<
        typeof import('$store/renderer/slices/provider-catalog/workspace-catalog-selectors')
      >()),
      selectContextSelectedModel: () => mockState.defaultModel,
      selectContextSpecialists: specialists.selectSpecialists,
    };
  },
);

describe('AgentTabType retirement', () => {
  const mutations = () =>
    mockState.dispatch.mock.calls
      .map(([a]) => a)
      .filter((a) => a.type === agentMutationUiRequested.type);
  beforeEach(() => {
    mockState.dispatch.mockReset();
    mockState.hidesAgentLifecycleActions.set(false);
    mockState.retirementSupported.set(true);
    seedSession({ harnessFeatures: { peerAgents: false } });
  });
  afterEach(() => cleanup());

  it('opens confirmation without a model turn and dispatches retirement only on confirmation', async () => {
    mockState.hidesAgentLifecycleActions.set(true);
    renderTab();
    await openPanelActionsMenu();
    await fireEvent.click(await screen.findByText('Retire Agent'));
    await screen.findByRole('dialog');
    expect(mutations()).toEqual([]);
    await fireEvent.click(screen.getByRole('button', { name: 'Retire Agent' }));
    expect(mutations()).toHaveLength(1);
    expect(mutations()[0]).toMatchObject({
      type: agentMutationUiRequested.type,
      payload: ['ws-1', expect.any(String), expect.any(String), 'agent-1', { kind: 'retire' }],
    });
    expect(screen.queryByRole('dialog')).not.toBeNull();
    const [workspaceId, consumerId, requestId] = mutations()[0].payload;
    appStore.dispatch(agentMutationUiFinished(workspaceId, consumerId, requestId, 'succeeded'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('cancels without dispatching', async () => {
    renderTab();
    await openPanelActionsMenu();
    await fireEvent.click(await screen.findByText('Retire Agent'));
    await fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(mutations()).toEqual([]);
  });

  it.each(['retired', 'unsupported'])('withholds retirement for %s agents', async (state) => {
    if (state === 'retired') seedSession({ retiredAt: '2026-09-28T08:00:00Z' });
    else mockState.retirementSupported.set(false);
    renderTab();
    await openPanelActionsMenu();
    expect(screen.queryByText('Retire Agent')).toBeNull();
    expect(mutations()).toEqual([]);
  });
});
