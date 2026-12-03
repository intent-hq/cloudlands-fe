/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PanelLayoutAdapter, type PanelLayoutManager } from './panel-layout-adapter';
import type { PanelLayoutNode } from '$store/renderer/slices/panel-layout/panel-layout-types';

const mocks = vi.hoisted(() => ({
  focusedPanelId: 'p1' as string | null,
  panelIds: ['p1', 'p2'] as string[],
  focusedPanel: {
    id: 'p1',
    activeTabId: 'pane-1',
    tabs: [{ id: 'pane-1' }, { id: 'pane-2' }],
  } as { id: string; activeTabId: string | null; tabs: Array<{ id: string }> } | null,
  root: undefined as PanelLayoutNode | undefined,
  shortcutOverrides: {} as Record<string, string>,
}));

vi.mock('$store/renderer/store', async () => ({
  store: (await import('$store/renderer/utils/test-helpers/selector-runtime')).withSelectorRuntime({
    state: { userPreferences: { shortcutOverrides: mocks.shortcutOverrides } },
  }),
}));
vi.mock('$store/renderer/slices/panel-layout/panel-layout-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/panel-layout/panel-layout-selectors')
  >()),
  selectFocusedPanelId: { select: () => mocks.focusedPanelId },
  selectFocusedPanel: { select: () => mocks.focusedPanel },
  selectPanelLayoutWorkspace: { select: () => null },
  selectPanelIds: { select: () => mocks.panelIds },
  selectPanelLayoutRoot: { select: () => mocks.root },
}));

import { createPanelKeyboardShortcuts } from './panel-keyboard-shortcuts.svelte';

describe('fixed-column panel keyboard shortcuts', () => {
  const editableTargetFactories: Array<[string, () => HTMLElement]> = [
    ['input', () => document.createElement('input')],
    ['textarea', () => document.createElement('textarea')],
    [
      'editor',
      () => {
        const target = document.createElement('div');
        target.setAttribute('contenteditable', 'true');
        return target;
      },
    ],
    [
      'terminal',
      () => {
        const target = document.createElement('textarea');
        target.classList.add('xterm-helper-textarea');
        return target;
      },
    ],
  ];
  const splitPanel = vi.fn();
  const selectNextTab = vi.fn();
  const selectPreviousTab = vi.fn();
  const moveTabToPanel = vi.fn();
  const focusPanel = vi.fn();
  const moveTabToSplitLevel = vi.fn();
  const manager = {
    workspaceId: 'ws',
    splitPanel,
    selectNextTab,
    selectPreviousTab,
    moveTabToPanel,
    moveTabToSplitLevel,
    moveActivePaneToColumn: PanelLayoutAdapter.prototype.moveActivePaneToColumn,
    getPanelIds: () => mocks.panelIds,
    getPanel: () => mocks.focusedPanel,
    focusPanel,
  } as unknown as PanelLayoutManager;

  function event(
    key: string,
    init: KeyboardEventInit = {},
    target: Element = document.body,
  ): KeyboardEvent {
    const keyboardEvent = new KeyboardEvent('keydown', { key, cancelable: true, ...init });
    Object.defineProperty(keyboardEvent, 'target', { value: target });
    return keyboardEvent;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.root = undefined;
    mocks.focusedPanelId = 'p1';
    mocks.panelIds = ['p1', 'p2'];
    mocks.focusedPanel = {
      id: 'p1',
      activeTabId: 'pane-1',
      tabs: [{ id: 'pane-1' }, { id: 'pane-2' }],
    };
    for (const key of Object.keys(mocks.shortcutOverrides)) delete mocks.shortcutOverrides[key];
  });

  it('keeps split-right horizontal', () => {
    const shortcuts = createPanelKeyboardShortcuts(() => manager);

    shortcuts.executeAction('split-right');

    expect(splitPanel).toHaveBeenCalledWith('p1', 'horizontal');
    shortcuts.cleanup();
  });

  it.each([
    ['macOS', true, { metaKey: true }],
    ['Windows/Linux', false, { ctrlKey: true }],
  ] as const)(
    'uses both unshifted bracket pane shortcuts from all targets on %s',
    (_platform, isMac, mod) => {
      const shortcuts = createPanelKeyboardShortcuts(() => manager, undefined, undefined, {
        isMac,
      });
      const targets: Array<[string, () => HTMLElement]> = [
        ['ordinary content', () => document.body],
        ...editableTargetFactories,
      ];

      for (const [_context, createTarget] of targets) {
        const next = event(']', mod, createTarget());
        const previous = event('[', mod, createTarget());

        expect(shortcuts.handleKeyDown(next)).toBe(true);
        expect(shortcuts.handleKeyDown(previous)).toBe(true);
        expect(next.defaultPrevented).toBe(true);
        expect(previous.defaultPrevented).toBe(true);
        expect(selectNextTab).toHaveBeenLastCalledWith('p1');
        expect(selectPreviousTab).toHaveBeenLastCalledWith('p1');
      }
      shortcuts.cleanup();
    },
  );

  it.each([
    ['macOS Control', true, { ctrlKey: true }],
    ['Windows/Linux Command', false, { metaKey: true }],
    ['mixed modifiers', true, { metaKey: true, ctrlKey: true }],
  ] as const)('leaves %s pane chords unhandled', (_label, isMac, mod) => {
    const shortcuts = createPanelKeyboardShortcuts(() => manager, undefined, undefined, { isMac });

    expect(shortcuts.handleKeyDown(event(']', mod))).toBe(false);
    expect(selectNextTab).not.toHaveBeenCalled();
    shortcuts.cleanup();
  });

  it.each([
    ['macOS', true, { metaKey: true }],
    ['Windows/Linux', false, { ctrlKey: true }],
  ] as const)(
    'uses Mod+Alt+Left/Right to focus columns from all targets on %s',
    (_platform, isMac, mod) => {
      const onFocusAdjacentColumn = vi.fn(() => true);
      const shortcuts = createPanelKeyboardShortcuts(() => manager, undefined, undefined, {
        isMac,
        onFocusAdjacentColumn,
      });

      const targets: Array<[string, () => HTMLElement]> = [
        ['ordinary content', () => document.body],
        ...editableTargetFactories,
      ];
      const chords = [
        ['ArrowRight', 'next'],
        ['ArrowLeft', 'prev'],
      ] as const;

      for (const [_context, createTarget] of targets) {
        for (const [key, direction] of chords) {
          const keyEvent = event(key, { ...mod, altKey: true }, createTarget());
          expect(shortcuts.handleKeyDown(keyEvent)).toBe(true);
          expect(keyEvent.defaultPrevented).toBe(true);
          expect(onFocusAdjacentColumn).toHaveBeenLastCalledWith(direction);
        }
      }
      shortcuts.cleanup();
    },
  );

  it.each([
    ['macOS', true, { metaKey: true }],
    ['Windows/Linux', false, { ctrlKey: true }],
  ] as const)('no longer focuses columns on Mod+Shift brackets on %s', (_platform, isMac, mod) => {
    const onFocusAdjacentColumn = vi.fn(() => true);
    const shortcuts = createPanelKeyboardShortcuts(() => manager, undefined, undefined, {
      isMac,
      onFocusAdjacentColumn,
    });

    for (const key of [']', '}', '[', '{']) {
      const keyEvent = event(key, { ...mod, shiftKey: true });
      expect(shortcuts.handleKeyDown(keyEvent)).toBe(false);
      expect(keyEvent.defaultPrevented).toBe(false);
    }
    expect(onFocusAdjacentColumn).not.toHaveBeenCalled();
    shortcuts.cleanup();
  });

  it('lets a custom binding on the default column chord win', () => {
    mocks.shortcutOverrides['global.toggle-spaces'] = 'mod+alt+right';
    const onFocusAdjacentColumn = vi.fn(() => true);
    const shortcuts = createPanelKeyboardShortcuts(() => manager, undefined, undefined, {
      isMac: true,
      onFocusAdjacentColumn,
    });

    const claimed = event('ArrowRight', { metaKey: true, altKey: true });
    expect(shortcuts.handleKeyDown(claimed)).toBe(false);
    expect(claimed.defaultPrevented).toBe(false);
    expect(shortcuts.handleKeyDown(event('ArrowLeft', { metaKey: true, altKey: true }))).toBe(true);
    expect(onFocusAdjacentColumn).toHaveBeenCalledTimes(1);
    expect(onFocusAdjacentColumn).toHaveBeenLastCalledWith('prev');

    shortcuts.cleanup();
  });

  it.each([
    ['macOS', true, { metaKey: true }],
    ['Windows/Linux', false, { ctrlKey: true }],
  ] as const)(
    'leaves unavailable Mod+Alt column directions native on %s',
    (_platform, isMac, mod) => {
      const shortcuts = createPanelKeyboardShortcuts(() => manager, undefined, undefined, {
        isMac,
      });
      const targets: Array<[string, () => HTMLElement]> = [
        ['ordinary content', () => document.body],
        ...editableTargetFactories,
      ];

      for (const [_context, createTarget] of targets) {
        mocks.focusedPanelId = 'p1';
        const previous = event('ArrowLeft', { ...mod, altKey: true }, createTarget());
        expect(shortcuts.handleKeyDown(previous)).toBe(false);
        expect(previous.defaultPrevented).toBe(false);

        mocks.focusedPanelId = 'p2';
        const next = event('ArrowRight', { ...mod, altKey: true }, createTarget());
        expect(shortcuts.handleKeyDown(next)).toBe(false);
        expect(next.defaultPrevented).toBe(false);
      }
      expect(focusPanel).not.toHaveBeenCalled();
      shortcuts.cleanup();
    },
  );

  it('keeps PageUp/PageDown pane-move compatibility aliases', () => {
    const onFocusAdjacentColumn = vi.fn(() => true);
    const shortcuts = createPanelKeyboardShortcuts(() => manager, undefined, undefined, {
      isMac: true,
      onFocusAdjacentColumn,
    });

    expect(shortcuts.handleKeyDown(event('PageDown', { metaKey: true, altKey: true }))).toBe(true);
    expect(moveTabToPanel).toHaveBeenCalledWith('pane-1', 'p1', 'p2');

    mocks.panelIds = ['p1'];
    mocks.focusedPanel!.tabs = [{ id: 'pane-1' }];
    expect(shortcuts.handleKeyDown(event('PageDown', { metaKey: true, altKey: true }))).toBe(false);
    expect(moveTabToPanel).toHaveBeenCalledOnce();
    shortcuts.cleanup();
  });

  function stackedRows() {
    mocks.panelIds = ['a', 'b', 'c'];
    mocks.root = {
      type: 'split',
      direction: 'horizontal',
      sizes: [50, 50],
      children: [
        {
          type: 'split',
          direction: 'vertical',
          sizes: [50, 50],
          children: [
            { type: 'panel', panelId: 'a' },
            { type: 'panel', panelId: 'b' },
          ],
        },
        { type: 'panel', panelId: 'c' },
      ],
    };
  }

  function focus(id: string) {
    mocks.focusedPanelId = id;
    mocks.focusedPanel = { id, activeTabId: 'pane-1', tabs: [{ id: 'pane-1' }] };
  }

  it.each([
    ['a', 'PageDown', 'c'],
    ['b', 'PageDown', 'c'],
    ['c', 'PageUp', 'a'],
  ])('moves from row %s to the neighboring column', (source, key, destination) => {
    stackedRows();
    focus(source);
    const shortcuts = createPanelKeyboardShortcuts(() => manager, undefined, undefined, {
      isMac: false,
    });
    const keyEvent = event(key, { ctrlKey: true, altKey: true });

    expect(shortcuts.handleKeyDown(keyEvent)).toBe(true);
    expect(keyEvent.defaultPrevented).toBe(true);
    expect(moveTabToPanel).toHaveBeenCalledExactlyOnceWith('pane-1', source, destination);
    expect(moveTabToSplitLevel).not.toHaveBeenCalled();
    shortcuts.cleanup();
  });

  it.each([
    ['stacked row', 'PageUp', 'before'],
    ['tab stack', 'PageDown', 'after'],
  ] as const)('detaches a %s at the column edge', (kind, key, position) => {
    if (kind === 'stacked row') {
      stackedRows();
      focus('a');
    } else {
      mocks.panelIds = ['p1'];
    }
    const shortcuts = createPanelKeyboardShortcuts(() => manager, undefined, undefined, {
      isMac: true,
    });
    const keyEvent = event(key, { metaKey: true, altKey: true });

    expect(shortcuts.handleKeyDown(keyEvent)).toBe(true);
    expect(keyEvent.defaultPrevented).toBe(true);
    expect(moveTabToSplitLevel).toHaveBeenCalledExactlyOnceWith(
      'pane-1',
      mocks.focusedPanelId,
      [],
      position,
      'horizontal',
    );
    expect(moveTabToPanel).not.toHaveBeenCalled();
    shortcuts.cleanup();
  });

  it.each(['no focus', 'no active pane', 'stale active pane', 'single pane', 'four columns'])(
    'leaves movement unhandled with %s',
    (reason) => {
      if (reason === 'no focus') {
        mocks.focusedPanelId = null;
        mocks.focusedPanel = null;
      } else if (reason === 'no active pane') {
        mocks.focusedPanel!.activeTabId = null;
      } else if (reason === 'stale active pane') {
        mocks.focusedPanel!.activeTabId = 'missing';
      } else if (reason === 'single pane') {
        mocks.panelIds = ['p1'];
        mocks.focusedPanel!.tabs = [{ id: 'pane-1' }];
      } else {
        mocks.panelIds = ['p1', 'p2', 'p3', 'p4'];
      }
      const shortcuts = createPanelKeyboardShortcuts(() => manager, undefined, undefined, {
        isMac: false,
      });
      const keyEvent = event('PageUp', { ctrlKey: true, altKey: true });

      expect(shortcuts.handleKeyDown(keyEvent)).toBe(false);
      expect(keyEvent.defaultPrevented).toBe(false);
      expect(moveTabToPanel).not.toHaveBeenCalled();
      expect(moveTabToSplitLevel).not.toHaveBeenCalled();
      shortcuts.cleanup();
    },
  );

  it('does not consume disabled pane, focus, or column creation commands', () => {
    mocks.focusedPanel = { id: 'p1', activeTabId: 'pane-1', tabs: [{ id: 'pane-1' }] };
    mocks.panelIds = ['p1', 'p2', 'p3', 'p4'];
    const onFocusAdjacentColumn = vi.fn(() => false);
    const shortcuts = createPanelKeyboardShortcuts(() => manager, undefined, undefined, {
      isMac: false,
      onFocusAdjacentColumn,
    });

    expect(shortcuts.handleKeyDown(event(']', { ctrlKey: true }))).toBe(false);
    expect(shortcuts.handleKeyDown(event('ArrowRight', { ctrlKey: true, altKey: true }))).toBe(
      false,
    );
    expect(shortcuts.handleKeyDown(event('\\', { ctrlKey: true }))).toBe(false);
    expect(splitPanel).not.toHaveBeenCalled();
    shortcuts.cleanup();
  });

  it.each([
    ['macOS', true, { metaKey: true }],
    ['Windows/Linux', false, { ctrlKey: true }],
  ] as const)(
    'leaves unavailable unshifted pane directions native on %s',
    (_platform, isMac, mod) => {
      mocks.focusedPanel = { id: 'p1', activeTabId: 'pane-1', tabs: [{ id: 'pane-1' }] };
      const shortcuts = createPanelKeyboardShortcuts(() => manager, undefined, undefined, {
        isMac,
      });
      const targets: Array<[string, () => HTMLElement]> = [
        ['ordinary content', () => document.body],
        ...editableTargetFactories,
      ];

      for (const [_context, createTarget] of targets) {
        const next = event(']', mod, createTarget());
        const previous = event('[', mod, createTarget());

        expect(shortcuts.handleKeyDown(next)).toBe(false);
        expect(shortcuts.handleKeyDown(previous)).toBe(false);
        expect(next.defaultPrevented).toBe(false);
        expect(previous.defaultPrevented).toBe(false);
      }
      expect(selectNextTab).not.toHaveBeenCalled();
      expect(selectPreviousTab).not.toHaveBeenCalled();
      shortcuts.cleanup();
    },
  );

  it('creates a column to the right below the four-column limit', () => {
    const shortcuts = createPanelKeyboardShortcuts(() => manager, undefined, undefined, {
      isMac: false,
    });
    const create = event('\\', { ctrlKey: true });

    expect(shortcuts.handleKeyDown(create)).toBe(true);
    expect(create.defaultPrevented).toBe(true);
    expect(splitPanel).toHaveBeenCalledWith('p1', 'horizontal');
    shortcuts.cleanup();
  });

  it.each(editableTargetFactories)(
    'preserves all other %s shortcut protections',
    (_context, createTarget) => {
      const onFocusAdjacentColumn = vi.fn(() => true);
      const shortcuts = createPanelKeyboardShortcuts(() => manager, undefined, undefined, {
        isMac: true,
        onFocusAdjacentColumn,
      });
      const target = createTarget();
      const protectedEvents = [
        event('PageDown', { metaKey: true, shiftKey: true }, target),
        event('PageDown', { metaKey: true, altKey: true }, target),
        event(';', { metaKey: true }, target),
      ];

      for (const keyEvent of protectedEvents) {
        expect(shortcuts.handleKeyDown(keyEvent)).toBe(false);
        expect(keyEvent.defaultPrevented).toBe(false);
      }
      expect(selectNextTab).not.toHaveBeenCalled();
      expect(onFocusAdjacentColumn).not.toHaveBeenCalled();
      expect(moveTabToPanel).not.toHaveBeenCalled();
      expect(moveTabToSplitLevel).not.toHaveBeenCalled();
      expect(splitPanel).not.toHaveBeenCalled();
      expect(shortcuts.leaderActive).toBe(false);

      shortcuts.activateLeader();
      const leaderAction = event('x', {}, target);
      expect(shortcuts.handleKeyDown(leaderAction)).toBe(false);
      expect(leaderAction.defaultPrevented).toBe(false);
      expect(shortcuts.leaderActive).toBe(true);
      shortcuts.cleanup();
    },
  );

  it('never zooms on Mod+Shift+Enter: that key opens the tab in its own window', () => {
    const shortcuts = createPanelKeyboardShortcuts(() => manager, undefined, undefined, {
      isMac: false,
    });
    const keydown = event('Enter', { ctrlKey: true, shiftKey: true });

    expect(shortcuts.handleKeyDown(keydown)).toBe(false);
    expect(keydown.defaultPrevented).toBe(false);
    expect(shortcuts.zoomedPanelId).toBeNull();
    shortcuts.cleanup();
  });

  it('ends a zoom when focus moves to a panel the zoom hides', () => {
    const shortcuts = createPanelKeyboardShortcuts(() => manager);
    shortcuts.executeAction('zoom-toggle');
    expect(shortcuts.zoomedPanelId).toBe('p1');

    // Focus stays on the zoomed panel: the zoom stays.
    shortcuts.syncZoom('p1', ['p1', 'p2']);
    expect(shortcuts.zoomedPanelId).toBe('p1');

    // A new browser opened in p2 (or its sidebar row clicked) focuses p2.
    shortcuts.syncZoom('p2', ['p1', 'p2']);
    expect(shortcuts.zoomedPanelId).toBeNull();
    expect(shortcuts.isZoomed).toBe(false);
    shortcuts.cleanup();
  });

  it('ends a zoom whose panel is gone', () => {
    const shortcuts = createPanelKeyboardShortcuts(() => manager);
    shortcuts.executeAction('zoom-toggle');

    shortcuts.syncZoom('p1', ['p2']);

    expect(shortcuts.zoomedPanelId).toBeNull();
    shortcuts.cleanup();
  });

  it('leaves legacy pane aliases and native zoom reset unhandled', () => {
    const shortcuts = createPanelKeyboardShortcuts(() => manager, undefined, undefined, {
      isMac: true,
    });

    expect(shortcuts.handleKeyDown(event('PageUp', { metaKey: true }))).toBe(false);
    expect(shortcuts.handleKeyDown(event('PageDown', { metaKey: true }))).toBe(false);
    expect(shortcuts.handleKeyDown(event('0', { metaKey: true }))).toBe(false);
    shortcuts.cleanup();
  });

  it('maps the configurable split-right leader key', () => {
    const shortcuts = createPanelKeyboardShortcuts(() => manager);
    shortcuts.activateLeader();
    const event = new KeyboardEvent('keydown', { key: '%', shiftKey: true });

    expect(shortcuts.handleKeyDown(event)).toBe(true);
    expect(splitPanel).toHaveBeenCalledWith('p1', 'horizontal');
    expect(shortcuts.leaderActive).toBe(false);
    shortcuts.cleanup();
  });

  it('leaves the former split-down leader key unbound', () => {
    const shortcuts = createPanelKeyboardShortcuts(() => manager);
    shortcuts.activateLeader();
    const event = new KeyboardEvent('keydown', { key: '"', shiftKey: true });

    expect(shortcuts.handleKeyDown(event)).toBe(true);
    expect(splitPanel).not.toHaveBeenCalled();
    expect(shortcuts.leaderActive).toBe(false);
    shortcuts.cleanup();
  });

  it('keeps a modified jump-to-panel trigger intact', () => {
    mocks.shortcutOverrides['leader.jump-to-panel'] = 'alt+x + 1-9';
    const shortcuts = createPanelKeyboardShortcuts(() => manager, undefined, undefined, {
      isMac: true,
    });
    shortcuts.activateLeader();

    expect(shortcuts.handleKeyDown(event('x', { altKey: true }))).toBe(true);
    expect(shortcuts.showPanelNumbers).toBe(true);
    expect(shortcuts.leaderActive).toBe(true);
    shortcuts.cleanup();
  });
});
