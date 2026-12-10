/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCollection } from '@themislib/themis/utils/collections/collection-utils';
import type { StoreState } from '$store/renderer/types';
import type { Workspace } from '$shared/types';
import { initialState as workspaceInitialState } from '$store/renderer/slices/workspace/workspace-slice';
import {
  loadWorkspaceTabsState,
  tabStateReducer,
  type TabState,
} from '$store/renderer/slices/tab-state/tab-state-slice';
import { selectWorkspaceTabOrder } from '$store/renderer/slices/tab-state/tab-state-selectors';
import {
  closeFocusedPanelTab,
  closePanel,
  panelLayoutReducer as rawPanelLayoutReducer,
  initialState as panelLayoutInitialState,
} from '$store/renderer/slices/panel-layout/panel-layout-slice';
import { withPanelLayoutInvariants } from '$store/renderer/slices/panel-layout/panel-layout-invariants.test-helpers';
import type {
  PanelLayoutSliceState,
  PanelState,
  RecentlyClosedTab,
} from '$store/renderer/slices/panel-layout/panel-layout-types';
import { KeyboardShortcutManager, type KeyboardShortcut } from '$lib/utils/keyboardShortcuts';
import { SHORTCUT_DEFAULTS, type ShortcutId } from '$lib/utils/shortcut-bindings';
import { handleDrawerTerminalCycleKeydown } from '$lib/components/terminal/drawer-terminal-cycling';
import { SHORTCUTS } from '$lib/utils/shortcuts';
import {
  closeActivePanelTab,
  closeActiveTabCascade,
  closeActiveWorkspaceTab,
  cycleWorkspaceTab,
  moveActiveWorkspaceTab,
  openNewPanel,
  registerWorkspaceTabShortcuts,
  reopenPanelOrWorkspaceTab,
  reopenWorkspaceTab,
  selectWorkspaceTabByPosition,
} from './workspace-tab-navigation';

const panelLayoutReducer = withPanelLayoutInvariants(rawPanelLayoutReducer);

const makeTabState = (currentTabId: string | null = 'ws-1'): TabState => ({
  isDragging: false,
  activeHandleDrop: null,
  scrollPositions: {},
  openTabs: { 'ws-1': true, 'ws-2': true, 'ws-3': true },
  currentTabId,
  pinnedTabs: {},
  unsavedTabs: {},
  optimisticTabs: {},
  workspaceStacks: [['ws-1'], ['ws-2'], ['ws-3']],
  recentlyClosedTabIds: [],
  recentlyClosedTabAt: {},
  version: 0,
  hydratedBackendId: null,
  mountedBrowserTabLeases: {},
  browserTabRecoveryRequests: {},
  browserTabNavigations: {},
  browserTabsAgentDrawing: {},
});

function makeStore(
  currentTabId?: string | null,
  panelLayout?: PanelLayoutSliceState,
  workspaces: Array<{ id: string; status?: string }> = [],
) {
  const actions: Array<{ type: string }> = [];
  let state = {
    tabState: makeTabState(currentTabId),
    panelLayout: panelLayout ?? panelLayoutInitialState,
    workspace: {
      ...workspaceInitialState,
      workspaces: createCollection('id', workspaces as unknown as Workspace[]),
    },
  } as StoreState;
  return {
    actions,
    get state() {
      return state;
    },
    dispatch(action: Parameters<typeof tabStateReducer>[1]) {
      actions.push(action);
      state = {
        ...state,
        tabState: tabStateReducer(state.tabState, action),
        panelLayout: panelLayoutReducer(state.panelLayout, action),
      };
    },
  };
}

describe('cycleWorkspaceTab', () => {
  describe.each([
    ['next', 'ws-3'],
    ['previous', 'ws-2'],
  ] as const)('from Home going %s', (direction, expectedWorkspaceId) => {
    it.each(['ws-1', 'ws-2', 'ws-3', 'ws-stale', null])(
      'selects the displayed edge regardless of remembered workspace %s',
      (rememberedWorkspaceId) => {
        const store = makeStore(rememberedWorkspaceId);
        store.state.tabState.workspaceStacks = [['ws-3', 'ws-1'], ['ws-2']];
        const navigate = vi.fn();

        expect(cycleWorkspaceTab(store, direction, '/', navigate)).toBe(expectedWorkspaceId);
        expect(store.state.tabState.currentTabId).toBe(expectedWorkspaceId);
        expect(navigate).toHaveBeenCalledExactlyOnceWith(`/workspace/${expectedWorkspaceId}`);
      },
    );

    it('opens the only workspace even when it is already remembered', () => {
      const store = makeStore('ws-2');
      store.state.tabState.openTabs = { 'ws-2': true };
      store.state.tabState.workspaceStacks = [['ws-2']];
      const navigate = vi.fn();

      expect(cycleWorkspaceTab(store, direction, '/', navigate)).toBe('ws-2');
      expect(navigate).toHaveBeenCalledExactlyOnceWith('/workspace/ws-2');
    });

    it.each([null, 'ws-stale'])('stays on Home with no tabs and remembered %s', (remembered) => {
      const store = makeStore(remembered);
      store.state.tabState.openTabs = {};
      store.state.tabState.workspaceStacks = [];
      const navigate = vi.fn();

      expect(cycleWorkspaceTab(store, direction, '/', navigate)).toBeNull();
      expect(navigate).not.toHaveBeenCalled();
      expect(store.actions).toHaveLength(0);
    });
  });

  it('cycles forward and navigates to the selected workspace route', () => {
    const store = makeStore();
    const navigate = vi.fn();

    expect(cycleWorkspaceTab(store, 'next', '/workspace/ws-1', navigate)).toBe('ws-2');
    expect(store.state.tabState.currentTabId).toBe('ws-2');
    expect(navigate).toHaveBeenCalledWith('/workspace/ws-2');
  });

  it('cycles backward with wraparound', () => {
    const store = makeStore('ws-1');
    const navigate = vi.fn();

    expect(cycleWorkspaceTab(store, 'previous', '/workspace/ws-1', navigate)).toBe('ws-3');
    expect(navigate).toHaveBeenCalledWith('/workspace/ws-3');
  });

  it('avoids redundant navigation when the route is already selected', () => {
    const store = makeStore('ws-2');
    const navigate = vi.fn();

    cycleWorkspaceTab(store, 'next', '/workspace/ws-3', navigate);
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe('global workspace tab navigation', () => {
  it.each([
    ['MacIntel', false],
    ['Linux x86_64', false],
    ['MacIntel', true],
    ['Linux x86_64', true],
  ] as const)('cycles from Home through keyboard events on %s (custom: %s)', (platform, custom) => {
    const platformSpy = vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
    const manager = new KeyboardShortcutManager();
    const store = makeStore('ws-2');
    let currentPath = '/workspace/ws-2';
    const navigate = vi.fn((path: string) => {
      currentPath = path;
    });

    try {
      registerWorkspaceTabShortcuts({
        isMac: platform === 'MacIntel',
        register: (shortcut) => manager.register(shortcut),
        store,
        getCurrentPath: () => currentPath,
        navigate,
        openNewWorkspace: vi.fn(),
        resolveBinding: (id) => {
          if (custom && id === 'global.next-space') return 'alt+j';
          if (custom && id === 'global.previous-space') return 'alt+k';
          return SHORTCUT_DEFAULTS[id];
        },
      });
      manager.attach();

      for (const previous of [false, true]) {
        currentPath = '/';
        const pressShortcut = () => {
          const event = new KeyboardEvent('keydown', {
            bubbles: true,
            cancelable: true,
            key: custom ? (previous ? 'k' : 'j') : 'Tab',
            code: custom ? (previous ? 'KeyK' : 'KeyJ') : 'Tab',
            altKey: custom,
            ctrlKey: !custom,
            shiftKey: !custom && previous,
          });
          document.dispatchEvent(event);
          expect(event.defaultPrevented).toBe(true);
        };

        pressShortcut();
        expect(currentPath).toBe(previous ? '/workspace/ws-3' : '/workspace/ws-1');
        pressShortcut();
        expect(currentPath).toBe('/workspace/ws-2');
        pressShortcut();
        expect(currentPath).toBe(previous ? '/workspace/ws-1' : '/workspace/ws-3');
        pressShortcut();
        expect(currentPath).toBe(previous ? '/workspace/ws-3' : '/workspace/ws-1');
      }
    } finally {
      manager.destroy();
      platformSpy.mockRestore();
    }
  });

  describe('Mod+Shift+] / [ workspace tab switching', () => {
    type Platform = 'MacIntel' | 'Linux x86_64';
    const cleanups: Array<() => void> = [];
    afterEach(() => {
      for (const cleanup of cleanups.splice(0)) cleanup();
      document.body.innerHTML = '';
    });

    function setup(
      platform: Platform,
      {
        overrides = {},
        store = makeStore('ws-2'),
        path = '/workspace/ws-2',
        before,
      }: {
        overrides?: Partial<Record<ShortcutId, string>>;
        store?: ReturnType<typeof makeStore>;
        path?: string;
        before?: (manager: KeyboardShortcutManager, resolve: (id: ShortcutId) => string) => void;
      } = {},
    ) {
      const platformSpy = vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
      const manager = new KeyboardShortcutManager();
      const state = { path };
      const navigate = vi.fn((next: string) => {
        state.path = next;
      });
      const resolve = (id: ShortcutId) => overrides[id] ?? SHORTCUT_DEFAULTS[id];
      before?.(manager, resolve);
      registerWorkspaceTabShortcuts({
        isMac: platform === 'MacIntel',
        register: (shortcut) => manager.register(shortcut),
        store,
        getCurrentPath: () => state.path,
        navigate,
        openNewWorkspace: vi.fn(),
        resolveBinding: resolve,
      });
      manager.attach();
      cleanups.push(() => {
        manager.destroy();
        platformSpy.mockRestore();
      });
      return { state, navigate, store };
    }

    function press(platform: Platform, direction: 'next' | 'previous', target: Element) {
      const event = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        key: direction === 'next' ? '}' : '{',
        code: direction === 'next' ? 'BracketRight' : 'BracketLeft',
        shiftKey: true,
        metaKey: platform === 'MacIntel',
        ctrlKey: platform !== 'MacIntel',
      });
      target.dispatchEvent(event);
      return event;
    }

    function mount<T extends HTMLElement>(element: T, parent: HTMLElement = document.body): T {
      parent.appendChild(element);
      return element;
    }

    const targets: Array<[string, () => HTMLElement]> = [
      ['page body', () => document.body],
      [
        'chat input',
        () => {
          const editor = document.createElement('div');
          editor.setAttribute('contenteditable', 'true');
          return mount(editor);
        },
      ],
      ['address bar', () => mount(document.createElement('input'))],
      ['textarea', () => mount(document.createElement('textarea'))],
      [
        'column terminal',
        () => {
          const xterm = mount(document.createElement('div'));
          xterm.className = 'xterm';
          const textarea = document.createElement('textarea');
          textarea.className = 'xterm-helper-textarea';
          return mount(textarea, xterm);
        },
      ],
    ];

    it.each(
      (['MacIntel', 'Linux x86_64'] as const).flatMap((platform) =>
        targets.map(([label, create]) => [platform, label, create] as const),
      ),
    )('cycles with wraparound on %s from a %s', (platform, _label, createTarget) => {
      const { state } = setup(platform);
      const target = createTarget();

      const event = press(platform, 'next', target);
      expect(event.defaultPrevented).toBe(true);
      expect(state.path).toBe('/workspace/ws-3');
      press(platform, 'next', target);
      expect(state.path).toBe('/workspace/ws-1');
      press(platform, 'previous', target);
      expect(state.path).toBe('/workspace/ws-3');
    });

    it.each(['MacIntel', 'Linux x86_64'] as const)(
      'opens the first or last workspace tab from Home on %s',
      (platform) => {
        const { state } = setup(platform, { path: '/' });
        press(platform, 'next', document.body);
        expect(state.path).toBe('/workspace/ws-1');
        state.path = '/';
        press(platform, 'previous', document.body);
        expect(state.path).toBe('/workspace/ws-3');
      },
    );

    it('does nothing from Home when no workspace tabs are open', () => {
      const store = makeStore('ws-1');
      for (const id of ['ws-1', 'ws-2', 'ws-3']) {
        closeActiveWorkspaceTab(store, `/workspace/${id}`, vi.fn());
      }
      expect(selectWorkspaceTabOrder.select(store.state)).toEqual([]);
      const { navigate } = setup('MacIntel', { store, path: '/' });

      expect(() => press('MacIntel', 'next', document.body)).not.toThrow();
      expect(() => press('MacIntel', 'previous', document.body)).not.toThrow();
      expect(navigate).not.toHaveBeenCalled();
    });

    it('keeps Ctrl+Tab alongside the new chord', () => {
      const { state } = setup('MacIntel');
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          key: 'Tab',
          ctrlKey: true,
        }),
      );
      expect(state.path).toBe('/workspace/ws-3');
      press('MacIntel', 'next', document.body);
      expect(state.path).toBe('/workspace/ws-1');
    });

    it('lets a focused editor that claims the chord keep it (Windows/Linux fold)', () => {
      const { navigate } = setup('Linux x86_64');
      const editor = mount(document.createElement('textarea'));
      editor.addEventListener('keydown', (event) => event.preventDefault());

      press('Linux x86_64', 'next', editor);
      expect(navigate).not.toHaveBeenCalled();
    });

    describe('terminal drawer exception', () => {
      function mountDrawer(terminalCount: () => number) {
        const drawer = mount(document.createElement('div'));
        drawer.className = 'terminal-overlay';
        const xterm = mount(document.createElement('div'), drawer);
        xterm.className = 'xterm';
        const textarea = document.createElement('textarea');
        textarea.className = 'xterm-helper-textarea';
        mount(textarea, xterm);
        const cycle = vi.fn();
        // The same handler both drawer overlays install on window.
        const handler = (event: KeyboardEvent) =>
          handleDrawerTerminalCycleKeydown(event, drawer, terminalCount(), cycle);
        window.addEventListener('keydown', handler);
        cleanups.push(() => window.removeEventListener('keydown', handler));
        return { textarea, cycle };
      }

      it.each(['MacIntel', 'Linux x86_64'] as const)(
        'cycles drawer terminals with 2+ terminals and keeps the workspace tab on %s',
        (platform) => {
          const { navigate } = setup(platform);
          const drawer = mountDrawer(() => 2);

          press(platform, 'next', drawer.textarea);
          press(platform, 'previous', drawer.textarea);
          expect(drawer.cycle.mock.calls).toEqual([[1], [-1]]);
          expect(navigate).not.toHaveBeenCalled();
        },
      );

      it('switches workspace tabs with a single drawer terminal', () => {
        const { state } = setup('MacIntel');
        const drawer = mountDrawer(() => 1);

        press('MacIntel', 'next', drawer.textarea);
        expect(drawer.cycle).not.toHaveBeenCalled();
        expect(state.path).toBe('/workspace/ws-3');
      });

      it('switches workspace tabs from a column terminal while the drawer is open', () => {
        const { state } = setup('MacIntel');
        const drawer = mountDrawer(() => 2);
        const columnTerminal = targets.find(([label]) => label === 'column terminal')![1]();

        press('MacIntel', 'next', columnTerminal);
        expect(drawer.cycle).not.toHaveBeenCalled();
        expect(state.path).toBe('/workspace/ws-3');
      });
    });

    it('lets a custom binding on the same chord win', () => {
      const userAction = vi.fn();
      const { navigate } = setup('MacIntel', {
        overrides: { 'global.toggle-spaces': 'mod+shift+]' },
        before: (manager, resolve) =>
          manager.register({
            key: 'o',
            meta: true,
            binding: () => resolve('global.toggle-spaces'),
            description: 'Spaces',
            action: userAction,
          }),
      });

      const next = press('MacIntel', 'next', document.body);
      expect(next.defaultPrevented).toBe(true);
      expect(userAction).toHaveBeenCalledTimes(1);
      expect(navigate).not.toHaveBeenCalled();

      press('MacIntel', 'previous', document.body);
      expect(navigate).toHaveBeenCalledWith('/workspace/ws-1');
    });

    it('follows a rebinding of one row and leaves the other row on its default', () => {
      const { state } = setup('MacIntel', { overrides: { 'global.next-space-alt': 'mod+alt+j' } });

      press('MacIntel', 'next', document.body);
      expect(state.path).toBe('/workspace/ws-2');
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          key: '∆',
          code: 'KeyJ',
          metaKey: true,
          altKey: true,
        }),
      );
      expect(state.path).toBe('/workspace/ws-3');
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          key: 'Tab',
          ctrlKey: true,
        }),
      );
      expect(state.path).toBe('/workspace/ws-1');
    });
  });

  it('closes only the routed workspace tab and navigates to its successor', () => {
    const store = makeStore('ws-2');
    const navigate = vi.fn();

    expect(closeActiveWorkspaceTab(store, '/workspace/ws-2', navigate)).toBe('ws-2');
    expect(selectWorkspaceTabOrder.select(store.state)).toEqual(['ws-1', 'ws-3']);
    expect(store.state.tabState.recentlyClosedTabIds).toEqual(['ws-2']);
    expect(navigate).toHaveBeenCalledWith('/workspace/ws-3');

    navigate.mockClear();
    expect(closeActiveWorkspaceTab(store, '/', navigate)).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("routes to '/' when the last tab closes and other workspaces exist", () => {
    const store = makeStore('ws-1', undefined, [{ id: 'ws-other', status: 'Active' }]);
    const navigate = vi.fn();

    closeActiveWorkspaceTab(store, '/workspace/ws-1', navigate);
    closeActiveWorkspaceTab(store, '/workspace/ws-2', navigate);
    navigate.mockClear();

    expect(closeActiveWorkspaceTab(store, '/workspace/ws-3', navigate)).toBe('ws-3');
    expect(navigate).toHaveBeenCalledWith('/');
  });

  it('routes to workspace creation when the last tab closes and no workspaces remain', () => {
    const store = makeStore('ws-1');
    const navigate = vi.fn();

    closeActiveWorkspaceTab(store, '/workspace/ws-1', navigate);
    closeActiveWorkspaceTab(store, '/workspace/ws-2', navigate);
    navigate.mockClear();

    expect(closeActiveWorkspaceTab(store, '/workspace/ws-3', navigate)).toBe('ws-3');
    expect(navigate).toHaveBeenCalledWith('/workspace/new');
  });

  it('reopens the last closed workspace and selects tabs by position', () => {
    const store = makeStore('ws-2');
    const navigate = vi.fn();
    closeActiveWorkspaceTab(store, '/workspace/ws-2', navigate);

    navigate.mockClear();
    expect(reopenWorkspaceTab(store, '/workspace/ws-3', navigate)).toBe('ws-2');
    expect(navigate).toHaveBeenCalledWith('/workspace/ws-2');

    navigate.mockClear();
    expect(selectWorkspaceTabByPosition(store, 0, '/workspace/ws-2', navigate)).toBe('ws-1');
    expect(navigate).toHaveBeenCalledWith('/workspace/ws-1');

    navigate.mockClear();
    expect(selectWorkspaceTabByPosition(store, 'last', '/workspace/ws-1', navigate)).toBe('ws-2');
    expect(navigate).toHaveBeenCalledWith('/workspace/ws-2');
  });

  it('moves the active workspace one ordered position without changing selection', () => {
    const store = makeStore('ws-2');

    expect(moveActiveWorkspaceTab(store, 'left')).toBe('ws-2');
    expect(selectWorkspaceTabOrder.select(store.state)).toEqual(['ws-2', 'ws-1', 'ws-3']);
    expect(store.state.tabState.currentTabId).toBe('ws-2');
    expect(moveActiveWorkspaceTab(store, 'left')).toBeNull();

    expect(moveActiveWorkspaceTab(store, 'right')).toBe('ws-2');
    expect(selectWorkspaceTabOrder.select(store.state)).toEqual(['ws-1', 'ws-2', 'ws-3']);
    expect(store.state.tabState.currentTabId).toBe('ws-2');
  });

  it('does not move a missing, sole, or boundary workspace tab', () => {
    expect(moveActiveWorkspaceTab(makeStore(undefined), 'left')).toBeNull();
    const sole = makeStore('ws-1');
    sole.state.tabState.openTabs = { 'ws-1': true };
    sole.state.tabState.workspaceStacks = [['ws-1']];
    expect(moveActiveWorkspaceTab(sole, 'left')).toBeNull();
    expect(moveActiveWorkspaceTab(sole, 'right')).toBeNull();
    expect(moveActiveWorkspaceTab(makeStore('ws-1'), 'left')).toBeNull();
    expect(moveActiveWorkspaceTab(makeStore('ws-3'), 'right')).toBeNull();
  });

  const makePanel = (id: string, tabIds: string[] = []): PanelState => ({
    id,
    tabs: tabIds.map((tabId) => ({
      id: tabId,
      type: 'note' as const,
      title: tabId,
      closable: true,
    })),
    activeTabId: tabIds[0] ?? null,
  });

  const layoutWith = (
    panels: PanelState[],
    focusedPanelId: string | null,
    recentlyClosed: RecentlyClosedTab[] = [],
    layoutId = 'ws-2',
  ): PanelLayoutSliceState => ({
    byWorkspaceId: {
      [layoutId]: {
        root:
          panels.length === 1
            ? { type: 'panel', panelId: panels[0].id }
            : {
                type: 'split',
                direction: 'horizontal',
                children: panels.map((panel) => ({ type: 'panel' as const, panelId: panel.id })),
                sizes: panels.map(() => 100 / panels.length),
              },
        panels: Object.fromEntries(panels.map((panel) => [panel.id, panel])),
        focusedPanelId,
        canvasWidth: null,
        canvasWidthSource: null,
        columnCount: panels.length as 1 | 2 | 3 | 4,
        restoreStatus: 'idle',
        pendingFocusTabId: null,
        recentlyClosed,
        layoutHistory: [],
        historyIndex: 0,
        historyLoaded: false,
        focusHistory: [],
        focusHistoryIndex: -1,
        expandedPanelId: null,
        savedSizesBeforeExpand: [],
        deferSpecTab: false,
      },
    },
  });

  describe('closeActiveWorkspaceTab', () => {
    it('closes the routed workspace without closing its panels or panel tabs', () => {
      const store = makeStore(
        'ws-2',
        layoutWith([makePanel('p1', ['t1']), makePanel('p2', ['t2'])], 'p2'),
      );
      const navigate = vi.fn();

      expect(closeActiveWorkspaceTab(store, '/workspace/ws-2', navigate)).toBe('ws-2');
      expect(Object.keys(store.state.panelLayout.byWorkspaceId['ws-2'].panels)).toEqual([
        'p1',
        'p2',
      ]);
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].panels.p2.tabs).toHaveLength(1);
      expect(selectWorkspaceTabOrder.select(store.state)).toEqual(['ws-1', 'ws-3']);
      expect(store.actions.map((action) => action.type)).not.toContain('panelLayout/closePanel');
      expect(store.actions.map((action) => action.type)).not.toContain(
        'panelLayout/closeActiveTab',
      );
      expect(navigate).toHaveBeenCalledWith('/workspace/ws-3');
    });

    it('uses the routed workspace instead of the Redux-current workspace', () => {
      const store = makeStore('ws-1');
      const navigate = vi.fn();

      expect(closeActiveWorkspaceTab(store, '/workspace/ws-2', navigate)).toBe('ws-2');
      expect(selectWorkspaceTabOrder.select(store.state)).toEqual(['ws-1', 'ws-3']);
      expect(store.state.tabState.currentTabId).toBe('ws-1');
      expect(navigate).toHaveBeenCalledWith('/workspace/ws-1');
    });

    it.each(['/settings', '/workspace/new', '/agent/agent-1', '/'])(
      'does nothing on the non-workspace route %s',
      (path) => {
        const store = makeStore('ws-2');
        const navigate = vi.fn();

        expect(closeActiveWorkspaceTab(store, path, navigate)).toBeNull();
        expect(store.actions).toEqual([]);
        expect(navigate).not.toHaveBeenCalled();
      },
    );
  });

  describe('closeActivePanelTab', () => {
    it('uses the routed workspace and its focused panel instead of the Redux-active workspace', () => {
      const ws1Panel = makePanel('ws1-panel', ['ws1-tab']);
      const ws2Left = makePanel('ws2-left', ['left-tab']);
      const ws2Right = makePanel('ws2-right', ['right-tab']);
      const ws1 = layoutWith([ws1Panel], 'ws1-panel', [], 'ws-1').byWorkspaceId['ws-1'];
      const ws2 = layoutWith([ws2Left, ws2Right], 'ws2-right', [], 'ws-2').byWorkspaceId['ws-2'];
      const store = makeStore('ws-1', { byWorkspaceId: { 'ws-1': ws1, 'ws-2': ws2 } });

      expect(closeActivePanelTab(store, '/workspace/ws-2')).toBe('right-tab');
      expect(store.state.panelLayout.byWorkspaceId['ws-1'].panels['ws1-panel'].tabs).toHaveLength(
        1,
      );
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].panels['ws2-left'].tabs).toHaveLength(1);
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].panels['ws2-right']).toBeUndefined();
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].focusedPanelId).toBe('ws2-left');
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].columnCount).toBe(1);
      expect(store.state.tabState.currentTabId).toBe('ws-1');
      expect(store.actions.map((action) => action.type)).toEqual([
        'panelLayout/closeFocusedPanelTab',
      ]);
    });

    it.each([1, 2, 3, 4] as const)(
      'handles the final tab correctly in a %i-column layout',
      (columnCount) => {
        const panels = Array.from({ length: columnCount }, (_, index) =>
          makePanel(`p${index + 1}`, [`t${index + 1}`]),
        );
        const layout = layoutWith(panels, `p${columnCount}`);
        const workspace = layout.byWorkspaceId['ws-2'];
        workspace.canvasWidth = 1600;
        workspace.canvasWidthSource = 'explicit';
        if (workspace.root.type === 'split') {
          workspace.root.sizes = Array.from(
            { length: columnCount },
            (_, index) => ((index + 1) / ((columnCount * (columnCount + 1)) / 2)) * 100,
          );
        }
        const rootBefore = structuredClone(workspace.root);
        const panelsBefore = Object.keys(workspace.panels);
        const store = makeStore('ws-2', layout);

        expect(closeActivePanelTab(store, '/workspace/ws-2')).toBe(`t${columnCount}`);
        const result = store.state.panelLayout.byWorkspaceId['ws-2'];
        if (columnCount === 1) {
          expect(result.root).toEqual(rootBefore);
          expect(Object.keys(result.panels)).toEqual(panelsBefore);
          expect(result.columnCount).toBe(1);
          expect(result.canvasWidth).toBe(1600);
          expect(result.canvasWidthSource).toBe('explicit');
          expect(result.focusedPanelId).toBe('p1');
          expect(result.panels.p1).toMatchObject({ tabs: [], activeTabId: null });
        } else {
          expect(Object.keys(result.panels)).toEqual(panelsBefore.slice(0, -1));
          expect(result.columnCount).toBe(columnCount - 1);
          expect(result.focusedPanelId).toBe(`p${columnCount - 1}`);
          expect(result.panels[`p${columnCount}`]).toBeUndefined();
        }
      },
    );

    it('selects the normal replacement tab and preserves recently closed metadata', () => {
      const panel = makePanel('p1', ['t1', 't2', 't3']);
      panel.activeTabId = 't2';
      const store = makeStore('ws-2', layoutWith([panel], 'p1'));

      expect(closeActivePanelTab(store, '/workspace/ws-2')).toBe('t2');
      const workspace = store.state.panelLayout.byWorkspaceId['ws-2'];
      expect(workspace.panels.p1.tabs.map((tab) => tab.id)).toEqual(['t1', 't3']);
      expect(workspace.panels.p1.activeTabId).toBe('t3');
      expect(workspace.recentlyClosed[0]).toMatchObject({
        tab: { id: 't2' },
        panelId: 'p1',
      });
    });

    it('uses one press to remove a focused column with one closable tab', () => {
      const store = makeStore(
        'ws-2',
        layoutWith([makePanel('p1', ['t1']), makePanel('p2', ['t2'])], 'p2'),
      );

      expect(closeActivePanelTab(store, '/workspace/ws-2', 1200)).toBe('t2');

      const workspace = store.state.panelLayout.byWorkspaceId['ws-2'];
      expect(workspace.root).toEqual({ type: 'panel', panelId: 'p1' });
      expect(workspace.columnCount).toBe(1);
      expect(workspace.focusedPanelId).toBe('p1');
      expect(workspace.canvasWidth).toBe(1200);
      expect(store.actions.map((action) => action.type)).toEqual([
        'panelLayout/closeFocusedPanelTab',
      ]);
    });

    it('no-ops for empty, non-closable, and excluded route targets', () => {
      const nonClosable = makePanel('locked', ['locked-tab']);
      nonClosable.tabs[0].closable = false;

      for (const [layout, path] of [
        [layoutWith([makePanel('empty')], 'empty'), '/workspace/ws-2'],
        [layoutWith([nonClosable], 'locked'), '/workspace/ws-2'],
        [layoutWith([makePanel('p1', ['t1'])], 'p1'), '/workspace/new'],
        [layoutWith([makePanel('p1', ['t1'])], 'p1'), '/settings'],
        [layoutWith([makePanel('p1', ['t1'])], 'p1'), '/'],
        [layoutWith([makePanel('p1', ['t1'])], 'p1'), '/workspace'],
      ] as const) {
        const store = makeStore('ws-2', layout);
        expect(closeActivePanelTab(store, path)).toBeNull();
        expect(store.actions).toEqual([]);
      }
    });

    it('reopens final-tab content into the retained panel with contextual Mod+Shift+T', () => {
      const store = makeStore('ws-2', layoutWith([makePanel('p1', ['t1'])], 'p1'));
      const navigate = vi.fn();

      closeActivePanelTab(store, '/workspace/ws-2');
      expect(reopenPanelOrWorkspaceTab(store, '/workspace/ws-2', navigate)).toBe('tab');
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].panels.p1.tabs).toMatchObject([
        { title: 't1', closable: true },
      ]);
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].recentlyClosed).toEqual([]);
      expect(navigate).not.toHaveBeenCalled();
    });
  });

  describe('closeActiveTabCascade', () => {
    const soleTabStrip = (store: ReturnType<typeof makeStore>, workspaceId: string) => {
      store.state.tabState.openTabs = { [workspaceId]: true };
      store.state.tabState.workspaceStacks = [[workspaceId]];
      store.state.tabState.currentTabId = workspaceId;
    };

    it('closes panel content first and leaves the workspace tab open', () => {
      const store = makeStore('ws-2', layoutWith([makePanel('p1', ['t1', 't2'])], 'p1'));
      const navigate = vi.fn();
      const closeWindow = vi.fn();

      expect(closeActiveTabCascade(store, '/workspace/ws-2', { navigate, closeWindow })).toBe(
        'panel',
      );
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].panels.p1.tabs).toHaveLength(1);
      expect(selectWorkspaceTabOrder.select(store.state)).toEqual(['ws-1', 'ws-2', 'ws-3']);
      expect(navigate).not.toHaveBeenCalled();
      expect(closeWindow).not.toHaveBeenCalled();
    });

    it('closes the workspace tab instead of emptying the last open panel and switches to a sibling', () => {
      const store = makeStore('ws-2', layoutWith([makePanel('p1', ['t1'])], 'p1'));
      const navigate = vi.fn();
      const closeWindow = vi.fn();
      const options = { navigate, closeWindow };

      expect(closeActiveTabCascade(store, '/workspace/ws-2', options)).toBe('workspace');
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].panels.p1).toMatchObject({
        tabs: [{ id: 't1' }],
        activeTabId: 't1',
      });
      expect(store.actions.map((action) => action.type)).toEqual(['tabState/closeWorkspaceTab']);
      expect(selectWorkspaceTabOrder.select(store.state)).toEqual(['ws-1', 'ws-3']);
      expect(store.state.tabState.recentlyClosedTabIds).toEqual(['ws-2']);
      expect(navigate).toHaveBeenCalledExactlyOnceWith('/workspace/ws-3');
      expect(closeWindow).not.toHaveBeenCalled();

      expect(reopenPanelOrWorkspaceTab(store, '/workspace/ws-3', navigate)).toBe('workspace');
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].panels.p1).toMatchObject({
        tabs: [{ id: 't1' }],
        activeTabId: 't1',
      });
    });

    it('closes stacked tabs in a single panel until one remains, then closes the workspace tab', () => {
      const store = makeStore('ws-2', layoutWith([makePanel('p1', ['t1', 't2'])], 'p1'));
      const navigate = vi.fn();
      const closeWindow = vi.fn();
      const options = { navigate, closeWindow };

      expect(closeActiveTabCascade(store, '/workspace/ws-2', options)).toBe('panel');
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].panels.p1.tabs.map((t) => t.id)).toEqual(
        ['t2'],
      );
      expect(selectWorkspaceTabOrder.select(store.state)).toEqual(['ws-1', 'ws-2', 'ws-3']);

      expect(closeActiveTabCascade(store, '/workspace/ws-2', options)).toBe('workspace');
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].panels.p1.tabs.map((t) => t.id)).toEqual(
        ['t2'],
      );
      expect(selectWorkspaceTabOrder.select(store.state)).toEqual(['ws-1', 'ws-3']);
      expect(navigate).toHaveBeenCalledExactlyOnceWith('/workspace/ws-3');
      expect(closeWindow).not.toHaveBeenCalled();
    });

    it('closes vertically split panels until one remains, then closes the workspace tab', () => {
      for (const bottomTabs of [['t2'], []] as string[][]) {
        const layout = layoutWith([makePanel('p1', ['t1']), makePanel('p2', bottomTabs)], 'p2');
        layout.byWorkspaceId['ws-2'].root = {
          type: 'split',
          direction: 'vertical',
          children: [
            { type: 'panel', panelId: 'p1' },
            { type: 'panel', panelId: 'p2' },
          ],
          sizes: [50, 50],
        };
        layout.byWorkspaceId['ws-2'].columnCount = 1;
        const store = makeStore('ws-2', layout);
        const navigate = vi.fn();
        const closeWindow = vi.fn();
        const options = { navigate, closeWindow };

        expect(closeActiveTabCascade(store, '/workspace/ws-2', options)).toBe('panel');
        expect(Object.keys(store.state.panelLayout.byWorkspaceId['ws-2'].panels)).toEqual(['p1']);
        expect(store.state.panelLayout.byWorkspaceId['ws-2'].panels.p1.tabs).toHaveLength(1);
        expect(selectWorkspaceTabOrder.select(store.state)).toEqual(['ws-1', 'ws-2', 'ws-3']);

        expect(closeActiveTabCascade(store, '/workspace/ws-2', options)).toBe('workspace');
        expect(
          store.state.panelLayout.byWorkspaceId['ws-2'].panels.p1.tabs.map((t) => t.id),
        ).toEqual(['t1']);
        expect(selectWorkspaceTabOrder.select(store.state)).toEqual(['ws-1', 'ws-3']);
        expect(navigate).toHaveBeenCalledExactlyOnceWith('/workspace/ws-3');
        expect(closeWindow).not.toHaveBeenCalled();
      }
    });

    it('closes the window with two presses in a two-column, one-tab-each sole workspace', () => {
      const store = makeStore(
        'ws-2',
        layoutWith([makePanel('p1', ['t1']), makePanel('p2', ['t2'])], 'p2'),
      );
      soleTabStrip(store, 'ws-2');
      const navigate = vi.fn();
      const closeWindow = vi.fn();
      const options = { navigate, closeWindow };

      expect(closeActiveTabCascade(store, '/workspace/ws-2', options)).toBe('panel');
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].columnCount).toBe(1);
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].panels.p1.tabs.map((t) => t.id)).toEqual(
        ['t1'],
      );
      expect(closeWindow).not.toHaveBeenCalled();

      expect(closeActiveTabCascade(store, '/workspace/ws-2', options)).toBe('window');
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].panels.p1.tabs.map((t) => t.id)).toEqual(
        ['t1'],
      );
      expect(selectWorkspaceTabOrder.select(store.state)).toEqual([]);
      expect(closeWindow).toHaveBeenCalledOnce();
      expect(navigate).not.toHaveBeenCalled();
    });

    it('never closes the window while another workspace tab is open', () => {
      const store = makeStore('ws-2', layoutWith([makePanel('p1')], 'p1'));
      const navigate = vi.fn();
      const closeWindow = vi.fn();

      expect(closeActiveTabCascade(store, '/workspace/ws-2', { navigate, closeWindow })).toBe(
        'workspace',
      );
      expect(selectWorkspaceTabOrder.select(store.state)).toEqual(['ws-1', 'ws-3']);
      expect(closeWindow).not.toHaveBeenCalled();
      expect(navigate).toHaveBeenCalledWith('/workspace/ws-3');
    });

    it('selects the surviving tab instead of closing the window when no tab is current', () => {
      const store = makeStore(null, layoutWith([makePanel('p1')], 'p1', [], 'ws-1'));
      store.state.tabState.openTabs = { 'ws-1': true, 'ws-2': true };
      store.state.tabState.workspaceStacks = [['ws-1'], ['ws-2']];
      const navigate = vi.fn();
      const closeWindow = vi.fn();

      expect(closeActiveTabCascade(store, '/workspace/ws-1', { navigate, closeWindow })).toBe(
        'workspace',
      );
      expect(selectWorkspaceTabOrder.select(store.state)).toEqual(['ws-2']);
      expect(store.state.tabState.currentTabId).toBe('ws-2');
      expect(navigate).toHaveBeenCalledExactlyOnceWith('/workspace/ws-2');
      expect(closeWindow).not.toHaveBeenCalled();
    });

    it('selects the surviving tab when the loaded current id is absent from the tab strip', () => {
      const store = makeStore(null, layoutWith([makePanel('p1')], 'p1', [], 'ws-1'));
      store.dispatch(
        loadWorkspaceTabsState({
          openTabs: ['ws-1', 'ws-2'],
          currentTabId: 'ws-stale',
          pinnedTabs: [],
          unsavedTabs: [],
          optimisticTabs: [],
          tabOrder: ['ws-1', 'ws-2'],
          workspaceStacks: [['ws-1'], ['ws-2']],
        }),
      );
      expect(store.state.tabState.currentTabId).toBe('ws-stale');
      expect(selectWorkspaceTabOrder.select(store.state)).toEqual(['ws-1', 'ws-2']);
      const navigate = vi.fn();
      const closeWindow = vi.fn();

      expect(closeActiveTabCascade(store, '/workspace/ws-1', { navigate, closeWindow })).toBe(
        'workspace',
      );
      expect(selectWorkspaceTabOrder.select(store.state)).toEqual(['ws-2']);
      expect(store.state.tabState.currentTabId).toBe('ws-2');
      expect(navigate).toHaveBeenCalledExactlyOnceWith('/workspace/ws-2');
      expect(closeWindow).not.toHaveBeenCalled();
    });

    it('ignores an unreachable current id on the web fallback once the tab strip is empty', () => {
      const store = makeStore(null, layoutWith([makePanel('p1')], 'p1', [], 'ws-1'), [
        { id: 'ws-other', status: 'Active' },
      ]);
      store.dispatch(
        loadWorkspaceTabsState({
          openTabs: ['ws-1'],
          currentTabId: 'ws-stale',
          pinnedTabs: [],
          unsavedTabs: [],
          optimisticTabs: [],
          tabOrder: ['ws-1'],
          workspaceStacks: [['ws-1']],
        }),
      );
      expect(store.state.tabState.currentTabId).toBe('ws-stale');
      const navigate = vi.fn();

      expect(closeActiveTabCascade(store, '/workspace/ws-1', { navigate })).toBe('workspace');
      expect(selectWorkspaceTabOrder.select(store.state)).toEqual([]);
      expect(navigate).toHaveBeenCalledExactlyOnceWith('/');
    });

    it('degrades to the empty-window destination when no window close is available', () => {
      const store = makeStore('ws-2', layoutWith([makePanel('p1')], 'p1'), [
        { id: 'ws-other', status: 'Active' },
      ]);
      soleTabStrip(store, 'ws-2');
      const navigate = vi.fn();

      expect(closeActiveTabCascade(store, '/workspace/ws-2', { navigate })).toBe('workspace');
      expect(selectWorkspaceTabOrder.select(store.state)).toEqual([]);
      expect(navigate).toHaveBeenCalledExactlyOnceWith('/');
    });

    it('stops at a non-closable tab instead of closing the workspace', () => {
      const locked = makePanel('locked', ['locked-tab']);
      locked.tabs[0].closable = false;
      const store = makeStore('ws-2', layoutWith([locked], 'locked'));
      soleTabStrip(store, 'ws-2');
      const navigate = vi.fn();
      const closeWindow = vi.fn();

      expect(closeActiveTabCascade(store, '/workspace/ws-2', { navigate, closeWindow })).toBeNull();
      expect(store.actions).toEqual([]);
      expect(selectWorkspaceTabOrder.select(store.state)).toEqual(['ws-2']);
      expect(navigate).not.toHaveBeenCalled();
      expect(closeWindow).not.toHaveBeenCalled();
    });

    it('does not close the workspace while tabs remain in an unfocused column', () => {
      const locked = makePanel('locked', ['locked-tab']);
      locked.tabs[0].closable = false;
      const store = makeStore('ws-2', layoutWith([locked, makePanel('empty')], 'empty'));
      const navigate = vi.fn();
      const closeWindow = vi.fn();
      const options = { navigate, closeWindow };

      expect(closeActiveTabCascade(store, '/workspace/ws-2', options)).toBe('panel');
      const workspace = store.state.panelLayout.byWorkspaceId['ws-2'];
      expect(workspace.columnCount).toBe(1);
      expect(workspace.panels.empty).toBeUndefined();
      expect(workspace.panels.locked.tabs).toHaveLength(1);
      expect(workspace.focusedPanelId).toBe('locked');
      expect(store.actions.map((action) => action.type)).toEqual([
        'panelLayout/closeFocusedPanelTab',
      ]);

      expect(closeActiveTabCascade(store, '/workspace/ws-2', options)).toBeNull();
      expect(store.actions).toHaveLength(1);
      expect(selectWorkspaceTabOrder.select(store.state)).toEqual(['ws-1', 'ws-2', 'ws-3']);
      expect(navigate).not.toHaveBeenCalled();
      expect(closeWindow).not.toHaveBeenCalled();
    });

    it('does not close a workspace whose layout is missing or still restoring', () => {
      const pendingEmpty = layoutWith([makePanel('p1')], 'p1');
      pendingEmpty.byWorkspaceId['ws-2'].restoreStatus = 'pending';
      const pendingWithTab = layoutWith([makePanel('p1', ['t1'])], 'p1');
      pendingWithTab.byWorkspaceId['ws-2'].restoreStatus = 'pending';
      for (const layout of [undefined, pendingEmpty, pendingWithTab]) {
        const store = makeStore('ws-2', layout);
        const navigate = vi.fn();
        const closeWindow = vi.fn();

        expect(
          closeActiveTabCascade(store, '/workspace/ws-2', { navigate, closeWindow }),
        ).toBeNull();
        expect(store.actions).toEqual([]);
        expect(selectWorkspaceTabOrder.select(store.state)).toEqual(['ws-1', 'ws-2', 'ws-3']);
        expect(closeWindow).not.toHaveBeenCalled();
      }
    });

    it.each(['/settings', '/workspace/new', '/'])(
      'does nothing on %s while a workspace tab is still open',
      (path) => {
        const store = makeStore('ws-2', layoutWith([makePanel('p1')], 'p1'));
        soleTabStrip(store, 'ws-2');
        const navigate = vi.fn();
        const closeWindow = vi.fn();

        expect(closeActiveTabCascade(store, path, { navigate, closeWindow })).toBeNull();
        expect(store.actions).toEqual([]);
        expect(navigate).not.toHaveBeenCalled();
        expect(closeWindow).not.toHaveBeenCalled();
      },
    );

    it.each(['/workspace/new', '/'])(
      'closes the window from %s when the tab strip is empty',
      (path) => {
        const store = makeStore(null);
        store.state.tabState.openTabs = {};
        store.state.tabState.workspaceStacks = [];
        const navigate = vi.fn();
        const closeWindow = vi.fn();

        expect(closeActiveTabCascade(store, path, { navigate, closeWindow })).toBe('window');
        expect(store.actions).toEqual([]);
        expect(closeWindow).toHaveBeenCalledOnce();
        expect(navigate).not.toHaveBeenCalled();

        expect(closeActiveTabCascade(store, path, { navigate })).toBeNull();
        expect(closeWindow).toHaveBeenCalledOnce();
      },
    );
  });

  it.each([
    ['macOS', true, true, false],
    ['Windows', false, false, true],
    ['Linux', false, false, true],
  ])(
    'registers Mod+W as a global focused-panel content close on %s',
    (_platform, isMac, meta, ctrl) => {
      const shortcuts: KeyboardShortcut[] = [];
      const store = makeStore(
        'ws-2',
        layoutWith([makePanel('p1', ['t1']), makePanel('p2', ['t2'])], 'p2'),
      );
      const navigate = vi.fn();

      registerWorkspaceTabShortcuts({
        isMac,
        register: (shortcut) => shortcuts.push(shortcut),
        store,
        getCurrentPath: () => '/workspace/ws-2',
        navigate,
        openNewWorkspace: vi.fn(),
      });

      const shortcut = shortcuts.find((candidate) => candidate.key.toLowerCase() === 'w')!;
      expect(shortcut).toMatchObject({
        key: 'w',
        global: true,
        description: 'Close Active Pane',
      });
      expect(Boolean(shortcut.meta)).toBe(meta);
      expect(Boolean(shortcut.ctrl)).toBe(ctrl);
      expect(shortcut.shift).toBeUndefined();
      expect(shortcut.alt).toBeUndefined();
      expect(shortcut.ignoreRepeat).toBeUndefined();
      expect(shortcut.skipInEditableElements).toBeUndefined();

      shortcut.action();
      expect(store.actions.map((action) => action.type)).toEqual([
        'panelLayout/closeFocusedPanelTab',
      ]);
      expect(store.actions.map((action) => action.type)).not.toContain(
        'tabState/closeWorkspaceTab',
      );
      expect(store.actions.map((action) => action.type)).not.toContain('panelLayout/closePanel');
      expect(store.actions.map((action) => action.type)).not.toContain(
        'panelLayout/closeActiveTab',
      );
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].panels.p2).toBeUndefined();
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].columnCount).toBe(1);
      expect(navigate).not.toHaveBeenCalled();
    },
  );

  it('escalates Mod+W through workspace-tab close to the injected window close', () => {
    const shortcuts: KeyboardShortcut[] = [];
    const store = makeStore(
      'ws-2',
      layoutWith([makePanel('p1', ['t1']), makePanel('p2', ['t2'])], 'p2'),
    );
    store.state.tabState.openTabs = { 'ws-2': true };
    store.state.tabState.workspaceStacks = [['ws-2']];
    const navigate = vi.fn();
    const closeWindow = vi.fn();

    registerWorkspaceTabShortcuts({
      isMac: true,
      register: (shortcut) => shortcuts.push(shortcut),
      store,
      getCurrentPath: () => '/workspace/ws-2',
      navigate,
      openNewWorkspace: vi.fn(),
      closeWindow,
    });
    const shortcut = shortcuts.find(
      (candidate) => candidate.key.toLowerCase() === 'w' && !candidate.shift,
    )!;

    shortcut.action();
    expect(store.actions.map((action) => action.type)).toEqual([
      'panelLayout/closeFocusedPanelTab',
    ]);
    expect(store.state.panelLayout.byWorkspaceId['ws-2'].panels.p1.tabs).toHaveLength(1);
    expect(closeWindow).not.toHaveBeenCalled();

    shortcut.action();
    expect(store.actions.map((action) => action.type)).toEqual([
      'panelLayout/closeFocusedPanelTab',
      'tabState/closeWorkspaceTab',
    ]);
    expect(store.state.panelLayout.byWorkspaceId['ws-2'].panels.p1.tabs).toHaveLength(1);
    expect(selectWorkspaceTabOrder.select(store.state)).toEqual([]);
    expect(closeWindow).toHaveBeenCalledOnce();
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each([
    ['macOS', true, true, false],
    ['Windows', false, false, true],
    ['Linux', false, false, true],
  ])(
    'registers Mod+Shift+W as the global active workspace-tab close on %s',
    (_platform, isMac, meta, ctrl) => {
      const shortcuts: KeyboardShortcut[] = [];
      const store = makeStore(
        'ws-2',
        layoutWith([makePanel('p1', ['t1']), makePanel('p2', ['t2'])], 'p2'),
      );
      const navigate = vi.fn();

      registerWorkspaceTabShortcuts({
        isMac,
        register: (shortcut) => shortcuts.push(shortcut),
        store,
        getCurrentPath: () => '/workspace/ws-2',
        navigate,
        openNewWorkspace: vi.fn(),
      });

      const shortcut = shortcuts.find(
        (candidate) => candidate.key.toLowerCase() === 'w' && candidate.shift,
      )!;
      expect(shortcut).toMatchObject({
        key: 'w',
        shift: true,
        global: true,
      });
      expect(Boolean(shortcut.meta)).toBe(meta);
      expect(Boolean(shortcut.ctrl)).toBe(ctrl);
      expect(shortcut.alt).toBeUndefined();
      expect(shortcut.skipInEditableElements).toBeUndefined();

      shortcut.action();
      expect(store.actions.map((action) => action.type)).toEqual(['tabState/closeWorkspaceTab']);
      expect(store.actions.map((action) => action.type)).not.toContain(
        'panelLayout/closeFocusedPanelTab',
      );
      expect(selectWorkspaceTabOrder.select(store.state)).toEqual(['ws-1', 'ws-3']);
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].panels.p2.tabs).toHaveLength(1);
      expect(navigate).toHaveBeenCalledWith('/workspace/ws-3');
    },
  );

  describe('reopenPanelOrWorkspaceTab', () => {
    const closedPanelTab = (tabId: string, closedAt: number): RecentlyClosedTab => ({
      tab: { id: tabId, type: 'note' as const, title: tabId, closable: true },
      panelId: 'p1',
      closedAt,
    });

    it('restores column, workspace tab, and panel tab in exact close-time order', () => {
      const layout = layoutWith([makePanel('p1', ['t1']), makePanel('p2', ['t2'])], 'p2');
      layout.byWorkspaceId['ws-2'].root = {
        type: 'split',
        direction: 'horizontal',
        children: [
          { type: 'panel', panelId: 'p1' },
          { type: 'panel', panelId: 'p2' },
        ],
        sizes: [35, 65],
      };
      layout.byWorkspaceId['ws-2'].canvasWidth = 1800;
      layout.byWorkspaceId['ws-2'].canvasWidthSource = 'explicit';
      const store = makeStore('ws-2', layout);
      const navigate = vi.fn();

      store.dispatch(closeFocusedPanelTab('ws-2', 3000, 1200));
      store.state.tabState.recentlyClosedTabIds.push('ws-4');
      store.state.tabState.recentlyClosedTabAt['ws-4'] = 2000;
      store.dispatch(closeFocusedPanelTab('ws-2', 1000, 1200));

      expect(reopenPanelOrWorkspaceTab(store, '/workspace/ws-2', navigate)).toBe('column');
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].root).toEqual({
        type: 'split',
        direction: 'horizontal',
        children: [
          { type: 'panel', panelId: 'p1' },
          { type: 'panel', panelId: 'p2' },
        ],
        sizes: [35, 65],
      });
      expect(store.state.panelLayout.byWorkspaceId['ws-2']).toMatchObject({
        focusedPanelId: 'p2',
        columnCount: 2,
        canvasWidth: 1800,
        canvasWidthSource: 'explicit',
      });

      expect(reopenPanelOrWorkspaceTab(store, '/workspace/ws-2', navigate)).toBe('workspace');
      expect(store.state.tabState.openTabs['ws-4']).toBe(true);

      expect(reopenPanelOrWorkspaceTab(store, '/workspace/ws-2', navigate)).toBe('tab');
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].panels.p2.tabs).toEqual([
        expect.objectContaining({ title: 't2' }),
      ]);
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].recentlyClosed).toEqual([]);
    });

    it('restores a populated column before its same-action tab entries without duplicates', () => {
      const first = makePanel('p1', ['t1', 't2']);
      first.activeTabId = 't2';
      const store = makeStore('ws-2', layoutWith([first, makePanel('p2')], 'p1'));
      const navigate = vi.fn();

      store.dispatch(closePanel('ws-2', 'p1', 4000));
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].recentlyClosed).toHaveLength(2);

      expect(reopenPanelOrWorkspaceTab(store, '/workspace/ws-2', navigate)).toBe('column');
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].panels.p1).toMatchObject({
        activeTabId: 't2',
        tabs: [{ id: 't1' }, { id: 't2' }],
      });
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].recentlyClosed).toEqual([]);
      expect(reopenPanelOrWorkspaceTab(store, '/workspace/ws-2', navigate)).toBeNull();
    });

    it('reopens the panel tab when it closed after the workspace tab', () => {
      const store = makeStore(
        'ws-2',
        layoutWith([makePanel('p1', ['t1'])], 'p1', [closedPanelTab('t-closed', 2000)]),
      );
      const navigate = vi.fn();
      store.state.tabState.recentlyClosedTabIds.push('ws-4');
      store.state.tabState.recentlyClosedTabAt['ws-4'] = 1000;

      expect(reopenPanelOrWorkspaceTab(store, '/workspace/ws-2', navigate)).toBe('tab');
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].recentlyClosed).toEqual([]);
      const allTabs = Object.values(store.state.panelLayout.byWorkspaceId['ws-2'].panels)
        .flatMap((panel) => panel.tabs.map((t) => t.title))
        .sort();
      expect(allTabs).toEqual(['t-closed', 't1']);
      expect(store.state.tabState.recentlyClosedTabIds).toEqual(['ws-4']);
      expect(navigate).not.toHaveBeenCalled();
    });

    it('reopens the workspace tab when it closed after the panel tab', () => {
      const store = makeStore(
        'ws-2',
        layoutWith([makePanel('p1', ['t1'])], 'p1', [closedPanelTab('t-closed', 1000)]),
      );
      const navigate = vi.fn();
      store.state.tabState.recentlyClosedTabIds.push('ws-4');
      store.state.tabState.recentlyClosedTabAt['ws-4'] = 2000;

      expect(reopenPanelOrWorkspaceTab(store, '/workspace/ws-2', navigate)).toBe('workspace');
      expect(store.state.tabState.openTabs['ws-4']).toBe(true);
      expect(store.state.panelLayout.byWorkspaceId['ws-2'].recentlyClosed).toHaveLength(1);
      expect(navigate).toHaveBeenCalledWith('/workspace/ws-4');
    });

    it('falls back to the workspace tab when no panel tab was closed', () => {
      const store = makeStore('ws-2', layoutWith([makePanel('p1', ['t1'])], 'p1'));
      const navigate = vi.fn();
      store.state.tabState.recentlyClosedTabIds.push('ws-4');
      store.state.tabState.recentlyClosedTabAt['ws-4'] = 1000;

      expect(reopenPanelOrWorkspaceTab(store, '/workspace/ws-2', navigate)).toBe('workspace');
      expect(store.state.tabState.openTabs['ws-4']).toBe(true);
    });

    it('reopens closed workspace tabs even outside workspace routes', () => {
      const store = makeStore('ws-2');
      const navigate = vi.fn();
      store.state.tabState.recentlyClosedTabIds.push('ws-4');
      store.state.tabState.recentlyClosedTabAt['ws-4'] = 1000;

      expect(reopenPanelOrWorkspaceTab(store, '/', navigate)).toBe('workspace');
      expect(navigate).toHaveBeenCalledWith('/workspace/ws-4');
    });

    it('returns null when nothing was closed', () => {
      const store = makeStore('ws-2', layoutWith([makePanel('p1', ['t1'])], 'p1'));
      const navigate = vi.fn();

      expect(reopenPanelOrWorkspaceTab(store, '/workspace/ws-2', navigate)).toBeNull();
      expect(navigate).not.toHaveBeenCalled();
    });
  });

  describe('openNewPanel', () => {
    it('inserts a pristine blank column to the right of a focused single column', () => {
      const store = makeStore('ws-2', layoutWith([makePanel('p1', ['t1'])], 'p1'));

      const newPanelId = openNewPanel(store, '/workspace/ws-2')!;

      const ws = store.state.panelLayout.byWorkspaceId['ws-2'];
      expect(ws.root).toMatchObject({
        type: 'split',
        children: [{ panelId: 'p1' }, { panelId: newPanelId }],
      });
      expect(ws.panels.p1.tabs.map((tab) => tab.id)).toEqual(['t1']);
      expect(ws.panels[newPanelId]).toMatchObject({ tabs: [], activeTabId: null, pristine: true });
      expect(ws.focusedPanelId).toBe(newPanelId);
      expect(ws.layoutHistory).toHaveLength(1);
    });

    it.each([
      ['left', 'p1', ['p1', 'new', 'p2', 'p3']],
      ['middle', 'p2', ['p1', 'p2', 'new', 'p3']],
      ['right', 'p3', ['p1', 'p2', 'p3', 'new']],
    ] as const)('inserts immediately right of the focused %s column', (_name, focused, order) => {
      const panels = ['p1', 'p2', 'p3'].map((id) => makePanel(id, [`${id}-tab`]));
      const store = makeStore('ws-2', layoutWith(panels, focused));

      const newPanelId = openNewPanel(store, '/workspace/ws-2')!;
      const workspace = store.state.panelLayout.byWorkspaceId['ws-2'];
      expect(workspace.root).toMatchObject({
        children: order.map((id) => ({ panelId: id === 'new' ? newPanelId : id })),
      });
      expect(workspace.focusedPanelId).toBe(newPanelId);
      expect(workspace.panels[newPanelId]).toMatchObject({ tabs: [], pristine: true });
      expect(workspace.panels.p1.tabs).toHaveLength(1);
      expect(workspace.panels.p2.tabs).toHaveLength(1);
      expect(workspace.panels.p3.tabs).toHaveLength(1);
    });

    it('does not reuse pristine columns or clear protected panels', () => {
      const pristinePanel = makePanel('p2');
      pristinePanel.pristine = true;
      const protectedPanel = makePanel('p3', ['protected']);
      protectedPanel.tabs[0].closable = false;
      const store = makeStore(
        'ws-2',
        layoutWith([makePanel('p1', ['t1']), pristinePanel, protectedPanel], 'p1'),
      );

      const newPanelId = openNewPanel(store, '/workspace/ws-2')!;
      const workspace = store.state.panelLayout.byWorkspaceId['ws-2'];
      expect(workspace.panels.p2).toMatchObject({ tabs: [], pristine: true });
      expect(workspace.panels.p3.tabs.map((tab) => tab.id)).toEqual(['protected']);
      expect(workspace.panels[newPanelId]).toMatchObject({ tabs: [], pristine: true });
    });

    it('leaves a four-column layout and focus unchanged', () => {
      const panels = ['p1', 'p2', 'p3', 'p4'].map((id) => makePanel(id, [`${id}-tab`]));
      const store = makeStore('ws-2', layoutWith(panels, 'p2'));
      const before = store.state.panelLayout.byWorkspaceId['ws-2'];

      expect(openNewPanel(store, '/workspace/ws-2')).toBe('p2');
      expect(store.state.panelLayout.byWorkspaceId['ws-2']).toBe(before);
    });

    it('returns null outside workspace routes', () => {
      const store = makeStore('ws-2', layoutWith([makePanel('p1', ['t1'])], 'p1'));

      expect(openNewPanel(store, '/')).toBeNull();
      expect(openNewPanel(store, '/workspace/new')).toBeNull();
    });
  });

  it('registers the conventional macOS global-tab shortcut set', () => {
    const shortcuts: KeyboardShortcut[] = [];
    const openNewWorkspace = vi.fn();
    const store = makeStore();

    registerWorkspaceTabShortcuts({
      isMac: true,
      register: (shortcut) => shortcuts.push(shortcut),
      store,
      getCurrentPath: () => '/workspace/ws-1',
      navigate: vi.fn(),
      openNewWorkspace,
    });

    const chord = (shortcut: KeyboardShortcut) =>
      [
        shortcut.meta && 'meta',
        shortcut.ctrl && 'ctrl',
        shortcut.shift && 'shift',
        shortcut.alt && 'alt',
        shortcut.key.toLowerCase(),
      ]
        .filter(Boolean)
        .join('+');
    expect(shortcuts.map(chord)).toEqual([
      'meta+n',
      'meta+b',
      'meta+t',
      'meta+w',
      'meta+shift+w',
      'meta+shift+t',
      'meta+shift+alt+arrowleft',
      'meta+shift+alt+arrowright',
      'ctrl+tab',
      'meta+shift+}',
      'ctrl+shift+tab',
      'meta+shift+{',
      'meta+1',
      'meta+2',
      'meta+3',
      'meta+4',
      'meta+5',
      'meta+6',
      'meta+7',
      'meta+8',
      'meta+9',
      ...Array.from({ length: 9 }, (_, index) => `meta+${index + 1}`),
      ...Array.from({ length: 9 }, (_, index) => `meta+alt+${index + 1}`),
    ]);

    shortcuts[0].action();
    expect(openNewWorkspace).toHaveBeenCalledOnce();

    const sidebarShortcut = shortcuts.find((shortcut) => chord(shortcut) === 'meta+b')!;
    expect(sidebarShortcut).toMatchObject({
      global: true,
      description: SHORTCUTS.TOGGLE_SIDEBAR.label,
    });
    sidebarShortcut.action();
    expect(store.actions.at(-1)?.type).toBe('uiLayout/toggleSidebar');
  });

  it('registers global non-macOS workspace movement chords', () => {
    const shortcuts: KeyboardShortcut[] = [];
    const store = makeStore('ws-2');
    const onWorkspaceTabMoved = vi.fn();
    registerWorkspaceTabShortcuts({
      isMac: false,
      register: (shortcut) => shortcuts.push(shortcut),
      store,
      getCurrentPath: () => '/workspace/ws-2',
      navigate: vi.fn(),
      openNewWorkspace: vi.fn(),
      onWorkspaceTabMoved,
    });

    expect(
      shortcuts.filter((shortcut) => shortcut.description.startsWith('Move Space Tab')),
    ).toEqual([
      expect.objectContaining({
        key: 'ArrowLeft',
        ctrl: true,
        alt: true,
        shift: true,
        global: true,
      }),
      expect.objectContaining({
        key: 'ArrowRight',
        ctrl: true,
        alt: true,
        shift: true,
        global: true,
      }),
    ]);

    shortcuts.find((shortcut) => shortcut.key === 'ArrowLeft')!.action();
    expect(onWorkspaceTabMoved).toHaveBeenLastCalledWith({ workspaceId: 'ws-2', position: 1 });
    shortcuts.find((shortcut) => shortcut.key === 'ArrowLeft')!.action();
    expect(onWorkspaceTabMoved).toHaveBeenCalledTimes(1);
  });

  it('registers overridable workspace creation shortcuts for the routed workspace', () => {
    const shortcuts: KeyboardShortcut[] = [];
    const callbacks = {
      agent: vi.fn(),
      note: vi.fn(),
      terminal: vi.fn(),
      browser: vi.fn(),
    };
    registerWorkspaceTabShortcuts({
      isMac: true,
      register: (shortcut) => shortcuts.push(shortcut),
      store: makeStore(),
      getCurrentPath: () => '/workspace/ws-1',
      navigate: vi.fn(),
      openNewWorkspace: vi.fn(),
      onCreateAgent: callbacks.agent,
      onCreateNote: callbacks.note,
      onCreateTerminal: callbacks.terminal,
      onCreateBrowser: callbacks.browser,
      resolveBinding: (id) =>
        id === 'workspace.new-agent' ? 'mod+shift+g' : SHORTCUT_DEFAULTS[id],
    });

    const creationDescriptions = new Set([
      SHORTCUTS.NEW_AGENT.label,
      SHORTCUTS.NEW_NOTE.label,
      SHORTCUTS.NEW_TERMINAL.label,
      SHORTCUTS.NEW_BROWSER.label,
    ]);
    const creationShortcuts = shortcuts.filter((shortcut) =>
      creationDescriptions.has(shortcut.description),
    );
    expect(creationShortcuts.map((shortcut) => shortcut.binding?.())).toEqual([
      'mod+shift+g',
      'mod+alt+n',
      'mod+alt+t',
      'mod+alt+b',
    ]);
    creationShortcuts.forEach((shortcut) => shortcut.action());
    for (const callback of Object.values(callbacks)) {
      expect(callback).toHaveBeenCalledExactlyOnceWith('ws-1');
    }
  });

  it.each(['Win32', 'Linux x86_64'])(
    'runs all creation shortcuts, but not Mod+T/W, from terminal focus on %s',
    (platform) => {
      const platformSpy = vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
      const manager = new KeyboardShortcutManager();
      const registered: KeyboardShortcut[] = [];
      const callbacks = {
        agent: vi.fn(),
        note: vi.fn(),
        terminal: vi.fn(),
        browser: vi.fn(),
      };
      const terminalTarget = document.createElement('textarea');
      terminalTarget.classList.add('xterm-helper-textarea');
      document.body.append(terminalTarget);

      try {
        registerWorkspaceTabShortcuts({
          isMac: false,
          register: (shortcut) => {
            const registeredShortcut = { ...shortcut, action: vi.fn(shortcut.action) };
            registered.push(registeredShortcut);
            manager.register(registeredShortcut);
          },
          store: makeStore(),
          getCurrentPath: () => '/workspace/ws-1',
          navigate: vi.fn(),
          openNewWorkspace: vi.fn(),
          onCreateAgent: callbacks.agent,
          onCreateNote: callbacks.note,
          onCreateTerminal: callbacks.terminal,
          onCreateBrowser: callbacks.browser,
          resolveBinding: (id) => SHORTCUT_DEFAULTS[id],
        });
        manager.attach();

        for (const [code, key] of [
          ['KeyA', 'å'],
          ['KeyN', 'ñ'],
          ['KeyT', '†'],
          ['KeyB', '∫'],
        ] as const) {
          terminalTarget.dispatchEvent(
            new KeyboardEvent('keydown', {
              bubbles: true,
              cancelable: true,
              code,
              key,
              ctrlKey: true,
              altKey: true,
            }),
          );
        }

        for (const callback of Object.values(callbacks)) {
          expect(callback).toHaveBeenCalledExactlyOnceWith('ws-1');
        }

        for (const key of ['t', 'w']) {
          terminalTarget.dispatchEvent(
            new KeyboardEvent('keydown', {
              bubbles: true,
              cancelable: true,
              code: `Key${key.toUpperCase()}`,
              key,
              ctrlKey: true,
            }),
          );
          const shortcut = registered.find((candidate) => candidate.binding?.() === `mod+${key}`);
          expect(shortcut?.action).not.toHaveBeenCalled();
        }
      } finally {
        manager.destroy();
        terminalTarget.remove();
        platformSpy.mockRestore();
      }
    },
  );

  it.each([
    ['macOS', true, 'mod+1-9'],
    ['Windows/Linux', false, 'mod+1-9'],
    ['custom modifier', true, 'alt+1-9'],
  ] as const)('maps Home and workspace digits with %s bindings', (_platform, isMac, pattern) => {
    const shortcuts: KeyboardShortcut[] = [];
    const store = makeStore('ws-2');
    let currentPath = '/workspace/ws-2';
    const navigate = vi.fn((path: string) => {
      currentPath = path;
    });
    registerWorkspaceTabShortcuts({
      isMac,
      register: (shortcut) => shortcuts.push(shortcut),
      store,
      getCurrentPath: () => currentPath,
      navigate,
      openNewWorkspace: vi.fn(),
      resolveBinding: (id) => (id === 'navigation.go-to-tab' ? pattern : ''),
    });

    const digits = shortcuts.slice(-9);
    expect(digits.map((shortcut) => shortcut.binding?.())).toEqual(
      Array.from({ length: 9 }, (_, index) => pattern.replace('1-9', String(index + 1))),
    );
    digits[0].action();
    expect(navigate).toHaveBeenLastCalledWith('/');
    expect(store.state.tabState.currentTabId).toBe('ws-2');
    expect(store.actions).toHaveLength(0);

    digits[1].action();
    expect(navigate).toHaveBeenLastCalledWith('/workspace/ws-1');
    expect(store.state.tabState.currentTabId).toBe('ws-1');
    digits[2].action();
    expect(navigate).toHaveBeenLastCalledWith('/workspace/ws-2');
    expect(store.state.tabState.currentTabId).toBe('ws-2');
    digits[8].action();
    expect(navigate).toHaveBeenLastCalledWith('/workspace/ws-3');
    expect(store.state.tabState.currentTabId).toBe('ws-3');

    navigate.mockClear();
    digits[7].action();
    expect(navigate).not.toHaveBeenCalled();
    expect(store.state.tabState.currentTabId).toBe('ws-3');
  });
});
