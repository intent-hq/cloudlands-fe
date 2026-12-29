/**
 * OpenComboButton locality gating (monorepo#883, monorepo#2171).
 *
 * "Other…" shows a LOCAL app picker against a workspace file path, so it must
 * disappear when the daemon is remote (monorepo#883) — or when the workspace
 * checkout itself is remote even though the daemon is local (monorepo#2171) —
 * and the `actions[0]` primary-action fallback must land on "Copy path"
 * instead of "Other".
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, fireEvent, waitFor, within } from '@testing-library/svelte';
import { createCollection } from '@themislib/themis/utils/collections/collection-utils';
import { toNativePath } from '$lib/utils/path-utils';
import { invoke } from '$lib/electron-bridge';
import { setOpenAction } from '$store/renderer/slices/external-editors/external-editors-slice';
import { initialState as connectionsInitialState } from '$store/renderer/slices/connections/connections-slice';
import type { ConnectionRecord } from '$store/renderer/slices/connections/connections-types';
import type { StoreState } from '$store/renderer/types';
import type { InstalledEditor } from '$store/renderer/slices/external-editors/external-editors-slice';
import type { BackendTransportInfo } from '$store/renderer/slices/daemon-health/daemon-health-types';
import {
  withBackendDaemonMode,
  withLegacyPrincipal,
} from '../../../../test/fixtures/principal-state';
import { warmImport } from '../../../../test/warm-import';

let mockStoreState: Partial<StoreState> = {};
const mockDispatch = vi.fn();

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMock } = await import('$store/renderer/utils/test-helpers/store-mock');
  return {
    get store() {
      return createAppStoreMock({
        state: () => mockStoreState,
        dispatch: mockDispatch,
      });
    },
  };
});

// Electron build by default: the capability alone must NOT keep "Other…"
// visible. Flipped to false to exercise the web-build branch.
let mockExternalEditorsCapability = true;
vi.mock('$lib/utils/platform-capabilities', () => ({
  hasCapability: () => mockExternalEditorsCapability,
}));

vi.mock('svelte-fa', async () => {
  const MockFa = (await import('./mocks/Fa.svelte')).default;
  return { default: MockFa };
});

vi.mock('$lib/components/patterns/notify', () => ({
  notify: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('$lib/electron-bridge', () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));

const mockEditors: InstalledEditor[] = [
  {
    id: 'vscode',
    name: 'Visual Studio Code',
    shortLabel: 'VS Code',
    appName: 'Visual Studio Code',
    category: 'ide',
    handlerType: 'vscode',
    priority: 100,
    installed: true,
  },
];

const manyMockEditors: InstalledEditor[] = [
  ...mockEditors,
  {
    id: 'cursor',
    name: 'Cursor',
    shortLabel: 'Cursor',
    appName: 'Cursor',
    category: 'ide',
    handlerType: 'generic',
    priority: 90,
    installed: true,
  },
  {
    id: 'zed',
    name: 'Zed',
    shortLabel: 'Zed',
    appName: 'Zed',
    category: 'ide',
    handlerType: 'generic',
    priority: 80,
    installed: true,
  },
  {
    id: 'windsurf',
    name: 'Windsurf',
    shortLabel: 'Windsurf',
    appName: 'Windsurf',
    category: 'ide',
    handlerType: 'generic',
    priority: 70,
    installed: true,
  },
  {
    id: 'finder',
    name: 'Finder',
    shortLabel: 'Finder',
    appName: 'Finder',
    category: 'finder',
    handlerType: 'finder',
    priority: 0,
    installed: true,
  },
  {
    id: 'hidden-editor',
    name: 'Hidden Editor',
    shortLabel: 'Hidden',
    appName: 'Hidden Editor',
    category: 'ide',
    handlerType: 'generic',
    priority: 60,
    installed: true,
  },
];

const mockWorkspaces = [
  { id: 'ws-local' },
  { id: 'ws-remote', environmentConfig: { type: 'remote' } },
];

function makeState(
  transport: BackendTransportInfo | null,
  hostLocality: 'local' | 'remote' | null = null,
  selectedAction = 'vscode',
  editors: InstalledEditor[] = mockEditors,
  hiddenEditorIds: string[] = [],
  editorOrder: string[] = [],
): Partial<StoreState> {
  return {
    externalEditors: {
      selectedAction,
      editors: createCollection<InstalledEditor, 'id'>('id', editors),
      editorOrder,
      hiddenEditorIds,
      loading: false,
      error: null,
      lastFetched: 0,
    },
    daemonHealth: { transport, hostLocality },
    workspace: {
      workspaces: createCollection('id', mockWorkspaces),
    },
  } as unknown as Partial<StoreState>;
}

async function renderCombo(props: Record<string, unknown> = {}) {
  const OpenComboButton = (
    await import('$features/external-editors/components/OpenComboButton.svelte')
  ).default;
  const { container } = render(OpenComboButton, {
    props: { filePath: '/tmp/project', branchName: 'main', usePortal: false, ...props },
  });
  return container;
}

async function renderAndOpenDropdown(props: Record<string, unknown> = {}) {
  const container = await renderCombo(props);

  // Exercise the production menu context instead of substituting a plain div.
  await fireEvent.click(within(container).getByRole('button', { name: 'Open in...' }));
  await within(container).findByRole('menu');
  return container;
}

function actionLabels(container: HTMLElement): string[] {
  return within(container)
    .getAllByRole('menuitemradio')
    .map((el) => within(el).getByText(/\S/, { selector: 'span' }).textContent?.trim() ?? '');
}

// Pre-warm the component module graph so the cold dynamic import is not
// billed to the first test's timeout (intent-hq/monorepo#1464).
warmImport(() => import('./mocks/Fa.svelte'));
warmImport(() => import('$features/external-editors/components/OpenComboButton.svelte'));

describe('OpenComboButton locality gating (monorepo#883)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('offers editors and "Other" on a local daemon', async () => {
    mockStoreState = makeState({ mode: 'sidecar-uds' });
    const container = await renderAndOpenDropdown();

    expect(actionLabels(container)).toEqual([
      'Visual Studio Code',
      'Finder',
      'Other',
      'Copy path',
      'Copy branch name',
    ]);
  });

  it('omits "Other" (and editors) on a remote daemon (external-ws)', async () => {
    mockStoreState = makeState({ mode: 'external-ws' });
    const container = await renderAndOpenDropdown();

    expect(actionLabels(container)).toEqual(['Copy path', 'Copy branch name']);
  });

  it('falls back the primary action to "Copy path" on a remote daemon', async () => {
    mockStoreState = makeState({ mode: 'external-ws' });
    const container = await renderAndOpenDropdown();

    // Remembered action ('vscode') is gone remotely; the primary must be the
    // locality-safe "Copy path" — with no "Open in" prefix (monorepo#890).
    expect(within(container).getByRole('button', { name: 'Copy path' })).toBeTruthy();
  });

  it('honors BE-reported hostLocality=remote over a local transport', async () => {
    mockStoreState = makeState({ mode: 'sidecar-uds' }, 'remote');
    const container = await renderAndOpenDropdown();

    expect(actionLabels(container)).toEqual(['Copy path', 'Copy branch name']);
  });

  it('honors BE-reported hostLocality=local over a remote transport', async () => {
    // Forced server.locality override (§5.12/§5.14): a WS connection to a
    // daemon that reports itself local restores the full action set.
    mockStoreState = makeState({ mode: 'external-ws' }, 'local');
    const container = await renderAndOpenDropdown();

    expect(actionLabels(container)).toEqual([
      'Visual Studio Code',
      'Finder',
      'Other',
      'Copy path',
      'Copy branch name',
    ]);
  });

  it('offers every installed non-hidden editor without duplicating the file manager', async () => {
    mockStoreState = makeState({ mode: 'sidecar-uds' }, null, 'vscode', manyMockEditors, [
      'hidden-editor',
    ]);
    const container = await renderAndOpenDropdown();

    expect(actionLabels(container)).toEqual([
      'Visual Studio Code',
      'Cursor',
      'Zed',
      'Windsurf',
      'Finder',
      'Other',
      'Copy path',
      'Copy branch name',
    ]);
  });

  it('does not restore a hidden file manager fallback', async () => {
    mockStoreState = makeState({ mode: 'sidecar-uds' }, null, 'vscode', manyMockEditors, [
      'hidden-editor',
      'finder',
    ]);
    const container = await renderAndOpenDropdown();

    expect(actionLabels(container)).toEqual([
      'Visual Studio Code',
      'Cursor',
      'Zed',
      'Windsurf',
      'Other',
      'Copy path',
      'Copy branch name',
    ]);
  });

  it('preserves selector-provided order when Finder is moved away from the end', async () => {
    mockStoreState = makeState(
      { mode: 'sidecar-uds' },
      null,
      'vscode',
      manyMockEditors,
      ['hidden-editor'],
      ['zed', 'finder', 'vscode', 'windsurf', 'cursor', 'hidden-editor'],
    );
    const container = await renderAndOpenDropdown();

    expect(actionLabels(container)).toEqual([
      'Zed',
      'Finder',
      'Visual Studio Code',
      'Windsurf',
      'Cursor',
      'Other',
      'Copy path',
      'Copy branch name',
    ]);
  });
});

describe('OpenComboButton workspace-locality gating (monorepo#2171)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('offers editors and "Other" for a local workspace on a local daemon', async () => {
    mockStoreState = makeState({ mode: 'sidecar-uds' });
    const container = await renderAndOpenDropdown({ workspaceId: 'ws-local' });

    expect(actionLabels(container)).toEqual([
      'Visual Studio Code',
      'Finder',
      'Other',
      'Copy path',
      'Copy branch name',
    ]);
  });

  it('omits "Other" (and editors) for a remote (SSH) workspace even on a local daemon', async () => {
    mockStoreState = makeState({ mode: 'sidecar-uds' });
    const container = await renderAndOpenDropdown({ workspaceId: 'ws-remote' });

    expect(actionLabels(container)).toEqual(['Copy path', 'Copy branch name']);
  });

  it('falls back the primary action to "Copy path" for a remote workspace', async () => {
    mockStoreState = makeState({ mode: 'sidecar-uds' });
    const container = await renderAndOpenDropdown({ workspaceId: 'ws-remote' });

    expect(within(container).getByRole('button', { name: 'Copy path' })).toBeTruthy();
  });

  it('treats an unknown workspace entity as local (optimistic default)', async () => {
    mockStoreState = makeState({ mode: 'sidecar-uds' });
    const container = await renderAndOpenDropdown({ workspaceId: 'ws-unknown' });

    expect(actionLabels(container)).toEqual([
      'Visual Studio Code',
      'Finder',
      'Other',
      'Copy path',
      'Copy branch name',
    ]);
  });
});

describe('OpenComboButton copy-only presentation (monorepo#890)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExternalEditorsCapability = true;
  });

  it('keeps the "Open in …" combo + chevron when open-capable actions exist', async () => {
    mockStoreState = makeState({ mode: 'sidecar-uds' });
    const container = await renderCombo();

    const buttons = container.querySelectorAll('button');
    expect(buttons).toHaveLength(2); // primary + dropdown chevron
    expect(buttons[0].textContent).toContain('Open');
  });

  it('labels the primary "Copy path" but keeps the dropdown when "Copy branch name" remains', async () => {
    mockStoreState = makeState({ mode: 'external-ws' });
    const container = await renderCombo();

    const buttons = container.querySelectorAll('button');
    expect(buttons).toHaveLength(2); // chevron stays to reach "Copy branch name"
    expect(buttons[0].textContent).toContain('Copy path');
    expect(buttons[0].textContent).not.toContain('Open');
  });

  it('never says "Open in …" even when "copy-branch" is the remembered action', async () => {
    mockStoreState = makeState({ mode: 'external-ws' }, null, 'copy-branch');
    const container = await renderCombo();

    expect(within(container).getByRole('button', { name: 'Copy path' })).toBeTruthy();
  });

  it('renders a plain chevron-less button that copies the path when "Copy path" is the only action', async () => {
    const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });

    try {
      mockStoreState = makeState({ mode: 'external-ws' });
      const container = await renderCombo({ branchName: undefined });

      const buttons = container.querySelectorAll('button');
      expect(buttons).toHaveLength(1); // no dropdown chevron at all
      expect(buttons[0].textContent).toContain('Copy path');

      await fireEvent.click(buttons[0]);
      await waitFor(() => {
        expect(clipboard.writeText).toHaveBeenCalledWith(toNativePath('/tmp/project'));
      });
    } finally {
      delete (navigator as { clipboard?: unknown }).clipboard;
    }
  });

  it('renders the plain "Copy path" button on web builds (no externalEditors capability)', async () => {
    mockExternalEditorsCapability = false;
    mockStoreState = makeState({ mode: 'sidecar-uds' });
    const container = await renderCombo({ branchName: undefined });

    const buttons = container.querySelectorAll('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toBe(within(container).getByRole('button', { name: 'Copy path' }));
  });
});

describe('OpenComboButton menu action dispatch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExternalEditorsCapability = true;
  });

  it('opens a selected local editor once and closes the menu', async () => {
    mockStoreState = makeState({ mode: 'sidecar-uds' });
    const container = await renderAndOpenDropdown();

    const selected = within(container).getByRole('menuitemradio', { name: 'Visual Studio Code' });
    expect(selected.getAttribute('aria-checked')).toBe('true');
    await fireEvent.click(selected);

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledExactlyOnceWith('vscode:open', '/tmp/project'),
    );
    expect(mockDispatch).toHaveBeenCalledWith(setOpenAction('vscode'));
    await waitFor(() => expect(within(container).queryByRole('menu')).toBeNull());
  });

  it('copies the branch on a remote workspace without invoking a local app', async () => {
    const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });

    try {
      mockStoreState = makeState({ mode: 'sidecar-uds' });
      const container = await renderAndOpenDropdown({ workspaceId: 'ws-remote' });

      await fireEvent.click(
        within(container).getByRole('menuitemradio', { name: 'Copy branch name' }),
      );

      await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith('main'));
      expect(mockDispatch).toHaveBeenCalledWith(setOpenAction('copy-branch'));
      expect(invoke).not.toHaveBeenCalled();
      await waitFor(() => expect(within(container).queryByRole('menu')).toBeNull());
    } finally {
      delete (navigator as { clipboard?: unknown }).clipboard;
    }
  });
});

describe('OpenComboButton orchestrator and cloud path hiding', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExternalEditorsCapability = true;
  });

  function makeOrchestratorState(mode: 'live' | 'reconnect' | 'cloud'): Partial<StoreState> {
    const base = makeState({ mode: 'sidecar-uds' });
    const admitted = withLegacyPrincipal({
      ...base,
      connections: connectionsInitialState,
    });
    if (mode === 'live') {
      return withBackendDaemonMode(admitted, 'orchestrator');
    }
    if (mode === 'cloud') {
      return {
        ...admitted,
        connections: { ...admitted.connections, windowBackendId: 'cloud:tenant-1' },
        principal: { ...admitted.principal, status: 'loading' as const, snapshot: null },
      };
    }
    return {
      ...admitted,
      connections: {
        ...admitted.connections,
        windowBackendId: 'remote-orch',
        connections: createCollection('id', [
          {
            id: 'remote-orch',
            label: 'Orchestrator',
            host: 'orch.example',
            port: 443,
            fingerprint: '',
            isLocal: false,
            daemonMode: 'orchestrator',
          } satisfies ConnectionRecord,
        ]),
      },
      principal: { ...admitted.principal, status: 'loading' as const, snapshot: null },
    };
  }

  it.each(['live', 'reconnect', 'cloud'] as const)(
    'renders nothing on %s orchestrator/cloud when no branchName is provided',
    async (mode) => {
      mockStoreState = makeOrchestratorState(mode);
      const container = await renderCombo({ branchName: undefined });
      expect(container.querySelectorAll('button')).toHaveLength(0);
      expect(container.textContent?.trim()).toBe('');
    },
  );

  it.each(['live', 'reconnect', 'cloud'] as const)(
    'renders nothing in embedded mode on %s orchestrator/cloud when no branchName is provided',
    async (mode) => {
      mockStoreState = makeOrchestratorState(mode);
      const container = await renderCombo({ branchName: undefined, embedded: true });
      expect(container.textContent?.trim()).toBe('');
    },
  );

  it('keeps only Copy branch name on an orchestrator when branchName is provided', async () => {
    mockStoreState = makeOrchestratorState('live');
    const container = await renderCombo({ branchName: 'feat/demo' });
    const buttons = container.querySelectorAll('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toBe(within(container).getByRole('button', { name: 'Copy branch name' }));
  });
});
