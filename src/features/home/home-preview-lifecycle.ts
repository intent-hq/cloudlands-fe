import { store } from '$store/renderer/store';
import { isRendererStore } from '$store/renderer/renderer-store-bridge';
import { startPreviewStore } from '$store/renderer/preview-store-lifecycle';
import { appClient } from '$lib/client';
import { startChatFixtureSagas } from '../../test/chat-fixture-sagas';
import { setupHomeIntegrationsFixtures } from './home-integrations-browser-fixtures';
import { setupHomeAssistantActivityFixtures } from './home-assistant-activity-browser-fixtures';
import { setupHomeAssistantRenameFixtures } from './home-assistant-rename-browser-fixtures';
import { setupHomeAssistantNewChatFixtures } from './home-assistant-new-chat-browser-fixtures';
import { setupHomeAssistantActionsFixtures } from './home-assistant-actions-browser-fixtures';
import { homeWorkspacesSaga } from './home-workspaces-saga';

export function startHomePreviewFixtures({ homePreferences = true } = {}) {
  return startHomePreview(() => {
    const stopIntegrations = setupHomeIntegrationsFixtures(store);
    const stopActivity = setupHomeAssistantActivityFixtures();
    const stopRenames = setupHomeAssistantRenameFixtures();
    const stopNewChats = setupHomeAssistantNewChatFixtures();
    const stopActions = setupHomeAssistantActionsFixtures();
    return [
      ...(homePreferences ? [store.runSaga(homeWorkspacesSaga)] : []),
      () => {
        stopActions();
        stopNewChats();
        stopRenames();
        stopActivity();
        stopIntegrations();
      },
    ];
  });
}

export function startHomePreview(startSagas: () => Array<() => void>) {
  // Component tests mount without the root layout, so they also need the chat fixtures.
  const ownsStore = !isRendererStore(store);
  return startPreviewStore(store, () => {
    const stops = startSagas();
    return ownsStore ? [...startChatFixtureSagas(store, appClient.drafts), ...stops] : stops;
  });
}
