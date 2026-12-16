import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startOnSubmitted } from '$features/remote-machines/start-on';
import { take } from 'typed-redux-saga';

const mocks = vi.hoisted(() => ({
  redeem: vi.fn(),
  send: vi.fn(),
  resolveOnboardingModel: vi.fn(),
  validateRepoPath: vi.fn(),
  importSession: vi.fn(),
}));
vi.mock('$features/session-import/importable-sessions.client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  importSession: mocks.importSession,
}));
vi.mock('$lib/utils/workspace-validation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/utils/workspace-validation')>();
  mocks.validateRepoPath.mockImplementation(actual.validateRepoPath);
  return { ...actual, validateRepoPath: mocks.validateRepoPath };
});
vi.mock('$lib/components/workspace/initializer/staged-attachments', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  redeemStagedAttachments: mocks.redeem,
  sendHeldFirstMessage: mocks.send,
}));
vi.mock('$features/onboarding/utils/resolve-onboarding-model', () => ({
  resolveOnboardingModel: mocks.resolveOnboardingModel,
}));
vi.mock('$lib/components/patterns/notify', () => ({
  notify: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

import { appClient } from '$lib/client';
import { notify } from '$lib/components/patterns/notify';
import { m } from '$shared/paraglide/messages.js';
import { remoteMachinesLoaded } from '$features/remote-machines/remote-machines-slice';
import { registerWorkspaceInitializationPreparation } from '$lib/components/workspace/initializer/workspace-initialization-preparation';
import {
  chooseDefaultSetupScript,
  getLastUsedSetupScript,
  probeIdentityKey,
  REPO_CONFIG_SCRIPT_NAME,
} from '$features/setup-scripts';
import { WorkspaceId } from '$shared/types/branded-ids';
import { store as appStore } from '$store/renderer/store';
import { startRootStoreLifecycle } from '$store/renderer/root-store-lifecycle';
import { connectionsListReceived } from '$store/renderer/slices/connections/connections-slice';
import { guestSessionsListReceived } from '$store/renderer/slices/guest-sessions/guest-sessions-slice';
import { selectPrincipalActionContext } from '$store/renderer/slices/principal/principal-selectors';
import { principalContextChanged } from '$store/renderer/slices/principal/principal-slice';
import {
  bootstrapNewWorkspaceLayout,
  resolveNewWorkspaceInitialAgent,
} from '$store/renderer/slices/panel-layout/panel-layout-slice';
import {
  openWorkspaceTab,
  restoreWorkspaceTab,
} from '$store/renderer/slices/tab-state/tab-state-slice';
import {
  goToStep,
  resetOnboarding,
  setOnboardingWorkspaceId,
} from '$store/renderer/slices/onboarding/onboarding-slice';
import { setHasCompletedProviderSetup } from '$store/renderer/slices/user-preferences/user-preferences-slice';
import { setInitialAgentId } from '$store/renderer/slices/workspace-agents/workspace-agents-slice';
import { hydrateWorkspaceNavigation } from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
import { setWorkspaceEntity } from '$store/renderer/slices/workspace/workspace-slice';
import { workspaceClient } from '$store/renderer/slices/workspace/utils/workspace.client';
import { selectProviderDisplayName } from '$store/renderer/slices/provider-catalog/provider-catalog-selectors';
import { workspaceStorageManager } from '$store/renderer/slices/workspace/utils/workspace-storage-manager';
import { admitLegacyPrincipal } from '../../../../../test/fixtures/principal-state';
import { createMockWorkspace } from '../../../../../test/factories/workspace.factory';
import {
  selectWorkspaceBackgroundFirstMessageDelivery,
  selectWorkspaceInitializationOutcomeForConsumer,
} from '../workspace-initializer-selectors';
import {
  clearWorkspaceInitializationOutcome,
  setCompactWorkspaceInitializerFormState,
  setWorkspaceInitializerLastSelectedRepo,
  workspaceBackgroundFirstMessageDeliveryStarted,
  workspaceBackgroundFirstMessageRetryRequested,
  workspaceInitializationDetached,
  workspaceInitializationRequested,
  workspaceInitializationResumeRequested,
  workspaceInitializationSubmitted,
  workspaceInitializerDraftClearRequested,
} from '../workspace-initializer-slice';
import type {
  CompactWorkspaceInitializationSubmission,
  OnboardingWorkspaceInitializationSubmission,
  WorkspaceInitializationRequest,
  WorkspaceInitializationStagedItem,
} from '../workspace-initializer-types';
import { workspaceInitializerSaga } from './workspace-initializer-saga';

const consumer = { id: 'compact-1', resourceId: 'resource-1' };
const staged: WorkspaceInitializationStagedItem[] = [
  { id: 'file-1', type: 'file', label: 'a.txt', sourcePath: '/tmp/a.txt' },
];
const placed = [{ ...staged[0], attachmentId: 'att-1', placementStatus: 'placed' as const }];
const failed = [{ ...staged[0], placementStatus: 'failed' as const, placementError: 'gone' }];
const workspace = createMockWorkspace({ id: WorkspaceId('ws-1'), worktreePath: '/wt/ws-1' });
const agentSettings = { selectedModel: 'sonnet' };

interface RecordedAction {
  type: string;
  payload?: unknown;
}

let recorded: RecordedAction[];
let stops: Array<() => void>;
let create: ReturnType<typeof vi.spyOn>;
let pull: ReturnType<typeof vi.spyOn>;
let clearState: ReturnType<typeof vi.spyOn>;

function request(overrides: Partial<WorkspaceInitializationRequest> = {}) {
  return {
    entrypoint: 'compact',
    admission: selectPrincipalActionContext.select(appStore.state) as string,
    createRequest: { title: 'Work', repositoryPath: '/repo', branch: 'main' },
    agentTitle: 'Agent',
    stagedItems: staged,
    heldMessage: { content: 'hello', imageBlocks: [], contextReferences: [] },
    lastSubmittedAgent: agentSettings,
    ...overrides,
  } satisfies WorkspaceInitializationRequest;
}

function compactSubmission(
  overrides: Partial<CompactWorkspaceInitializationSubmission> = {},
): CompactWorkspaceInitializationSubmission {
  return {
    entrypoint: 'compact',
    admission: selectPrincipalActionContext.select(appStore.state) as string,
    prompt: 'hello',
    contextMentions: [],
    fileMentions: [],
    runtimeReferences: [],
    stagedItems: [],
    setupScript: '',
    setupScriptName: '',
    setupScriptNameSource: 'named',
    repoConfigScript: null,
    repoConfigScriptRepo: null,
    branchBehind: 0,
    pullEnabled: false,
    skipIsolation: false,
    selectedPrNumber: null,
    draft: { ownerId: 'compact-owner', restoreRequestId: 'restore-1', clear: true },
    repoType: 'remote',
    repoPath: '/remote/repo',
    githubUrl: '',
    branch: 'main',
    isNewRepo: false,
    isValidPath: true,
    scope: '',
    prefillTitle: 'Work',
    remoteSetup: {
      id: 'remote-1',
      name: 'Remote',
      host: 'example.test',
      port: 22,
      username: 'dev',
      workspacePath: '/remote/repo',
    },
    checkoutFormId: 'checkout-1',
    repositoryCheckout: null,
    checkoutContextUrl: null,
    checkoutInstanceBaseUrl: null,
    selectedPRBranch: '',
    selectedPRTargetBranch: '',
    agent: {
      selectedSpecialist: null,
      selectedModel: 'sonnet',
      modelWasOverridden: true,
      selectedProvider: 'claude-code',
      isTeamMode: false,
    },
    setupScriptExplicit: false,
    repoConfigError: false,
    repoConfigUnavailable: false,
    setupScriptProbeKey: null,
    setupScriptRepoKey: null,
    formPersistence: false,
    ...overrides,
  };
}

function onboardingSubmission(
  overrides: Partial<OnboardingWorkspaceInitializationSubmission> = {},
): OnboardingWorkspaceInitializationSubmission {
  return {
    entrypoint: 'onboarding',
    admission: selectPrincipalActionContext.select(appStore.state) as string,
    prompt: 'hello onboarding',
    contextMentions: [],
    fileMentions: [],
    runtimeReferences: [],
    stagedItems: [],
    setupScript: '',
    setupScriptName: '',
    setupScriptNameSource: 'named',
    repoConfigScript: null,
    repoConfigScriptRepo: null,
    branchBehind: 0,
    pullEnabled: false,
    skipIsolation: false,
    selectedPrNumber: null,
    draft: { ownerId: 'onboarding-owner', restoreRequestId: 'restore-2', clear: true },
    project: { type: 'local', repoPath: '/repo', branch: 'main' },
    treatAsNewRepo: false,
    effectiveBranch: 'main',
    selectedModel: 'sonnet',
    selectedProvider: 'claude-code',
    modelWasOverridden: true,
    ...overrides,
  };
}

const outcome = () =>
  selectWorkspaceInitializationOutcomeForConsumer.select(appStore.state, consumer.id);
const types = () => recorded.map((action) => action.type);
const installationActionTypes = [
  bootstrapNewWorkspaceLayout.type,
  setWorkspaceEntity.type,
  setInitialAgentId.type,
  hydrateWorkspaceNavigation.type,
  openWorkspaceTab.type,
];
const created = { ok: true, data: { workspace, initialAgent: { id: 'agent-1' } } } as const;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.clearAllMocks();
  recorded = [];
  const dispose = startRootStoreLifecycle(appStore, { startSagas: () => [] });
  appStore.dispatch(
    connectionsListReceived({ connections: [], activeId: 'local', windowBackendId: 'local' }),
  );
  appStore.dispatch(guestSessionsListReceived({ sessions: [], openIds: [], connectedIds: [] }));
  admitLegacyPrincipal();
  pull = vi.spyOn(appClient.git, 'pull').mockResolvedValue({ success: true });
  create = vi.spyOn(workspaceClient, 'create').mockResolvedValue(created);
  clearState = vi.spyOn(workspaceStorageManager, 'clearState').mockImplementation(() => {});
  mocks.redeem.mockReset();
  mocks.send.mockReset();
  mocks.redeem.mockResolvedValue({ items: placed, fileBlocks: [{ id: 'block' }], failedCount: 0 });
  mocks.send.mockResolvedValue({ sent: true });
  mocks.resolveOnboardingModel.mockResolvedValue({
    provider: 'claude-code',
    model: 'sonnet',
    behaviorPrompt: undefined,
    specialistId: 'developer',
    specialistName: 'Developer',
  });
  const recorder = appStore.runSaga(function* () {
    while (true) {
      recorded.push(
        (yield* take([
          setWorkspaceEntity,
          setInitialAgentId,
          bootstrapNewWorkspaceLayout,
          resolveNewWorkspaceInitialAgent,
          hydrateWorkspaceNavigation,
          openWorkspaceTab,
          restoreWorkspaceTab,
        ])) as RecordedAction,
      );
    }
  });
  stops = [recorder, appStore.runSaga(workspaceInitializerSaga), dispose];
});
afterEach(() => {
  for (const stop of stops) stop();
  vi.restoreAllMocks();
});

describe('workspaceInitializerSaga (registered production owner, reducer-backed store)', () => {
  it.each([
    {
      provider: 'GitHub',
      submission: () => {
        const repoPath = '/clones/app';
        const githubUrl = 'https://github.com/acme/app';
        const setupScriptProbeKey = probeIdentityKey({
          path: repoPath,
          type: 'github',
          githubUrl,
          branch: 'main',
        });
        return {
          value: compactSubmission({
            repoType: 'github',
            repoPath,
            githubUrl,
            branch: 'main',
            remoteSetup: null,
            setupScript: 'echo from main',
            setupScriptName: REPO_CONFIG_SCRIPT_NAME,
            setupScriptNameSource: 'repo-config',
            repoConfigScript: 'echo from main',
            repoConfigScriptRepo: setupScriptProbeKey,
            setupScriptProbeKey,
            setupScriptRepoKey: repoPath,
          }),
          repoPath,
          githubUrl,
        };
      },
    },
    {
      provider: 'GitLab',
      submission: () => {
        const instanceBaseUrl = 'https://git.example.test/Forge';
        const projectPath = 'acme/app';
        const branch = 'main';
        const commitSha = 'a'.repeat(40);
        const checkoutId = 'checkout-1';
        const revision = 'account-1';
        const repoPath = JSON.stringify(['gitlab', instanceBaseUrl, projectPath]);
        const setupScriptProbeKey = probeIdentityKey({
          path: '/unused/checkout/path',
          type: 'gitlab',
          branch,
          gitlab: { instanceBaseUrl, projectPath, checkoutId, revision, commitSha },
        });
        return {
          value: compactSubmission({
            repoType: 'gitlab',
            repoPath: '/unused/checkout/path',
            remoteSetup: null,
            repositoryCheckout: {
              checkoutId,
              revision,
              projectPath,
              branch,
              commitSha,
              mode: 'direct',
            },
            setupScript: 'echo from main',
            setupScriptName: REPO_CONFIG_SCRIPT_NAME,
            setupScriptNameSource: 'repo-config',
            repoConfigScript: 'echo from main',
            repoConfigScriptRepo: setupScriptProbeKey,
            setupScriptProbeKey,
            setupScriptRepoKey: repoPath,
          }),
          repoPath,
          githubUrl: undefined,
        };
      },
    },
  ])(
    'does not persist an untouched $provider repo-config script for a later branch',
    async ({ submission }) => {
      const { value, repoPath, githubUrl } = submission();
      const action = workspaceInitializationSubmitted(value, consumer);
      appStore.dispatch(action);

      await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
      expect(create.mock.calls[0]?.[0]).toMatchObject({ setupScript: undefined });
      const lastUsed = getLastUsedSetupScript(repoPath, githubUrl);
      expect(lastUsed).toBeUndefined();
      expect(
        chooseDefaultSetupScript({
          repoConfigScript: null,
          lastUsed,
          genericTemplate: { name: 'Generic', content: 'echo generic' },
        }),
      ).toEqual({ name: 'Generic', content: 'echo generic', source: 'named' });
    },
  );

  it('keeps onboarding repo-config comparison keyed to the project path', async () => {
    const action = workspaceInitializationSubmitted(
      onboardingSubmission({
        setupScript: 'echo from project config',
        setupScriptName: REPO_CONFIG_SCRIPT_NAME,
        setupScriptNameSource: 'repo-config',
        repoConfigScript: 'echo from project config',
        repoConfigScriptRepo: '/repo',
      }),
      { id: 'onboarding-1', resourceId: 'resource-onboarding' },
    );
    appStore.dispatch(action);

    await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
    expect(create.mock.calls[0]?.[0]).toMatchObject({ setupScript: undefined });
    expect(getLastUsedSetupScript('/repo')).toBeUndefined();
  });

  it('persists an intentional compact setup-script override under the repository key', async () => {
    const repoPath = '/clones/app';
    const githubUrl = 'https://github.com/acme/app';
    const setupScriptProbeKey = probeIdentityKey({
      path: repoPath,
      type: 'github',
      githubUrl,
      branch: 'main',
    });
    const action = workspaceInitializationSubmitted(
      compactSubmission({
        repoType: 'github',
        repoPath,
        githubUrl,
        branch: 'main',
        remoteSetup: null,
        setupScript: 'echo user override',
        setupScriptName: 'My override',
        setupScriptNameSource: 'named',
        repoConfigScript: 'echo from main',
        repoConfigScriptRepo: setupScriptProbeKey,
        setupScriptProbeKey,
        setupScriptRepoKey: repoPath,
      }),
      consumer,
    );
    appStore.dispatch(action);

    await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
    expect(create.mock.calls[0]?.[0]).toMatchObject({ setupScript: 'echo user override' });
    expect(getLastUsedSetupScript(repoPath, githubUrl)).toEqual({
      name: 'My override',
      content: 'echo user override',
      nameSource: 'named',
    });
  });

  describe('workspace lineage', () => {
    const local = {
      repoType: 'local' as const,
      repoPath: '/repo',
      remoteSetup: null,
    };
    beforeEach(() => {
      mocks.validateRepoPath.mockResolvedValueOnce({ valid: true, isNewRepo: false });
    });

    it('sends the parent chip as parentWorkspaceId when the daemon supports lineage', async () => {
      admitLegacyPrincipal('owner', { workspaceLineage: 1 });
      const action = workspaceInitializationSubmitted(
        compactSubmission({ ...local, parentWorkspaceId: 'parent-1' }),
        consumer,
      );
      appStore.dispatch(action);

      await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
      expect(create.mock.calls[0]?.[0]).toMatchObject({
        repositoryPath: '/repo',
        baseRef: 'main',
        parentWorkspaceId: 'parent-1',
      });
    });

    it('carries the parent on a plain-folder create too', async () => {
      admitLegacyPrincipal('owner', { workspaceLineage: 1 });
      const action = workspaceInitializationSubmitted(
        compactSubmission({ ...local, plainFolder: 'existing', parentWorkspaceId: 'parent-1' }),
        consumer,
      );
      appStore.dispatch(action);

      await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
      expect(create.mock.calls[0]?.[0]).toMatchObject({
        plainFolder: true,
        parentWorkspaceId: 'parent-1',
      });
    });

    it.each([
      ['no parent chip', { workspaceLineage: 1 as const }, null],
      ['a blank parent', { workspaceLineage: 1 as const }, '  '],
      ['a daemon without lineage', {}, 'parent-1'],
    ])('omits parentWorkspaceId with %s', async (_label, capabilities, parentWorkspaceId) => {
      admitLegacyPrincipal('owner', capabilities);
      const action = workspaceInitializationSubmitted(
        compactSubmission({ ...local, parentWorkspaceId }),
        consumer,
      );
      appStore.dispatch(action);

      await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
      expect(create.mock.calls[0]?.[0]).not.toHaveProperty('parentWorkspaceId');
    });
  });

  it('prepares a compact submission and creates with the exact wire params', async () => {
    const action = workspaceInitializationSubmitted(compactSubmission(), consumer);
    appStore.dispatch(action);

    await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
    expect(create.mock.calls).toEqual([
      [
        {
          title: 'Work',
          repositoryPath: '/remote/repo',
          githubUrl: undefined,
          branch: undefined,
          baseRef: 'main',
          environmentConfig: {
            type: 'remote',
            ssh: {
              host: 'example.test',
              port: 22,
              user: 'dev',
              password: undefined,
              key_path: undefined,
              use_agent: undefined,
              transport: undefined,
              ws_url: undefined,
            },
            workspace_path: '/remote/repo',
          },
          isNewRepo: false,
          skipIsolation: undefined,
          contextLinks: undefined,
          setupScript: undefined,
          scope: undefined,
          initialAgent: {
            nameExplicitlySet: false,
            rememberSpecialist: true,
            model: 'sonnet',
            specialist: undefined,
            behaviorPrompt: undefined,
            prompt: 'hello',
            agentType: 'workspace',
            provider: 'claude-code',
            contextReferences: [
              {
                id: 'remote-1',
                name: 'Remote',
                host: 'example.test',
                port: 22,
                username: 'dev',
                workspacePath: '/remote/repo',
              },
            ],
            imageBlocks: undefined,
            metadata: {
              source: 'compact-initializer',
              isInitialAgent: true,
              specialist: undefined,
              provider: 'claude-code',
              workMode: 'single',
              createdAt: expect.any(String),
            },
          },
          progressId: action.payload.progressId,
        },
      ],
    ]);
    expect(outcome()).toMatchObject({
      seq: action.seq,
      entrypoint: 'compact',
      status: 'success',
      prepared: { pull: false },
    });
  });

  describe('Start On (remote initial agent)', () => {
    const remoteAgent = () => ({
      ...compactSubmission().agent,
      startOnMachineId: startOnSubmitted('node-mac', 'node-mac'),
    });
    beforeEach(() => {
      appStore.dispatch(
        remoteMachinesLoaded({
          supported: true,
          initialAgentPlacement: true,
          machines: [
            {
              id: 'node-mac',
              name: 'Mac mini',
              hosts: [],
              port: 7443,
              fingerprint: 'fp',
              state: 'connected',
              runningAgents: 0,
              addedAt: '2026-11-01T00:00:00Z',
            },
          ],
          localFingerprint: null,
          executorBackends: null,
        }),
      );
    });

    it('sends the placement and stays quiet when the agent runs on the machine', async () => {
      create.mockResolvedValue({
        ok: true,
        data: {
          workspace,
          initialAgent: {
            id: 'agent-1',
            nodeId: 'node-mac',
            placement: { target: 'remote', checkout: 'isolated' },
          },
        },
      } as never);
      const action = workspaceInitializationSubmitted(
        compactSubmission({ agent: remoteAgent() }),
        consumer,
      );
      appStore.dispatch(action);
      await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
      expect(create.mock.calls[0][0]).toMatchObject({
        initialAgent: { placement: { target: 'remote', checkout: 'isolated', nodeId: 'node-mac' } },
      });
      expect(notify.warning).not.toHaveBeenCalled();
    });

    it('warns when the backend started the agent somewhere else', async () => {
      const action = workspaceInitializationSubmitted(
        compactSubmission({ agent: remoteAgent() }),
        consumer,
      );
      appStore.dispatch(action);
      await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
      expect(notify.warning).toHaveBeenCalledWith(
        m.workspace_startOn_notOnMachine_warning({ machine: 'Mac mini' }),
      );
    });

    it('opens the created workspace and warns when its first agent could not start on the machine', async () => {
      create.mockResolvedValue({
        ok: false,
        error: 'initial agent launch failed',
        errorCode: 'launch-failed',
        launchFailure: { workspaceId: 'ws-1', agentId: 'agent-9', cause: 'provider exited' },
      } as never);
      const get = vi.spyOn(appClient.workspaces, 'get').mockResolvedValue(workspace);
      const action = workspaceInitializationSubmitted(
        compactSubmission({ agent: remoteAgent() }),
        consumer,
      );
      appStore.dispatch(action);
      await expect(action.promise).resolves.toMatchObject({
        workspaceId: 'ws-1',
        agentId: 'agent-9',
      });
      expect(get).toHaveBeenCalledWith('ws-1');
      expect(create).toHaveBeenCalledTimes(1);
      expect(recorded).toContainEqual(setWorkspaceEntity(workspace));
      expect(recorded).toContainEqual(openWorkspaceTab(workspace.id));
      expect(recorded).toContainEqual(setInitialAgentId(workspace.id, 'agent-9'));
      expect(notify.warning).toHaveBeenCalledWith(
        m.workspace_startOn_launchFailed_error({ machine: 'Mac mini', cause: 'provider exited' }),
      );
    });

    it('says plainly when the machine needs an update to prepare the checkout', async () => {
      create.mockResolvedValue({
        ok: false,
        error: 'initial agent launch failed',
        errorCode: 'launch-failed',
        launchFailure: {
          workspaceId: 'ws-1',
          agentId: 'agent-9',
          cause:
            'Update Intent on mac-mini to run agents for this workspace: it has submodules or a setup script. {"code":"machine-update-required","update":"machine","reason":"prepared-checkout"}',
        },
      } as never);
      vi.spyOn(appClient.workspaces, 'get').mockResolvedValue(workspace);
      const action = workspaceInitializationSubmitted(
        compactSubmission({ agent: remoteAgent() }),
        consumer,
      );
      appStore.dispatch(action);
      await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
      expect(notify.warning).toHaveBeenCalledWith(
        m.workspace_startOn_launchFailed_error({
          machine: 'Mac mini',
          cause:
            'Mac mini needs a newer version of Intent to run agents for this workspace, because the workspace has submodules or a setup script.',
        }),
      );
    });

    it.each([
      [
        'rejects',
        (get: ReturnType<typeof vi.spyOn>) => get.mockRejectedValueOnce(new Error('busy')),
      ],
      ['returns null', (get: ReturnType<typeof vi.spyOn>) => get.mockResolvedValueOnce(null)],
    ])(
      'keeps the created workspace when reading it %s, and a retry opens it without creating again',
      async (_case, failRead) => {
        create.mockResolvedValue({
          ok: false,
          error: 'initial agent launch failed',
          errorCode: 'launch-failed',
          launchFailure: { workspaceId: 'ws-1', agentId: 'agent-9', cause: 'provider exited' },
        } as never);
        const get = vi.spyOn(appClient.workspaces, 'get');
        failRead(get);
        get.mockResolvedValue(workspace);
        const action = workspaceInitializationSubmitted(
          compactSubmission({ agent: remoteAgent() }),
          consumer,
        );
        appStore.dispatch(action);
        await expect(action.promise).rejects.toThrow(
          m.workspace_startOn_launchFailed_error({ machine: 'Mac mini', cause: 'provider exited' }),
        );
        expect(outcome()).toMatchObject({
          status: 'failure',
          workspaceId: 'ws-1',
          agentId: 'agent-9',
          resumable: true,
        });
        expect(recorded).not.toContainEqual(setWorkspaceEntity(workspace));

        const resume = workspaceInitializationResumeRequested(
          {
            entrypoint: 'compact',
            admission: selectPrincipalActionContext.select(appStore.state) as string,
            stagedItems: [],
          },
          consumer,
        );
        appStore.dispatch(resume);
        await expect(resume.promise).resolves.toMatchObject({
          workspaceId: 'ws-1',
          agentId: 'agent-9',
        });
        expect(create).toHaveBeenCalledTimes(1);
        expect(get).toHaveBeenCalledTimes(2);
        expect(get).toHaveBeenLastCalledWith('ws-1');
        expect(recorded).toContainEqual(setWorkspaceEntity(workspace));
        expect(recorded).toContainEqual(setInitialAgentId(workspace.id, 'agent-9'));
        expect(recorded).toContainEqual(openWorkspaceTab(workspace.id));
        expect(outcome()).toMatchObject({ seq: resume.seq, status: 'success' });
      },
    );

    it('reports a start failure on the machine when the reply names no workspace', async () => {
      create.mockResolvedValue({
        ok: false,
        error: 'provider exited',
        errorCode: 'launch-failed',
      } as never);
      const action = workspaceInitializationSubmitted(
        compactSubmission({ agent: remoteAgent() }),
        consumer,
      );
      appStore.dispatch(action);
      await expect(action.promise).rejects.toThrow(
        m.workspace_startOn_launchFailed_error({ machine: 'Mac mini', cause: 'provider exited' }),
      );
    });

    it('sends no placement for the backend', async () => {
      const action = workspaceInitializationSubmitted(compactSubmission(), consumer);
      appStore.dispatch(action);
      await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
      expect(create.mock.calls[0][0].initialAgent).not.toHaveProperty('placement');
      expect(notify.warning).not.toHaveBeenCalled();
    });
  });

  it('prepares an onboarding submission and creates with the exact wire params', async () => {
    const onboardingConsumer = { id: 'onboarding-1', resourceId: 'resource-onboarding' };
    const action = workspaceInitializationSubmitted(onboardingSubmission(), onboardingConsumer);
    appStore.dispatch(action);

    await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
    expect(create.mock.calls).toEqual([
      [
        {
          title: '',
          repositoryPath: '/repo',
          githubUrl: undefined,
          baseRef: 'main',
          isNewRepo: false,
          skipIsolation: undefined,
          scope: undefined,
          setupScript: undefined,
          contextLinks: undefined,
          linearIssue: undefined,
          sentryIssue: undefined,
          initialAgent: {
            name: 'Developer',
            // The specialist's placeholder: the agent renames itself on its first turn.
            nameExplicitlySet: false,
            model: 'sonnet',
            prompt: 'hello onboarding',
            agentType: 'workspace',
            specialist: 'developer',
            behaviorPrompt: undefined,
            provider: 'claude-code',
            contextReferences: undefined,
            imageBlocks: undefined,
            metadata: {
              source: 'onboarding',
              isInitialAgent: true,
              specialist: 'developer',
            },
          },
          progressId: action.payload.progressId,
        },
      ],
    ]);
    expect(
      selectWorkspaceInitializationOutcomeForConsumer.select(appStore.state, onboardingConsumer.id),
    ).toMatchObject({
      seq: action.seq,
      entrypoint: 'onboarding',
      status: 'success',
      prepared: { pull: false, specialistId: 'developer', specialistName: 'Developer' },
    });
  });

  it('leaves the onboarding General agent unnamed so the daemon placeholder is used', async () => {
    mocks.resolveOnboardingModel.mockResolvedValueOnce({
      provider: 'claude-code',
      model: 'sonnet',
      behaviorPrompt: undefined,
      specialistId: undefined,
      specialistName: undefined,
    });
    const action = workspaceInitializationSubmitted(onboardingSubmission(), {
      id: 'onboarding-general',
      resourceId: 'resource-onboarding-general',
    });
    appStore.dispatch(action);

    await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
    const initialAgent = create.mock.calls[0]?.[0]?.initialAgent;
    expect(initialAgent).toMatchObject({ nameExplicitlySet: false });
    expect(initialAgent).not.toHaveProperty('name');
  });

  it('applies onboarding domain completion exactly once in the production owner', async () => {
    const completionActions: RecordedAction[] = [];
    stops.push(
      appStore.runSaga(function* () {
        while (true) {
          completionActions.push(
            (yield* take([
              resetOnboarding,
              setHasCompletedProviderSetup,
              setOnboardingWorkspaceId,
              goToStep,
            ])) as RecordedAction,
          );
        }
      }),
    );
    const onboardingConsumer = { id: 'onboarding-1', resourceId: 'resource-onboarding' };
    const action = workspaceInitializationSubmitted(onboardingSubmission(), onboardingConsumer);
    appStore.dispatch(action);

    await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
    await vi.waitFor(() => expect(completionActions).toHaveLength(4));
    expect(completionActions).toEqual([
      resetOnboarding(action.payload.submission.admission),
      setHasCompletedProviderSetup(true),
      setOnboardingWorkspaceId('ws-1'),
      goToStep('ready'),
    ]);
  });

  it('applies compact persisted completion exactly once in the production owner', async () => {
    const completionActions: RecordedAction[] = [];
    stops.push(
      appStore.runSaga(function* () {
        while (true) {
          completionActions.push(
            (yield* take([
              setWorkspaceInitializerLastSelectedRepo,
              setCompactWorkspaceInitializerFormState,
            ])) as RecordedAction,
          );
        }
      }),
    );
    const action = workspaceInitializationSubmitted(
      compactSubmission({
        repoType: 'local',
        repoPath: '/repo',
        remoteSetup: null,
        branch: 'main',
        isNewRepo: true,
        formPersistence: true,
      }),
      consumer,
    );
    appStore.dispatch(action);

    await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
    await vi.waitFor(() => expect(completionActions).toHaveLength(2));
    expect(completionActions.map(({ type }) => type)).toEqual([
      setWorkspaceInitializerLastSelectedRepo.type,
      setCompactWorkspaceInitializerFormState.type,
    ]);
  });

  it('resumes a retained submitted failure without pulling or creating again', async () => {
    mocks.redeem.mockResolvedValueOnce({ items: failed, fileBlocks: [], failedCount: 1 });
    const submission = onboardingSubmission({
      stagedItems: staged,
      prompt: 'held',
    });
    const action = workspaceInitializationSubmitted(submission, consumer);
    appStore.dispatch(action);
    await expect(action.promise).rejects.toThrow('attachment-placement-failed');
    expect(create).toHaveBeenCalledTimes(1);

    mocks.redeem.mockResolvedValueOnce({
      items: placed,
      fileBlocks: [{ id: 'block' }],
      failedCount: 0,
    });
    const resume = workspaceInitializationResumeRequested(
      {
        entrypoint: 'onboarding',
        admission: selectPrincipalActionContext.select(appStore.state) as string,
        stagedItems: failed,
      },
      consumer,
    );
    appStore.dispatch(resume);

    await expect(resume.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
    expect(pull).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);
    expect(mocks.redeem.mock.calls[1]?.slice(0, 2)).toEqual(['ws-1', failed]);
    expect(outcome()).toMatchObject({ seq: resume.seq, status: 'success' });
  });

  it.each([
    {
      name: 'admission changes',
      beforeResume: () => appStore.dispatch(principalContextChanged('replacement/backend/member')),
      input: () => ({
        entrypoint: 'compact' as const,
        admission: 'replacement/backend/member',
        stagedItems: failed,
      }),
    },
    {
      name: 'entrypoint changes',
      beforeResume: () => undefined,
      input: () => ({
        entrypoint: 'onboarding' as const,
        admission: selectPrincipalActionContext.select(appStore.state) as string,
        stagedItems: failed,
      }),
    },
  ])(
    'rejects a retained resume without side effects when $name',
    async ({ beforeResume, input }) => {
      mocks.redeem.mockResolvedValueOnce({ items: failed, fileBlocks: [], failedCount: 1 });
      const initial = workspaceInitializationRequested(request(), consumer);
      appStore.dispatch(initial);
      await expect(initial.promise).rejects.toThrow('attachment-placement-failed');
      expect(create).toHaveBeenCalledTimes(1);

      beforeResume();
      const resume = workspaceInitializationResumeRequested(input(), consumer);
      appStore.dispatch(resume);

      await expect(resume.promise).rejects.toThrow('initialization-cancelled');
      expect(create).toHaveBeenCalledTimes(1);
      expect(pull).not.toHaveBeenCalled();
      expect(mocks.redeem).toHaveBeenCalledTimes(1);
      expect(mocks.send).not.toHaveBeenCalled();
      expect(outcome()).toMatchObject({
        seq: resume.seq,
        entrypoint: resume.payload.input.entrypoint,
        status: 'cancelled',
        stage: 'attachments',
      });
    },
  );

  it('rejects a submitted form whose admission is already stale', async () => {
    const action = workspaceInitializationSubmitted(
      compactSubmission({ admission: 'stale/backend/member' }),
      consumer,
    );
    appStore.dispatch(action);

    await expect(action.promise).rejects.toThrow('initialization-cancelled');
    expect(pull).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(outcome()).toMatchObject({
      seq: action.seq,
      entrypoint: 'compact',
      status: 'cancelled',
      stage: 'prepare',
    });
  });

  it('cancels deferred preparation through production registration and settles the original action', async () => {
    const pendingPreparation = deferred<never>();
    const prepare = vi.fn(() => pendingPreparation.promise);
    const release = registerWorkspaceInitializationPreparation('deferred-preparation', prepare);
    const action = workspaceInitializationSubmitted(
      compactSubmission({ preparationId: 'deferred-preparation' }),
      consumer,
    );
    appStore.dispatch(action);
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));

    stops[1]();
    stops[1] = () => undefined;

    await expect(action.promise).rejects.toThrow('initialization-cancelled');
    expect(create).not.toHaveBeenCalled();
    expect(outcome()).toMatchObject({
      seq: action.seq,
      entrypoint: 'compact',
      status: 'cancelled',
      stage: 'prepare',
    });
    release();
  });

  it('settles deferred preparation when its form releases the correlated outcome', async () => {
    const pendingPreparation = deferred<never>();
    const prepare = vi.fn(() => pendingPreparation.promise);
    registerWorkspaceInitializationPreparation('released-preparation', prepare);
    const action = workspaceInitializationSubmitted(
      compactSubmission({ preparationId: 'released-preparation' }),
      consumer,
    );
    appStore.dispatch(action);
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));

    appStore.dispatch(clearWorkspaceInitializationOutcome(consumer.id, action.seq));

    await expect(action.promise).rejects.toThrow('initialization-cancelled');
    expect(create).not.toHaveBeenCalled();
  });

  it('pulls, creates with exact params, installs, and publishes a correlated success', async () => {
    mocks.redeem.mockImplementationOnce(async () => {
      expect(types()).toEqual(installationActionTypes);
      return { items: placed, fileBlocks: [{ id: 'block' }], failedCount: 0 };
    });
    const action = workspaceInitializationRequested(
      request({ pull: { repositoryPath: '/repo', branch: 'main' } }),
      consumer,
    );
    appStore.dispatch(action);

    await expect(action.promise).resolves.toEqual({
      workspaceId: 'ws-1',
      agentId: 'agent-1',
      workspacePath: '/wt/ws-1',
    });
    expect(pull.mock.calls).toEqual([['/repo', 'main']]);
    expect(create.mock.calls).toEqual([
      [
        {
          title: 'Work',
          repositoryPath: '/repo',
          branch: 'main',
          progressId: action.payload.progressId,
        },
      ],
    ]);
    expect(clearState.mock.calls).toEqual([['ws-1']]);
    expect(mocks.redeem.mock.calls).toEqual([
      ['ws-1', staged, undefined, undefined, expect.any(Function)],
    ]);
    expect(mocks.send.mock.calls[0]?.slice(0, 2)).toEqual([
      {
        workspaceId: 'ws-1',
        agentId: 'agent-1',
        content: 'hello',
        imageBlocks: [],
        contextReferences: [],
      },
      [{ id: 'block' }],
    ]);
    expect(recorded).toContainEqual(setWorkspaceEntity(workspace));
    expect(recorded).toContainEqual(setInitialAgentId('ws-1', 'agent-1'));
    expect(recorded).toContainEqual(openWorkspaceTab('ws-1'));
    expect(types()).toEqual(installationActionTypes);
    expect(
      recorded.find((a) => a.type === 'panelLayout/bootstrapNewWorkspaceLayout'),
    ).toMatchObject({
      payload: {
        wsId: 'ws-1',
        initialAgentId: 'agent-1',
        initialAgentTitle: 'Agent',
      },
    });
    expect(recorded.find((a) => a.type === hydrateWorkspaceNavigation.type)).toMatchObject({
      payload: ['ws-1', { workspace: { id: 'ws-1' }, mainPanel: { type: 'empty' } }],
    });
    expect(outcome()).toEqual({
      ...consumer,
      seq: action.seq,
      entrypoint: 'compact',
      status: 'success',
      workspaceId: 'ws-1',
      agentId: 'agent-1',
      workspacePath: '/wt/ws-1',
      pullCompleted: true,
      stagedItems: placed,
    });
    expect(appStore.state.workspaceInitializer.lastSubmittedAgent).toEqual(agentSettings);
  });

  it('publishes a resumable attachment failure, rejects, and never creates a second time', async () => {
    mocks.redeem.mockResolvedValue({ items: failed, fileBlocks: [], failedCount: 1 });
    const action = workspaceInitializationRequested(request(), consumer);
    appStore.dispatch(action);

    await expect(action.promise).rejects.toThrow('attachment-placement-failed');
    expect(create).toHaveBeenCalledTimes(1);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(outcome()).toEqual({
      ...consumer,
      seq: action.seq,
      entrypoint: 'compact',
      status: 'failure',
      stage: 'attachments',
      error: 'attachment-placement-failed',
      resumable: true,
      stagedItems: failed,
      workspaceId: 'ws-1',
      agentId: 'agent-1',
      workspacePath: '/wt/ws-1',
    });
    expect(appStore.state.workspaceInitializer.lastSubmittedAgent).toBeNull();

    mocks.redeem.mockResolvedValue({
      items: placed,
      fileBlocks: [{ id: 'block' }],
      failedCount: 0,
    });
    const resume = workspaceInitializationRequested(
      request({
        resume: { workspaceId: 'ws-1', agentId: 'agent-1', workspacePath: '/wt/ws-1' },
        stagedItems: failed,
      }),
      consumer,
    );
    appStore.dispatch(resume);

    await expect(resume.promise).resolves.toEqual({
      workspaceId: 'ws-1',
      agentId: 'agent-1',
      workspacePath: '/wt/ws-1',
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(mocks.redeem.mock.calls[1]?.slice(0, 2)).toEqual(['ws-1', failed]);
    expect(outcome()).toMatchObject({ seq: resume.seq, status: 'success', workspaceId: 'ws-1' });
  });

  it('remembers the base branch for the repo only once the workspace is fully created', async () => {
    const rememberBranch = { repoPath: '/repo', branch: 'feature' };
    mocks.redeem.mockResolvedValue({ items: failed, fileBlocks: [], failedCount: 1 });
    const action = workspaceInitializationRequested(request({ rememberBranch }), consumer);
    appStore.dispatch(action);
    await expect(action.promise).rejects.toThrow('attachment-placement-failed');
    expect(appStore.state.workspaceInitializer.branchByRepo['/repo']).toBeUndefined();

    mocks.redeem.mockResolvedValue({
      items: placed,
      fileBlocks: [{ id: 'block' }],
      failedCount: 0,
    });
    const resume = workspaceInitializationRequested(
      request({
        rememberBranch,
        resume: { workspaceId: 'ws-1', agentId: 'agent-1', workspacePath: '/wt/ws-1' },
        stagedItems: failed,
      }),
      consumer,
    );
    appStore.dispatch(resume);
    await expect(resume.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
    expect(appStore.state.workspaceInitializer.branchByRepo['/repo']).toBe('feature');
  });

  it('remembers the agent setup for the repo only once the workspace is fully created', async () => {
    const repoKey = 'github:github.com/acme/app';
    const teamSetup = {
      isTeamMode: true,
      selectedSpecialist: 'spec-writer',
      selectedProvider: 'claude-code',
      selectedModel: 'opus',
      selectedReasoningEffort: 'high',
    };
    mocks.redeem.mockResolvedValue({ items: failed, fileBlocks: [], failedCount: 1 });
    const action = workspaceInitializationRequested(
      request({ rememberAgentRepoKey: repoKey, lastSubmittedAgent: teamSetup }),
      consumer,
    );
    appStore.dispatch(action);
    await expect(action.promise).rejects.toThrow('attachment-placement-failed');
    expect(appStore.state.workspaceInitializer.agentByRepo).toEqual({});

    mocks.redeem.mockResolvedValue({
      items: placed,
      fileBlocks: [{ id: 'block' }],
      failedCount: 0,
    });
    const resume = workspaceInitializationRequested(
      request({
        rememberAgentRepoKey: repoKey,
        lastSubmittedAgent: teamSetup,
        resume: { workspaceId: 'ws-1', agentId: 'agent-1', workspacePath: '/wt/ws-1' },
        stagedItems: failed,
      }),
      consumer,
    );
    appStore.dispatch(resume);
    await expect(resume.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
    expect(appStore.state.workspaceInitializer.agentByRepo).toEqual({ [repoKey]: teamSetup });
  });

  it('does not remember a per-repo agent setup when the request names no repo', async () => {
    const action = workspaceInitializationRequested(request(), consumer);
    appStore.dispatch(action);
    await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
    expect(appStore.state.workspaceInitializer.lastSubmittedAgent).toEqual(agentSettings);
    expect(appStore.state.workspaceInitializer.agentByRepo).toEqual({});
  });

  it('retains redeemed files when the held first message fails', async () => {
    mocks.send.mockResolvedValue({ sent: false, errorDetail: 'send failed' });
    const action = workspaceInitializationRequested(request(), consumer);
    appStore.dispatch(action);

    await expect(action.promise).rejects.toThrow('send failed');
    expect(outcome()).toMatchObject({
      seq: action.seq,
      status: 'failure',
      stage: 'first-message',
      stagedItems: placed,
    });
  });

  it('marks a successful pull when create fails so a retry does not pull again', async () => {
    create.mockResolvedValue({ ok: false, error: 'create failed' });
    const action = workspaceInitializationRequested(
      request({ pull: { repositoryPath: '/repo', branch: 'main' } }),
      consumer,
    );
    appStore.dispatch(action);

    await expect(action.promise).rejects.toThrow('create failed');
    expect(outcome()).toMatchObject({
      seq: action.seq,
      status: 'failure',
      stage: 'create',
      pullCompleted: true,
    });
  });

  describe('base-refresh failures and Continue (PROTOCOL §9.2)', () => {
    const baseRefreshFailure = {
      category: 'auth-required' as const,
      detail: 'git@github.com: Permission denied (publickey).',
      baseRef: 'main',
      remote: 'origin',
    };

    it('publishes the base-refresh failure data on the correlated outcome', async () => {
      create.mockResolvedValue({
        ok: false,
        error: "Couldn't update main from origin: Permission denied (publickey)",
        errorCode: 'base-refresh-failed',
        baseRefreshFailure,
      });
      const action = workspaceInitializationRequested(request(), consumer);
      appStore.dispatch(action);

      await expect(action.promise).rejects.toThrow("Couldn't update main from origin");
      expect(outcome()).toMatchObject({
        status: 'failure',
        stage: 'create',
        error: "Couldn't update main from origin: Permission denied (publickey)",
        errorCode: 'base-refresh-failed',
        baseRefreshFailure,
      });
    });

    it('Continue re-sends the onboarding create with skipBaseRefresh and warns once it opens', async () => {
      const onboardingConsumer = { id: 'onboarding-1', resourceId: 'resource-onboarding' };
      const action = workspaceInitializationSubmitted(
        onboardingSubmission({ continueFromLastFetched: { baseRef: 'main', remote: 'origin' } }),
        onboardingConsumer,
      );
      appStore.dispatch(action);

      await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
      expect(create).toHaveBeenCalledOnce();
      expect(create.mock.calls[0]?.[0]).toMatchObject({
        repositoryPath: '/repo',
        baseRef: 'main',
        skipBaseRefresh: true,
      });
      expect(notify.warning).toHaveBeenCalledWith(
        'Started from main as last fetched from origin; it may be out of date.',
      );
    });

    it('Continue re-sends the compact create with skipBaseRefresh', async () => {
      const action = workspaceInitializationSubmitted(
        compactSubmission({ continueFromLastFetched: { baseRef: 'main', remote: 'origin' } }),
        consumer,
      );
      appStore.dispatch(action);

      await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
      expect(create.mock.calls[0]?.[0]).toMatchObject({ skipBaseRefresh: true });
      expect(notify.warning).toHaveBeenCalledWith(
        'Started from main as last fetched from origin; it may be out of date.',
      );
    });

    it('does not warn when a Continue create fails', async () => {
      create.mockResolvedValue({ ok: false, error: 'boom' });
      const action = workspaceInitializationSubmitted(
        compactSubmission({ continueFromLastFetched: { baseRef: 'main', remote: 'origin' } }),
        consumer,
      );
      appStore.dispatch(action);

      await expect(action.promise).rejects.toThrow('boom');
      expect(notify.warning).not.toHaveBeenCalled();
    });

    it('never sends skipBaseRefresh or warns for an ordinary create', async () => {
      const action = workspaceInitializationSubmitted(compactSubmission(), consumer);
      appStore.dispatch(action);

      await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
      expect(create.mock.calls[0]?.[0]).not.toHaveProperty('skipBaseRefresh');
      expect(notify.warning).not.toHaveBeenCalled();
    });
  });

  it('rejects stale admission before pull or create starts', async () => {
    const action = workspaceInitializationRequested(
      request({
        admission: 'stale/backend/member',
        pull: { repositoryPath: '/repo', branch: 'main' },
      }),
      consumer,
    );
    appStore.dispatch(action);

    await expect(action.promise).rejects.toThrow('initialization-cancelled');
    expect(pull).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(outcome()).toMatchObject({ seq: action.seq, status: 'cancelled' });
  });

  it('does not create when principal admission changes during pull', async () => {
    const held = deferred<{ success: true }>();
    pull.mockReturnValue(held.promise);
    const action = workspaceInitializationRequested(
      request({ pull: { repositoryPath: '/repo', branch: 'main' } }),
      consumer,
    );
    appStore.dispatch(action);
    await vi.waitFor(() => expect(pull).toHaveBeenCalledOnce());

    appStore.dispatch(principalContextChanged('replacement/backend/member'));
    held.resolve({ success: true });

    await expect(action.promise).rejects.toThrow('initialization-cancelled');
    expect(create).not.toHaveBeenCalled();
    expect(outcome()).toMatchObject({ seq: action.seq, status: 'cancelled', stage: 'pull' });
  });

  it('publishes an unexpected post-create delivery failure as resumable', async () => {
    mocks.redeem.mockRejectedValueOnce(new Error('placement transport failed'));
    const action = workspaceInitializationRequested(request(), consumer);
    appStore.dispatch(action);

    await expect(action.promise).rejects.toThrow('placement transport failed');
    expect(outcome()).toMatchObject({
      seq: action.seq,
      status: 'failure',
      stage: 'attachments',
      workspaceId: 'ws-1',
      agentId: 'agent-1',
      workspacePath: '/wt/ws-1',
    });
  });

  it('stops post-create work after the consumer releases an in-flight outcome', async () => {
    const held = deferred<typeof created>();
    create.mockReturnValue(held.promise);
    const action = workspaceInitializationRequested(request(), consumer);
    appStore.dispatch(action);
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());

    appStore.dispatch(clearWorkspaceInitializationOutcome(consumer.id, action.seq));
    held.resolve(created);

    await expect(action.promise).rejects.toThrow('initialization-cancelled');
    expect(outcome()).toBeUndefined();
    expect(clearState).not.toHaveBeenCalled();
    expect(mocks.redeem).not.toHaveBeenCalled();
  });

  it('cancels deferred transport under the registered root and safely re-enters', async () => {
    const held = deferred<typeof created>();
    create.mockReturnValueOnce(held.promise);
    recorded = [];
    const action = workspaceInitializationRequested(request(), consumer);
    appStore.dispatch(action);
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());

    stops[1]();
    await expect(action.promise).rejects.toThrow('initialization-cancelled');
    held.resolve(created);
    await Promise.resolve();

    expect(types()).toEqual([]);
    expect(clearState).not.toHaveBeenCalled();
    expect(mocks.redeem).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();

    stops.push(appStore.runSaga(workspaceInitializerSaga));
    const reentered = workspaceInitializationRequested(request(), consumer);
    appStore.dispatch(reentered);

    await expect(reentered.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
    expect(create).toHaveBeenCalledTimes(2);
    expect(mocks.redeem).toHaveBeenCalledOnce();
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(outcome()).toMatchObject({ seq: reentered.seq, status: 'success' });
  });

  it('does not install or publish for a consumer replaced during installation', async () => {
    let replacement: ReturnType<typeof workspaceInitializationRequested> | undefined;
    create.mockResolvedValueOnce(created).mockReturnValue(new Promise(() => {}));
    clearState.mockImplementationOnce(() => {
      replacement = workspaceInitializationRequested(request(), consumer);
      appStore.dispatch(replacement);
    });
    const action = workspaceInitializationRequested(request(), consumer);
    appStore.dispatch(action);

    await expect(action.promise).rejects.toThrow('initialization-cancelled');
    expect(replacement).toBeDefined();
    expect(create).toHaveBeenCalledTimes(2);
    expect(types()).not.toContain(setWorkspaceEntity.type);
    expect(types()).not.toContain(setInitialAgentId.type);
    expect(types()).not.toContain(hydrateWorkspaceNavigation.type);
    expect(types()).not.toContain(openWorkspaceTab.type);
    expect(mocks.redeem).not.toHaveBeenCalled();
    expect(outcome()).toEqual({
      ...consumer,
      seq: replacement!.seq,
      entrypoint: 'compact',
      status: 'pending',
    });
  });
});

// In place (no isolated checkout): the workspace row names the folder's real
// branch — its current branch, or main for a freshly initialized repository —
// instead of a generated one that never exists in the folder.
describe('in-place creates name the folder branch', () => {
  beforeEach(() => {
    mocks.validateRepoPath.mockResolvedValueOnce({ valid: true, isNewRepo: false });
  });

  it.each([
    ['a git repo on its current branch', { branch: 'feature-x', isNewRepo: false }, 'feature-x'],
    ['a folder initialized as a git repository', { branch: 'main', isNewRepo: true }, 'main'],
  ])('compact: %s', async (_label, form, expected) => {
    const action = workspaceInitializationSubmitted(
      compactSubmission({
        repoType: 'local',
        repoPath: '/Users/me/project',
        remoteSetup: null,
        skipIsolation: true,
        ...form,
      }),
      consumer,
    );
    appStore.dispatch(action);
    await action.promise;
    expect(create.mock.calls[0][0]).toMatchObject({
      repositoryPath: '/Users/me/project',
      skipIsolation: true,
      isNewRepo: form.isNewRepo,
      branch: expected,
    });
  });

  it('compact: an isolated checkout still gets a generated branch', async () => {
    const action = workspaceInitializationSubmitted(
      compactSubmission({
        repoType: 'local',
        repoPath: '/Users/me/project',
        remoteSetup: null,
        branch: 'main',
        skipIsolation: false,
      }),
      consumer,
    );
    appStore.dispatch(action);
    await action.promise;
    expect(create.mock.calls[0][0].branch).toBeUndefined();
  });

  it.each([
    ['a git repo on its current branch', false, 'feature-x', 'feature-x'],
    ['a folder initialized as a git repository', true, 'main', 'main'],
  ])('onboarding: %s', async (_label, treatAsNewRepo, effectiveBranch, expected) => {
    const onboardingConsumer = { id: 'onboarding-in-place', resourceId: 'resource-in-place' };
    const action = workspaceInitializationSubmitted(
      onboardingSubmission({
        project: { type: 'local', repoPath: '/Users/me/project', branch: effectiveBranch },
        skipIsolation: true,
        treatAsNewRepo,
        effectiveBranch,
      }),
      onboardingConsumer,
    );
    appStore.dispatch(action);
    await action.promise;
    expect(create.mock.calls[0][0]).toMatchObject({
      repositoryPath: '/Users/me/project',
      skipIsolation: true,
      isNewRepo: treatAsNewRepo,
      branch: expected,
    });
  });
});

describe('plain-folder creates (Labs, workspace.create plainFolder)', () => {
  beforeEach(() => {
    mocks.validateRepoPath.mockResolvedValueOnce({ valid: true, isNewRepo: false });
  });
  const gitOnlyKeys = [
    'githubUrl',
    'repositoryCheckout',
    'clonePath',
    'isNewRepo',
    'baseRef',
    'branch',
    'worktreePath',
    'isRemote',
    'skipIsolation',
    'setupScript',
    'scope',
    'environmentConfig',
  ];

  it.each(['existing', 'new'] as const)(
    'sends plainFolder: true with only the allowed fields for a %s compact folder',
    async (kind) => {
      const action = workspaceInitializationSubmitted(
        compactSubmission({
          repoType: 'local',
          repoPath: '/Users/me/Documents/notes',
          remoteSetup: null,
          branch: '',
          plainFolder: kind,
          // Git-only state left over in the form never reaches the wire.
          skipIsolation: true,
          scope: 'sub',
          setupScript: 'npm install',
          setupScriptName: 'Custom',
          setupScriptNameSource: 'custom',
          setupScriptExplicit: true,
          pullEnabled: true,
          branchBehind: 3,
        }),
        consumer,
      );
      appStore.dispatch(action);

      await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
      // An existing folder is accepted as-is; a new one may not exist yet.
      expect(mocks.validateRepoPath).toHaveBeenCalledWith(
        '/Users/me/Documents/notes',
        kind === 'new',
        kind === 'existing',
      );
      expect(pull).not.toHaveBeenCalled();
      expect(create).toHaveBeenCalledTimes(1);
      const params = create.mock.calls[0][0] as Record<string, unknown>;
      expect(params).toMatchObject({
        title: 'Work',
        repositoryPath: '/Users/me/Documents/notes',
        plainFolder: true,
        initialAgent: { prompt: 'hello', provider: 'claude-code' },
      });
      for (const key of gitOnlyKeys) expect(params).not.toHaveProperty(key);
      expect(outcome()).toMatchObject({ status: 'success', prepared: { pull: false } });
    },
  );

  it('does not attach a previously picked PR to a plain-folder workspace', async () => {
    const update = vi.spyOn(workspaceClient, 'update').mockResolvedValue({ ok: true } as never);
    create.mockResolvedValue({
      ok: true,
      data: { workspace, initialAgent: { id: 'agent-1' } },
    } as never);
    const action = workspaceInitializationSubmitted(
      compactSubmission({
        repoType: 'local',
        repoPath: '/Users/me/Documents/notes',
        remoteSetup: null,
        branch: '',
        plainFolder: 'existing',
        selectedPrNumber: 42,
        selectedPRBranch: 'feature/pr',
        selectedPRTargetBranch: 'main',
      }),
      consumer,
    );
    appStore.dispatch(action);

    await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(update.mock.calls.filter(([params]) => 'prNumber' in (params as object))).toEqual([]);
  });

  it.each(['existing', 'new'] as const)(
    'remembers a %s plain folder as an existing plain-folder selection',
    async (kind) => {
      const completionActions: RecordedAction[] = [];
      stops.push(
        appStore.runSaga(function* () {
          while (true) {
            completionActions.push(
              (yield* take([
                setWorkspaceInitializerLastSelectedRepo,
                setCompactWorkspaceInitializerFormState,
              ])) as RecordedAction,
            );
          }
        }),
      );
      const action = workspaceInitializationSubmitted(
        compactSubmission({
          repoType: 'local',
          repoPath: '/Users/me/Documents/notes',
          remoteSetup: null,
          branch: '',
          isValidPath: kind === 'existing',
          plainFolder: kind,
          formPersistence: true,
        }),
        consumer,
      );
      appStore.dispatch(action);

      await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
      await vi.waitFor(() => expect(completionActions).toHaveLength(2));
      const remembered = completionActions.find(
        (a) => a.type === setWorkspaceInitializerLastSelectedRepo.type,
      );
      expect(remembered?.payload).toEqual([
        { path: '/Users/me/Documents/notes', type: 'local', isValidPath: true, plainFolder: true },
      ]);
      // The saved form state never reopens the folder as a git pick.
      expect(
        completionActions.find((a) => a.type === setCompactWorkspaceInitializerFormState.type),
      ).toMatchObject({
        payload: expect.arrayContaining([expect.objectContaining({ repoPath: '' })]),
      });
    },
  );

  it('does not remember a plain folder without form persistence', async () => {
    const completionActions: RecordedAction[] = [];
    stops.push(
      appStore.runSaga(function* () {
        while (true) {
          completionActions.push(
            (yield* take([setWorkspaceInitializerLastSelectedRepo])) as RecordedAction,
          );
        }
      }),
    );
    const action = workspaceInitializationSubmitted(
      compactSubmission({
        repoType: 'local',
        repoPath: '/Users/me/Documents/notes',
        remoteSetup: null,
        branch: '',
        plainFolder: 'existing',
        formPersistence: false,
      }),
      consumer,
    );
    appStore.dispatch(action);

    await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(completionActions).toEqual([]);
  });

  it('ignores a stale plain-folder flag on a forge clone pick', async () => {
    const action = workspaceInitializationSubmitted(
      compactSubmission({
        repoType: 'github',
        repoPath: 'acme/app',
        githubUrl: 'https://github.com/acme/app',
        remoteSetup: null,
        plainFolder: 'existing',
      }),
      consumer,
    );
    appStore.dispatch(action);

    await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
    const params = create.mock.calls[0][0] as Record<string, unknown>;
    expect(params).not.toHaveProperty('plainFolder');
    expect(params).toMatchObject({ githubUrl: 'https://github.com/acme/app', baseRef: 'main' });
  });

  it.each([
    {
      kind: 'new' as const,
      project: { type: 'new', repoPath: '~/Documents/my-project', branch: '' },
    },
    {
      kind: 'existing' as const,
      project: { type: 'local', repoPath: '/Users/me/notes', branch: '' },
    },
  ])('sends plainFolder: true for an onboarding $kind folder', async ({ kind, project }) => {
    const onboardingConsumer = { id: 'onboarding-plain', resourceId: 'resource-plain' };
    const action = workspaceInitializationSubmitted(
      onboardingSubmission({
        project,
        plainFolder: kind,
        treatAsNewRepo: false,
        effectiveBranch: '',
        setupScript: 'npm install',
        setupScriptName: 'Custom',
        setupScriptNameSource: 'custom',
        pullEnabled: true,
        branchBehind: 2,
      }),
      onboardingConsumer,
    );
    appStore.dispatch(action);

    await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
    expect(pull).not.toHaveBeenCalled();
    expect(create.mock.calls).toEqual([
      [
        {
          title: '',
          repositoryPath: project.repoPath,
          plainFolder: true,
          initialAgent: {
            name: 'Developer',
            // The specialist's placeholder: the agent renames itself on its first turn.
            nameExplicitlySet: false,
            model: 'sonnet',
            prompt: 'hello onboarding',
            agentType: 'workspace',
            specialist: 'developer',
            behaviorPrompt: undefined,
            provider: 'claude-code',
            contextReferences: undefined,
            imageBlocks: undefined,
            metadata: { source: 'onboarding', isInitialAgent: true, specialist: 'developer' },
          },
          progressId: action.payload.progressId,
        },
      ],
    ]);
  });
});

describe('import a session as the first agent', () => {
  const session = {
    provider: 'claude-code',
    sessionId: '6eca79e3-7963-44ad-b89e-e781d28df2b9',
    title: 'Cloudflare account installation',
  };
  const createdWithoutAgent = { ok: true, data: { workspace } } as const;

  beforeEach(() => {
    mocks.validateRepoPath.mockResolvedValue({ valid: true });
  });

  function localImportSubmission(prompt: string) {
    return compactSubmission({
      repoType: 'local',
      repoPath: '/repo',
      remoteSetup: null,
      prompt,
      importSession: session,
    });
  }

  it('creates without an initial agent, imports the session, and opens it', async () => {
    create.mockResolvedValue(createdWithoutAgent);
    mocks.importSession.mockResolvedValue({
      agent: { id: 'imported-1', name: session.title },
      forked: true,
    });
    const action = workspaceInitializationSubmitted(localImportSubmission(''), consumer);
    appStore.dispatch(action);

    await expect(action.promise).resolves.toEqual({
      workspaceId: 'ws-1',
      agentId: 'imported-1',
      workspacePath: '/wt/ws-1',
    });
    expect(create.mock.calls[0]?.[0]).not.toHaveProperty('initialAgent');
    expect(mocks.importSession.mock.calls).toEqual([
      [
        {
          workspaceId: 'ws-1',
          provider: 'claude-code',
          sessionId: session.sessionId,
          name: session.title,
        },
      ],
    ]);
    expect(recorded).toContainEqual(setInitialAgentId('ws-1', 'imported-1'));
    expect(recorded.find((a) => a.type === bootstrapNewWorkspaceLayout.type)).toMatchObject({
      payload: { wsId: 'ws-1', initialAgentId: null, initialAgentTitle: session.title },
    });
    expect(recorded.find((a) => a.type === resolveNewWorkspaceInitialAgent.type)).toMatchObject({
      payload: { wsId: 'ws-1', agentId: 'imported-1', title: session.title },
    });
    expect(appStore.state.panelLayout.byWorkspaceId['ws-1']?.newWorkspaceLifecycle).toMatchObject({
      revealSpecOnFirstWrite: true,
      initialAgentId: 'imported-1',
      initialAgentPending: false,
      spec: { state: 'deferred' },
    });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(notify.info).not.toHaveBeenCalled();
    expect(outcome()).toMatchObject({ status: 'success', agentId: 'imported-1' });
  });

  it('tells the user when the CLI session now continues in Intent', async () => {
    create.mockResolvedValue(createdWithoutAgent);
    mocks.importSession.mockResolvedValue({ agent: { id: 'imported-1' }, forked: false });
    const action = workspaceInitializationSubmitted(localImportSubmission(''), consumer);
    appStore.dispatch(action);

    await expect(action.promise).resolves.toMatchObject({ agentId: 'imported-1' });
    expect(vi.mocked(notify.info).mock.calls).toEqual([
      [
        m.sessionImport_create_notForked_info({
          provider: selectProviderDisplayName.select(appStore.state, 'claude-code'),
        }),
      ],
    ]);
  });

  it('sends a typed prompt to the imported agent', async () => {
    create.mockResolvedValue(createdWithoutAgent);
    mocks.importSession.mockResolvedValue({ agent: { id: 'imported-1' }, forked: true });
    const action = workspaceInitializationSubmitted(localImportSubmission('continue'), consumer);
    appStore.dispatch(action);

    await expect(action.promise).resolves.toMatchObject({ agentId: 'imported-1' });
    await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledOnce());
    expect(mocks.send.mock.calls[0]?.[0]).toMatchObject({
      workspaceId: 'ws-1',
      agentId: 'imported-1',
      content: 'continue',
    });
  });

  it('keeps a failed import resumable and imports on retry without creating again', async () => {
    create.mockResolvedValue(createdWithoutAgent);
    mocks.importSession.mockRejectedValueOnce(new Error('not-found'));
    const action = workspaceInitializationSubmitted(localImportSubmission(''), consumer);
    appStore.dispatch(action);

    await expect(action.promise).rejects.toThrow(
      m.sessionImport_create_importFailed_error({ detail: 'not-found' }),
    );
    expect(types()).toEqual([bootstrapNewWorkspaceLayout.type]);
    expect(outcome()).toMatchObject({
      status: 'failure',
      stage: 'post-create',
      workspaceId: 'ws-1',
      resumable: true,
    });
    expect(outcome()?.agentId).toBeUndefined();

    mocks.importSession.mockResolvedValueOnce({ agent: { id: 'imported-2' }, forked: true });
    const get = vi.spyOn(appClient.workspaces, 'get').mockResolvedValue(workspace);
    const resume = workspaceInitializationResumeRequested(
      { entrypoint: 'compact', admission: action.payload.submission.admission, stagedItems: [] },
      consumer,
    );
    appStore.dispatch(resume);

    await expect(resume.promise).resolves.toMatchObject({ agentId: 'imported-2' });
    expect(get).toHaveBeenCalledWith('ws-1');
    expect(create).toHaveBeenCalledTimes(1);
    expect(mocks.importSession).toHaveBeenCalledTimes(2);
    expect(recorded).toContainEqual(setInitialAgentId('ws-1', 'imported-2'));
  });
});

describe('background held-message delivery and detached modal exit', () => {
  it('resolves compact submission immediately once workspace exists while held attachments and message finish in the background', async () => {
    const heldRedeem = deferred<{
      items: typeof placed;
      fileBlocks: unknown[];
      failedCount: number;
    }>();
    const heldSend = deferred<{ sent: true }>();
    mocks.redeem.mockReturnValueOnce(heldRedeem.promise);
    mocks.send.mockReturnValueOnce(heldSend.promise);
    const dispatchOrder: string[] = [];
    const orderRecorder = appStore.runSaga(function* () {
      while (true) {
        const seen = (yield* take([
          workspaceBackgroundFirstMessageDeliveryStarted,
          workspaceInitializerDraftClearRequested,
        ])) as RecordedAction;
        dispatchOrder.push(seen.type);
      }
    });
    stops.push(orderRecorder);

    const action = workspaceInitializationSubmitted(
      compactSubmission({ stagedItems: staged, prompt: 'attached prompt' }),
      consumer,
    );
    appStore.dispatch(action);

    // Modal can dismiss as soon as workspace.create + installWorkspace complete,
    // without waiting for file.placeAttachment or agent.sendMessage.
    await expect(action.promise).resolves.toMatchObject({
      workspaceId: 'ws-1',
      agentId: 'agent-1',
    });
    expect(outcome()).toMatchObject({ seq: action.seq, status: 'success', workspaceId: 'ws-1' });
    expect(recorded).toContainEqual(openWorkspaceTab('ws-1'));

    // Modal closes and clears its outcome; background delivery still completes.
    appStore.dispatch(clearWorkspaceInitializationOutcome(consumer.id, action.seq));
    expect(
      selectWorkspaceBackgroundFirstMessageDelivery.select(appStore.state, 'ws-1'),
    ).toMatchObject({
      workspaceId: 'ws-1',
      agentId: 'agent-1',
      status: 'sending',
      heldMessage: { content: 'attached prompt' },
    });
    // Background delivery record was stored BEFORE the dialog draft was cleared.
    const startedIndex = dispatchOrder.indexOf(workspaceBackgroundFirstMessageDeliveryStarted.type);
    const draftClearIndex = dispatchOrder.indexOf(workspaceInitializerDraftClearRequested.type);
    expect(startedIndex).toBeGreaterThan(-1);
    expect(draftClearIndex).toBeGreaterThan(startedIndex);

    heldRedeem.resolve({ items: placed, fileBlocks: [{ id: 'block' }], failedCount: 0 });
    await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledOnce());
    expect(mocks.send.mock.calls[0]?.[0]).toMatchObject({
      workspaceId: 'ws-1',
      agentId: 'agent-1',
      content: 'attached prompt',
    });
    heldSend.resolve({ sent: true });
    await vi.waitFor(() =>
      expect(
        selectWorkspaceBackgroundFirstMessageDelivery.select(appStore.state, 'ws-1'),
      ).toBeUndefined(),
    );
    expect(notify.error).not.toHaveBeenCalled();
  });

  it('retains prompt and image placement identities on background send failure and retries without creating another workspace', async () => {
    const retryImageBlocks = [
      { type: 'image' as const, attachmentId: 'att-img-1', mimeType: 'image/png' },
    ];
    const stagedWithImage: WorkspaceInitializationStagedItem[] = [
      ...staged,
      {
        id: 'img-1',
        type: 'file',
        label: 'shot.png',
        imageData: 'ZmFrZQ==',
        imageMimeType: 'image/png',
      },
    ];
    mocks.redeem.mockResolvedValueOnce({
      items: placed,
      fileBlocks: [{ id: 'f-1' }],
      failedCount: 0,
    });
    mocks.send.mockResolvedValueOnce({
      sent: false,
      errorDetail: 'attachment too large',
      imageBlocks: retryImageBlocks,
    });

    const action = workspaceInitializationSubmitted(
      compactSubmission({ stagedItems: stagedWithImage, prompt: 'attached prompt' }),
      consumer,
    );
    appStore.dispatch(action);

    await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
    await vi.waitFor(() => expect(notify.error).toHaveBeenCalledOnce());
    expect(notify.error).toHaveBeenCalledWith(
      m.workspace_compactInitializer_firstMessageSendFailed_title(),
      {
        description: m.workspace_compactInitializer_firstMessageSendFailedDetail_description({
          detail: 'attachment too large',
        }),
      },
    );

    expect(
      selectWorkspaceBackgroundFirstMessageDelivery.select(appStore.state, 'ws-1'),
    ).toMatchObject({
      workspaceId: 'ws-1',
      agentId: 'agent-1',
      status: 'failed',
      stage: 'first-message',
      error: 'attachment too large',
      heldMessage: { content: 'attached prompt' },
      retryImageBlocks,
    });

    // Retry from the created workspace reuses the preserved image placement identities.
    mocks.redeem.mockResolvedValueOnce({
      items: placed,
      fileBlocks: [{ id: 'f-1' }],
      failedCount: 0,
    });
    mocks.send.mockResolvedValueOnce({ sent: true });
    appStore.dispatch(workspaceBackgroundFirstMessageRetryRequested('ws-1'));

    await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(2));
    expect(create).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[1]?.[0]).toMatchObject({
      workspaceId: 'ws-1',
      agentId: 'agent-1',
      content: 'attached prompt',
      imageBlocks: retryImageBlocks,
    });
    await vi.waitFor(() =>
      expect(
        selectWorkspaceBackgroundFirstMessageDelivery.select(appStore.state, 'ws-1'),
      ).toBeUndefined(),
    );
  });

  it('retains failed staged file items on background placement failure and retries them', async () => {
    const failedFileItem: WorkspaceInitializationStagedItem = {
      ...staged[0],
      placementStatus: 'failed',
      placementIdempotencyKey: 'idem-key-1',
      placementError: 'disk busy',
    };
    mocks.redeem.mockResolvedValueOnce({
      items: [failedFileItem],
      fileBlocks: [],
      failedCount: 1,
    });

    const action = workspaceInitializationSubmitted(
      compactSubmission({ stagedItems: staged, prompt: 'retry files' }),
      consumer,
    );
    appStore.dispatch(action);

    await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
    await vi.waitFor(() =>
      expect(
        selectWorkspaceBackgroundFirstMessageDelivery.select(appStore.state, 'ws-1'),
      ).toMatchObject({
        status: 'failed',
        stage: 'attachments',
        stagedItems: [failedFileItem],
      }),
    );
    expect(notify.error).toHaveBeenCalledWith(
      m.workspace_compactInitializer_attachmentPlacementFailed_title(),
      {
        description: m.workspace_compactInitializer_attachmentPlacementFailed_error(),
      },
    );

    mocks.redeem.mockResolvedValueOnce({
      items: placed,
      fileBlocks: [{ id: 'f-1' }],
      failedCount: 0,
    });
    mocks.send.mockResolvedValueOnce({ sent: true });
    appStore.dispatch(workspaceBackgroundFirstMessageRetryRequested('ws-1'));

    await vi.waitFor(() => expect(mocks.redeem).toHaveBeenCalledTimes(2));
    expect(mocks.redeem.mock.calls[1]?.[1]).toEqual([failedFileItem]);
    await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledOnce());
    expect(
      selectWorkspaceBackgroundFirstMessageDelivery.select(appStore.state, 'ws-1'),
    ).toBeUndefined();
  });

  it('clears the finished outcome if the modal detaches during completion', async () => {
    const action = workspaceInitializationSubmitted(compactSubmission(), consumer);
    const detachDuringComplete = appStore.runSaga(function* () {
      yield* take(workspaceInitializerDraftClearRequested);
      appStore.dispatch(workspaceInitializationDetached(consumer.id, action.seq));
    });
    stops.push(detachDuringComplete);
    appStore.dispatch(action);

    await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
    expect(outcome()).toBeUndefined();
  });

  it('aborts background held-message delivery when principal admission changes', async () => {
    const heldRedeem = deferred<{
      items: typeof placed;
      fileBlocks: unknown[];
      failedCount: number;
    }>();
    mocks.redeem.mockReturnValueOnce(heldRedeem.promise);

    const action = workspaceInitializationSubmitted(
      compactSubmission({ stagedItems: staged, prompt: 'attached prompt' }),
      consumer,
    );
    appStore.dispatch(action);

    await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
    appStore.dispatch(principalContextChanged('replacement/backend/member'));
    heldRedeem.resolve({ items: placed, fileBlocks: [], failedCount: 0 });
    await new Promise((r) => setTimeout(r, 10));

    expect(mocks.send).not.toHaveBeenCalled();
    expect(notify.error).not.toHaveBeenCalled();
  });

  it('continues creating, opens a background tab, and delivers held message when detached during create', async () => {
    const heldCreate = deferred<typeof created>();
    create.mockReturnValueOnce(heldCreate.promise);

    const action = workspaceInitializationSubmitted(
      compactSubmission({ stagedItems: staged, prompt: 'detached prompt' }),
      consumer,
    );
    appStore.dispatch(action);
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());

    appStore.dispatch(workspaceInitializationDetached(consumer.id, action.seq));
    heldCreate.resolve(created);

    await expect(action.promise).resolves.toMatchObject({
      workspaceId: 'ws-1',
      agentId: 'agent-1',
    });
    expect(recorded).toContainEqual(restoreWorkspaceTab('ws-1'));
    expect(types()).not.toContain(openWorkspaceTab.type);
    await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledOnce());
    expect(outcome()).toBeUndefined();
  });

  it('notifies via toast with title and description and cleans up when a detached create fails', async () => {
    const heldCreate = deferred<
      typeof created | { ok: false; error: string; errorCode?: string }
    >();
    create.mockReturnValueOnce(heldCreate.promise as ReturnType<typeof workspaceClient.create>);

    const action = workspaceInitializationSubmitted(compactSubmission(), consumer);
    appStore.dispatch(action);
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());

    appStore.dispatch(workspaceInitializationDetached(consumer.id, action.seq));
    heldCreate.resolve({
      ok: false,
      error:
        "workspace.create clone failed (network): git clone failed: Cloning into 'clementos'... fatal: unable to access 'https://github.com/org/clementos.git/': Could not resolve host: github.com",
      errorCode: 'network',
    });

    await expect(action.promise).rejects.toThrow('workspace.create clone failed (network)');
    expect(notify.error).toHaveBeenCalledWith(m.workspace_compactInitializer_createFailed_error(), {
      description:
        "git clone failed: Cloning into 'clementos'... fatal: unable to access 'https://github.com/org/clementos.git/': Could not resolve host: github.com",
    });
    expect(outcome()).toBeUndefined();
  });

  it('omits description on detached create failure when detail duplicates the title', async () => {
    const heldCreate = deferred<typeof created | { ok: false; error: string }>();
    create.mockReturnValueOnce(heldCreate.promise as ReturnType<typeof workspaceClient.create>);

    const action = workspaceInitializationSubmitted(compactSubmission(), consumer);
    appStore.dispatch(action);
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());

    appStore.dispatch(workspaceInitializationDetached(consumer.id, action.seq));
    heldCreate.resolve({ ok: false, error: m.workspace_compactInitializer_createFailed_error() });

    await expect(action.promise).rejects.toThrow(
      m.workspace_compactInitializer_createFailed_error(),
    );
    expect(notify.error).toHaveBeenCalledWith(m.workspace_compactInitializer_createFailed_error());
    expect(outcome()).toBeUndefined();
  });

  describe('single-RPC workspace creation (workspaceCreateAtomic: 1)', () => {
    let getWorkspace: ReturnType<typeof vi.spyOn>;
    let updateWorkspace: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      admitLegacyPrincipal('owner', { workspaceCreateAtomic: 1 });
      mocks.validateRepoPath.mockResolvedValue({ valid: true, isNewRepo: false });
      getWorkspace = vi.spyOn(appClient.workspaces, 'get');
      updateWorkspace = vi.spyOn(workspaceClient, 'update');
    });

    it('sends attachments, prompt, prNumber, and pullSourceBranch in one workspace.create call with zero post-create RPCs', async () => {
      const stagedWithImage = [
        ...staged,
        {
          id: 'img-1',
          type: 'file' as const,
          label: 'shot.png',
          placementFileName: 'shot.png',
          imageData: btoa('png-data'),
          imageMimeType: 'image/png',
        },
      ];
      const action = workspaceInitializationSubmitted(
        compactSubmission({
          repoType: 'local',
          repoPath: '/repo',
          remoteSetup: null,
          branch: 'main',
          branchBehind: 2,
          pullEnabled: true,
          skipIsolation: true,
          selectedPrNumber: 99,
          prompt: 'Fix the bug with these files',
          stagedItems: stagedWithImage,
        }),
        consumer,
      );
      appStore.dispatch(action);

      await expect(action.promise).resolves.toMatchObject({
        workspaceId: 'ws-1',
        agentId: 'agent-1',
      });

      expect(create).toHaveBeenCalledTimes(1);
      expect(create.mock.calls[0]?.[0]).toMatchObject({
        repositoryPath: '/repo',
        skipIsolation: true,
        pullSourceBranch: true,
        prNumber: 99,
        initialAgent: {
          prompt: 'Fix the bug with these files',
          attachments: [
            { kind: 'file', fileName: 'a.txt', sourcePath: '/tmp/a.txt' },
            {
              kind: 'image',
              fileName: 'shot.png',
              mimeType: 'image/png',
              data: btoa('png-data'),
            },
          ],
        },
      });
      expect(mocks.redeem).not.toHaveBeenCalled();
      expect(mocks.send).not.toHaveBeenCalled();
      expect(pull).not.toHaveBeenCalled();
      expect(updateWorkspace).not.toHaveBeenCalled();
    });

    it('sends importSession with prompt and attachments inside workspace.create and notifies when not forked', async () => {
      create.mockResolvedValueOnce({
        ok: true,
        data: {
          workspace: created.data.workspace,
          initialAgent: { id: 'agent-imported' },
          importedSession: { sessionId: 'sess-1', forked: false, messageCount: 3 },
        },
      });

      const action = workspaceInitializationSubmitted(
        compactSubmission({
          repoType: 'local',
          repoPath: '/repo',
          remoteSetup: null,
          prompt: 'Resume from here',
          stagedItems: staged,
          importSession: { provider: 'claude-code', sessionId: 'sess-1', title: 'Old chat' },
        }),
        consumer,
      );
      appStore.dispatch(action);

      await expect(action.promise).resolves.toMatchObject({
        workspaceId: 'ws-1',
        agentId: 'agent-imported',
      });

      expect(create).toHaveBeenCalledTimes(1);
      expect(create.mock.calls[0]?.[0]).toMatchObject({
        importSession: {
          provider: 'claude-code',
          sessionId: 'sess-1',
          name: 'Old chat',
          prompt: 'Resume from here',
          attachments: [{ kind: 'file', fileName: 'a.txt', sourcePath: '/tmp/a.txt' }],
        },
      });
      expect(create.mock.calls[0]?.[0]?.initialAgent).toBeUndefined();
      expect(mocks.importSession).not.toHaveBeenCalled();
      expect(mocks.redeem).not.toHaveBeenCalled();
      expect(mocks.send).not.toHaveBeenCalled();
      expect(notify.info).toHaveBeenCalledOnce();
    });

    it('opens a launch-failed workspace directly from launchFailure.workspace without workspace.get', async () => {
      create.mockResolvedValueOnce({
        ok: false,
        error: 'remote launch failed',
        errorCode: 'launch-failed',
        launchFailure: {
          workspaceId: 'ws-1',
          agentId: 'agent-1',
          cause: 'offline',
          workspace: created.data.workspace,
        },
      });

      const action = workspaceInitializationSubmitted(
        compactSubmission({
          repoType: 'local',
          repoPath: '/repo',
          remoteSetup: null,
          agent: {
            ...compactSubmission().agent,
            startOnMachineId: startOnSubmitted('node-1', 'node-1'),
          },
        }),
        consumer,
      );
      appStore.dispatch(action);

      await expect(action.promise).resolves.toMatchObject({
        workspaceId: 'ws-1',
        agentId: 'agent-1',
      });
      expect(getWorkspace).not.toHaveBeenCalled();
      expect(notify.warning).toHaveBeenCalledOnce();
    });

    it('maps pull-failed from workspace.create to stage pull for the pull conflict dialog', async () => {
      create.mockResolvedValueOnce({
        ok: false,
        error: 'merge conflict on main',
        errorCode: 'pull-failed',
      });

      const action = workspaceInitializationSubmitted(
        compactSubmission({
          repoType: 'local',
          repoPath: '/repo',
          remoteSetup: null,
          branch: 'main',
          branchBehind: 1,
          pullEnabled: true,
          skipIsolation: true,
        }),
        consumer,
      );
      appStore.dispatch(action);

      await expect(action.promise).rejects.toThrow('merge conflict on main');
      expect(outcome()).toMatchObject({ status: 'failure', stage: 'pull' });
    });

    it('still persists recentGitHubRepository for path-less GitHub picks when workspaceCreateAtomic is enabled', async () => {
      const invokeSpy = vi
        .spyOn(await import('$lib/electron-bridge'), 'invoke')
        .mockResolvedValue(undefined);
      const action = workspaceInitializationSubmitted(
        compactSubmission({
          repoType: 'github',
          repoPath: '',
          githubUrl: 'https://github.com/acme/widget',
          remoteSetup: null,
          branch: 'main',
          stagedItems: [],
        }),
        consumer,
      );
      appStore.dispatch(action);

      await expect(action.promise).resolves.toMatchObject({ workspaceId: 'ws-1' });
      expect(invokeSpy).toHaveBeenCalledWith(
        'workspace:add-recent-repository',
        expect.objectContaining({
          repository: 'acme/widget',
          githubUrl: 'https://github.com/acme/widget',
        }),
      );
    });
  });
});
