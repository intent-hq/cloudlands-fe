/**
 * A script opened as its own tab shows remote agents' runs of it
 * (`remoteScripts: 1`), as the bottom bar does: the panel menu picks the run,
 * the tab shows the picked run's machine, status and output, and the run
 * travels with the script to the bottom bar.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$store/renderer/slices/workspace/workspace-selectors', async (importOriginal) => {
  const { store } = await import('$store/renderer/store');
  return {
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace/workspace-selectors')
    >()),
    selectWorkspaceActionContext: store.createSelector(() => 'admitted'),
    selectWorkspaceParticipationContext: store.createSelector(() => 'admitted'),
    selectWorkspaceSavedScriptContext: store.createSelector(() => 'admitted'),
    selectCanManageWorkspace: store.createSelector(() => true),
  };
});

const dispatch = vi.hoisted(() => vi.fn());
const mockState = vi.hoisted(() => ({
  scripts: { byWorkspaceId: {} as Record<string, any> },
  principal: { snapshot: { capabilities: { remoteScripts: 1 } } as any },
  remoteMachines: {
    machines: { 'node-mac': { id: 'node-mac', name: 'Mac Studio', state: 'connected' } },
  },
}));
vi.mock('$lib/components/patterns/confirm', () => ({ confirm: vi.fn().mockResolvedValue(true) }));
vi.mock('$lib/components/patterns/notify', () => ({ notify: { error: vi.fn() } }));
vi.mock('$lib/components/terminal/Terminal.svelte', async () => ({
  default: (await import('./mocks/MockTerminal.svelte')).default,
}));
vi.mock('$lib/components/terminal/ScriptOutputViewer.svelte', async () => ({
  default: (await import('./mocks/MockScriptOutputViewer.svelte')).default,
}));
vi.mock('$features/scripts/components/MachineRunOutput.svelte', async () => ({
  default: (await import('./mocks/MockMachineRunOutput.svelte')).default,
}));
vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  return createAppStoreMockModule({ dispatch, state: mockState });
});

import { tick } from 'svelte';
import { createCollection } from '@themislib/themis/utils/collections/collection-utils';
import { store } from '$store/renderer/store';
import { setScriptTabRun } from '$store/renderer/slices/panel-layout/panel-layout-slice';
import { selectScript } from '$store/renderer/slices/terminals/terminals-slice';
import TerminalTabTypeHeaderHarness from './mocks/TerminalTabTypeHeaderHarness.svelte';

(mockState as Record<string, unknown>).workspace = {
  workspaces: createCollection<{ id: string }, 'id'>('id'),
};

const running = {
  remoteAgentId: 'agent-remote',
  nodeId: 'node-mac',
  runtime: { status: 'running', restartCount: 0 },
};

function withScript(machineRuns: unknown[] = [running]) {
  mockState.scripts.byWorkspaceId = {
    'workspace-1': {
      scripts: {
        dev: {
          id: 'dev',
          name: 'dev server',
          createdAt: '2026-11-30',
          runtime: { status: 'idle', restartCount: 0 },
          machineRuns,
        },
      },
      operations: {},
    },
  };
}

/** Render the tab, then re-read the store once its workspace and script ids are set. */
async function renderTab(remoteAgentId?: string) {
  const view = render(TerminalTabTypeHeaderHarness, {
    activeTabId: 'terminal-tab-1',
    scriptId: 'dev',
    remoteAgentId,
  });
  await tick();
  (store as unknown as { emitState(): void }).emitState();
  await tick();
  return view;
}

async function openMenu() {
  await fireEvent.click(screen.getByRole('button', { name: 'Panel actions' }));
}

describe('script tab machine runs', () => {
  beforeEach(() => {
    dispatch.mockClear();
    mockState.principal.snapshot = { capabilities: { remoteScripts: 1 } };
    withScript();
  });
  afterEach(cleanup);

  it('shows the backend run until a remote run is picked from the panel menu', async () => {
    const { container } = await renderTab();
    expect(container.querySelector('[data-testid="mock-terminal"]')).not.toBeNull();
    expect(container.querySelector('[data-machine-run-output]')).toBeNull();

    await openMenu();
    const backend = await screen.findByRole('menuitemradio', { name: 'This backend' });
    expect(backend.getAttribute('aria-checked')).toBe('true');
    await fireEvent.click(screen.getByRole('menuitemradio', { name: 'Mac Studio' }));

    expect(dispatch).toHaveBeenCalledWith(setScriptTabRun('layout-1', 'dev', 'agent-remote'));
  });

  it("shows the picked run's machine, status and output", async () => {
    const { container } = await renderTab('agent-remote');
    expect(container.querySelector('[data-machine-run-output="agent-remote"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="mock-terminal"]')).toBeNull();
    expect(container.querySelector('[data-script-machine="label"]')?.textContent?.trim()).toBe(
      'On Mac Studio',
    );
    expect(container.querySelector('[data-machine-run-header-status]')?.textContent?.trim()).toBe(
      'Running',
    );

    await openMenu();
    expect(
      (await screen.findByRole('menuitemradio', { name: 'Mac Studio' })).getAttribute(
        'aria-checked',
      ),
    ).toBe('true');
    await fireEvent.click(screen.getByRole('menuitemradio', { name: 'This backend' }));
    expect(dispatch).toHaveBeenCalledWith(setScriptTabRun('layout-1', 'dev', null));
  });

  it('stops and restarts the picked run, not the backend run', async () => {
    await renderTab('agent-remote');
    await openMenu();
    await fireEvent.click(await screen.findByRole('menuitem', { name: 'Stop' }));
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'scripts/machineRunOperationRequested',
        payload: expect.arrayContaining(['workspace-1', 'dev', 'agent-remote', 'stop']),
      }),
    );
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'scripts/stopScriptRequested' }),
    );
  });

  it('falls back to the backend run and forgets the pick when the run is gone', async () => {
    const { container } = await renderTab('agent-removed');
    expect(container.querySelector('[data-testid="mock-terminal"]')).not.toBeNull();
    expect(container.querySelector('[data-machine-run-output]')).toBeNull();
    // Forgotten, so the agent running the script again later does not take the tab back.
    expect(dispatch).toHaveBeenCalledWith(setScriptTabRun('layout-1', 'dev', null));
  });

  it('keeps the pick while remote scripts are not known yet', async () => {
    mockState.principal.snapshot = null;
    await renderTab('agent-remote');
    expect(dispatch).not.toHaveBeenCalledWith(setScriptTabRun('layout-1', 'dev', null));
  });

  it('hands the picked run to the bottom bar', async () => {
    const { container } = await renderTab('agent-remote');
    await openMenu();
    await waitFor(() =>
      expect(container.querySelector('[data-move-to-bottom-bar]')).not.toBeNull(),
    );
    await fireEvent.click(container.querySelector<HTMLElement>('[data-move-to-bottom-bar]')!);
    expect(dispatch).toHaveBeenCalledWith(selectScript('workspace-1', 'dev', 'agent-remote'));
  });

  it.each([
    ['the script has no remote runs', () => withScript([])],
    ['the backend has no remote scripts', () => (mockState.principal.snapshot = null)],
  ])('offers no run choice when %s', async (_case, arrange) => {
    arrange();
    const { container } = await renderTab('agent-remote');
    expect(container.querySelector('[data-machine-run-output]')).toBeNull();
    await openMenu();
    await screen.findByRole('menuitem', { name: 'Delete script' });
    expect(screen.queryByRole('menuitemradio', { name: 'This backend' })).toBeNull();
  });
});
