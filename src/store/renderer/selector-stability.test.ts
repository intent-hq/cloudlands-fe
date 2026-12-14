// @verify-changed-triggers: src/store/renderer/slices/**/*-selectors.ts, src/features/**/*-selectors.ts
import { shallowEqual } from 'fast-equals';
import { afterEach, describe, expect, it } from 'vitest';
import { getLocale, overwriteGetLocale } from '$shared/paraglide/runtime.js';
import type { AgentSession, Workspace } from '$shared/types';
import { createAdmittedLegacyPrincipal } from '../../test/fixtures/admitted-legacy-principal';
import { cloudMachinesLoaded } from '$features/cloud-machines/cloud-machines-slice';
import { remoteMachinesLoaded } from '$features/remote-machines/remote-machines-slice';
import { selectStartOnRows } from '$features/remote-machines/remote-machines-selectors';
import { store as appStore } from './store';
import type { StoreState } from './types';
import { bulkUpsertSessions } from './slices/agent-session/agent-session-slice';
import { transcriptHydrationSettled } from './slices/chat-state/chat-state-slice';
import { connectionStatusChanged } from './slices/daemon-health/daemon-health-slice';
import {
  dockConversationContextSet,
  dockConversationDraftRestored,
  dockConversationLoaded,
  openDockConversationRequested,
} from './slices/dock-conversation/dock-conversation-slice';
import { selectDockConversationView } from './slices/dock-conversation/dock-conversation-selectors';
import {
  hostExecutionConnectionChanged,
  hostExecutionReceived,
} from './slices/host-execution/host-execution-slice';
import {
  getPrincipalActionContext,
  getPrincipalConnectionContext,
} from './slices/principal/principal-context';
import { principalReceived } from './slices/principal/principal-slice';
import { providerCatalogLoaded } from './slices/provider-catalog/provider-catalog-slice';
import { selectProviderAuthErrorMatcher } from './slices/provider-catalog/provider-catalog-selectors';
import { toggleCheatSheet } from './slices/shortcuts-cheatsheet/shortcuts-cheatsheet-slice';
import { setInitialized as setReleaseNotesInitialized } from './slices/release-notes/release-notes-slice';
import { setLabsMultiplayerEnabled } from './slices/user-preferences/user-preferences-slice';
import { daemonEventsSubscribing } from './slices/workspace-events/workspace-events-slice';
import { setWorkspaceEntity } from './slices/workspace/workspace-slice';

type Selectable = {
  select: (state: StoreState, ...args: unknown[]) => unknown;
};

function isStoreSelector(value: unknown): value is Selectable {
  return (
    typeof value === 'function' &&
    typeof (value as { select?: unknown }).select === 'function' &&
    typeof (value as { effect?: unknown }).effect === 'function' &&
    typeof (value as { withStore?: unknown }).withStore === 'function'
  );
}

interface StabilityResult {
  stable: boolean;
  before?: unknown;
  after?: unknown;
  error?: unknown;
}

function checkSelectorStability(
  selector: Selectable,
  stateBefore: StoreState,
  stateAfter: StoreState,
  args: readonly unknown[] = [],
): StabilityResult {
  try {
    const before = selector.select(stateBefore, ...args);
    const after = selector.select(stateAfter, ...args);
    return {
      stable: shallowEqual(before, after),
      before,
      after,
    };
  } catch (error) {
    return {
      stable: false,
      error,
    };
  }
}

const selectorModules = import.meta.glob<Record<string, unknown>>(
  ['./slices/**/*-selectors.ts', '../../features/**/*-selectors.ts'],
  { eager: true },
);

function normalizeModulePath(globKey: string): string {
  if (globKey.startsWith('./slices/')) {
    return `store/renderer/${globKey.slice(2)}`;
  }
  if (globKey.startsWith('../../features/')) {
    return globKey.slice(6);
  }
  return globKey;
}

const SAMPLE_SUBMISSION_SCOPE = {
  agentId: 'test-agent-1',
  workspaceId: 'test-workspace-1',
  authority: 'local',
  principalId: 'test-principal-1',
  participation: 'owner',
  owner: 'test-owner-1',
} as const;

const SAMPLE_SUBMISSION_REFERENCE = {
  scope: SAMPLE_SUBMISSION_SCOPE,
  id: 'test-submission-1',
} as const;

const SAMPLE_DISCUSSION_TARGET = {
  context: 'test-context-1',
  workspaceId: 'test-workspace-1',
  conversationId: 'default',
  epoch: 1,
} as const;

const SAMPLE_SETTINGS_FORM_IDENTITY = {
  formId: 'test-form-1',
  sessionId: 'test-session-1',
} as const;

const SAMPLE_SETTINGS_FORM_REQUEST = {
  ...SAMPLE_SETTINGS_FORM_IDENTITY,
  requestId: 'test-request-1',
  resource: 'test-resource-1',
} as const;

const SAMPLE_REPOSITORY_ROOT_IDENTITY = {
  workspaceId: 'test-workspace-1',
  rootId: 'test-root-1',
  path: '/tmp/repo',
} as const;

const SAMPLE_REPOSITORY_CONTEXT_DEMAND = {
  workspaceId: 'test-workspace-1',
  demandId: 'test-demand-1',
  admission: 'test-admission-1',
} as const;

const SAMPLE_REPOSITORY_SELECTION_EDIT = {
  editId: 'test-edit-1',
  admission: 'test-admission-1',
  root: SAMPLE_REPOSITORY_ROOT_IDENTITY,
} as const;

const SAMPLE_NATIVE_REVIEW_OWNER = {
  attemptId: 'test-attempt-1',
  admission: 'test-admission-1',
  hostContext: 'test-host-1',
  root: SAMPLE_REPOSITORY_ROOT_IDENTITY,
} as const;

const SAMPLE_WORKSPACE_PROGRESS_INPUT = {
  gitStatus: null,
  taskStats: { total: 0, completed: 0, inProgress: 0, pending: 0 },
  isAgentWorking: false,
} as const;

/**
 * Sample arguments for selectors that expect structured or typed non-string
 * inputs. Every key must match an exported selector (`<modulePath>#<exportName>`).
 */
const SELECTOR_ARGS: Record<string, readonly unknown[]> = {
  'features/cloud-machines/cloud-machines-selectors.ts#selectSandboxListContext': [[]],
  'store/renderer/slices/agent-session/agent-session-selectors.ts#selectAgentSessionsByIds': [
    ['test-agent-1'],
  ],
  'store/renderer/slices/notifications/notifications-selectors.ts#selectDiscussionMentionCandidate':
    [SAMPLE_DISCUSSION_TARGET, 'test-message-1'],
  'store/renderer/slices/notifications/notifications-selectors.ts#selectDiscussionMentionAdmission':
    [SAMPLE_DISCUSSION_TARGET, 'test-message-1'],
  'store/renderer/slices/notifications/notifications-selectors.ts#selectDiscussionNotificationLayout':
    [SAMPLE_DISCUSSION_TARGET, 'test-message-1'],
  'store/renderer/slices/pending-submissions/pending-submissions-selectors.ts#selectPendingSubmissionEntry':
    [SAMPLE_SUBMISSION_SCOPE],
  'store/renderer/slices/pending-submissions/pending-submissions-selectors.ts#selectPendingSubmissionDisplay':
    [SAMPLE_SUBMISSION_SCOPE],
  'store/renderer/slices/pending-submissions/pending-submissions-selectors.ts#selectSubmissionIsCurrent':
    [SAMPLE_SUBMISSION_REFERENCE],
  'store/renderer/slices/pending-submissions/pending-submissions-selectors.ts#selectSubmissionObserved':
    [SAMPLE_SUBMISSION_REFERENCE],
  'store/renderer/slices/provider-catalog/provider-catalog-selectors.ts#selectTerminalLoginProviderId':
    [{ nodeId: null, placement: undefined, provider: undefined }, 'claude-code'],
  'store/renderer/slices/repository-context/repository-context-selectors.ts#selectRepositoryContextRoot':
    [SAMPLE_REPOSITORY_ROOT_IDENTITY, 'test-binding-1'],
  'store/renderer/slices/repository-context/repository-context-selectors.ts#selectRepositoryContextForDemand':
    [SAMPLE_REPOSITORY_CONTEXT_DEMAND],
  'store/renderer/slices/repository-context/repository-context-selectors.ts#selectRepositorySelectionForEdit':
    [SAMPLE_REPOSITORY_SELECTION_EDIT],
  'store/renderer/slices/repository-context/repository-context-selectors.ts#selectNativeReviewForOwner':
    [SAMPLE_NATIVE_REVIEW_OWNER],
  'store/renderer/slices/scripts/scripts-selectors.ts#selectCanReadScriptDefinition': [
    'test-workspace-1',
    { purpose: 'saved' },
  ],
  'store/renderer/slices/settings-events/settings-events-selectors.ts#selectSettingsForm': [
    SAMPLE_SETTINGS_FORM_IDENTITY,
  ],
  'store/renderer/slices/settings-events/settings-events-selectors.ts#selectSettingsFormEntry': [
    SAMPLE_SETTINGS_FORM_IDENTITY,
    'test.path',
  ],
  'store/renderer/slices/settings-events/settings-events-selectors.ts#selectSettingsFormEntries': [
    SAMPLE_SETTINGS_FORM_IDENTITY,
  ],
  'store/renderer/slices/settings-events/settings-events-selectors.ts#selectSettingsFormOperation':
    [SAMPLE_SETTINGS_FORM_IDENTITY, 'test-resource-1'],
  'store/renderer/slices/settings-events/settings-events-selectors.ts#selectSettingsFormRequestCurrent':
    [SAMPLE_SETTINGS_FORM_REQUEST],
  'store/renderer/slices/settings-events/settings-events-selectors.ts#selectSettingsFormError': [
    SAMPLE_SETTINGS_FORM_IDENTITY,
  ],
  'store/renderer/slices/ui-layout/ui-layout-selectors.ts#selectPanelVisibilityFlag': [
    'test-workspace-1',
    'notes',
  ],
  'store/renderer/slices/websocket-api/websocket-api-selectors.ts#selectWebsocketApiSnapshot': [
    SAMPLE_SETTINGS_FORM_IDENTITY,
  ],
  'store/renderer/slices/workspace/workspace-selectors.ts#selectWorkspacesSortedByRecency': [[]],
  'store/renderer/slices/workspace/workspace-selectors.ts#selectWorkflowStage': [
    'test-workspace-1',
    SAMPLE_WORKSPACE_PROGRESS_INPUT,
  ],
  'store/renderer/slices/workspace/workspace-selectors.ts#selectWorkspaceProgressActions': [
    'test-workspace-1',
    SAMPLE_WORKSPACE_PROGRESS_INPUT,
  ],
  'store/renderer/slices/workspace/workspace-selectors.ts#selectWorkspaceUpdateContext': [
    'test-workspace-1',
    ['title'],
  ],
};

function defaultArgsFor(selector: Selectable): readonly unknown[] {
  const extraCount = Math.max(0, selector.select.length - 1);
  return Array.from({ length: extraCount }, (_, index) => `test-arg-${index + 1}`);
}

describe('renderer store selector stability', () => {
  afterEach(() => {
    appStore.dispose();
  });

  it('catches selectors that allocate fresh nested arrays or objects on unchanged inputs', () => {
    appStore.init();
    const before = appStore.state;
    appStore.dispatch(toggleCheatSheet('global'));
    const after = appStore.state;
    expect(after).not.toBe(before);

    // Models the pre-#5695 selectAgentSubmissionDisplay churn bug: fresh nested arrays.
    const freshNestedArrays = appStore.createSelector(() => ({
      conversation: [] as string[],
      queue: [] as string[],
    }));
    const freshNestedObject = appStore.createSelector(() => ({
      meta: { count: 0 },
    }));
    const freshObjectsInArray = appStore.createSelector(() => [{ id: 'row-1' }]);

    const EMPTY_LIST: readonly string[] = [];
    const stableNested = appStore.createSelector(() => ({
      conversation: EMPTY_LIST,
      queue: EMPTY_LIST,
    }));

    expect(checkSelectorStability(freshNestedArrays, before, after).stable).toBe(false);
    expect(checkSelectorStability(freshNestedObject, before, after).stable).toBe(false);
    expect(checkSelectorStability(freshObjectsInArray, before, after).stable).toBe(false);
    expect(checkSelectorStability(stableNested, before, after).stable).toBe(true);
  });

  it('keeps every exported renderer selector shallowEqual across an unrelated Redux dispatch', () => {
    appStore.init();
    const beforePrimary = appStore.state;
    appStore.dispatch(toggleCheatSheet('global'));
    const afterPrimary = appStore.state;
    expect(afterPrimary).not.toBe(beforePrimary);

    const beforeSecondary = appStore.state;
    appStore.dispatch(setReleaseNotesInitialized());
    const afterSecondary = appStore.state;
    expect(afterSecondary).not.toBe(beforeSecondary);

    const seenSelectorKeys = new Set<string>();
    const failures: string[] = [];
    let checkedCount = 0;

    for (const globKey of Object.keys(selectorModules).sort()) {
      const modulePath = normalizeModulePath(globKey);
      const mod = selectorModules[globKey]!;
      const useSecondaryDispatch =
        modulePath ===
        'store/renderer/slices/shortcuts-cheatsheet/shortcuts-cheatsheet-selectors.ts';
      const stateBefore = useSecondaryDispatch ? beforeSecondary : beforePrimary;
      const stateAfter = useSecondaryDispatch ? afterSecondary : afterPrimary;

      for (const [exportName, exported] of Object.entries(mod).sort(([a], [b]) =>
        a.localeCompare(b),
      )) {
        if (!isStoreSelector(exported)) continue;

        const key = `${modulePath}#${exportName}`;
        seenSelectorKeys.add(key);
        checkedCount += 1;

        const args = SELECTOR_ARGS[key] ?? defaultArgsFor(exported);
        const result = checkSelectorStability(exported, stateBefore, stateAfter, args);
        if (!result.stable) {
          if (result.error !== undefined) {
            const detail =
              result.error instanceof Error ? result.error.message : String(result.error);
            failures.push(`${key}: threw ${detail}`);
          } else {
            failures.push(`${key}: failed shallowEqual across unrelated dispatch`);
          }
        }
      }
    }

    const staleArgKeys = Object.keys(SELECTOR_ARGS).filter((key) => !seenSelectorKeys.has(key));
    expect(staleArgKeys, 'Remove stale entries from SELECTOR_ARGS').toEqual([]);
    expect(checkedCount).toBeGreaterThan(1000);
    expect(failures, failures.join('\n')).toEqual([]);
  });

  describe('selector cache invalidation on relevant inputs', () => {
    it('invalidates selectStartOnRows on host-only provider enablement and active locale changes', () => {
      const admitted = createAdmittedLegacyPrincipal();
      const connection = getPrincipalConnectionContext(admitted)!;
      appStore.init(admitted);
      appStore.dispatch(
        principalReceived(
          { context: connection, invalidation: 0, presentationVersion: 0 },
          {
            principal: {
              id: 'principal',
              login: null,
              displayName: null,
              avatarUrl: null,
              isAdministrator: true,
              hostRole: 'owner',
              hostMembershipRevision: 1,
            },
            capabilities: {
              hostMembership: true,
              personalPairing: false,
              authenticatedDevices: false,
              collaborationIdentity: false,
            },
          },
        ),
      );
      appStore.dispatch(
        remoteMachinesLoaded({
          supported: true,
          initialAgentPlacement: true,
          machines: [],
          localFingerprint: null,
          executorBackends: null,
        }),
      );
      appStore.dispatch(
        cloudMachinesLoaded({
          supported: true,
          providers: [
            {
              id: 'e2b',
              provider: 'e2b',
              name: 'E2B',
              agentProviders: ['claude-code'],
              state: 'ready',
              template: 'intent-default',
              templateProject: '',
              sizes: [],
              size: '4x8',
              idlePauseMinutes: 15,
              pausedDeleteDays: 7,
              configuredAt: '2026-10-01T00:00:00Z',
            },
          ],
          machines: [],
          readAt: 1,
        }),
      );
      appStore.dispatch(hostExecutionConnectionChanged(connection));
      const generation = appStore.state.hostExecution.generation;
      appStore.dispatch(
        providerCatalogLoaded({
          providers: [
            {
              id: 'claude-code',
              displayName: 'Claude Code',
              shortName: 'Claude',
              command: 'claude',
              canBeDisabled: true,
              visible: true,
            },
          ],
          profiles: [
            {
              id: 'work',
              providerRef: 'claude-code:work',
              baseProviderId: 'claude-code',
              name: 'Work',
              remoteCompatible: true,
            },
          ],
        }),
      );
      const baseHostContext = {
        defaultProviderId: 'claude-code',
        defaultModelId: null,
        repositoryConnections: [],
        gitCredentialPolicy: {
          provider: 'github' as const,
          protocol: 'https' as const,
          host: 'github.com' as const,
          managedHelperEnabled: false,
          setting: 'sourceControl.github.exposeGitCredentialToChildren' as const,
        },
      };
      appStore.dispatch(
        hostExecutionReceived(connection, generation, {
          ...baseHostContext,
          enabledProviderIds: ['claude-code'],
        }),
      );

      const initialRows = selectStartOnRows.select(appStore.state);
      expect(initialRows.find((row) => row.id === 'cloud:e2b')?.hint).toBeUndefined();

      appStore.dispatch(toggleCheatSheet('global'));
      expect(selectStartOnRows.select(appStore.state)).toBe(initialRows);

      // Host-only enablement change leaves providerSettings untouched; cache must still invalidate.
      const prevProviderSettings = appStore.state.providerSettings;
      appStore.dispatch(
        hostExecutionReceived(connection, generation, {
          ...baseHostContext,
          enabledProviderIds: [],
        }),
      );
      expect(appStore.state.providerSettings).toBe(prevProviderSettings);

      const updatedRows = selectStartOnRows.select(appStore.state);
      expect(updatedRows).not.toBe(initialRows);
      expect(updatedRows.find((row) => row.id === 'cloud:e2b')?.hint).toBeTruthy();

      // Changing the active paraglide locale without changing languagePreference invalidates too.
      const originalGetLocale = getLocale;
      try {
        overwriteGetLocale(() => 'fr');
        const localizedRows = selectStartOnRows.select(appStore.state);
        expect(localizedRows).not.toBe(updatedRows);
      } finally {
        overwriteGetLocale(originalGetLocale);
      }
    });

    it('invalidates selectDockConversationView on daemonHealth, workspaceEvents, and multiplayer changes', () => {
      const setupLiveDock = () => {
        const admitted = createAdmittedLegacyPrincipal();
        appStore.init(admitted);
        const authority = getPrincipalActionContext(appStore.state)!;
        appStore.dispatch(
          setWorkspaceEntity({
            id: 'ws-dock',
            name: 'Dock WS',
            title: 'Dock WS',
            myRole: 'owner',
          } as unknown as Workspace),
        );
        appStore.dispatch(
          bulkUpsertSessions([
            {
              id: 'agent-dock',
              backendSessionId: null,
              workspaceId: 'ws-dock',
              name: 'Dock Agent',
              status: 'idle',
              messages: [],
              createdAt: '2026-10-01T00:00:00Z',
              updatedAt: '2026-10-01T00:00:00Z',
            } as unknown as AgentSession,
          ]),
        );
        appStore.dispatch(transcriptHydrationSettled('agent-dock'));
        appStore.dispatch(dockConversationContextSet('local', authority));
        appStore.dispatch(openDockConversationRequested('ws-dock'));
        const generation = appStore.state.dockConversation.generation;
        appStore.dispatch(
          dockConversationLoaded(
            generation,
            'ws-dock',
            'Dock WS',
            [{ id: 'agent-dock', name: 'Dock Agent', isMain: true }],
            'agent-dock',
          ),
        );
        appStore.dispatch(dockConversationDraftRestored('ws-dock', 'agent-dock', 'hello', false));
      };

      setupLiveDock();
      const liveView = selectDockConversationView.select(appStore.state);
      expect(liveView.error).toBeNull();
      expect(liveView.draftDisabled).toBe(false);
      expect(liveView.blocked).toBe(false);

      appStore.dispatch(toggleCheatSheet('global'));
      expect(selectDockConversationView.select(appStore.state)).toBe(liveView);

      // Flipping only daemonHealth to down must invalidate the cached live view.
      appStore.dispatch(connectionStatusChanged('disconnected'));
      const disconnectedView = selectDockConversationView.select(appStore.state);
      expect(disconnectedView).not.toBe(liveView);
      expect(disconnectedView.error).not.toBeNull();
      expect(disconnectedView.draftDisabled).toBe(true);
      expect(disconnectedView.blocked).toBe(true);

      // Flipping only workspaceEvents.subscriptionPending must also invalidate.
      setupLiveDock();
      const liveBeforeSub = selectDockConversationView.select(appStore.state);
      expect(liveBeforeSub.error).toBeNull();
      appStore.dispatch(daemonEventsSubscribing());
      const pendingSubView = selectDockConversationView.select(appStore.state);
      expect(pendingSubView).not.toBe(liveBeforeSub);
      expect(pendingSubView.error).not.toBeNull();
      expect(pendingSubView.draftDisabled).toBe(true);

      // Toggling labsMultiplayerEnabled must also invalidate the cached live view.
      setupLiveDock();
      const liveBeforePref = selectDockConversationView.select(appStore.state);
      expect(liveBeforePref.draftDisabled).toBe(false);
      appStore.dispatch(setLabsMultiplayerEnabled(false));
      const afterPref = selectDockConversationView.select(appStore.state);
      expect(afterPref).not.toBe(liveBeforePref);
      expect(afterPref.draftDisabled).toBe(true);
    });

    it('keeps selectProviderAuthErrorMatcher stable across unrelated dispatches and updates on catalog change', () => {
      appStore.init();
      appStore.dispatch(
        providerCatalogLoaded({
          providers: [
            {
              id: 'claude-code',
              displayName: 'Claude Code',
              shortName: 'Claude',
              command: 'claude',
              canBeDisabled: true,
              visible: true,
              authErrorPatterns: ['please sign in'],
            },
          ],
        }),
      );

      const matcherBefore = selectProviderAuthErrorMatcher.select(appStore.state);
      expect(matcherBefore('claude-code', null, 'Please sign in to continue')).toBe(true);
      expect(matcherBefore('claude-code', null, 'Network timeout')).toBe(false);

      appStore.dispatch(toggleCheatSheet('global'));
      expect(selectProviderAuthErrorMatcher.select(appStore.state)).toBe(matcherBefore);

      appStore.dispatch(
        providerCatalogLoaded({
          providers: [
            {
              id: 'claude-code',
              displayName: 'Claude Code',
              shortName: 'Claude',
              command: 'claude',
              canBeDisabled: true,
              visible: true,
              authErrorPatterns: ['expired token'],
            },
          ],
        }),
      );
      const matcherAfter = selectProviderAuthErrorMatcher.select(appStore.state);
      expect(matcherAfter).not.toBe(matcherBefore);
      expect(matcherAfter('claude-code', null, 'Please sign in to continue')).toBe(false);
      expect(matcherAfter('claude-code', null, 'Expired token')).toBe(true);
    });
  });
});
