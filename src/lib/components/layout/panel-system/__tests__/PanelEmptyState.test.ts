/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PanelEmptyState from '../PanelEmptyState.svelte';

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  focusedPanelId: 'panel-1' as string | null,
  recentlyClosed: [] as Array<{ tab: Record<string, unknown>; closedAt: number }>,
  shortcuts: {
    'workspace.new-agent': 'mod+alt+a',
    'workspace.new-note': 'mod+alt+n',
    'workspace.new-terminal': 'mod+alt+t',
    'workspace.new-browser': 'mod+alt+b',
    'navigation.new-tab': 'mod+t',
    'global.command-palette-alt': 'mod+k',
    'navigation.reopen-tab': 'mod+shift+t',
    'panel.toggle-sidebar': 'mod+b',
    'global.keyboard-shortcuts': 'mod+?',
  } as Record<string, string>,
}));

vi.mock('svelte-fa', async () => ({
  default: (await import('$lib/components/ui/__tests__/mocks/Fa.svelte')).default,
}));

vi.mock('$store/renderer/store', async () => ({
  store: (await import('$store/renderer/utils/test-helpers/selector-runtime')).withSelectorRuntime({
    dispatch: mocks.dispatch,
    state: {},
  }),
}));

vi.mock('$lib/utils/effective-shortcuts', async () => {
  const { readable } = await import('svelte/store');
  return {
    effectiveShortcutReadable: (id: string) => readable(mocks.shortcuts[id]),
  };
});

vi.mock('$store/renderer/slices/panel-layout/panel-layout-selectors', async (importOriginal) => {
  const { readable } = await import('svelte/store');
  return {
    ...(await importOriginal<
      typeof import('$store/renderer/slices/panel-layout/panel-layout-selectors')
    >()),
    selectRecentlyClosed: () => readable(mocks.recentlyClosed),
    selectFocusedPanelId: { select: () => mocks.focusedPanelId },
  };
});

vi.mock(
  '$store/renderer/slices/workspace-agents/workspace-agents-selectors',
  async (importOriginal) => {
    const { readable } = await import('svelte/store');
    return {
      ...(await importOriginal<
        typeof import('$store/renderer/slices/workspace-agents/workspace-agents-selectors')
      >()),
      selectAllWorkspaceAgents: () => readable([]),
    };
  },
);

vi.mock('$store/renderer/slices/terminals/terminals-selectors', async (importOriginal) => {
  const { readable } = await import('svelte/store');
  return {
    ...(await importOriginal<
      typeof import('$store/renderer/slices/terminals/terminals-selectors')
    >()),
    selectTerminalsForWorkspace: () => readable([]),
  };
});

vi.mock('$store/renderer/slices/palette/palette-slice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/palette/palette-slice')>()),
  openPalette: () => ({ type: 'palette/open' }),
}));

vi.mock(
  '$store/renderer/slices/shortcuts-cheatsheet/shortcuts-cheatsheet-slice',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/shortcuts-cheatsheet/shortcuts-cheatsheet-slice')
    >()),
    openCheatSheet: (category: string) => ({ type: 'shortcuts/open', payload: category }),
  }),
);

function renderEmptyState(props: Record<string, unknown> = {}) {
  const layoutManager = {
    splitPanel: vi.fn(),
    reopenClosedTab: vi.fn(),
    reopenLastClosed: vi.fn(),
  };
  render(PanelEmptyState, {
    props: { workspaceId: 'workspace-1', panelId: 'panel-1', ...props },
    context: new Map([['panelLayoutManager', () => layoutManager]]),
  });
  return layoutManager;
}

describe('PanelEmptyState', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.focusedPanelId = 'panel-1';
    mocks.recentlyClosed = [];
    mocks.shortcuts['workspace.new-agent'] = 'mod+alt+a';
  });

  it('creates an agent directly from the primary action', async () => {
    const onCreateAgent = vi.fn();
    renderEmptyState({ onCreateAgent });

    await fireEvent.click(screen.getByRole('button', { name: 'New Agent' }));

    expect(onCreateAgent).toHaveBeenCalledOnce();
    expect(onCreateAgent).toHaveBeenCalledWith('panel-1');
  });

  it('creates a panel from the focused panel and presents Mod+T as New Panel', async () => {
    const layoutManager = renderEmptyState();

    const newPanel = screen.getByRole('button', { name: /^New panel/i });
    expect(newPanel.textContent).toMatch(/Ctrl\+T|⌘T/);
    await fireEvent.click(newPanel);

    expect(layoutManager.splitPanel).toHaveBeenCalledWith('panel-1', 'horizontal');
    expect(screen.queryByText('Create Column to Right')).toBeNull();
  });

  it('renders resolved creation hints and runs the available actions', async () => {
    mocks.shortcuts['workspace.new-agent'] = 'mod+alt+g';
    const onCreateNote = vi.fn();
    const onCreateTerminal = vi.fn();
    const onOpenBrowser = vi.fn();
    const onCreateAgent = vi.fn();
    const layoutManager = renderEmptyState({
      onCreateAgent,
      onCreateNote,
      onCreateTerminal,
      onOpenBrowser,
    });

    const creationRows = [
      ['New Agent', 'Ctrl+Alt+G'],
      ['New Note', 'Ctrl+Alt+N'],
      ['New Terminal', 'Ctrl+Alt+T'],
      ['New Browser', 'Ctrl+Alt+B'],
    ] as const;
    for (const [name, hint] of creationRows) {
      const row = screen.getByRole('button', { name });
      expect(row.textContent).toContain(hint);
      await fireEvent.click(row);
    }
    await fireEvent.click(screen.getByRole('button', { name: /Command palette/ }));
    await fireEvent.click(screen.getByRole('button', { name: /Reopen closed/ }));
    await fireEvent.click(screen.getByRole('button', { name: /Toggle sidebar/ }));
    await fireEvent.click(screen.getByRole('button', { name: /All shortcuts/ }));

    expect(onCreateAgent).toHaveBeenCalledWith('panel-1');
    expect(onCreateNote).toHaveBeenCalledOnce();
    expect(onCreateNote).toHaveBeenCalledWith('panel-1');
    expect(onCreateTerminal).toHaveBeenCalledOnce();
    expect(onCreateTerminal).toHaveBeenCalledWith('panel-1');
    expect(onOpenBrowser).toHaveBeenCalledWith('panel-1');
    expect(layoutManager.reopenLastClosed).toHaveBeenCalledOnce();
    expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'palette/open' });
    expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'uiLayout/toggleSidebar', payload: [] });
    expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'shortcuts/open', payload: 'global' });
  });

  it('only shows the reopen hint when a recent item is available', async () => {
    const withoutRecents = renderEmptyState();
    expect(screen.queryByRole('button', { name: /^Reopen last closed/i })).toBeNull();

    withoutRecents.reopenLastClosed.mockClear();
    mocks.recentlyClosed = [
      {
        tab: { id: 'recent-note', type: 'note', title: 'Recent note' },
        closedAt: Date.now() - 3 * 24 * 60 * 60 * 1000,
      },
    ];
    const withRecents = renderEmptyState();
    expect(screen.getByTitle('Reopen Recent note').textContent?.trim()).toBe('Recent note');
    await fireEvent.click(screen.getByRole('button', { name: /^Reopen last closed/i }));

    expect(withRecents.reopenLastClosed).toHaveBeenCalledOnce();
  });

  it('withholds the terminal and browser cards when the host offers no handler (collaborator)', () => {
    renderEmptyState({ onCreateAgent: vi.fn(), onCreateNote: vi.fn() });

    expect(screen.getByRole('button', { name: /^New Agent/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^New Note/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^New Terminal/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^New Browser/ })).toBeNull();
  });

  it('withholds the agent card when the host offers no create handler (guest window)', () => {
    renderEmptyState({ onCreateNote: vi.fn() });

    expect(screen.queryByRole('button', { name: /^New Agent/ })).toBeNull();
    expect(screen.getByRole('button', { name: /^New Note/ })).toBeTruthy();
  });

  it('keeps the agent card when only the specialist create handler is offered', async () => {
    const onCreateAgentWithSpecialist = vi.fn();
    renderEmptyState({ onCreateAgentWithSpecialist });

    await fireEvent.click(screen.getByRole('button', { name: /^New Agent/ }));

    expect(onCreateAgentWithSpecialist).toHaveBeenCalledWith(null, 'panel-1');
  });

  it('reopens the clicked recent entry into this panel (monorepo#4553)', async () => {
    const now = Date.now();
    mocks.recentlyClosed = [
      { tab: { id: 'newest', type: 'note', title: 'Newest' }, closedAt: now },
      { tab: { id: 'older', type: 'file', title: 'Older' }, closedAt: now - 1000 },
    ];
    const layoutManager = renderEmptyState({ panelId: 'panel-2' });

    await fireEvent.click(screen.getByRole('button', { name: /^Older/ }));

    expect(layoutManager.reopenClosedTab).toHaveBeenCalledOnce();
    expect(layoutManager.reopenClosedTab).toHaveBeenCalledWith('older', 'panel-2');
  });
});
