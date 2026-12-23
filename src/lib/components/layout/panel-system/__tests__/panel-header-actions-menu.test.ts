/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PanelTab } from '$store/renderer/slices/panel-layout/panel-layout-types';
import { invoke } from '$lib/electron-bridge';
import { closeTerminalRequested } from '$store/renderer/slices/terminals/terminals-slice';

const mocks = vi.hoisted(() => {
  let columnCount = 2;
  const subscribers = new Set<(value: number) => void>();
  return {
    dispatch: vi.fn(),
    workspaceHostLocal: true,
    actionContext: 'owner' as string | null,
    otherActionContext: 'owner' as string | null,
    panelColumnCount: {
      subscribe(run: (value: number) => void) {
        subscribers.add(run);
        run(columnCount);
        return () => subscribers.delete(run);
      },
    },
    setPanelColumnCount(value: number) {
      columnCount = value;
      subscribers.forEach((run) => run(value));
    },
  };
});
const readable = <T>(value: T) => ({
  subscribe(run: (current: T) => void) {
    run(value);
    return () => {};
  },
});

vi.mock('$store/renderer/store', async () => ({
  store: (await import('$store/renderer/utils/test-helpers/selector-runtime')).withSelectorRuntime({
    dispatch: mocks.dispatch,
    state: {
      panelLayout: {
        byWorkspaceId: {
          'workspace-1': {
            root: { type: 'panel', panelId: 'panel-1' },
            panels: {},
            focusedPanelId: 'panel-1',
            layoutHistory: [],
            historyIndex: 0,
          },
        },
      },
    },
  }),
}));
vi.mock('$store/renderer/slices/tab-state/tab-state-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/tab-state/tab-state-selectors')
  >()),
  selectIsDragging: () => readable(false),
}));
vi.mock(
  '$store/renderer/slices/user-preferences/user-preferences-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/user-preferences/user-preferences-selectors')
    >()),
    selectLabsMultiplayerEnabled: () => readable(false),
  }),
);
vi.mock(
  '$store/renderer/slices/workspace-discussion/workspace-discussion-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-discussion/workspace-discussion-selectors')
    >()),
    selectDiscussionUnread: () => readable({ count: 0, firstSequence: null }),
  }),
);
vi.mock('$store/renderer/slices/tab-state/tab-state-slice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/tab-state/tab-state-slice')>()),
  startDrag: () => ({ type: 'tabState/startDrag' }),
  endDrag: () => ({ type: 'tabState/endDrag' }),
}));
vi.mock('$store/renderer/slices/panel-layout/panel-layout-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/panel-layout/panel-layout-selectors')
  >()),
  selectPanelColumnCount: () => mocks.panelColumnCount,
  selectRecentlyClosed: () => readable([]),
  selectPanelLayoutWorkspace: {
    select: (state: any) => state.panelLayout.byWorkspaceId['workspace-1'],
  },
}));
vi.mock(
  '$store/renderer/slices/workspace-notes/workspace-notes-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-notes/workspace-notes-selectors')
    >()),
    selectNoteById: { select: () => null },
    selectAllNotes: () => readable([]),
  }),
);
vi.mock('$store/renderer/slices/specialists/specialists-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/specialists/specialists-selectors')
  >()),
  filterPickableSpecialists: (value: unknown[]) => value,
  selectSpecialistName: { select: () => null },
  selectSpecialists: () => readable([]),
}));
vi.mock('$store/renderer/slices/github-auth/github-auth-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/github-auth/github-auth-selectors')
  >()),
  selectGitHubAuthIsAuthenticated: () => readable(false),
}));
vi.mock('$store/renderer/slices/workspace/workspace-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/workspace/workspace-selectors')
  >()),
  selectWorkspaceById: { select: () => null },
  selectIsWorkspaceHostLocal: () => readable(mocks.workspaceHostLocal),
  selectWorkspaceActionContext: (
    await import('$store/renderer/utils/test-helpers/selector-runtime')
  ).createMockSelector((wsId: unknown) =>
    wsId === 'workspace-2' ? mocks.otherActionContext : mocks.actionContext,
  ),
}));
vi.mock(
  '$store/renderer/slices/workspace-agents/workspace-agents-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-agents/workspace-agents-selectors')
    >()),
    selectAllWorkspaceAgents: () => readable([]),
  }),
);
vi.mock('$features/remote-machines/remote-machines-selectors', () => ({
  selectRemoteMachine: () => readable(null),
}));
vi.mock('$store/renderer/slices/agent-session/agent-session-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/agent-session/agent-session-selectors')
  >()),
  selectAgentProvider: () => readable(undefined),
  selectAgentIsResponding: Object.assign(() => readable(false), { select: () => false }),
  selectAgentIsBlockedWaiting: () => readable(false),
  selectAgentAttentionRequest: () => readable(null),
  selectAgentSession: () => readable(null),
}));
vi.mock(
  '$store/renderer/slices/pending-submissions/pending-submissions-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/pending-submissions/pending-submissions-selectors')
    >()),
    selectPendingSubmissionEntry: { select: () => undefined },
  }),
);
vi.mock('$store/renderer/slices/agent-queue/agent-queue-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/agent-queue/agent-queue-selectors')
  >()),
  selectAgentQueueMessages: Object.assign(() => readable([]), { select: () => [] }),
}));
vi.mock('$store/renderer/slices/permission/permission-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/permission/permission-selectors')
  >()),
  selectPendingCount: () => readable(0),
  selectPermissionRequests: () => readable([]),
}));
vi.mock('$store/renderer/slices/hud/hud-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/hud/hud-selectors')>()),
  selectHudAgentHasPendingQuestion: () => readable(false),
}));
vi.mock('$lib/components/patterns/notify', () => ({
  notify: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('$features/agent/components/agent-avatar/AgentAvatar.svelte', async () => ({
  default: (await import('$lib/components/workspace/__tests__/mocks/MockAgentAvatar.svelte'))
    .default,
}));
vi.mock('$features/agent/components/agent-avatar/AgentAvatarWithState.svelte', async () => ({
  default: (await import('$lib/components/workspace/__tests__/mocks/MockAgentAvatar.svelte'))
    .default,
}));
vi.mock('svelte-fa', async () => ({
  default: (await import('$lib/components/ui/__tests__/mocks/Fa.svelte')).default,
}));
vi.mock('$features/workspace/components/WorkspaceActionsMenu.svelte', async () => ({
  default: (await import('./mocks/MockWorkspaceActionsMenu.svelte')).default,
}));

import PanelTabBar from '../PanelTabBar.svelte';
import DiscussionPanelHeaderHost from './mocks/DiscussionPanelHeaderHost.svelte';
import { m } from '$shared/paraglide/messages.js';
import { PANE_DRAG_MIME, getDraggedPane, setDraggedPane } from '../panel-drag';

const panelTypes = ['agent', 'note', 'browser', 'terminal', 'changes'] as const;
const contentActions = {
  primary: createRawSnippet(() => ({
    render: () =>
      '<button type="button" aria-label="Content navigation" data-testid="content-primary-action">Content navigation</button>',
  })),
  display: createRawSnippet(() => ({
    render: () => '<span data-testid="content-display-action">Content display action</span>',
  })),
  actions: createRawSnippet(() => ({
    render: () => '<span data-testid="content-command-action">Content command action</span>',
  })),
};

function tab(type: (typeof panelTypes)[number]): PanelTab {
  return {
    id: `${type}-tab`,
    type,
    title: `${type} panel`,
    closable: true,
    ...(type === 'agent' ? { agentId: 'agent-1' } : {}),
  } as PanelTab;
}

function renderHeader(type: (typeof panelTypes)[number], props: Record<string, unknown> = {}) {
  const activeTab = tab(type);
  return render(PanelTabBar, {
    props: {
      tabs: [activeTab],
      activeTabId: activeTab.id,
      panelId: 'panel-1',
      workspaceId: 'workspace-1',
      contentActions,
      onTabClose: vi.fn(),
      ...props,
    },
  });
}

function panelTrigger(container: HTMLElement): HTMLButtonElement {
  return container.querySelector(
    '[data-panel-tabless-header] [data-testid="panel-actions-trigger"]',
  )!;
}

it('renders an empty header while its tab list is unavailable, then recovers', async () => {
  const view = renderHeader('terminal', { tabs: undefined });
  expect(view.container.querySelector('[data-empty-panel-header]')).not.toBeNull();
  await view.rerender({ tabs: [tab('terminal')], activeTabId: 'stale-tab' });
  expect(view.container.querySelector('[data-panel-content-header]')).not.toBeNull();
  expect(view.container.querySelector('[data-pane-stack-selector-trigger]')?.textContent).toContain(
    tab('terminal').title,
  );
  await view.rerender({ tabs: undefined, activeTabId: null });
  expect(view.container.querySelector('[data-empty-panel-header]')).not.toBeNull();
});

function dragEvent(target: Element) {
  const data = new Map<string, string>();
  const dataTransfer = {
    effectAllowed: 'none',
    dropEffect: 'none',
    types: [],
    setData: (type: string, value: string) => data.set(type, value),
    getData: (type: string) => data.get(type) ?? '',
    setDragImage: vi.fn(),
  };
  const event = new Event('dragstart', { bubbles: true, cancelable: true }) as DragEvent;
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
  return fireEvent(target, event).then(() => ({ event, dataTransfer }));
}

beforeEach(() => {
  mocks.dispatch.mockClear();
  mocks.workspaceHostLocal = true;
  mocks.setPanelColumnCount(2);
  setDraggedPane(null);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0);
    return 0;
  });
});

afterEach(async () => {
  await vi.dynamicImportSettled();
  setDraggedPane(null);
  cleanup();
  vi.unstubAllGlobals();
});

describe('traditional tab context commands', () => {
  let clipboardDescriptor: PropertyDescriptor | undefined;
  beforeEach(() => {
    clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
  });
  afterEach(() => {
    if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
    else Reflect.deleteProperty(navigator, 'clipboard');
  });

  it.each([
    { type: 'file', filePath: '/work/src/example.ts', expected: 'example.ts' },
    { type: 'diff', diffPath: '/work/src/change.ts', expected: 'change.ts' },
    { type: 'note', noteId: 'note-two', expected: 'note-two.md' },
    { type: 'agent', agentId: 'agent-two', expected: 'agent-two.json' },
  ])('copies the context $type filename, not the active tab filename', async (entry) => {
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const target = { ...entry, id: 'target', title: 'Target', closable: true } as PanelTab;
    const { container } = renderHeader('note', {
      tabs: [tab('note'), target],
      showTabStrip: true,
    });
    await fireEvent.contextMenu(container.querySelector('[data-tab-id="target"]')!);
    await fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy Filename' }));
    expect(writeText).toHaveBeenCalledExactlyOnceWith(entry.expected);
    writeText.mockRestore();
  });

  it('opens the context browser URL once without selecting that tab', async () => {
    const onTabClick = vi.fn();
    const { container } = renderHeader('note', {
      showTabStrip: true,
      onTabClick,
      tabs: [
        tab('note'),
        {
          id: 'target',
          type: 'browser',
          title: 'Browser',
          browserUrl: 'https://example.org/context',
        },
      ],
    });
    vi.mocked(invoke).mockClear();
    await fireEvent.contextMenu(container.querySelector('[data-tab-id="target"]')!);
    await fireEvent.click(await screen.findByRole('menuitem', { name: 'Open in Browser' }));
    expect(invoke).toHaveBeenCalledWith('shell:openExternal', {
      url: 'https://example.org/context',
    });
    expect(
      vi.mocked(invoke).mock.calls.filter(([channel]) => channel === 'shell:openExternal'),
    ).toHaveLength(1);
    expect(onTabClick).not.toHaveBeenCalled();
  });

  it('keeps remote file copy while excluding native reveal', async () => {
    mocks.workspaceHostLocal = false;
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const { container } = renderHeader('note', {
      showTabStrip: true,
      tabs: [{ id: 'target', type: 'file', title: 'Remote', filePath: '/remote/file.ts' }],
      activeTabId: 'target',
    });
    await fireEvent.contextMenu(container.querySelector('[data-tab-id="target"]')!);
    await screen.findByRole('menu');
    expect(
      screen.queryByRole('menuitem', { name: /Reveal in (Finder|Explorer|File Manager)/i }),
    ).toBeNull();
    await fireEvent.click(screen.getByRole('menuitem', { name: 'Copy Absolute Path' }));
    expect(writeText).toHaveBeenCalledExactlyOnceWith('/remote/file.ts');
    writeText.mockRestore();
  });

  it('copies the canonical agent link from an agent tab context menu without selecting it', async () => {
    const onTabClick = vi.fn();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const { container } = renderHeader('note', {
      showTabStrip: true,
      onTabClick,
      tabs: [
        tab('note'),
        {
          id: 'target',
          type: 'agent',
          title: 'Astra',
          agentId: 'agent-two',
          workspaceId: 'ws-custom',
          closable: true,
        },
      ],
    });
    await fireEvent.contextMenu(container.querySelector('[data-tab-id="target"]')!);
    await fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy link' }));
    expect(writeText).toHaveBeenCalledExactlyOnceWith('intent://local/ws-custom/agent/agent-two');
    expect(onTabClick).not.toHaveBeenCalled();
    writeText.mockRestore();
  });

  it('closes a shell terminal from its tab context menu', async () => {
    const { container } = renderHeader('note', {
      showTabStrip: true,
      tabs: [
        tab('note'),
        {
          id: 'shell',
          type: 'terminal',
          title: 'Terminal 1',
          terminalId: 'term-1',
          closable: true,
        },
      ],
    });
    await fireEvent.contextMenu(container.querySelector('[data-tab-id="shell"]')!);
    await fireEvent.click(await screen.findByRole('menuitem', { name: 'Close terminal' }));
    expect(mocks.dispatch).toHaveBeenCalledWith(closeTerminalRequested('workspace-1', 'term-1'));
  });

  it('closes a terminal tab in its own workspace', async () => {
    const { container } = renderHeader('note', {
      showTabStrip: true,
      tabs: [
        tab('note'),
        {
          id: 'shell',
          type: 'terminal',
          title: 'Terminal 1',
          terminalId: 'term-1',
          workspaceId: 'workspace-2',
          closable: true,
        },
      ],
    });
    await fireEvent.contextMenu(container.querySelector('[data-tab-id="shell"]')!);
    await fireEvent.click(await screen.findByRole('menuitem', { name: 'Close terminal' }));
    expect(mocks.dispatch).toHaveBeenCalledWith(closeTerminalRequested('workspace-2', 'term-1'));
  });

  it.each([
    ['a script tab', { terminalId: 'term-1', scriptId: 'script-1' }, 'owner', 'owner'],
    ['a collaborator', { terminalId: 'term-1' }, null, 'owner'],
    [
      'a collaborator on the tab workspace',
      { terminalId: 'term-1', workspaceId: 'workspace-2' },
      'owner',
      null,
    ],
  ])('omits Close terminal for %s', async (_case, target, context, otherContext) => {
    mocks.actionContext = context;
    mocks.otherActionContext = otherContext;
    try {
      const { container } = renderHeader('note', {
        showTabStrip: true,
        tabs: [
          tab('note'),
          { id: 'shell', type: 'terminal', title: 'Run', closable: true, ...target },
        ],
      });
      await fireEvent.contextMenu(container.querySelector('[data-tab-id="shell"]')!);
      await screen.findByRole('menuitem', { name: 'Copy Terminal Name' });
      expect(screen.queryByRole('menuitem', { name: 'Close terminal' })).toBeNull();
    } finally {
      mocks.actionContext = 'owner';
      mocks.otherActionContext = 'owner';
    }
  });

  it('omits Copy link from non-agent tab context menus', async () => {
    const noteTab = tab('note');
    const { container } = renderHeader('note', {
      showTabStrip: true,
      tabs: [noteTab],
      activeTabId: noteTab.id,
    });
    await fireEvent.contextMenu(container.querySelector(`[data-tab-id="${noteTab.id}"]`)!);
    await screen.findByRole('menu');
    expect(screen.queryByRole('menuitem', { name: 'Copy link' })).toBeNull();
  });
});

describe('mounted panel header actions menu', () => {
  it('removes unregistered content sections while retaining working panel commands', async () => {
    const onMovePaneLeft = vi.fn();
    const view = renderHeader('note', { onMovePaneLeft });
    const trigger = panelTrigger(view.container);
    await fireEvent.click(trigger);
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByTestId('content-display-action')).toBeTruthy();
    expect(within(menu).getByTestId('content-command-action')).toBeTruthy();

    await view.rerender({ contentActions: undefined });
    expect(within(menu).queryByTestId('content-display-action')).toBeNull();
    expect(within(menu).queryByTestId('content-command-action')).toBeNull();
    expect(menu.querySelector('[data-panel-actions-section="display"]')).toBeNull();
    expect(menu.querySelector('[data-panel-actions-section="actions"]')).toBeNull();
    await fireEvent.click(within(menu).getByRole('menuitem', { name: 'Move panel left' }));
    expect(onMovePaneLeft).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('activates the chosen pane and dismisses the selector', async () => {
    const tabs = [tab('note'), tab('browser'), tab('terminal')];
    const onTabClick = vi.fn();
    const view = renderHeader('browser', {
      tabs,
      activeTabId: 'browser-tab',
      onTabClick,
    });

    const trigger = view.container.querySelector('[data-pane-stack-selector-trigger]')!;
    for (const type of ['note', 'terminal', 'browser'] as const) {
      await fireEvent.click(trigger);
      await fireEvent.click(await screen.findByRole('menuitem', { name: `${type} panel` }));
      expect(onTabClick).toHaveBeenLastCalledWith(`${type}-tab`);
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
    }
  });

  it.each(panelTypes)('opens one portalled menu from one click for the %s panel', async (type) => {
    const { container } = renderHeader(type);
    const header = container.querySelector<HTMLElement>('[data-panel-tabless-header]')!;
    header.style.width = '240px';
    header.style.zoom = '2';
    header.style.overflow = 'hidden';
    const trigger = panelTrigger(container);

    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    await fireEvent.click(trigger);

    const menu = await screen.findByRole('menu');
    await Promise.resolve();
    expect(screen.getAllByRole('menu')).toHaveLength(1);
    expect(container.contains(menu)).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('content-display-action')).toBeTruthy();
    expect(screen.getByTestId('content-command-action')).toBeTruthy();
    expect(mocks.dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'panelLayout/toggleExpandPanel' }),
    );
  });

  it('opens the same panel actions menu from non-interactive header right-click', async () => {
    const { container } = renderHeader('note');
    const header = container.querySelector<HTMLElement>('[data-panel-tabless-header]')!;
    const trigger = panelTrigger(container);

    await fireEvent.contextMenu(header, { clientX: 40, clientY: 20 });

    const menu = await screen.findByRole('menu');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(menu.querySelector('[data-panel-actions-section="display"]')).toBeTruthy();
    expect(menu.querySelector('[data-panel-actions-section="actions"]')).toBeTruthy();
    expect(menu.querySelector('[data-panel-actions-section="open-in"]')).toBeTruthy();
    expect(screen.getByTestId('content-display-action')).toBeTruthy();
    expect(screen.getByTestId('content-command-action')).toBeTruthy();
  });

  it.each(panelTypes.filter((type) => type !== 'browser'))(
    'omits the Open In section on a remote workspace host for the %s panel',
    async (type) => {
      mocks.workspaceHostLocal = false;
      const { container } = renderHeader(type);

      await fireEvent.click(panelTrigger(container));

      const menu = await screen.findByRole('menu');
      expect(menu.querySelector('[data-panel-actions-section="display"]')).toBeTruthy();
      expect(menu.querySelector('[data-panel-actions-section="actions"]')).toBeTruthy();
      expect(menu.querySelector('[data-panel-actions-section="open-in"]')).toBeNull();
    },
  );

  it.each([true, false])(
    'routes the file through the shared Open in section only on a local host (local=%s)',
    async (isLocal) => {
      mocks.workspaceHostLocal = isLocal;
      const fileTab: PanelTab = {
        id: 'file-tab',
        type: 'file',
        title: 'main.ts',
        filePath: 'src/main.ts',
        closable: true,
      };
      const { container } = renderHeader('note', {
        tabs: [fileTab],
        activeTabId: fileTab.id,
      });
      const trigger = panelTrigger(container);
      await fireEvent.click(trigger);

      const menu = await screen.findByRole('menu');
      if (!isLocal) {
        expect(menu.querySelector('[data-panel-actions-section="open-in"]')).toBeNull();
        expect(within(menu).queryByRole('menuitem', { name: 'Open in mock editor' })).toBeNull();
        return;
      }

      await vi.dynamicImportSettled();
      const section = menu.querySelector<HTMLElement>('[data-panel-actions-section="open-in"]')!;
      const openIn = await within(section).findByText('Open in mock editor');
      expect(within(menu).getAllByText('Open in mock editor')).toHaveLength(1);
      expect(openIn.getAttribute('data-file-path')).toBe('src/main.ts');
      expect(openIn.getAttribute('data-workspace-id')).toBe('workspace-1');
      await fireEvent.click(openIn);
      await waitFor(() => expect(trigger.getAttribute('aria-expanded')).toBe('false'));
    },
  );

  it("leaves Open in browser to a hosted page's own ⋮ menu", async () => {
    const browserTab = { ...tab('browser'), browserUrl: 'https://example.com/pr/1' };
    const { container } = renderHeader('browser', {
      tabs: [browserTab],
      activeTabId: browserTab.id,
    });

    await fireEvent.click(panelTrigger(container));

    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: /open in browser/i })).toBeNull();
  });

  it('keeps Open in browser for a page mirrored from another client (its viewer has no ⋮ menu)', async () => {
    mocks.workspaceHostLocal = false;
    const browserTab = {
      ...tab('browser'),
      browserUrl: 'https://example.com/pr/1',
      hostClientId: 'other-client',
    };
    const { container } = renderHeader('browser', {
      tabs: [browserTab],
      activeTabId: browserTab.id,
    });

    await fireEvent.click(panelTrigger(container));

    const menu = await screen.findByRole('menu');
    expect(menu.querySelector('[data-panel-actions-section="open-in"]')).toBeTruthy();
    const openInBrowser = within(menu).getByRole('menuitem', { name: /open in browser/i });
    expect(openInBrowser.getAttribute('aria-disabled')).not.toBe('true');

    await fireEvent.click(openInBrowser);

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('shell:openExternal', {
        url: 'https://example.com/pr/1',
      }),
    );
  });

  it.each(
    panelTypes.flatMap(
      (type) =>
        [
          ['Enter', type],
          [' ', type],
        ] as const,
    ),
  )('opens with %s for the %s panel without starting a drag', async (key, type) => {
    const { container } = renderHeader(type);
    const trigger = panelTrigger(container);
    trigger.focus();

    await fireEvent.keyDown(trigger, { key });
    await screen.findByRole('menu');

    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(getDraggedPane()).toBeNull();
    expect(mocks.dispatch).not.toHaveBeenCalledWith({ type: 'tabState/startDrag' });
  });

  it('restores focus on Escape and dismisses from an outside pointer', async () => {
    const escapeHeader = renderHeader('note');
    const trigger = panelTrigger(escapeHeader.container);
    trigger.focus();
    await fireEvent.click(trigger);
    await fireEvent.keyDown(await screen.findByRole('menu'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(document.activeElement).toBe(trigger);

    escapeHeader.unmount();
    const outsideHeader = renderHeader('note');
    const outsideTrigger = panelTrigger(outsideHeader.container);
    await fireEvent.click(outsideTrigger);
    await screen.findByRole('menu');
    await fireEvent.pointerDown(document.body, {
      button: 0,
      pointerType: 'mouse',
      clientX: 100,
      clientY: 100,
    });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(outsideTrigger.getAttribute('aria-expanded')).toBe('false');
  });

  it.each([
    {
      label: 'compact menu when the active tab changes',
      headerSelector: '[data-panel-tabless-header]',
      showTabStrip: false,
      nextActiveTabId: 'note-tab',
    },
    {
      label: 'compact menu when the active tab is removed',
      headerSelector: '[data-panel-tabless-header]',
      showTabStrip: false,
      nextActiveTabId: null,
    },
    {
      label: 'tab-bar menu when the active tab changes',
      headerSelector: '[data-panel-tab-bar]',
      showTabStrip: true,
      nextActiveTabId: 'note-tab',
    },
    {
      label: 'tab-bar menu when the active tab is removed',
      headerSelector: '[data-panel-tab-bar]',
      showTabStrip: true,
      nextActiveTabId: null,
    },
  ])('closes the $label', async ({ headerSelector, showTabStrip, nextActiveTabId }) => {
    const view = renderHeader('agent', {
      tabs: [tab('agent'), tab('note')],
      showTabStrip,
    });
    const trigger = view.container.querySelector<HTMLButtonElement>(
      `${headerSelector} [data-testid="panel-actions-trigger"]`,
    )!;

    await fireEvent.click(trigger);
    await screen.findByRole('menu');

    await view.rerender({ activeTabId: nextActiveTabId });

    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });

  it('runs enabled actions once and closes only the active pane', async () => {
    const onMovePaneLeft = vi.fn();
    const onMovePaneRight = vi.fn();
    const onClosePanel = vi.fn();
    const onTabClose = vi.fn();
    const { container } = renderHeader('browser', {
      onMovePaneLeft,
      onMovePaneRight,
      onClosePanel,
      onTabClose,
    });
    const trigger = panelTrigger(container);

    await fireEvent.click(trigger);
    const movePaneLeft = await screen.findByRole('menuitem', { name: 'Move panel left' });
    await fireEvent.click(movePaneLeft);
    expect(onMovePaneLeft).toHaveBeenCalledOnce();

    await fireEvent.click(trigger);
    await fireEvent.click(await screen.findByRole('menuitem', { name: 'Move panel right' }));
    expect(onMovePaneRight).toHaveBeenCalledOnce();

    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await fireEvent.click(
      container.querySelector('[data-panel-tabless-header] [data-testid="panel-close-button"]')!,
    );
    expect(onTabClose).toHaveBeenCalledOnce();
    expect(onTabClose).toHaveBeenCalledWith('browser-tab');
    expect(onClosePanel).not.toHaveBeenCalled();
  });

  it('rejects a drag from the trigger but keeps blank-header dragging active', async () => {
    const { container } = renderHeader('terminal');
    const trigger = panelTrigger(container);
    const header = container.querySelector<HTMLElement>('[data-panel-tabless-header]')!;

    const triggerDrag = await dragEvent(trigger);
    expect(triggerDrag.event.defaultPrevented).toBe(true);
    expect(getDraggedPane()).toBeNull();
    expect(mocks.dispatch).not.toHaveBeenCalledWith({ type: 'tabState/startDrag' });

    await fireEvent.dblClick(trigger);
    expect(mocks.dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'panelLayout/toggleExpandPanel' }),
    );

    const headerDrag = await dragEvent(header);
    expect(headerDrag.event.defaultPrevented).toBe(false);
    expect(getDraggedPane()).toEqual({ panelId: 'panel-1', tabId: 'terminal-tab' });
    expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'tabState/startDrag' });
    expect(JSON.parse(headerDrag.dataTransfer.getData(PANE_DRAG_MIME))).toEqual({
      panelId: 'panel-1',
      tabId: 'terminal-tab',
    });
  });
});

it('keeps mixed-pane navigation, move and close available in the discussion header', async () => {
  const onTabClick = vi.fn();
  const onMovePaneLeft = vi.fn();
  const onTabClose = vi.fn();
  const view = render(DiscussionPanelHeaderHost, { onTabClick, onMovePaneLeft, onTabClose });
  expect(
    view.container.querySelector('[data-panel-content-header]')?.getAttribute('draggable'),
  ).toBe('true');
  await fireEvent.click(screen.getByTestId('pane-stack-selector-trigger'));
  expect(screen.getByRole('menuitem', { name: 'Workspace' }).getAttribute('aria-current')).toBe(
    'page',
  );
  expect(screen.queryByRole('menuitem', { name: m.workspace_discussion_new_title() })).toBeNull();
  await fireEvent.click(screen.getByRole('menuitem', { name: 'main.ts' }));
  expect(onTabClick).toHaveBeenCalledExactlyOnceWith('file');
  await fireEvent.click(
    within(view.container.querySelector('[data-panel-content-header]') as HTMLElement).getByRole(
      'button',
      { name: m.ui_breadcrumb_more_label() },
    ),
  );
  await fireEvent.click(
    await screen.findByRole('menuitem', { name: m.layout_panelTabBar_movePanelLeft_label() }),
  );
  expect(onMovePaneLeft).toHaveBeenCalledOnce();
  await fireEvent.click(
    within(view.container.querySelector('[data-panel-content-header]') as HTMLElement).getByRole(
      'button',
      { name: m.layout_panelTabBar_closePane_ariaLabel() },
    ),
  );
  expect(onTabClose).toHaveBeenCalledWith('discussion');
});
