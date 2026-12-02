/**
 * Note presence tab: holds a presence lease independently of its lazy menu
 * (AC 6) and renders the roster emitted by the session.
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
  const note = {
    id: 'note-1',
    workspaceId: 'ws-1',
    title: 'Note 1',
    content: 'Note content',
    contentType: 'markdown',
    tags: [],
    isPinned: false,
    isArchived: false,
    visibility: 'private',
    createdAt: '2026-05-11T00:00:00.000Z',
    updatedAt: '2026-05-11T00:00:00.000Z',
  };
  return {
    dispatch: vi.fn(),
    noteViewMode: store<'editor' | 'raw' | 'preview'>('editor'),
    spellcheckEnabled: store(true),
    noteFontStyle: store('sans'),
    scrollPositions: store<Record<string, number>>({}),
    initialSpecWriteInProgress: store(false),
    notesState: store({ loading: false, initialized: true }),
    workspace: store<Record<string, unknown>>({
      id: 'ws-1',
      path: '/tmp/ws-1',
      branchName: 'main',
    }),
    note: store(note),
    noteContentView: store<unknown>(undefined),
    noteWorkspaceRoot: store<unknown>(undefined),
    notePresenceView: store<{ viewers: unknown[] } | undefined>(undefined),
    windowVisible: store(true),
    currentWorkspace: store('ws-1'),
    principalConnectionContext: store('test-connection'),
  };
});

vi.mock('$lib/components/workspace/NoteWithComments.svelte', async () => ({
  default: (await import('$lib/components/workspace/sidebar/__tests__/mocks/MockSimple.svelte'))
    .default,
}));
vi.mock('../RenderedNotePreview.svelte', async () => ({
  default: (await import('$lib/components/workspace/sidebar/__tests__/mocks/MockSimple.svelte'))
    .default,
}));
vi.mock('$lib/components/workspace/NoteVersionHistory.svelte', async () => ({
  default: (await import('$lib/components/workspace/sidebar/__tests__/mocks/MockSimple.svelte'))
    .default,
}));
vi.mock('$lib/components/workspace/SpecWritingOnboarding.svelte', async () => ({
  default: (await import('$lib/components/workspace/sidebar/__tests__/mocks/MockSimple.svelte'))
    .default,
}));
vi.mock('$features/external-editors/components/OpenComboButton.svelte', async () => ({
  default: (await import('$lib/components/workspace/sidebar/__tests__/mocks/MockSimple.svelte'))
    .default,
}));
vi.mock('svelte-fa', async () => ({
  default: (await import('$lib/components/ui/__tests__/mocks/Fa.svelte')).default,
}));
vi.mock('$lib/icons/faNote', () => ({ faNote: { iconName: 'note' } }));
vi.mock('$lib/electron-bridge', () => ({ invoke: vi.fn(async () => '/tmp/ws-1') }));
vi.mock('$lib/utils/client-logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  return createAppStoreMockModule({ state: () => ({}), dispatch: mockState.dispatch });
});
vi.mock('$store/renderer/slices/workspace/workspace-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/workspace/workspace-selectors')
  >()),
  selectWorkspaceById: () => mockState.workspace,
}));
vi.mock(
  '$store/renderer/slices/workspace-notes/workspace-notes-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-notes/workspace-notes-selectors')
    >()),
    selectNoteById: Object.assign(() => mockState.note, { select: () => mockState.note.get() }),
    selectNoteContentView: () => mockState.noteContentView,
    selectNoteWorkspaceRoot: () => mockState.noteWorkspaceRoot,
    selectNotePresenceView: () => mockState.notePresenceView,
    selectWorkspaceNotesState: () => mockState.notesState,
    selectNoteWindowVisible: () => mockState.windowVisible,
  }),
);
vi.mock('$store/renderer/slices/principal/principal-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/principal/principal-selectors')
  >()),
  selectPrincipalConnectionContext: () => mockState.principalConnectionContext,
}));
vi.mock(
  '$store/renderer/slices/workspace-agents/workspace-agents-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-agents/workspace-agents-selectors')
    >()),
    selectIsInitialSpecWriteInProgress: () => mockState.initialSpecWriteInProgress,
    selectInitialAgentId: { select: () => null },
  }),
);
vi.mock('$store/renderer/slices/agent-session/agent-session-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/agent-session/agent-session-selectors')
  >()),
  selectAgentSession: { select: () => null },
}));
vi.mock(
  '$store/renderer/slices/user-preferences/user-preferences-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/user-preferences/user-preferences-selectors')
    >()),
    selectNoteFontStyle: () => mockState.noteFontStyle,
    selectSpellcheckEnabled: () => mockState.spellcheckEnabled,
  }),
);
vi.mock('$store/renderer/slices/tab-state/tab-state-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/tab-state/tab-state-selectors')
  >()),
  selectAllScrollPositions: () => mockState.scrollPositions,
  selectCurrentWorkspaceTabId: () => mockState.currentWorkspace,
}));
vi.mock('$store/renderer/slices/transient-ui/transient-ui-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/transient-ui/transient-ui-selectors')
  >()),
  selectNoteViewMode: () => mockState.noteViewMode,
}));
import NoteTabTypeHeaderHarness from './mocks/NoteTabTypeHeaderHarness.svelte';
import {
  notePresenceViewReleased,
  notePresenceViewRequested,
} from '$store/renderer/slices/workspace-notes/workspace-notes-slice';

const tab = { id: 'tab-1', type: 'note', title: 'Note', noteId: 'note-1' };

function dispatchedPresenceActions(type: string) {
  return (
    mockState.dispatch.mock.calls.map(([action]) => action) as Array<{
      type: string;
      payload: unknown;
    }>
  ).filter((action) => action.type === type);
}

describe('NoteTabType presence avatar stack', () => {
  beforeEach(() => {
    mockState.dispatch.mockClear();
    mockState.noteViewMode.set('editor');
    mockState.notePresenceView.set(undefined);
  });

  afterEach(() => {
    cleanup();
  });

  it('does not mount or take a presence lease when the viewer is alone (AC 6)', async () => {
    mockState.workspace.set({ id: 'ws-1', path: '/tmp/ws-1', branchName: 'main', memberCount: 1 });
    render(NoteTabTypeHeaderHarness, { props: { tab } });
    await fireEvent.click(await screen.findByRole('button', { name: 'Panel actions' }));

    expect(dispatchedPresenceActions(notePresenceViewRequested.type)).toHaveLength(0);
    expect(screen.queryByTestId('note-presence-avatar-stack')).toBeNull();
  });

  it('requests a shared presence view and renders its projected peers', async () => {
    mockState.workspace.set({ id: 'ws-1', path: '/tmp/ws-1', branchName: 'main', memberCount: 2 });
    const { unmount } = render(NoteTabTypeHeaderHarness, { props: { tab } });
    await waitFor(() =>
      expect(dispatchedPresenceActions(notePresenceViewRequested.type)).toHaveLength(1),
    );
    expect(dispatchedPresenceActions(notePresenceViewRequested.type)[0].payload).toEqual([
      'note-tab:tab-1',
      expect.stringMatching(/^note-tab:tab-1:presence:/),
      'ws-1',
      'note-1',
    ]);
    mockState.notePresenceView.set({
      viewers: [
        {
          principalId: 'p-b',
          login: 'bea',
          displayName: 'Bea',
          avatarUrl: null,
          cursor: null,
          cursorSeenAt: null,
        },
        {
          principalId: 'p-c',
          login: 'cy',
          displayName: null,
          avatarUrl: 'https://x/cy.png',
          cursor: null,
          cursorSeenAt: null,
        },
      ],
    });
    await fireEvent.click(await screen.findByRole('button', { name: 'Panel actions' }));
    expect(screen.queryByTestId('note-presence-avatar-stack')).toBeNull();

    expect(await screen.findByRole('menuitem', { name: 'Bea', exact: true })).not.toBeNull();
    expect(await screen.findByRole('menuitem', { name: 'cy', exact: true })).not.toBeNull();

    unmount();
    expect(dispatchedPresenceActions(notePresenceViewReleased.type)).toHaveLength(1);
  });

  it.each(['preview', 'raw'] as const)(
    'keeps %s presence across menu dismissal and reopening',
    async (mode) => {
      mockState.noteViewMode.set(mode);
      mockState.workspace.set({ id: 'ws-1', memberCount: 2 });
      const { unmount } = render(NoteTabTypeHeaderHarness, { props: { tab } });
      await waitFor(() =>
        expect(dispatchedPresenceActions(notePresenceViewRequested.type)).toHaveLength(1),
      );
      mockState.notePresenceView.set({
        viewers: [
          {
            principalId: 'peer',
            displayName: 'Peer',
            login: 'peer',
            cursor: null,
            cursorSeenAt: null,
            avatarUrl: null,
          },
        ],
      });
      const trigger = screen.getByRole('button', { name: 'Panel actions' });
      await fireEvent.click(trigger);
      expect(await screen.findByRole('menuitem', { name: 'Peer', exact: true })).not.toBeNull();
      await fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
      expect(dispatchedPresenceActions(notePresenceViewReleased.type)).toHaveLength(0);
      await fireEvent.click(trigger);
      expect(await screen.findByRole('menuitem', { name: 'Peer', exact: true })).not.toBeNull();
      expect(dispatchedPresenceActions(notePresenceViewRequested.type)).toHaveLength(1);
      unmount();
      expect(dispatchedPresenceActions(notePresenceViewReleased.type)).toHaveLength(1);
    },
  );

  it('releases and retargets the visible lease on activation, identity and membership changes', async () => {
    mockState.workspace.set({ id: 'ws-1', memberCount: 2 });
    const { rerender, unmount } = render(NoteTabTypeHeaderHarness, {
      props: { tab, isActive: false },
    });
    expect(dispatchedPresenceActions(notePresenceViewRequested.type)).toHaveLength(0);
    await rerender({ tab, isActive: true });
    await waitFor(() =>
      expect(dispatchedPresenceActions(notePresenceViewRequested.type)).toHaveLength(1),
    );
    await rerender({ tab, isActive: false });
    expect(dispatchedPresenceActions(notePresenceViewReleased.type)).toHaveLength(1);
    await rerender({ tab, isActive: true });
    await waitFor(() =>
      expect(dispatchedPresenceActions(notePresenceViewRequested.type)).toHaveLength(2),
    );
    await rerender({ tab: { ...tab, noteId: 'note-2' }, workspaceId: 'ws-2' });
    expect(dispatchedPresenceActions(notePresenceViewReleased.type)).toHaveLength(2);
    expect(dispatchedPresenceActions(notePresenceViewRequested.type).at(-1)?.payload).toEqual([
      'note-tab:tab-1',
      expect.stringMatching(/^note-tab:tab-1:presence:/),
      'ws-2',
      'note-2',
    ]);
    mockState.workspace.set({ id: 'ws-2', memberCount: 1 });
    await waitFor(() =>
      expect(dispatchedPresenceActions(notePresenceViewReleased.type)).toHaveLength(3),
    );
    unmount();
    expect(dispatchedPresenceActions(notePresenceViewReleased.type)).toHaveLength(3);
  });
});
