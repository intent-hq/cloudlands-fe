vi.mock('$store/renderer/slices/daemon-health/daemon-health-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/daemon-health/daemon-health-selectors')
  >()),
  selectDaemonConnectionGeneration: () => ({
    subscribe: (run: (value: number) => void) => (run(0), () => {}),
  }),
}));
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/svelte';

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
    presencePeople: store<unknown[]>([]),
    activeAgentId: store('agent-1'),
    defaultModel: store('auggie:default'),
    dispatch: vi.fn(),
    agents: store<Record<string, any>>({
      'agent-1': { id: 'agent-1', workspaceId: 'ws-1', model: 'auggie:butler', provider: 'auggie' },
    }),
  };
});

vi.mock('$lib/components/chat/ChatPanel.svelte', async () => ({
  default: (await import('./mocks/ChatPanelAgentModel.svelte')).default,
}));
vi.mock('$lib/components/AgentBrowserPanel.svelte', async () => ({
  default: (await import('$lib/components/chat/__tests__/mocks/SlotOnly.svelte')).default,
}));
vi.mock('$features/agent/browser/components/AgentBrowserPanel.svelte', async () => ({
  default: (await import('$lib/components/chat/__tests__/mocks/SlotOnly.svelte')).default,
}));
vi.mock('$lib/components/ui/button', async () => ({
  Button: (await import('$lib/components/ui/__tests__/mocks/button.svelte')).default,
}));
vi.mock('svelte-fa', async () => ({
  default: (await import('$lib/components/ui/__tests__/mocks/Fa.svelte')).default,
}));
vi.mock('@fortawesome/free-solid-svg-icons', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@fortawesome/free-solid-svg-icons')>()),
  faArrowDown: { iconName: 'arrow-down' },
  faCheck: { iconName: 'check' },
  faChevronDown: { iconName: 'chevron-down' },
  faChevronRight: { iconName: 'chevron-right' },
  faCircle: { iconName: 'circle' },
  faCircleQuestion: { iconName: 'circle-question' },
  faCircleInfo: { iconName: 'circle-info' },
  faClock: { iconName: 'clock' },
  faCopy: { iconName: 'copy' },
  faEye: { iconName: 'eye' },
  faList: { iconName: 'list' },
  faListCheck: { iconName: 'list-check' },
  faSpinner: { iconName: 'spinner' },
  faSliders: { iconName: 'sliders' },
  faTrash: { iconName: 'trash' },
  faTriangleExclamation: { iconName: 'triangle-exclamation' },
}));
vi.mock('$lib/icons/faNote', () => ({ faNote: { iconName: 'note' } }));
vi.mock('$features/agent/browser', () => ({
  subscribeToAgent: (agentId: string, run: (session: any) => void) => {
    run(mockState.agents.get()[agentId]);
    return () => {};
  },
}));
vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');

  return createAppStoreMockModule({
    state: () => ({
      agents: mockState.agents.get(),
      agentMutationUi: { byWorkspaceId: {} },
      desktopControl: { generation: 0, byKey: {}, seenEvents: [] },
    }),
    dispatch: mockState.dispatch,
  });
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
vi.mock(
  '$store/renderer/slices/workspace-agents/workspace-agents-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-agents/workspace-agents-selectors')
    >()),
    selectAgentRetirementSupported: () => ({
      subscribe: (run: (value: boolean) => void) => (run(false), () => {}),
    }),
    selectActiveAgentId: () => mockState.activeAgentId,
    selectInitialAgentId: () => ({
      subscribe: (run: (value: string | null) => void) => (run(null), () => {}),
    }),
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
  }),
);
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
vi.mock('$store/renderer/slices/panel-layout/panel-layout-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/panel-layout/panel-layout-selectors')
  >()),
  selectPanels: () => ({
    subscribe: (run: (value: object) => void) => (run({}), () => {}),
  }),
  selectHiddenTabs: () => ({
    subscribe: (run: (value: unknown[]) => void) => (run([]), () => {}),
  }),
  selectAgentTabInfoByTabId: () => ({
    subscribe: (run: (value: null) => void) => (run(null), () => {}),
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
vi.mock(
  '$store/renderer/slices/user-preferences/user-preferences-slice',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/user-preferences/user-preferences-slice')
    >()),
    setAgentFontStyle: (style: string) => ({
      type: 'fontSettings/setAgentFontStyle',
      payload: [style],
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
  selectSpecialistName: { select: () => undefined },
}));
vi.mock('$store/renderer/slices/panel-layout/panel-layout-slice', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/panel-layout/panel-layout-slice')
  >()),
  closeTab: () => ({ type: 'panelLayout/closeTab' }),
}));
vi.mock('$lib/utils/workspace-navigation', () => ({ navigateToNote: vi.fn() }));
vi.mock('$lib/utils/clipboard-formatters', () => ({
  formatAgentMessagesForClipboard: vi.fn(() => ''),
}));
vi.mock('$lib/utils/client-logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import AgentTabTypePrimaryActionsHarness from './mocks/AgentTabTypePrimaryActionsHarness.svelte';

describe('AgentTabType agent model reactivity', () => {
  beforeEach(() => {
    mockState.workspace.set({ id: 'ws-1', path: '/tmp/ws-1', branchName: 'main' });
    mockState.activeAgentId.set('agent-1');
    mockState.defaultModel.set('auggie:default');
    mockState.dispatch.mockClear();
    mockState.agents.set({
      'agent-1': { id: 'agent-1', workspaceId: 'ws-1', model: 'auggie:butler', provider: 'auggie' },
    });
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('passes the layout tab identity to the chat viewer', () => {
    render(AgentTabTypePrimaryActionsHarness, {
      props: {
        tab: { id: 'right-agent-tab', type: 'agent', title: 'Agent', agentId: 'agent-1' },
        workspaceId: 'ws-1',
        isActive: true,
        isPanelFocused: true,
      },
    });

    expect(screen.getByTestId('chat-panel-agent-model').dataset.tabId).toBe('right-agent-tab');
  });

  it('updates the ChatPanel agentModel prop when Redux session model changes', async () => {
    render(AgentTabTypePrimaryActionsHarness, {
      props: {
        tab: { id: 'tab-1', type: 'agent', title: 'Agent', agentId: 'agent-1' },
        workspaceId: 'ws-1',
        isActive: true,
        isPanelFocused: true,
      },
    });

    expect(screen.getByTestId('chat-panel-agent-model').dataset.agentModel).toBe('auggie:butler');

    mockState.agents.set({
      'agent-1': {
        id: 'agent-1',
        workspaceId: 'ws-1',
        model: 'anthropic:claude-opus-4-7',
        provider: 'anthropic',
      },
    });

    await waitFor(() => {
      expect(screen.getByTestId('chat-panel-agent-model').dataset.agentModel).toBe(
        'anthropic:claude-opus-4-7',
      );
    });
  });
});

vi.mock(
  '$store/renderer/slices/provider-catalog/workspace-catalog-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/provider-catalog/workspace-catalog-selectors')
    >()),
    selectContextSpecialists: () => mockState.presencePeople,
    selectContextSelectedModel: () => mockState.defaultModel,
  }),
);
