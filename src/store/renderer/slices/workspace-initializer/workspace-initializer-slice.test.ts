import { hostExecutionConnectionChanged } from '../host-execution/host-execution-slice';
import { removeWorkspaceEntity } from '../workspace/workspace-slice';
import { getItem } from '@themislib/themis/utils/collections/collection-utils';
import { describe, expect, it } from 'vitest';
import {
  workspaceInitializerGitCheckRequested,
  workspaceInitializerGitCheckResolved,
  clearWorkspaceInitializerPendingGitHubPrefill,
  clearWorkspaceInitializerPendingLinearPrefill,
  DEFAULT_WORKSPACE_INITIALIZER_PARENT_PATH,
  hydrateWorkspaceInitializer,
  initialState,
  removeWorkspaceInitializerRemoteSetup,
  rememberWorkspaceInitializerRecentSpecialist,
  dismissWorkspaceInitializerRecentRepo,
  setCompactWorkspaceInitializerFormState,
  setWorkspaceInitializerAgentForRepo,
  setWorkspaceInitializerPendingGitHubPrefill,
  setWorkspaceInitializerPendingLinearPrefill,
  setWorkspaceInitializerBranchForRepo,
  setWorkspaceInitializerDefaultParentPath,
  setWorkspaceInitializerLastSelectedRepo,
  setWorkspaceInitializerLastSubmittedAgent,
  setWorkspaceInitializerOnboardingFormState,
  setWorkspaceInitializerRecentRepos,
  setWorkspaceInitializerRemoteSetups,
  upsertWorkspaceInitializerRemoteSetup,
  clearWorkspaceInitializationOutcome,
  workspaceBackgroundFirstMessageAttachmentRemoved,
  workspaceBackgroundFirstMessageDeliveryCleared,
  workspaceBackgroundFirstMessageDeliveryFailed,
  workspaceBackgroundFirstMessageDeliveryStarted,
  workspaceInitializationDetached,
  clearWorkspaceInitializationResume,
  workspaceInitializationFinished,
  workspaceInitializationPrepared,
  workspaceInitializationRequested,
  workspaceInitializationResumeRequested,
  workspaceInitializationResumeStored,
  workspaceInitializationSubmitted,
  workspaceInitializerDraftClearFinished,
  workspaceInitializerDraftClearRequested,
  workspaceInitializerDraftOwnerReleased,
  workspaceInitializerDraftRestoreFinished,
  workspaceInitializerDraftRestoreRequested,
  workspaceInitializerReducer,
} from './workspace-initializer-slice';

describe('workspaceInitializerReducer', () => {
  it('returns initial state', () => {
    expect(workspaceInitializerReducer(undefined, { type: '@@INIT' })).toEqual(initialState);
  });

  it('hydrates persisted initializer state', () => {
    const state = workspaceInitializerReducer(
      initialState,
      hydrateWorkspaceInitializer({
        compactFormState: { repoPath: '/repo', selectedModel: 'auggie:default' },
        onboardingFormState: {
          projectSelection: null,
          step: 'project',
          selectedModel: 'pi:claude',
          modelWasOverridden: true,
        },
        lastSelectedRepo: { path: '/repo', type: 'local' },
        branchByRepo: { '/repo': 'dev' },
        defaultParentPath: '~/Code',
        recentRepos: [{ path: '/repo', type: 'local', name: 'repo' }],
        remoteSetups: [
          {
            id: 'remote-1',
            name: 'Remote',
            host: 'host',
            port: 22,
            username: 'me',
            workspacePath: '/repo',
          },
        ],
        lastSubmittedAgent: { selectedSpecialist: null, selectedModel: 'auggie:default' },
      }),
    );

    expect(state.hydrated).toBe(true);
    expect(state.compactFormState?.repoPath).toBe('/repo');
    expect(state.onboardingFormState?.step).toBe('project');
    expect(state.onboardingFormState?.selectedModel).toBe('pi:claude');
    expect(state.onboardingFormState?.modelWasOverridden).toBe(true);
    expect(state.lastSelectedRepo?.path).toBe('/repo');
    expect(state.branchByRepo['/repo']).toBe('dev');
    expect(state.defaultParentPath).toBe('~/Code');
    expect(state.recentRepos.ids).toEqual(['/repo']);
    expect(state.remoteSetups.ids).toEqual(['remote-1']);
    expect(state.lastSubmittedAgent?.selectedModel).toBe('auggie:default');
  });

  it('hydrates last selected repo after mount without overwriting in-progress compact state', () => {
    const preHydrationState = workspaceInitializerReducer(
      initialState,
      setCompactWorkspaceInitializerFormState({ repoPath: '/typed-before-hydration' }),
    );

    const hydratedState = workspaceInitializerReducer(
      preHydrationState,
      hydrateWorkspaceInitializer({
        compactFormState: null,
        lastSelectedRepo: { path: '/persisted', type: 'local', isValidPath: true },
      }),
    );

    expect(hydratedState.hydrated).toBe(true);
    expect(hydratedState.compactFormState?.repoPath).toBe('/typed-before-hydration');
    expect(hydratedState.lastSelectedRepo?.path).toBe('/persisted');
  });

  it.each(['high', ''])(
    'keeps a pending effort edit %j with its model/provider through hydration',
    (effort) => {
      const current = {
        selectedModel: 'gpt-fixture',
        selectedProvider: 'codex',
        selectedReasoningEffort: effort,
      };
      const pending = workspaceInitializerReducer(
        initialState,
        setCompactWorkspaceInitializerFormState(current),
      );
      const hydrated = workspaceInitializerReducer(
        pending,
        hydrateWorkspaceInitializer({
          compactFormState: {
            selectedModel: 'old-model',
            selectedProvider: 'auggie',
            selectedReasoningEffort: 'low',
          },
        }),
      );
      expect(hydrated.compactFormState).toEqual(current);
    },
  );

  it('sets form state, repo selection, branch, default parent, and agent settings', () => {
    let state = workspaceInitializerReducer(
      initialState,
      setCompactWorkspaceInitializerFormState({ repoPath: '/repo' }),
    );
    state = workspaceInitializerReducer(
      state,
      setWorkspaceInitializerOnboardingFormState({ projectSelection: null, skipIsolation: true }),
    );
    state = workspaceInitializerReducer(
      state,
      setWorkspaceInitializerLastSelectedRepo({ path: '/repo', type: 'local', isValidPath: true }),
    );
    state = workspaceInitializerReducer(
      state,
      setWorkspaceInitializerBranchForRepo('/repo', 'feature'),
    );
    state = workspaceInitializerReducer(
      state,
      setWorkspaceInitializerDefaultParentPath('~/Projects'),
    );
    state = workspaceInitializerReducer(
      state,
      setWorkspaceInitializerLastSubmittedAgent({
        selectedSpecialist: 'builder',
        isTeamMode: false,
      }),
    );

    expect(state.compactFormState?.repoPath).toBe('/repo');
    expect(state.onboardingFormState?.skipIsolation).toBe(true);
    expect(state.lastSelectedRepo?.isValidPath).toBe(true);
    expect(state.branchByRepo['/repo']).toBe('feature');
    expect(state.defaultParentPath).toBe('~/Projects');
    expect(state.lastSubmittedAgent?.isTeamMode).toBe(false);
  });

  it('normalizes recent repos and remote setups', () => {
    const recentRepos = Array.from({ length: 12 }, (_, index) => ({
      path: index === 10 ? '' : `/repo-${index}`,
      type: 'local' as const,
      name: `repo-${index}`,
    }));
    let state = workspaceInitializerReducer(
      initialState,
      setWorkspaceInitializerRecentRepos(recentRepos),
    );
    expect(state.recentRepos.ids).toHaveLength(9);
    expect(state.recentRepos.ids).not.toContain('');

    state = workspaceInitializerReducer(
      state,
      setWorkspaceInitializerRemoteSetups([
        { id: 'one', name: 'One', host: 'h', port: 22, username: 'u', workspacePath: '/one' },
      ]),
    );
    state = workspaceInitializerReducer(
      state,
      upsertWorkspaceInitializerRemoteSetup({
        id: 'two',
        name: 'Two',
        host: 'h',
        port: 22,
        username: 'u',
        workspacePath: '/two',
      }),
    );
    expect(state.remoteSetups.ids).toEqual(['one', 'two']);

    state = workspaceInitializerReducer(state, removeWorkspaceInitializerRemoteSetup('one'));
    expect(state.remoteSetups.ids).toEqual(['two']);
  });

  it('dismisses only the matching recent entry and ignores stale source refreshes', () => {
    const repos = [
      { path: '/app', type: 'local' as const, name: 'app' },
      { path: '/other/app', type: 'local' as const, name: 'app' },
      { path: 'Owner/App', type: 'github' as const, name: 'App' },
    ];
    let state = workspaceInitializerReducer(
      initialState,
      setWorkspaceInitializerRecentRepos(repos),
    );
    state = workspaceInitializerReducer(state, dismissWorkspaceInitializerRecentRepo(repos[0]));
    state = workspaceInitializerReducer(state, dismissWorkspaceInitializerRecentRepo(repos[2]));
    expect(state.recentRepos.ids).toEqual(['/other/app']);
    expect(state.lastSelectedRepo).toBeNull();
    expect(state.dismissedRecentRepoKeys).toEqual({ 'local:/app': true, 'github:owner/app': true });
    state = workspaceInitializerReducer(
      state,
      setWorkspaceInitializerRecentRepos([
        ...repos,
        { path: 'owner/app', type: 'github', name: 'app' },
      ]),
    );
    expect(state.recentRepos.ids).toEqual(['/other/app']);
  });

  it('filters hydrated recents and keeps dismissals made while hydration was pending', () => {
    const repo = { path: '/app', type: 'local' as const, name: 'app' };
    const pending = workspaceInitializerReducer(
      initialState,
      dismissWorkspaceInitializerRecentRepo(repo),
    );
    const state = workspaceInitializerReducer(
      pending,
      hydrateWorkspaceInitializer({
        recentRepos: [repo, { path: 'Owner/App', type: 'github', name: 'App' }],
        dismissedRecentRepoKeys: { 'github:owner/app': true },
      }),
    );
    expect(state.recentRepos.ids).toEqual([]);
    expect(state.dismissedRecentRepoKeys).toEqual({ 'local:/app': true, 'github:owner/app': true });
    expect(
      workspaceInitializerReducer(
        initialState,
        hydrateWorkspaceInitializer({ recentRepos: [repo] }),
      ).recentRepos.ids,
    ).toEqual(['/app']);
  });

  it('applies dismissals before the recent repository limit', () => {
    const repos = Array.from({ length: 12 }, (_, i) => ({
      path: `/repo-${i}`,
      type: 'local' as const,
      name: `repo-${i}`,
    }));
    const state = workspaceInitializerReducer(
      workspaceInitializerReducer(initialState, dismissWorkspaceInitializerRecentRepo(repos[0])),
      setWorkspaceInitializerRecentRepos(repos),
    );
    expect(state.recentRepos.ids).toHaveLength(9);
    expect(state.recentRepos.ids).toContain('/repo-9');
    expect(state.recentRepos.ids).not.toContain('/repo-0');
  });

  it('keeps dismissals during partial hydration and ignores an empty dismissal', () => {
    let state = workspaceInitializerReducer(initialState, hydrateWorkspaceInitializer({}));
    state = workspaceInitializerReducer(
      state,
      dismissWorkspaceInitializerRecentRepo({ path: '/app', type: 'local' }),
    );
    state = workspaceInitializerReducer(state, hydrateWorkspaceInitializer({ branchByRepo: {} }));
    expect(state.dismissedRecentRepoKeys).toEqual({ 'local:/app': true });
    expect(
      workspaceInitializerReducer(
        state,
        dismissWorkspaceInitializerRecentRepo({ path: '', type: 'local' }),
      ),
    ).toBe(state);
  });

  it('keeps newer source refresh rows when older settings hydrate after a dismissal', () => {
    const app = { path: '/app', type: 'local' as const, name: 'app' };
    const newlyFound = { path: '/newly-found', type: 'local' as const, name: 'newly-found' };
    let state = workspaceInitializerReducer(
      initialState,
      setWorkspaceInitializerRecentRepos([app, newlyFound]),
    );
    state = workspaceInitializerReducer(state, dismissWorkspaceInitializerRecentRepo(app));
    state = workspaceInitializerReducer(state, hydrateWorkspaceInitializer({ recentRepos: [app] }));
    expect(state.recentRepos.ids).toEqual(['/newly-found']);
  });

  it('filters the full source refresh before limiting rows when dismissal settings arrive late', () => {
    const repos = Array.from({ length: 12 }, (_, i) => ({
      path: `/repo-${i}`,
      type: 'local' as const,
      name: `repo-${i}`,
    }));
    let state = workspaceInitializerReducer(
      initialState,
      setWorkspaceInitializerRecentRepos(repos),
    );
    state = workspaceInitializerReducer(state, dismissWorkspaceInitializerRecentRepo(repos[1]));
    state = workspaceInitializerReducer(
      state,
      hydrateWorkspaceInitializer({
        recentRepos: [repos[0]],
        dismissedRecentRepoKeys: { 'local:/repo-0': true },
      }),
    );
    expect(state.recentRepos.ids).toEqual(repos.slice(2, 11).map((repo) => repo.path));
  });

  it('keeps an empty source refresh authoritative over older persisted suggestions', () => {
    const state = workspaceInitializerReducer(
      workspaceInitializerReducer(initialState, setWorkspaceInitializerRecentRepos([])),
      hydrateWorkspaceInitializer({ recentRepos: [{ path: '/old', type: 'local', name: 'old' }] }),
    );
    expect(state.recentRepos.ids).toEqual([]);
  });

  it('falls back to the default parent for blank values and ignores empty branch repo keys', () => {
    let state = workspaceInitializerReducer(
      initialState,
      setWorkspaceInitializerDefaultParentPath(''),
    );
    expect(state.defaultParentPath).toBe(DEFAULT_WORKSPACE_INITIALIZER_PARENT_PATH);

    state = workspaceInitializerReducer(state, setWorkspaceInitializerBranchForRepo('', 'main'));
    expect(state.branchByRepo).toEqual({});
  });

  it('remembers the agent setup per repository and ignores an empty repo key', () => {
    const team = { isTeamMode: true, selectedSpecialist: 'spec-writer', selectedModel: 'opus' };
    const solo = { isTeamMode: false, selectedSpecialist: 'implementor', selectedModel: 'sonnet' };
    let state = workspaceInitializerReducer(
      initialState,
      setWorkspaceInitializerAgentForRepo('github:github.com/acme/app', team),
    );
    state = workspaceInitializerReducer(
      state,
      setWorkspaceInitializerAgentForRepo('local:/code/app', solo),
    );
    state = workspaceInitializerReducer(state, setWorkspaceInitializerAgentForRepo('', solo));
    expect(state.agentByRepo).toEqual({
      'github:github.com/acme/app': team,
      'local:/code/app': solo,
    });
    // The global last-used setup is a separate record.
    expect(state.lastSubmittedAgent).toBeNull();
  });

  it('records single-agent specialists as most recently used, skipping General and team mode', () => {
    let state = workspaceInitializerReducer(
      initialState,
      setWorkspaceInitializerLastSubmittedAgent({ selectedSpecialist: 'implementor' }),
    );
    state = workspaceInitializerReducer(
      state,
      setWorkspaceInitializerLastSubmittedAgent({ selectedSpecialist: 'spec-writer' }),
    );
    state = workspaceInitializerReducer(
      state,
      setWorkspaceInitializerLastSubmittedAgent({ selectedSpecialist: 'implementor' }),
    );
    expect(state.recentSpecialistIds).toEqual(['implementor', 'spec-writer']);

    for (const settings of [
      { selectedSpecialist: null },
      { isTeamMode: true, selectedSpecialist: 'coordinator' },
      null,
    ]) {
      state = workspaceInitializerReducer(
        state,
        setWorkspaceInitializerLastSubmittedAgent(settings),
      );
    }
    expect(state.recentSpecialistIds).toEqual(['implementor', 'spec-writer']);
  });

  it('keeps specialists used before hydration ahead of the persisted ones', () => {
    let state = workspaceInitializerReducer(
      initialState,
      setWorkspaceInitializerLastSubmittedAgent({ selectedSpecialist: 'reviewer' }),
    );
    state = workspaceInitializerReducer(
      state,
      hydrateWorkspaceInitializer({ recentSpecialistIds: ['implementor', 'reviewer'] }),
    );
    expect(state.recentSpecialistIds).toEqual(['reviewer', 'implementor']);
  });

  it('takes the persisted recent specialists as-is when re-hydrating an already hydrated slice', () => {
    let state = workspaceInitializerReducer(
      initialState,
      hydrateWorkspaceInitializer({ recentSpecialistIds: ['implementor', 'reviewer'] }),
    );
    state = workspaceInitializerReducer(
      state,
      hydrateWorkspaceInitializer({ recentSpecialistIds: ['reviewer', 'implementor'] }),
    );
    expect(state.recentSpecialistIds).toEqual(['reviewer', 'implementor']);
  });

  it('keeps the same recent specialists reference when General is submitted', () => {
    const state = workspaceInitializerReducer(
      initialState,
      setWorkspaceInitializerLastSubmittedAgent({ selectedSpecialist: 'implementor' }),
    );
    const next = workspaceInitializerReducer(
      state,
      setWorkspaceInitializerLastSubmittedAgent({ selectedSpecialist: null }),
    );
    expect(next.recentSpecialistIds).toBe(state.recentSpecialistIds);
  });

  it('records a specialist picked in the agent composer without touching the last submitted agent', () => {
    const submitted = workspaceInitializerReducer(
      initialState,
      setWorkspaceInitializerLastSubmittedAgent({ selectedSpecialist: 'implementor' }),
    );
    const state = workspaceInitializerReducer(
      submitted,
      rememberWorkspaceInitializerRecentSpecialist('reviewer'),
    );
    expect(state.recentSpecialistIds).toEqual(['reviewer', 'implementor']);
    expect(state.lastSubmittedAgent).toBe(submitted.lastSubmittedAgent);

    const repicked = workspaceInitializerReducer(
      state,
      rememberWorkspaceInitializerRecentSpecialist('implementor'),
    );
    expect(repicked.recentSpecialistIds).toEqual(['implementor', 'reviewer']);
  });

  it('ignores a General pick in the agent composer', () => {
    const state = workspaceInitializerReducer(
      initialState,
      rememberWorkspaceInitializerRecentSpecialist('reviewer'),
    );
    expect(
      workspaceInitializerReducer(state, rememberWorkspaceInitializerRecentSpecialist(null)),
    ).toBe(state);
  });

  it('keeps a per-repo setup written before hydration over the persisted one', () => {
    const persisted = { selectedModel: 'sonnet' };
    const fresh = { selectedModel: 'opus' };
    let state = workspaceInitializerReducer(
      initialState,
      setWorkspaceInitializerAgentForRepo('local:/a', fresh),
    );
    state = workspaceInitializerReducer(
      state,
      hydrateWorkspaceInitializer({
        agentByRepo: { 'local:/a': persisted, 'local:/b': persisted },
      }),
    );
    expect(state.agentByRepo).toEqual({ 'local:/a': fresh, 'local:/b': persisted });
  });

  it('sets and clears the pending GitHub prefill', () => {
    expect(initialState.pendingGitHubPrefill).toBeNull();

    const prefill = {
      owner: 'intent-hq',
      repo: 'monorepo',
      number: 123,
      kind: 'pr' as const,
      url: 'https://github.com/intent-hq/monorepo/pull/123',
    };
    let state = workspaceInitializerReducer(
      initialState,
      setWorkspaceInitializerPendingGitHubPrefill(prefill),
    );
    expect(state.pendingGitHubPrefill).toEqual(prefill);

    const issuePrefill = {
      owner: 'intent-hq',
      repo: 'intentd',
      number: 7,
      kind: 'issue' as const,
      url: 'https://github.com/intent-hq/intentd/issues/7',
    };
    state = workspaceInitializerReducer(
      state,
      setWorkspaceInitializerPendingGitHubPrefill(issuePrefill),
    );
    expect(state.pendingGitHubPrefill).toEqual(issuePrefill);

    state = workspaceInitializerReducer(state, clearWorkspaceInitializerPendingGitHubPrefill());
    expect(state.pendingGitHubPrefill).toBeNull();
  });

  it('does not persist a pending GitHub prefill across hydration', () => {
    const prefill = {
      owner: 'o',
      repo: 'r',
      number: 1,
      kind: 'issue' as const,
      url: 'https://github.com/o/r/issues/1',
    };
    const state = workspaceInitializerReducer(
      workspaceInitializerReducer(
        initialState,
        setWorkspaceInitializerPendingGitHubPrefill(prefill),
      ),
      hydrateWorkspaceInitializer({ compactFormState: null }),
    );
    // Hydration leaves the transient prefill untouched (it is never part of the persisted bag)
    expect(state.pendingGitHubPrefill).toEqual(prefill);
  });

  it('sets, clears, and preserves across hydration the pending Linear prefill', () => {
    expect(initialState.pendingLinearPrefill).toBeNull();

    const prefill = {
      workspace: 'acme',
      identifier: 'ENG-123',
      url: 'https://linear.app/acme/issue/ENG-123',
    };
    let state = workspaceInitializerReducer(
      initialState,
      setWorkspaceInitializerPendingLinearPrefill(prefill),
    );
    expect(state.pendingLinearPrefill).toEqual(prefill);

    state = workspaceInitializerReducer(
      state,
      hydrateWorkspaceInitializer({ compactFormState: null }),
    );
    expect(state.pendingLinearPrefill).toEqual(prefill);

    state = workspaceInitializerReducer(state, clearWorkspaceInitializerPendingLinearPrefill());
    expect(state.pendingLinearPrefill).toBeNull();
  });

  it('correlates workspace initialization outcomes and rejects stale completion', () => {
    const request = workspaceInitializationRequested(
      {
        entrypoint: 'compact',
        admission: 'host/member',
        agentTitle: 'General',
        stagedItems: [],
        lastSubmittedAgent: { selectedSpecialist: null },
      },
      { id: 'compact-form', resourceId: 'attempt-2' },
    );
    let state = workspaceInitializerReducer(initialState, request);
    expect(getItem(state.initializationOutcomes, 'compact-form')).toEqual({
      id: 'compact-form',
      resourceId: 'attempt-2',
      seq: request.seq,
      entrypoint: 'compact',
      status: 'pending',
    });

    state = workspaceInitializerReducer(
      state,
      workspaceInitializationFinished({
        id: 'compact-form',
        resourceId: 'attempt-1',
        seq: request.seq,
        entrypoint: 'compact',
        status: 'success',
        workspaceId: 'stale',
      }),
    );
    expect(getItem(state.initializationOutcomes, 'compact-form')?.status).toBe('pending');

    state = workspaceInitializerReducer(
      state,
      workspaceInitializationFinished({
        id: 'compact-form',
        resourceId: 'attempt-2',
        seq: request.seq,
        entrypoint: 'compact',
        status: 'success',
        workspaceId: 'workspace-1',
      }),
    );
    expect(getItem(state.initializationOutcomes, 'compact-form')).toMatchObject({
      status: 'success',
      workspaceId: 'workspace-1',
    });
  });

  it('clears only the requested workspace initialization sequence', () => {
    const request = workspaceInitializationRequested(
      {
        entrypoint: 'onboarding',
        admission: 'host/member',
        agentTitle: 'General',
        stagedItems: [],
        lastSubmittedAgent: {},
      },
      { id: 'onboarding', resourceId: 'attempt' },
    );
    const pending = workspaceInitializerReducer(initialState, request);
    expect(
      workspaceInitializerReducer(
        pending,
        clearWorkspaceInitializationOutcome('onboarding', request.seq + 1),
      ),
    ).toBe(pending);
    expect(
      workspaceInitializerReducer(
        pending,
        clearWorkspaceInitializationOutcome('onboarding', request.seq),
      ).initializationOutcomes.ids,
    ).toEqual([]);
  });

  it('marks only a matching pending outcome detached and still cancels it on connection change', () => {
    const consumer = { id: 'compact-detach', resourceId: 'attempt-1' };
    const submitted = workspaceInitializationSubmitted(
      { entrypoint: 'compact', admission: 'host/member' } as Parameters<
        typeof workspaceInitializationSubmitted
      >[0],
      consumer,
    );
    const pending = workspaceInitializerReducer(initialState, submitted);
    expect(
      workspaceInitializerReducer(
        pending,
        workspaceInitializationDetached(consumer.id, submitted.seq + 1),
      ),
    ).toBe(pending);

    const detached = workspaceInitializerReducer(
      pending,
      workspaceInitializationDetached(consumer.id, submitted.seq),
    );
    expect(getItem(detached.initializationOutcomes, consumer.id)).toMatchObject({
      seq: submitted.seq,
      status: 'pending',
      detached: true,
    });

    const reset = workspaceInitializerReducer(
      detached,
      hostExecutionConnectionChanged('replacement'),
    );
    expect(getItem(reset.initializationOutcomes, consumer.id)).toMatchObject({
      seq: submitted.seq,
      status: 'cancelled',
      error: 'initialization-cancelled',
    });
  });

  it('correlates submitted preparation and retained resume state', () => {
    const consumer = { id: 'compact-form', resourceId: 'attempt-3' };
    const retained = {
      id: consumer.id,
      request: {
        entrypoint: 'compact' as const,
        admission: 'host/member',
        agentTitle: 'General',
        stagedItems: [],
        lastSubmittedAgent: {},
      },
    };
    let state = workspaceInitializerReducer(
      initialState,
      workspaceInitializationResumeStored(retained),
    );
    expect(getItem(state.initializationResumes, consumer.id)).toEqual(retained);

    const submitted = workspaceInitializationSubmitted(
      { entrypoint: 'compact', admission: 'host/member' } as Parameters<
        typeof workspaceInitializationSubmitted
      >[0],
      consumer,
    );
    state = workspaceInitializerReducer(state, submitted);
    expect(getItem(state.initializationResumes, consumer.id)).toBeUndefined();
    expect(getItem(state.initializationOutcomes, consumer.id)).toEqual({
      ...consumer,
      seq: submitted.seq,
      entrypoint: 'compact',
      status: 'pending',
    });

    state = workspaceInitializerReducer(
      state,
      workspaceInitializationPrepared(consumer.id, submitted.seq, {
        pull: true,
        specialistId: 'developer',
      }),
    );
    expect(getItem(state.initializationOutcomes, consumer.id)?.prepared).toEqual({
      pull: true,
      specialistId: 'developer',
    });

    state = workspaceInitializerReducer(state, workspaceInitializationResumeStored(retained));
    const resume = workspaceInitializationResumeRequested(
      { entrypoint: 'compact', admission: 'host/member', stagedItems: [] },
      consumer,
    );
    state = workspaceInitializerReducer(state, resume);
    expect(getItem(state.initializationResumes, consumer.id)).toEqual(retained);
    expect(getItem(state.initializationOutcomes, consumer.id)).toMatchObject({
      seq: resume.seq,
      status: 'pending',
    });
    state = workspaceInitializerReducer(state, clearWorkspaceInitializationResume(consumer.id));
    expect(getItem(state.initializationResumes, consumer.id)).toBeUndefined();
  });

  it('correlates draft restore completion and releases only the active request', () => {
    let state = workspaceInitializerReducer(
      initialState,
      workspaceInitializerDraftRestoreRequested('compact', 'restore-2', 'legacy-key'),
    );
    state = workspaceInitializerReducer(
      state,
      workspaceInitializerDraftRestoreFinished('compact', 'restore-1', 'restored', 'stale', []),
    );
    expect(getItem(state.draftRestores, 'compact')?.status).toBe('pending');

    state = workspaceInitializerReducer(
      state,
      workspaceInitializerDraftRestoreFinished('compact', 'restore-2', 'restored', 'saved', []),
    );
    expect(getItem(state.draftRestores, 'compact')).toMatchObject({
      requestId: 'restore-2',
      status: 'restored',
      text: 'saved',
    });
    expect(
      workspaceInitializerReducer(
        state,
        workspaceInitializerDraftOwnerReleased('compact', 'restore-1'),
      ).draftRestores,
    ).toEqual(state.draftRestores);
    expect(
      workspaceInitializerReducer(
        state,
        workspaceInitializerDraftOwnerReleased('compact', 'restore-2'),
      ).draftRestores.ids,
    ).toEqual([]);
  });

  it('correlates draft clear completion and rejects stale results', () => {
    let state = workspaceInitializerReducer(
      initialState,
      workspaceInitializerDraftClearRequested('onboarding', 'clear-2', 'restore-2'),
    );
    state = workspaceInitializerReducer(
      state,
      workspaceInitializerDraftClearFinished('onboarding', 'clear-1', 'success'),
    );
    expect(getItem(state.draftClears, 'onboarding')?.status).toBe('pending');

    state = workspaceInitializerReducer(
      state,
      workspaceInitializerDraftClearFinished('onboarding', 'clear-2', 'failure'),
    );
    expect(getItem(state.draftClears, 'onboarding')).toEqual({
      id: 'onboarding',
      requestId: 'clear-2',
      ownerRequestId: 'restore-2',
      status: 'failure',
    });
  });

  it("keeps a replacement owner's clear outcome when an older owner releases", () => {
    let state = workspaceInitializerReducer(
      initialState,
      workspaceInitializerDraftClearRequested('compact', 'clear-new', 'restore-new'),
    );
    state = workspaceInitializerReducer(
      state,
      workspaceInitializerDraftClearFinished('compact', 'clear-new', 'success'),
    );

    state = workspaceInitializerReducer(
      state,
      workspaceInitializerDraftOwnerReleased('compact', 'restore-old'),
    );
    expect(getItem(state.draftClears, 'compact')).toMatchObject({
      requestId: 'clear-new',
      ownerRequestId: 'restore-new',
      status: 'success',
    });

    state = workspaceInitializerReducer(
      state,
      workspaceInitializerDraftOwnerReleased('compact', 'restore-new'),
    );
    expect(getItem(state.draftClears, 'compact')).toBeUndefined();
  });
});

it('keeps Git probe results transient and clears them for a fresh request', () => {
  const requested = workspaceInitializerReducer(
    initialState,
    workspaceInitializerGitCheckRequested(),
  );
  expect(requested.gitCheckRequest).toBe(1);
  expect(requested.gitCheck).toBeNull();
  const resolved = workspaceInitializerReducer(
    requested,
    workspaceInitializerGitCheckResolved('host-A/member', false),
  );
  expect(resolved.gitCheck).toEqual({ context: 'host-A/member', available: false });
  const next = workspaceInitializerReducer(resolved, workspaceInitializerGitCheckRequested());
  expect(next.gitCheckRequest).toBe(2);
  expect(next.gitCheck).toBeNull();
});

it('renews the Git check and cancels pending initialization on host execution reset', () => {
  const requested = workspaceInitializerReducer(
    initialState,
    workspaceInitializerGitCheckRequested(),
  );
  const initialization = workspaceInitializationRequested(
    {
      entrypoint: 'compact',
      admission: 'host-A/member',
      agentTitle: 'General',
      stagedItems: [],
      lastSubmittedAgent: { selectedSpecialist: null },
    },
    { id: 'compact-form', resourceId: 'attempt-1' },
  );
  const changed = workspaceInitializerReducer(
    workspaceInitializerReducer(requested, initialization),
    hostExecutionConnectionChanged('host-B'),
  );
  expect(changed.gitCheckRequest).toBe(2);
  expect(changed.gitCheck).toBeNull();
  expect(getItem(changed.initializationOutcomes, 'compact-form')).toMatchObject({
    resourceId: 'attempt-1',
    seq: initialization.seq,
    status: 'cancelled',
    error: 'initialization-cancelled',
  });
  expect(
    workspaceInitializerReducer(initialState, hostExecutionConnectionChanged('host-B'))
      .gitCheckRequest,
  ).toBe(0);
});

describe('backgroundFirstMessageDeliveries', () => {
  const baseDelivery = {
    workspaceId: 'ws-bg-1',
    agentId: 'agent-bg-1',
    admission: 'host-A/member',
    status: 'sending' as const,
    heldMessage: {
      content: 'please inspect this file',
      imageBlocks: [{ type: 'image' as const, data: 'abc', mimeType: 'image/png' }],
      contextReferences: [],
    },
    stagedItems: [
      {
        id: 'file-1',
        type: 'file' as const,
        label: 'notes.txt',
        sourcePath: '/tmp/notes.txt',
        placementStatus: 'failed' as const,
        placementIdempotencyKey: 'key-1',
        placementError: 'file missing',
      },
    ],
  };

  it('tracks start, failure with retained placement identities, attachment removal, and clear', () => {
    let state = workspaceInitializerReducer(
      initialState,
      workspaceBackgroundFirstMessageDeliveryStarted(baseDelivery),
    );
    expect(getItem(state.backgroundFirstMessageDeliveries, 'ws-bg-1')?.status).toBe('sending');

    const retryImageBlocks = [
      { type: 'image' as const, attachmentId: 'att-img-1', mimeType: 'image/png' },
    ];
    state = workspaceInitializerReducer(
      state,
      workspaceBackgroundFirstMessageDeliveryFailed({
        workspaceId: 'ws-bg-1',
        stage: 'first-message',
        error: 'timeout',
        stagedItems: baseDelivery.stagedItems,
        retryImageBlocks,
      }),
    );
    expect(getItem(state.backgroundFirstMessageDeliveries, 'ws-bg-1')).toMatchObject({
      status: 'failed',
      stage: 'first-message',
      error: 'timeout',
      retryImageBlocks,
    });

    // Removing the failed file keeps the record because prompt + image remain.
    state = workspaceInitializerReducer(
      state,
      workspaceBackgroundFirstMessageAttachmentRemoved('ws-bg-1', 'file-1'),
    );
    expect(getItem(state.backgroundFirstMessageDeliveries, 'ws-bg-1')?.stagedItems).toEqual([]);

    state = workspaceInitializerReducer(
      state,
      workspaceBackgroundFirstMessageDeliveryCleared('ws-bg-1'),
    );
    expect(getItem(state.backgroundFirstMessageDeliveries, 'ws-bg-1')).toBeUndefined();
  });

  it('drops the record when removing the last attachment leaves an empty payload', () => {
    let state = workspaceInitializerReducer(
      initialState,
      workspaceBackgroundFirstMessageDeliveryStarted({
        ...baseDelivery,
        status: 'failed',
        stage: 'attachments',
        heldMessage: { content: '   ', imageBlocks: [], contextReferences: [] },
      }),
    );
    state = workspaceInitializerReducer(
      state,
      workspaceBackgroundFirstMessageAttachmentRemoved('ws-bg-1', 'file-1'),
    );
    expect(getItem(state.backgroundFirstMessageDeliveries, 'ws-bg-1')).toBeUndefined();
  });

  it('clears background deliveries when the workspace is removed or the host connection changes', () => {
    const started = workspaceInitializerReducer(
      initialState,
      workspaceBackgroundFirstMessageDeliveryStarted(baseDelivery),
    );
    expect(
      getItem(
        workspaceInitializerReducer(started, removeWorkspaceEntity('ws-bg-1'))
          .backgroundFirstMessageDeliveries,
        'ws-bg-1',
      ),
    ).toBeUndefined();
    expect(
      getItem(
        workspaceInitializerReducer(started, hostExecutionConnectionChanged('host-B'))
          .backgroundFirstMessageDeliveries,
        'ws-bg-1',
      ),
    ).toBeUndefined();
  });
});
