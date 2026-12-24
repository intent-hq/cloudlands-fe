/** @vitest-environment jsdom */
import { fireEvent, render, screen, within } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ScriptOperationState,
  ScriptWithState,
} from '$store/renderer/slices/scripts/scripts-types';
import type { TerminalTab } from '$store/renderer/slices/terminals/terminals-slice';
import type { WorkspaceHomeView } from '$features/workspace-home/workspace-home';
import { workspaceHomeView } from '$features/workspace-home/workspace-home';

const mocks = vi.hoisted(() => {
  const openUserTab = vi.fn();
  return {
    isCollaborator: false,
    actionContext: 'admitted' as string | null,
    confirmScriptDeletion: vi.fn(),
    dispatch: vi.fn(),
    openUserTab,
    getPanelLayoutManager: vi.fn(() => ({ openUserTab })),
    scripts: {} as Record<string, ScriptWithState[]>,
    operations: {} as Record<string, Record<string, ScriptOperationState>>,
    terminals: {} as Record<string, TerminalTab[]>,
    terminalStates: {} as Record<
      string,
      {
        isOpen: boolean;
        activeTerminalId: string | null;
        selectedScriptId: string | null;
      }
    >,
    placements: {} as Record<string, Record<string, 'overlay' | 'panel'>>,
    homeView: null as WorkspaceHomeView | null,
    remoteScriptsSupported: false,
  };
});

function workspaceReadable<T>(resolve: (workspaceId: string) => T) {
  return (workspaceIdStore: { subscribe: (run: (value: string) => void) => () => void }) => ({
    subscribe(run: (value: T) => void) {
      return workspaceIdStore.subscribe((workspaceId) => run(resolve(workspaceId)));
    },
  });
}

function workspaceSelector<T>(resolve: (workspaceId: string) => T) {
  return Object.assign(workspaceReadable(resolve), {
    select: (_state: unknown, workspaceId: string) => resolve(workspaceId),
  });
}

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  return createAppStoreMockModule({ state: () => ({}), dispatch: mocks.dispatch });
});

vi.mock('$store/renderer/slices/scripts/scripts-selectors', async (importOriginal) => {
  const { createMockSelector } =
    await import('$store/renderer/utils/test-helpers/selector-runtime');
  return {
    ...(await importOriginal<typeof import('$store/renderer/slices/scripts/scripts-selectors')>()),
    selectAllWorkspaceScriptEntries: createMockSelector([]),
    selectWorkspaceScriptEntries: workspaceSelector(
      (workspaceId) => mocks.scripts[workspaceId] ?? [],
    ),
    selectRemoteScriptsSupported: createMockSelector(() => mocks.remoteScriptsSupported),
    selectWorkspaceScriptOperations: workspaceSelector(
      (workspaceId) => mocks.operations[workspaceId] ?? {},
    ),
    selectScriptListPageState: workspaceSelector(() => ({ loading: false })),
    selectWorkspaceScriptsInitialized: workspaceSelector(() => true),
    selectScriptDetectionOperation: workspaceSelector(() => undefined),
    selectScriptWorkflowOutcome: createMockSelector(undefined),
  };
});

vi.mock('$store/renderer/slices/terminals/terminals-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/terminals/terminals-selectors')
  >()),
  selectActiveTerminalIdForWorkspace: workspaceReadable(
    (workspaceId) => mocks.terminalStates[workspaceId]?.activeTerminalId ?? null,
  ),
  selectTerminalsForWorkspace: workspaceReadable(
    (workspaceId) => mocks.terminals[workspaceId] ?? [],
  ),
  selectWorkspaceTerminalState: workspaceSelector(
    (workspaceId) =>
      mocks.terminalStates[workspaceId] ?? {
        isOpen: false,
        activeTerminalId: null,
        selectedScriptId: null,
      },
  ),
  selectTerminalPlacement: {
    select: (_state: unknown, workspaceId: string, id: string) =>
      mocks.placements[workspaceId]?.[id] ?? 'overlay',
  },
}));

vi.mock('$store/renderer/slices/workspace/workspace-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/workspace/workspace-selectors')
  >()),
  selectIsWorkspaceCollaborator: workspaceReadable(() => mocks.isCollaborator),
  selectWorkspaceActionContext: workspaceReadable(() => mocks.actionContext),
}));

vi.mock('$features/workspace-home/workspace-home-selectors', () => ({
  selectWorkspaceHomeView: workspaceReadable(() => mocks.homeView),
}));

vi.mock('$features/scripts/confirm-script-deletion', () => ({
  confirmScriptDeletion: mocks.confirmScriptDeletion,
}));

vi.mock('$features/layout/panel-layout-adapter', () => ({
  getPanelLayoutManager: mocks.getPanelLayoutManager,
}));

vi.mock('$features/remote-machines/remote-machines-selectors', async (importOriginal) => {
  const { createMockSelector } =
    await import('$store/renderer/utils/test-helpers/selector-runtime');
  return {
    ...(await importOriginal<
      typeof import('$features/remote-machines/remote-machines-selectors')
    >()),
    selectRemoteMachine: createMockSelector({
      id: 'node-mac',
      name: 'Mac mini',
      platform: { os: 'macos', arch: 'aarch64' },
      state: 'connected',
    }),
    selectLocalRunnerHostLabel: createMockSelector(null),
  };
});

vi.mock('$store/renderer/slices/agent-session/agent-session-selectors', async (importOriginal) => {
  const { createMockSelector } =
    await import('$store/renderer/utils/test-helpers/selector-runtime');
  return {
    ...(await importOriginal<
      typeof import('$store/renderer/slices/agent-session/agent-session-selectors')
    >()),
    selectAgentSession: createMockSelector(null),
  };
});

vi.mock('svelte-fa', async () => ({
  default: (await import('../sidebar/__tests__/mocks/Fa.svelte')).default,
}));

import WorkspaceShellList from '../WorkspaceShellList.svelte';

const WS = 'ws-a';

function script(
  id: string,
  name: string,
  status: ScriptWithState['runtime']['status'],
): ScriptWithState {
  return {
    id,
    workspaceId: WS,
    name,
    command: `pnpm ${id}`,
    mode: status === 'running' ? 'service' : 'command',
    category: 'dev',
    source: 'user',
    createdAt: '2026-08-14T00:00:00.000Z',
    runtime: { status, restartCount: 0 },
  };
}

describe('WorkspaceShellList development script controls', () => {
  it('Manager Shell exposes saved scripts without mounting raw terminal controls', async () => {
    mocks.isCollaborator = true;
    mocks.terminals[WS] = [{ id: 'raw', name: 'Raw terminal' } as TerminalTab];
    mocks.scripts[WS] = [script('saved', 'Saved check', 'idle')];
    render(WorkspaceShellList, { props: { workspaceId: WS } });
    expect(screen.queryByText('Raw terminal')).toBeNull();
    expect(screen.getByText('Saved check')).toBeTruthy();
    await fireEvent.click(screen.getByText('Saved check'));
    expect(mocks.openUserTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'terminal', scriptId: 'saved' }),
    );
    expect(
      mocks.dispatch.mock.calls.some(([a]) => a.type === 'terminals/openTerminalOverlay'),
    ).toBe(false);
  });
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isCollaborator = false;
    mocks.homeView = null;
    mocks.remoteScriptsSupported = false;
    mocks.actionContext = 'admitted';
    mocks.scripts = {};
    mocks.operations = {};
    mocks.terminals = {};
    mocks.terminalStates = {};
    mocks.placements = {};
  });

  function terminalRow(id: string): HTMLElement {
    return document.querySelector(`[data-sidebar-shell-terminal="${id}"]`) as HTMLElement;
  }

  function scriptRow(id: string): HTMLElement {
    return document.querySelector(`[data-sidebar-shell-script="${id}"]`) as HTMLElement;
  }

  /** The row's default click target (the name button, not a surface action). */
  function defaultClickTarget(row: HTMLElement, name: string): HTMLElement {
    return within(row).getByRole('button', { name });
  }

  async function chooseSurface(row: HTMLElement, name: string) {
    await fireEvent.click(within(row).getByRole('button', { name: /^(Open in\.\.\.|Actions)$/ }));
    await fireEvent.click(await screen.findByRole('menuitem', { name }));
  }

  it('detects scripts for the current workspace when the scripts list is empty', async () => {
    const view = render(WorkspaceShellList, { props: { workspaceId: WS } });
    await view.rerender({ workspaceId: 'ws-b' });
    await fireEvent.click(screen.getByRole('button', { name: 'Detect Scripts' }));

    expect(mocks.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'scripts/detectScriptDefinitionsRequested',
        payload: ['ws-b', expect.objectContaining({ resourceId: 'local-detection' })],
      }),
    );
  });

  describe('panel default', () => {
    it.each([undefined, 'overlay', 'panel'] as const)(
      'opens a terminal in a panel regardless of saved placement %s',
      async (placement) => {
        mocks.terminals[WS] = [{ id: 'terminal-1', name: 'Build shell', workspaceId: WS }];
        if (placement) mocks.placements[WS] = { 'terminal-1': placement };
        render(WorkspaceShellList, { props: { workspaceId: WS } });
        await fireEvent.click(defaultClickTarget(terminalRow('terminal-1'), 'Build shell'));
        expect(mocks.openUserTab).toHaveBeenCalledExactlyOnceWith({
          type: 'terminal',
          title: 'Build shell',
          terminalId: 'terminal-1',
          workspaceId: WS,
          closable: true,
        });
        expect(mocks.dispatch).toHaveBeenCalledWith({
          type: 'terminals/setPlacement',
          payload: [WS, 'terminal-1', 'panel'],
        });
        expect(mocks.dispatch).not.toHaveBeenCalledWith(
          expect.objectContaining({ type: 'terminals/open' }),
        );
      },
    );

    it('records the panel placement when a terminal is shown in a panel', async () => {
      mocks.terminals[WS] = [{ id: 'terminal-1', name: 'Build shell', workspaceId: WS }];
      render(WorkspaceShellList, { props: { workspaceId: WS } });

      await chooseSurface(terminalRow('terminal-1'), 'Show in a panel');

      expect(mocks.dispatch).toHaveBeenCalledWith({
        type: 'terminals/setPlacement',
        payload: [WS, 'terminal-1', 'panel'],
      });
    });

    it('lets the explicit bottom-bar action override a panel placement', async () => {
      mocks.terminals[WS] = [{ id: 'terminal-1', name: 'Build shell', workspaceId: WS }];
      mocks.placements[WS] = { 'terminal-1': 'panel' };
      render(WorkspaceShellList, { props: { workspaceId: WS } });

      await chooseSurface(terminalRow('terminal-1'), 'Show in bottom bar');

      expect(mocks.openUserTab).not.toHaveBeenCalled();
      expect(mocks.dispatch).toHaveBeenCalledWith({
        type: 'terminals/open',
        payload: [WS, 'terminal-1'],
      });
    });

    it.each(['idle', 'starting', 'running', 'exited', 'restarting'] as const)(
      'opens a %s script in a panel even after an overlay placement',
      async (status) => {
        mocks.scripts[WS] = [script('script-1', 'Dev server', status)];
        mocks.placements[WS] = { 'script-1': 'overlay' };
        render(WorkspaceShellList, { props: { workspaceId: WS } });
        await fireEvent.click(
          within(scriptRow('script-1')).getByRole('button', {
            name: /^(Running|Idle|Exited|Restarting) Dev server$/,
          }),
        );
        expect(mocks.openUserTab).toHaveBeenCalledExactlyOnceWith({
          type: 'terminal',
          title: 'Dev server',
          scriptId: 'script-1',
          workspaceId: WS,
          closable: true,
        });
        expect(mocks.dispatch).toHaveBeenCalledWith({
          type: 'terminals/setPlacement',
          payload: [WS, 'script-1', 'panel'],
        });
        expect(mocks.dispatch).not.toHaveBeenCalledWith(
          expect.objectContaining({ type: 'terminals/open' }),
        );
      },
    );

    it('keeps the explicit script bottom-bar action available', async () => {
      mocks.scripts[WS] = [script('script-1', 'Dev server', 'idle')];
      render(WorkspaceShellList, { props: { workspaceId: WS } });
      await chooseSurface(scriptRow('script-1'), 'Show in bottom bar');
      expect(mocks.dispatch.mock.calls.map(([action]) => action)).toEqual([
        { type: 'terminals/selectScript', payload: [WS, 'script-1'] },
        { type: 'terminals/open', payload: [WS] },
      ]);
      expect(mocks.openUserTab).not.toHaveBeenCalled();
    });

    it('records the panel placement when a script is shown in a panel', async () => {
      mocks.scripts[WS] = [script('script-1', 'Dev server', 'running')];
      render(WorkspaceShellList, { props: { workspaceId: WS } });

      await chooseSurface(scriptRow('script-1'), 'Show in a panel');

      expect(mocks.dispatch).toHaveBeenCalledWith({
        type: 'terminals/setPlacement',
        payload: [WS, 'script-1', 'panel'],
      });
    });
  });

  describe('script deletion', () => {
    async function openActions(id: string) {
      await fireEvent.click(within(scriptRow(id)).getByRole('button', { name: 'Actions' }));
    }

    it.each(['idle', 'running'] as const)(
      'confirms deletion of a %s script from its actions menu',
      async (status) => {
        mocks.scripts[WS] = [script('script-1', 'Dev server', status)];
        render(WorkspaceShellList, { props: { workspaceId: WS } });
        await openActions('script-1');
        await fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete script' }));
        expect(mocks.confirmScriptDeletion).toHaveBeenCalledExactlyOnceWith(
          WS,
          'script-1',
          expect.any(Function),
        );
        expect(mocks.confirmScriptDeletion.mock.calls[0][2]()).toBe(true);
      },
    );

    it('disables deletion while another script operation is pending', async () => {
      mocks.scripts[WS] = [script('script-1', 'Dev server', 'running')];
      mocks.operations[WS] = { 'script-1': { action: 'stop', pending: true } };
      render(WorkspaceShellList, { props: { workspaceId: WS } });
      await openActions('script-1');
      expect(
        (await screen.findByRole('menuitem', { name: 'Delete script' })).getAttribute(
          'aria-disabled',
        ),
      ).toBe('true');
    });

    it('hides deletion without workspace management authority', async () => {
      mocks.actionContext = null;
      mocks.scripts[WS] = [script('script-1', 'Dev server', 'idle')];
      render(WorkspaceShellList, { props: { workspaceId: WS } });
      await openActions('script-1');
      await screen.findByRole('menuitem', { name: 'Show in a panel' });
      expect(screen.queryByRole('menuitem', { name: 'Delete script' })).toBeNull();
    });
  });

  it('opens script output without exposing history or cleanup controls', async () => {
    mocks.scripts[WS] = [script('saved', 'Saved build', 'idle')];
    render(WorkspaceShellList, { props: { workspaceId: WS } });
    await fireEvent.click(screen.getByRole('button', { name: 'Idle Saved build' }));
    expect(mocks.openUserTab).toHaveBeenCalledWith(expect.objectContaining({ scriptId: 'saved' }));
    expect(screen.queryByRole('button', { name: /History and cleanup/ })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens the selected terminal in a panel and closes its bottom overlay', async () => {
    mocks.terminals[WS] = [{ id: 'terminal-1', name: 'Build shell', workspaceId: WS }];
    mocks.terminalStates[WS] = {
      isOpen: true,
      activeTerminalId: 'terminal-1',
      selectedScriptId: null,
    };
    render(WorkspaceShellList, { props: { workspaceId: WS } });

    const row = document.querySelector('[data-sidebar-shell-terminal="terminal-1"]') as HTMLElement;
    await chooseSurface(row, 'Show in a panel');

    expect(mocks.getPanelLayoutManager).toHaveBeenCalledWith(WS);
    expect(mocks.openUserTab).toHaveBeenCalledWith({
      type: 'terminal',
      title: 'Build shell',
      terminalId: 'terminal-1',
      workspaceId: WS,
      closable: true,
    });
    expect(mocks.dispatch).toHaveBeenCalledWith({
      type: 'terminals/close',
      payload: [WS],
    });
  });

  it('keeps an unrelated bottom overlay open when opening a terminal panel', async () => {
    mocks.terminals[WS] = [{ id: 'terminal-1', name: 'Build shell', workspaceId: WS }];
    mocks.terminalStates[WS] = {
      isOpen: true,
      activeTerminalId: 'terminal-1',
      selectedScriptId: 'script-2',
    };
    render(WorkspaceShellList, { props: { workspaceId: WS } });

    const row = document.querySelector('[data-sidebar-shell-terminal="terminal-1"]') as HTMLElement;
    await chooseSurface(row, 'Show in a panel');

    expect(mocks.openUserTab).toHaveBeenCalledWith(
      expect.objectContaining({ terminalId: 'terminal-1' }),
    );
    expect(mocks.dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'terminals/close' }),
    );
  });

  it('opens the selected script in a panel and closes its bottom overlay', async () => {
    mocks.scripts[WS] = [script('script-1', 'Dev server', 'running')];
    mocks.terminalStates[WS] = {
      isOpen: true,
      activeTerminalId: null,
      selectedScriptId: 'script-1',
    };
    render(WorkspaceShellList, { props: { workspaceId: WS } });

    const row = document.querySelector('[data-sidebar-shell-script="script-1"]') as HTMLElement;
    await chooseSurface(row, 'Show in a panel');

    expect(mocks.getPanelLayoutManager).toHaveBeenCalledWith(WS);
    expect(mocks.openUserTab).toHaveBeenCalledWith({
      type: 'terminal',
      title: 'Dev server',
      scriptId: 'script-1',
      workspaceId: WS,
      closable: true,
    });
    expect(mocks.dispatch).toHaveBeenCalledWith({
      type: 'terminals/close',
      payload: [WS],
    });
  });

  it('keeps an unrelated bottom overlay open when opening a script panel', async () => {
    mocks.scripts[WS] = [script('script-1', 'Dev server', 'running')];
    mocks.terminalStates[WS] = {
      isOpen: true,
      activeTerminalId: null,
      selectedScriptId: 'script-2',
    };
    render(WorkspaceShellList, { props: { workspaceId: WS } });

    const row = document.querySelector('[data-sidebar-shell-script="script-1"]') as HTMLElement;
    await chooseSurface(row, 'Show in a panel');

    expect(mocks.openUserTab).toHaveBeenCalledWith(
      expect.objectContaining({ scriptId: 'script-1' }),
    );
    expect(mocks.dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'terminals/close' }),
    );
  });

  it('orders live scripts first and exposes controls for each runtime state', () => {
    mocks.scripts[WS] = [
      script('idle', 'Compile', 'idle'),
      script('starting', 'App', 'starting'),
      script('running', 'Dev server', 'running'),
      script('exited', 'Build', 'exited'),
      script('restarting', 'Worker', 'restarting'),
    ];
    render(WorkspaceShellList, { props: { workspaceId: WS } });
    expect(
      Array.from(document.querySelectorAll('[data-sidebar-shell-script]'), (row) =>
        row.getAttribute('data-sidebar-shell-script'),
      ),
    ).toEqual(['starting', 'running', 'restarting', 'exited', 'idle']);
    for (const [id, name] of [
      ['starting', 'App'],
      ['running', 'Dev server'],
      ['restarting', 'Worker'],
    ]) {
      expect(within(scriptRow(id)).getByRole('button', { name: 'Stop' })).toBeTruthy();
      expect(within(scriptRow(id)).queryByRole('button', { name: `Start ${name}` })).toBeNull();
    }
    for (const [id, name] of [
      ['idle', 'Compile'],
      ['exited', 'Build'],
    ]) {
      expect(within(scriptRow(id)).getByRole('button', { name: `Start ${name}` })).toBeTruthy();
      expect(within(scriptRow(id)).queryByRole('button', { name: 'Stop' })).toBeNull();
    }
  });

  it('orders autoStart scripts first, then live scripts, then by name', () => {
    mocks.scripts[WS] = [
      script('running', 'Dev server', 'running'),
      { ...script('auto-idle', 'Worker', 'idle'), mode: 'service', autoStart: true },
      script('idle', 'Compile', 'idle'),
      { ...script('auto-running', 'Api', 'running'), autoStart: true },
    ];
    render(WorkspaceShellList, { props: { workspaceId: WS } });
    expect(
      Array.from(document.querySelectorAll('[data-sidebar-shell-script]'), (row) =>
        row.getAttribute('data-sidebar-shell-script'),
      ),
    ).toEqual(['auto-running', 'auto-idle', 'running', 'idle']);
  });

  it.each([true, false])(
    'flips autoStart (currently %s) from the service row menu',
    async (autoStart) => {
      mocks.scripts[WS] = [{ ...script('dev', 'Dev server', 'running'), autoStart }];
      render(WorkspaceShellList, { props: { workspaceId: WS } });
      await fireEvent.click(within(scriptRow('dev')).getByRole('button', { name: 'Actions' }));
      const toggle = await screen.findByRole('menuitemcheckbox', { name: 'Start automatically' });
      expect(toggle.getAttribute('aria-checked')).toBe(String(autoStart));
      await fireEvent.click(toggle);
      expect(mocks.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'scripts/updateScriptDefinitionRequested',
          payload: [WS, 'dev', { autoStart: !autoStart }],
        }),
      );
    },
  );

  it('offers the autoStart toggle only on services the user can manage', async () => {
    mocks.scripts[WS] = [script('build', 'Build', 'idle'), script('dev', 'Dev server', 'running')];
    render(WorkspaceShellList, { props: { workspaceId: WS } });
    await fireEvent.click(within(scriptRow('build')).getByRole('button', { name: 'Actions' }));
    await screen.findByRole('menuitem', { name: 'Show in a panel' });
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Start automatically' })).toBeNull();
  });

  it('hides the autoStart toggle without workspace management authority', async () => {
    mocks.actionContext = null;
    mocks.scripts[WS] = [script('dev', 'Dev server', 'running')];
    render(WorkspaceShellList, { props: { workspaceId: WS } });
    await fireEvent.click(within(scriptRow('dev')).getByRole('button', { name: 'Actions' }));
    await screen.findByRole('menuitem', { name: 'Show in a panel' });
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Start automatically' })).toBeNull();
  });

  it('collapses each group independently and restores its row actions', async () => {
    mocks.terminals[WS] = [{ id: 'terminal-1', name: 'Build shell', workspaceId: WS }];
    mocks.scripts[WS] = [script('idle', 'Build', 'idle')];
    render(WorkspaceShellList, { props: { workspaceId: WS } });
    const terminals = screen.getByRole('button', { name: 'Terminals' });
    const scripts = screen.getByRole('button', { name: 'Development scripts' });
    await fireEvent.click(terminals);
    expect(terminals.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Build shell' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Start Build' }));
    expect(mocks.dispatch).toHaveBeenCalledWith({
      type: 'scripts/startScriptRequested',
      payload: [WS, 'idle'],
    });
    await fireEvent.click(scripts);
    expect(scripts.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Start Build' })).toBeNull();
    await fireEvent.click(terminals);
    await fireEvent.click(screen.getByRole('button', { name: 'Build shell' }));
    expect(mocks.openUserTab).toHaveBeenCalledWith(
      expect.objectContaining({ terminalId: 'terminal-1' }),
    );
  });

  it('dispatches start, stop, and restart without opening the script overlay', async () => {
    mocks.scripts[WS] = [script('idle', 'Build', 'idle'), script('running', 'Dev', 'running')];
    render(WorkspaceShellList, { props: { workspaceId: WS } });

    await fireEvent.click(screen.getByRole('button', { name: 'Start Build' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await chooseSurface(scriptRow('running'), 'Restart Dev');

    expect(mocks.dispatch.mock.calls.map(([action]) => action)).toEqual([
      { type: 'scripts/startScriptRequested', payload: [WS, 'idle'] },
      { type: 'scripts/stopScriptRequested', payload: [WS, 'running'] },
      { type: 'scripts/restartScriptRequested', payload: [WS, 'running'] },
    ]);
    expect(mocks.dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'terminals/open' }),
    );
  });

  it('disables Start and Restart with the home reason while the home is away', async () => {
    mocks.scripts[WS] = [script('idle', 'Build', 'idle'), script('running', 'Dev', 'running')];
    const home = (state: string) =>
      workspaceHomeView({
        home: { homeId: 'h-1', name: 'E2B · Team', state, since: '2026-11-16T02:00:00Z' },
      });
    mocks.homeView = home('starting');
    render(WorkspaceShellList, { props: { workspaceId: WS } });

    const start = screen.getByRole('button', { name: 'Start Build' }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    expect(document.getElementById(start.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      'Starting home…',
    );
    await fireEvent.click(within(scriptRow('running')).getByRole('button', { name: 'Actions' }));
    const restart = await screen.findByRole('menuitem', { name: 'Restart Dev' });
    expect(restart.getAttribute('aria-disabled') ?? restart.getAttribute('data-disabled')).not.toBe(
      null,
    );
    await fireEvent.click(start);
    expect(mocks.dispatch).not.toHaveBeenCalled();
    // Stop still reaches the script's own run.
    expect((screen.getByRole('button', { name: 'Stop' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('keeps Start enabled while the home is attached', () => {
    mocks.scripts[WS] = [script('idle', 'Build', 'idle')];
    mocks.homeView = workspaceHomeView({
      home: { homeId: 'h-1', name: 'Mac Studio', state: 'attached', since: '2026-11-16T02:00:00Z' },
    });
    render(WorkspaceShellList, { props: { workspaceId: WS } });
    expect(
      (screen.getByRole('button', { name: 'Start Build' }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it('keeps pending and failure state isolated by workspace', () => {
    mocks.scripts[WS] = [script('running', 'Dev', 'running')];
    mocks.operations[WS] = {
      running: { action: 'stop', pending: false, error: 'offline' },
    };
    render(WorkspaceShellList, { props: { workspaceId: WS } });

    expect(screen.getByRole('alert', { name: "Couldn't run Dev: offline" })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Stop' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(screen.queryByText('offline')).toBeNull();
  });

  it('keeps pending controls disabled, busy, and geometrically stable', async () => {
    mocks.scripts[WS] = [script('idle', 'Build', 'idle'), script('running', 'Dev', 'running')];
    mocks.operations[WS] = {
      idle: { action: 'start', pending: true },
      running: { action: 'restart', pending: true },
    };
    render(WorkspaceShellList, { props: { workspaceId: WS } });

    const start = screen.getByRole('button', { name: 'Start Build' }) as HTMLButtonElement;
    const stop = screen.getByRole('button', { name: 'Stop' }) as HTMLButtonElement;
    await fireEvent.click(within(scriptRow('running')).getByRole('button', { name: 'Actions' }));
    const restart = await screen.findByRole('menuitem', { name: 'Restart Dev' });
    expect(start.disabled).toBe(true);
    expect(start.getAttribute('aria-busy')).toBe('true');
    expect(stop.disabled).toBe(true);
    expect(stop.getAttribute('aria-busy')).toBe('true');
    expect(restart.getAttribute('aria-disabled')).toBe('true');
    expect(restart.getAttribute('aria-busy')).toBe('true');
    expect(within(start).getByRole('status')).toBeTruthy();
    expect(within(stop).getByRole('status')).toBeTruthy();
  });

  describe('remote machine runs', () => {
    beforeEach(() => {
      mocks.remoteScriptsSupported = true;
    });

    it('lists remote machine runs under their script, sorts them above idle scripts, and drives panel/overlay/stop actions', async () => {
      const remoteScript: ScriptWithState = {
        ...script('keeper', 'Sleepytroll Keeper', 'idle'),
        mode: 'service',
        machineRuns: [
          {
            remoteAgentId: 'agent-mac',
            nodeId: 'node-mac',
            runtime: { status: 'running', restartCount: 0, pid: 16608 },
          },
          {
            remoteAgentId: 'agent-lost',
            nodeId: 'node-mac',
            runtime: {
              status: 'exited',
              exitCode: -1,
              restartCount: 0,
              error: 'remote-script-lost: the machine disconnected',
            },
          },
        ],
      };
      mocks.scripts[WS] = [script('alpha', 'Alpha Build', 'idle'), remoteScript];
      const { container } = render(WorkspaceShellList, { props: { workspaceId: WS } });

      const scriptIds = Array.from(
        container.querySelectorAll<HTMLElement>('[data-sidebar-shell-script]'),
      ).map((el) => el.dataset.sidebarShellScript);
      expect(scriptIds).toEqual(['keeper', 'alpha']);

      const runningRow = container.querySelector<HTMLElement>(
        '[data-sidebar-shell-machine-run="keeper:agent-mac"]',
      )!;
      expect(runningRow).not.toBeNull();
      expect(runningRow.dataset.live).toBe('true');
      expect(runningRow.textContent).toContain('Mac mini');
      expect(runningRow.textContent).toContain('Running');

      // Clicking the machine run opens it directly in a panel tab with its remoteAgentId.
      await fireEvent.click(within(runningRow).getByText('Mac mini'));
      expect(mocks.openUserTab).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'terminal',
          scriptId: 'keeper',
          remoteAgentId: 'agent-mac',
          title: 'Sleepytroll Keeper',
        }),
      );
      expect(mocks.dispatch).toHaveBeenCalledWith({
        type: 'panelLayout/setScriptTabRun',
        payload: [WS, 'keeper', 'agent-mac'],
      });

      mocks.dispatch.mockClear();
      await fireEvent.click(within(runningRow).getByRole('button', { name: 'Stop' }));
      expect(mocks.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'scripts/machineRunOperationRequested',
          payload: expect.arrayContaining([WS, 'keeper', 'agent-mac', 'stop']),
        }),
      );

      mocks.dispatch.mockClear();
      await fireEvent.click(within(runningRow).getByRole('button', { name: 'Actions' }));
      await fireEvent.click(await screen.findByRole('menuitem', { name: 'Show in bottom bar' }));
      expect(mocks.dispatch).toHaveBeenCalledWith({
        type: 'terminals/selectScript',
        payload: [WS, 'keeper', 'agent-mac'],
      });
      expect(mocks.dispatch).toHaveBeenCalledWith({
        type: 'terminals/open',
        payload: [WS],
      });

      const lostRow = container.querySelector<HTMLElement>(
        '[data-sidebar-shell-machine-run="keeper:agent-lost"]',
      )!;
      expect(lostRow.dataset.machineRunStatus).toBe('lost');
      mocks.dispatch.mockClear();
      await fireEvent.click(within(lostRow).getByRole('button', { name: 'Remove run' }));
      expect(mocks.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'scripts/machineRunOperationRequested',
          payload: expect.arrayContaining([WS, 'keeper', 'agent-lost', 'stop']),
        }),
      );
    });

    it('hides machine runs on older backends without remoteScripts capability', () => {
      mocks.remoteScriptsSupported = false;
      mocks.scripts[WS] = [
        {
          ...script('keeper', 'Sleepytroll Keeper', 'idle'),
          machineRuns: [
            {
              remoteAgentId: 'agent-mac',
              nodeId: 'node-mac',
              runtime: { status: 'running', restartCount: 0 },
            },
          ],
        },
      ];
      const { container } = render(WorkspaceShellList, { props: { workspaceId: WS } });
      expect(container.querySelector('[data-sidebar-shell-machine-run]')).toBeNull();
    });
  });
});
