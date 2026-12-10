import { getItems } from '@themislib/themis/utils/collections/collection-utils';
import { normalizeAgent } from '$lib/client/live/live-agents-client';
import { store } from '$store/renderer/store';
import { startRootStoreLifecycle } from '$store/renderer/root-store-lifecycle';
import { selectPrincipalActionContext } from '$store/renderer/slices/principal/principal-selectors';
import {
  setWorkspaceEntity,
  setWorkspaceHasLoaded,
} from '$store/renderer/slices/workspace/workspace-slice';
import { workspaceCatalogReceived } from '$store/renderer/slices/provider-catalog/provider-catalog-slice';
import {
  providerModelsLoaded,
  providerModelsRequestSettled,
  providerModelsRequestStarted,
} from '$store/renderer/slices/provider-models/provider-models-slice';
import type { ProviderModelsRequest } from '$store/renderer/slices/provider-models/provider-models-types';
import { bulkUpsertSessions } from '$store/renderer/slices/agent-session/agent-session-slice';
import { agentModelSaga } from '$store/renderer/slices/agent-model/sagas/agent-model-saga';
import { MOCK_PROVIDER_CATALOG } from '../../../../../test/fixtures/provider-catalog.fixture';
import { admitLegacyPrincipal } from '../../../../../test/fixtures/principal-state';

export type AutoFallbackTestMode = 'enforce-ownership' | 'reject-all';

export interface SetModelCallRecord {
  agentId: string;
  modelId: string;
  providerId?: string;
}

export const AUTO_FALLBACK_WORKSPACE_ID = 'ws-auto-fallback';

interface FixtureModel {
  value: string;
  label: string;
  description: string;
  isDefault?: boolean;
}

const createdAt = '2026-12-07T00:00:00Z';
const claudeModels: FixtureModel[] = [
  { value: 'opus', label: 'Claude Opus 5.5', description: 'Most capable', isDefault: true },
];
const codexModels: FixtureModel[] = [
  { value: 'gpt-6-astra', label: 'GPT-6 Astra', description: 'Flagship', isDefault: true },
  { value: 'gpt-6-mini', label: 'GPT-6 Mini', description: 'Fast' },
];
export const AUTO_FALLBACK_MODELS_BY_PROVIDER: Record<string, FixtureModel[]> = {
  'claude-code': claudeModels,
  codex: codexModels,
};

export const selectPendingAutoFallbackMutations = store.createSelector(
  (state) => getItems(state.agentModel.mutations).filter((m) => m.status === 'pending').length,
);

export function setupAutoFallbackStore(agentIds: string[]): {
  revalidateCatalog: () => void;
  startCatalogRequest: () => void;
  finishCatalogRequest: () => void;
  dispose: () => void;
} {
  let catalogRequest: ProviderModelsRequest | null = null;
  const loadCodexCatalog = () =>
    store.dispatch(
      providerModelsLoaded(
        'codex',
        { models: [...codexModels] },
        store.state.providerModels.clearEpoch,
        AUTO_FALLBACK_WORKSPACE_ID,
      ),
    );
  const disposeStore = startRootStoreLifecycle(store, {
    startSagas: () => [store.runSaga(agentModelSaga)],
  });
  admitLegacyPrincipal('owner');
  store.dispatch(
    setWorkspaceHasLoaded(
      true,
      store.state.connections.windowBackendId,
      selectPrincipalActionContext.select(store.state),
    ),
  );
  store.dispatch(
    setWorkspaceEntity({
      id: AUTO_FALLBACK_WORKSPACE_ID,
      title: 'Fallback test',
      path: '/tmp/ws-auto-fallback',
      status: 'active',
      createdAt,
      updatedAt: createdAt,
      myRole: 'owner',
      canManage: true,
      canPrompt: true,
    } as never),
  );
  store.dispatch(
    workspaceCatalogReceived(
      AUTO_FALLBACK_WORKSPACE_ID,
      {
        catalog: {
          providers: MOCK_PROVIDER_CATALOG.providers.filter(
            (row) => row.id === 'claude-code' || row.id === 'codex',
          ),
        },
        readiness: {
          'claude-code': { available: true, authenticated: true },
          codex: { available: true, authenticated: true },
        },
        settings: [
          {
            path: 'model.defaultProvider',
            value: 'codex',
            label: '',
            description: '',
            category: 'model',
            type: 'string',
          },
        ],
        // claude-code precedes codex so bare cross-provider fallback leaks immediately if unscoped.
        enabledProviderIds: ['claude-code', 'codex'],
        specialists: [],
      },
      store.state.providerCatalog.workspaceEpoch ?? 0,
    ),
  );
  store.dispatch(
    providerModelsLoaded(
      'claude-code',
      { models: claudeModels },
      store.state.providerModels.clearEpoch,
      AUTO_FALLBACK_WORKSPACE_ID,
    ),
  );
  store.dispatch(
    providerModelsLoaded(
      'codex',
      { models: codexModels },
      store.state.providerModels.clearEpoch,
      AUTO_FALLBACK_WORKSPACE_ID,
    ),
  );
  store.dispatch(
    bulkUpsertSessions(
      agentIds.map((id, index) =>
        normalizeAgent({
          id,
          workspaceId: AUTO_FALLBACK_WORKSPACE_ID,
          name: `Agent ${index + 1}`,
          status: 'idle',
          provider: 'codex',
          model: 'gpt-6.1-sol',
        }),
      ),
      { preserveExplicitRuntimeFlags: false },
    ),
  );

  return {
    revalidateCatalog: loadCodexCatalog,
    startCatalogRequest() {
      catalogRequest = {
        providerId: 'codex',
        workspaceId: AUTO_FALLBACK_WORKSPACE_ID,
        requestId: crypto.randomUUID(),
        epoch: store.state.providerModels.clearEpoch,
        mode: 'background',
        status: 'loading',
      };
      store.dispatch(providerModelsRequestStarted(catalogRequest));
    },
    finishCatalogRequest() {
      if (!catalogRequest) return;
      loadCodexCatalog();
      store.dispatch(providerModelsRequestSettled({ ...catalogRequest, status: 'success' }));
      catalogRequest = null;
    },
    dispose: disposeStore,
  };
}
