/**
 * @vitest-environment jsdom
 *
 * WorkspaceSetupCard live clone progress: with a `progressId` and daemon
 * frames (workspaceCreateProgress slice, PROTOCOL §5.1/§6.5) the repo step
 * shows the stage label + monotonic percent + determinate ARIA bar; without a
 * progressId (ChatPanel usage, older daemons) or before the first frame
 * (sawFrame false) the card renders the static text exactly as before.
 */
import { render, screen, waitFor } from '@testing-library/svelte';
import { describe, expect, it, beforeEach, vi } from 'vitest';
import {
  beginWorkspaceCreateProgress,
  initialState,
  workspaceCreateProgressReceived,
  workspaceCreateProgressReducer,
} from '$store/renderer/slices/workspace-create-progress/workspace-create-progress-slice';
import type { WorkspaceCreateProgressState } from '$store/renderer/slices/workspace-create-progress/workspace-create-progress-types';
import type { Specialist } from '$lib/constants/specialists';
import { createCollection } from '@themislib/themis/utils/collections/collection-utils';
import { initialState as connectionsInitialState } from '$store/renderer/slices/connections/connections-slice';
import type { ConnectionRecord } from '$store/renderer/slices/connections/connections-types';
import { withBackendDaemonMode, withLegacyPrincipal } from '../../../test/fixtures/principal-state';

const PID = '22222222-2222-4222-8222-222222222222';

function createRegularBackendState() {
  return withLegacyPrincipal({ connections: connectionsInitialState });
}

const mockStore = vi.hoisted(() => ({
  sliceState: null as unknown,
  emitState: () => {},
  specialists: [] as unknown[],
  backendState: null as Record<string, unknown> | null,
}));

vi.mock('$store/renderer/slices/specialists/specialists-selectors', async (importOriginal) => {
  const { readable } = await import('svelte/store');
  const { createMockSelector } =
    await import('$store/renderer/utils/test-helpers/selector-runtime');
  return {
    ...(await importOriginal<
      typeof import('$store/renderer/slices/specialists/specialists-selectors')
    >()),
    selectSpecialists: createMockSelector(() => readable(mockStore.specialists)),
  };
});

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMock } = await import('$store/renderer/utils/test-helpers/store-mock');
  const appStore = createAppStoreMock({
    state: () => ({
      ...mockStore.backendState,
      workspaceCreateProgress: mockStore.sliceState,
    }),
  });
  mockStore.emitState = () => appStore.emitState();
  return { store: appStore, appStore };
});

vi.mock('$features/external-editors/components/OpenComboButton.svelte', async () => ({
  default: (await import('$features/layout/tab-types/__tests__/mocks/MockOpenComboButton.svelte'))
    .default,
}));

vi.mock('svelte-fa', async () => ({
  default: (
    await import('$lib/components/workspace/initializer/__tests__/mocks/MockComponent.svelte')
  ).default,
}));

vi.mock('$lib/components/patterns/notify', () => ({
  notify: { success: vi.fn(), error: vi.fn() },
}));

import WorkspaceSetupCard from '../messages/WorkspaceSetupCard.svelte';

function setSliceState(state: WorkspaceCreateProgressState) {
  mockStore.sliceState = state;
}

function dispatchToSlice(action: Parameters<typeof workspaceCreateProgressReducer>[1]) {
  setSliceState(
    workspaceCreateProgressReducer(mockStore.sliceState as WorkspaceCreateProgressState, action),
  );
  mockStore.emitState();
}

function renderCard(progressId?: string) {
  return render(WorkspaceSetupCard, {
    props: {
      repoName: 'my-repo',
      repoStatus: 'active' as const,
      branchStatus: 'active' as const,
      agentStatus: 'pending' as const,
      progressId,
    },
  });
}

describe('WorkspaceSetupCard specialist name resolution', () => {
  const catalogDeveloper: Specialist = {
    id: 'developer',
    name: 'Project Dev',
    description: 'Project override of the Developer',
    defaultBehaviorPrompt: '',
    source: 'project',
  };

  beforeEach(() => {
    setSliceState(initialState);
    mockStore.specialists = [];
    mockStore.backendState = createRegularBackendState();
  });

  function renderAgentStep(props: { specialistId?: string; specialistName?: string }) {
    return render(WorkspaceSetupCard, {
      props: {
        repoName: 'my-repo',
        repoStatus: 'done' as const,
        branchStatus: 'done' as const,
        agentStatus: 'done' as const,
        ...props,
      },
    });
  }

  it('shows the live-catalog name for the id even when a different specialistName is passed', () => {
    mockStore.specialists = [catalogDeveloper];
    const result = renderAgentStep({ specialistId: 'developer', specialistName: 'Renamed Agent' });
    expect(result.container.textContent).toContain('Project Dev');
    expect(result.container.textContent).not.toContain('Renamed Agent');
  });

  it('falls back to the bundled name when the catalog lacks the id', () => {
    const result = renderAgentStep({ specialistId: 'developer', specialistName: 'Renamed Agent' });
    expect(result.container.textContent).toContain('Developer');
    expect(result.container.textContent).not.toContain('Renamed Agent');
  });

  it('falls back to the specialistName prop when the id resolves nowhere', () => {
    const result = renderAgentStep({ specialistId: 'custom-unknown', specialistName: 'My Custom' });
    expect(result.container.textContent).toContain('My Custom');
  });
});

describe('WorkspaceSetupCard live clone progress', () => {
  beforeEach(() => {
    setSliceState(workspaceCreateProgressReducer(initialState, beginWorkspaceCreateProgress(PID)));
    mockStore.specialists = [];
    mockStore.backendState = createRegularBackendState();
  });

  it('renders the static repo step (no label/bar) without a progressId', () => {
    const result = renderCard(undefined);
    expect(result.container.textContent).toContain('Creating an isolated copy of');
    expect(screen.queryByTestId('setup-card-progress-label')).toBeNull();
    expect(screen.queryByTestId('setup-card-progress-bar')).toBeNull();
  });

  it('renders the static repo step until the first frame arrives (sawFrame false)', () => {
    const result = renderCard(PID);
    expect(result.container.textContent).toContain('Creating an isolated copy of');
    expect(screen.queryByTestId('setup-card-progress-bar')).toBeNull();
  });

  it('shows stage label + percent and an ARIA bar once frames arrive', async () => {
    const result = renderCard(PID);

    dispatchToSlice(
      workspaceCreateProgressReceived(PID, {
        phase: 'receiving',
        percent: 45,
        message: 'Receiving objects: 45%',
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId('setup-card-progress-label').textContent).toContain(
        'Cloning repository…',
      );
    });
    expect(screen.getByTestId('setup-card-progress-label').textContent).toContain('45%');
    const bar = screen.getByTestId('setup-card-progress-bar');
    expect(bar.getAttribute('style')).toContain('width: 45%');
    expect(bar.getAttribute('role')).toBe('progressbar');
    expect(bar.getAttribute('aria-valuemin')).toBe('0');
    expect(bar.getAttribute('aria-valuemax')).toBe('100');
    expect(bar.getAttribute('aria-valuenow')).toBe('45');
    // The live line replaces the static text on the repo step.
    expect(result.container.textContent).not.toContain('Creating an isolated copy of');
  });

  it('shows download size and rate while receiving, and hides them after', async () => {
    renderCard(PID);

    dispatchToSlice(
      workspaceCreateProgressReceived(PID, {
        phase: 'receiving',
        percent: 40,
        transfer: { receivedObjects: 1, totalObjects: 1000 },
      }),
    );
    await waitFor(() => {
      expect(screen.getByTestId('setup-card-progress-label').textContent).toContain('40%');
    });
    // No bytes yet: nothing to show.
    expect(screen.queryByTestId('setup-card-progress-transfer')).toBeNull();

    dispatchToSlice(
      workspaceCreateProgressReceived(PID, {
        phase: 'receiving',
        percent: 45,
        transfer: {
          receivedObjects: 500,
          totalObjects: 1000,
          receivedBytes: 120_000_000,
          bytesPerSecond: 1_000_000,
        },
      }),
    );
    await waitFor(() => {
      expect(screen.getByTestId('setup-card-progress-transfer').textContent).toBe(
        '120 MB · 1 MB/s',
      );
    });

    dispatchToSlice(workspaceCreateProgressReceived(PID, { phase: 'resolving', percent: 60 }));
    await waitFor(() => {
      expect(screen.getByTestId('setup-card-progress-label').textContent).toContain(
        'Resolving deltas…',
      );
    });
    expect(screen.queryByTestId('setup-card-progress-transfer')).toBeNull();
  });

  it('never moves percent or bar backwards on a lower late frame', async () => {
    renderCard(PID);

    dispatchToSlice(workspaceCreateProgressReceived(PID, { phase: 'receiving', percent: 60 }));
    await waitFor(() => {
      expect(screen.getByTestId('setup-card-progress-bar').getAttribute('style')).toContain(
        'width: 60%',
      );
    });

    dispatchToSlice(workspaceCreateProgressReceived(PID, { phase: 'resolving', percent: 50 }));
    await waitFor(() => {
      expect(screen.getByTestId('setup-card-progress-label').textContent).toContain(
        'Resolving deltas…',
      );
    });
    expect(screen.getByTestId('setup-card-progress-label').textContent).toContain('60%');
    const bar = screen.getByTestId('setup-card-progress-bar');
    expect(bar.getAttribute('style')).toContain('width: 60%');
    expect(bar.getAttribute('aria-valuenow')).toBe('60');
  });

  it('clamps an out-of-range daemon percent so text, bar, and ARIA agree at 100', async () => {
    renderCard(PID);

    dispatchToSlice(workspaceCreateProgressReceived(PID, { phase: 'receiving', percent: 150 }));
    await waitFor(() => {
      expect(screen.getByTestId('setup-card-progress-label').textContent).toContain('100%');
    });
    const bar = screen.getByTestId('setup-card-progress-bar');
    expect(bar.getAttribute('style')).toContain('width: 100%');
    expect(bar.getAttribute('aria-valuenow')).toBe('100');
  });
});

describe('WorkspaceSetupCard git vs plain-folder copy', () => {
  beforeEach(() => {
    setSliceState(initialState);
    mockStore.specialists = [];
    mockStore.backendState = createRegularBackendState();
  });

  function renderSteps(status: 'active' | 'done', plainFolder?: boolean) {
    return render(WorkspaceSetupCard, {
      props: {
        repoName: 'notes',
        repoPath: '/home/me/notes',
        branch: status === 'done' ? 'feature' : undefined,
        repoStatus: status,
        branchStatus: status,
        agentStatus: 'pending' as const,
        ...(plainFolder === undefined ? {} : { plainFolder }),
      },
    });
  }

  it('git: says an isolated copy and a branch are being created', () => {
    const text = renderSteps('active').container.textContent ?? '';
    expect(text).toContain('Creating an isolated copy of');
    expect(text).toContain('Creating a new branch');
  });

  it('plain folder: opens the folder with no copy or branch step while creating', () => {
    const text = renderSteps('active', true).container.textContent ?? '';
    expect(text).toContain('Opening');
    expect(text).not.toContain('isolated copy');
    expect(text).not.toMatch(/branch/i);
  });

  it('git: says an isolated copy and a branch were created', () => {
    const text = renderSteps('done').container.textContent ?? '';
    expect(text).toContain('We created an isolated copy of');
    expect(text).toMatch(/branch/i);
  });

  it('plain folder: says agents work directly in the folder with no copy, branch or undo', () => {
    renderSteps('done', true);
    const line = screen.getByTestId('setup-card-plain-folder').textContent ?? '';
    expect(line).toContain('Working directly in your folder');
    expect(line).toContain('no copy and no branch');
    expect(line).toContain('no undo');
    const text = document.body.textContent ?? '';
    expect(text).not.toContain('isolated copy');
    expect(text).not.toContain('Branch created');
    expect(text).not.toContain('new branch');
  });
});

describe('WorkspaceSetupCard orchestrator host path visibility', () => {
  const hostRepoPath = '/root/intent/repos/caepg-lp';
  const hostWorktreePath = '/root/intent/workspaces/vercel-build/caepg-lp';

  function setOrchestratorBackendState() {
    mockStore.backendState = withBackendDaemonMode(createRegularBackendState(), 'orchestrator');
  }

  beforeEach(() => {
    setSliceState(initialState);
    mockStore.specialists = [];
    mockStore.backendState = createRegularBackendState();
  });

  function renderReadyCard(overrides: Partial<Parameters<typeof WorkspaceSetupCard>[1]> = {}) {
    return render(WorkspaceSetupCard, {
      props: {
        repoName: 'caepg_lp',
        repoPath: hostRepoPath,
        worktreePath: hostWorktreePath,
        branch: 'vercel-build',
        baseRef: 'origin/main',
        repoStatus: 'done' as const,
        branchStatus: 'done' as const,
        agentStatus: 'done' as const,
        ...overrides,
      },
    });
  }

  it('regular backend shows the worktree open button and copyable original-folder button', () => {
    const result = renderReadyCard();
    const openBtn = screen.getByTestId('open-combo-button');
    expect(openBtn.getAttribute('data-file-path')).toBe(hostWorktreePath);
    expect(screen.getByRole('button', { name: 'caepg_lp' })).toBeTruthy();
    expect(result.container.textContent).toContain('We created an isolated copy of');
    expect(result.container.textContent).toContain('vercel-build');
  });

  it('orchestrator backend hides host paths, open button, and copyable repo path for isolated copy', () => {
    setOrchestratorBackendState();
    const result = renderReadyCard();
    const text = (result.container.textContent ?? '').replace(/\s+/g, ' ');
    expect(screen.queryByTestId('open-combo-button')).toBeNull();
    expect(screen.queryByRole('button', { name: 'caepg_lp' })).toBeNull();
    expect(text).toContain('We created an isolated copy of caepg_lp.');
    expect(text).not.toContain(hostWorktreePath);
    expect(text).not.toContain(hostRepoPath);
    expect(text).not.toContain(' at ');
    expect(text).toContain('vercel-build');
    expect(screen.getByRole('button', { name: /vercel-build/ })).toBeTruthy();
  });

  it('orchestrator backend hides copyable repo path while creating', () => {
    setOrchestratorBackendState();
    const result = renderReadyCard({
      repoStatus: 'active',
      branchStatus: 'active',
      agentStatus: 'pending',
    });
    const text = (result.container.textContent ?? '').replace(/\s+/g, ' ');
    expect(screen.queryByRole('button', { name: 'caepg_lp' })).toBeNull();
    expect(text).toContain('Creating an isolated copy of caepg_lp');
    expect(text).not.toContain(hostRepoPath);
  });

  it('orchestrator backend hides host path and open button for skip-isolation', () => {
    setOrchestratorBackendState();
    const result = renderReadyCard({ skipIsolation: true });
    const text = (result.container.textContent ?? '').replace(/\s+/g, ' ');
    expect(screen.queryByTestId('open-combo-button')).toBeNull();
    expect(text).toContain('Working directly on main.');
    expect(text).not.toContain(hostWorktreePath);
    expect(text).not.toContain(' at ');
  });

  it('orchestrator backend hides host path and open button for plain-folder', () => {
    setOrchestratorBackendState();
    renderReadyCard({ plainFolder: true });
    const line = (screen.getByTestId('setup-card-plain-folder').textContent ?? '').replace(
      /\s+/g,
      ' ',
    );
    expect(screen.queryByTestId('open-combo-button')).toBeNull();
    expect(line).toContain('Working directly in your folder caepg_lp.');
    expect(line).not.toContain(hostWorktreePath);
    expect(line).not.toContain(hostRepoPath);
  });

  it('keeps host path hidden during a transient null principal snapshot on a cloud connection', () => {
    const base = createRegularBackendState();
    mockStore.backendState = {
      ...base,
      connections: {
        ...base.connections,
        windowBackendId: 'cloud:tenant-1',
      },
      principal: {
        ...base.principal,
        status: 'loading' as const,
        snapshot: null,
      },
    };
    const result = renderReadyCard();
    const text = (result.container.textContent ?? '').replace(/\s+/g, ' ');
    expect(screen.queryByTestId('open-combo-button')).toBeNull();
    expect(screen.queryByRole('button', { name: 'caepg_lp' })).toBeNull();
    expect(text).toContain('We created an isolated copy of caepg_lp.');
    expect(text).not.toContain(hostWorktreePath);
  });

  it('keeps host path hidden during a transient null principal snapshot on a saved orchestrator connection', () => {
    const base = createRegularBackendState();
    mockStore.backendState = {
      ...base,
      connections: {
        ...base.connections,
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
      principal: {
        ...base.principal,
        status: 'loading' as const,
        snapshot: null,
      },
    };
    const result = renderReadyCard();
    const text = (result.container.textContent ?? '').replace(/\s+/g, ' ');
    expect(screen.queryByTestId('open-combo-button')).toBeNull();
    expect(screen.queryByRole('button', { name: 'caepg_lp' })).toBeNull();
    expect(text).toContain('We created an isolated copy of caepg_lp.');
    expect(text).not.toContain(hostWorktreePath);
  });
});
