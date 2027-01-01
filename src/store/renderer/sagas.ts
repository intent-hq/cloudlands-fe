import { dockConversationSaga } from './slices/dock-conversation/sagas/dock-conversation-saga';
import { desktopControlSaga } from './slices/desktop-control/sagas/desktop-control-saga';
import { workspaceDiscussionSaga } from './slices/workspace-discussion/sagas/workspace-discussion-saga';
import { homeWorkspacesSaga } from '$features/home/home-workspaces-saga';
import { homeIntegrationsSaga } from '$features/home/home-integrations-saga';
import { workspaceHomeSaga } from '$features/workspace-home/workspace-home-saga';
import { modelNameCacheSaga } from './slices/provider-models/sagas/model-name-cache-saga';
import { providerAdapterPreparationSaga } from './slices/agent-availability/sagas/provider-adapter-preparation-saga';
import { pendingRetentionSaga } from './slices/pending-submissions/sagas/pending-retention-saga';
import { invitationAccountSearchSaga } from './slices/invitation-account-search/sagas/invitation-account-search-saga';
import { hostUserPresenceSaga } from './slices/host-membership/sagas/host-user-presence-saga';
import { personalDevicesSaga } from '$features/devices/personal-devices-saga';
import { remoteMachinesSaga } from '$features/remote-machines/remote-machines-saga';
import { setupRetrySaga } from '$features/remote-machines/setup-retry-saga';
import { nodesSaga } from '$features/nodes/nodes-saga';
import { cloudMachinesSaga } from '$features/cloud-machines/cloud-machines-saga';
import { machineSetupSaga } from '$features/machine-setup/machine-setup-saga';
import { providerAuthFlowSaga } from '$features/providers/provider-auth-flow-saga';
import { storageSaga } from './slices/storage/sagas/storage-saga';
import { hostMembershipSaga } from './slices/host-membership/sagas/host-membership-saga';
import { repositoryContextSaga } from './slices/repository-context/sagas/repository-context-saga';
import { repositoryCheckoutSaga } from './slices/repository-checkout/sagas/repository-checkout-saga';
import { hostOwnerServicesSaga } from './slices/principal/sagas/host-owner-services-saga';
import { hostExecutionSaga } from './slices/host-execution/sagas/host-execution-saga';
/**
 * Root app saga registry.
 *
 * Themis starts its package-owned saga manager during Store.init(). App-owned
 * sagas are deliberately registered separately and started explicitly after
 * initialization so their lifetime belongs to the renderer root.
 */

import type { Store } from '@themislib/themis/svelte-store';

import { backgroundExecutorSaga } from '../../features/agent/background-executor-service';
import { providerAvailabilitySaga } from './slices/agent-availability/sagas/provider-availability-saga';
import { agentEventsIpcSaga } from './slices/agent-events/sagas/agent-events-ipc-saga';
import { agentFailureToastSaga } from './slices/agent-session/sagas/agent-failure-toast-saga';
import { agentMutationSaga } from './slices/agent-session/sagas/agent-mutation-saga';
import { conversationGoalSaga } from '$features/conversation-goal/conversation-goal-saga';
import { resumeCostSaga } from '$features/resume-cost/resume-cost-saga';
import { agentModelSaga } from './slices/agent-model/sagas/agent-model-saga';
import { agentStreamSaga } from './slices/agent-session/sagas/agent-stream-saga';
import { editRegenerateSaga } from './slices/agent-session/sagas/edit-regenerate-saga';
import { regenerateFromMessageSaga } from './slices/agent-session/sagas/regenerate-from-message-saga';
import { agentSubscriptionReadSaga } from './slices/agent-subscription-ui/sagas/agent-subscription-read-saga';
import { appLayoutNavigationSaga } from './slices/app-layout/sagas/app-layout-navigation-saga';
import { browserIpcSaga } from './slices/app-layout/sagas/browser-ipc-saga';
import { menuIpcSaga } from './slices/app-layout/sagas/menu-ipc-saga';
import { deepLinksSaga } from './slices/deep-links/sagas/deep-links-saga';
import { autoUpdateSaga } from './slices/auto-update/sagas/auto-update-saga';
import { backgroundAgentSettingsSaga } from './slices/background-agent-settings/sagas/background-agent-settings-saga';
import { backgroundHooksSaga } from './slices/background-hooks/sagas/background-hooks-saga';
import { mcpEventsSaga } from './slices/mcp-events/sagas/mcp-events-saga';
import { browserPersistenceSaga } from './slices/browser/sagas/browser-persistence-saga';
import { browserClientsSaga } from './slices/browser-clients/sagas/browser-clients-saga';
import { chatReadSaga } from './slices/chat-state/sagas/chat-read-saga';
import { chatScrollbackSaga } from './slices/chat-state/sagas/chat-scrollback-saga';
import { condensedTimelineSaga } from './slices/condensed-timeline/sagas/condensed-timeline-saga';
import { inlineVisualsSaga } from './slices/inline-visuals/sagas/inline-visuals-saga';
import { chatDraftsSaga } from './slices/chat-drafts/sagas/chat-drafts-saga';
import { chatPanelUiSaga } from './slices/chat-panel-ui/sagas/chat-panel-ui-saga';
import { chatSendSaga } from './slices/chat-state/sagas/chat-send-saga';
import { chatSubscribeSaga } from './slices/chat-state/sagas/chat-subscribe-saga';
import { switchTimingSaga } from './slices/chat-state/sagas/switch-timing-saga';
import { connectionsSaga } from './slices/connections/sagas/connections-saga';
import { guestSessionsSaga } from './slices/guest-sessions/sagas/guest-sessions-saga';
import { principalSaga } from './slices/principal/sagas/principal-saga';
import { presenceFollowSaga } from './slices/presence-follow/sagas/presence-follow-saga';
import { presenceSaga } from './slices/presence/sagas/presence-saga';
import { contextSaga } from './slices/context/sagas/context-saga';
import { daemonHealthSaga } from './slices/daemon-health/sagas/daemon-health-saga';
import { directoryPickerSaga } from './slices/directory-picker/sagas/directory-picker-saga';
import { inAppFileDialogSaga } from './slices/in-app-file-dialog/sagas/in-app-file-dialog-saga';
import { externalEditorsPersistenceSaga } from './slices/external-editors/sagas/external-editors-persistence-saga';
import { fileExplorerSaga } from './slices/file-explorer/sagas/file-explorer-saga';
import { fileContentPruneSaga } from './slices/file-prune/sagas/file-content-prune-saga';
import { pdfPreviewSaga } from './slices/pdf-preview/sagas/pdf-preview-saga';
import { videoPreviewSaga } from './slices/video-preview/sagas/video-preview-saga';
import { filesReadSaga } from './slices/files/sagas/files-read-saga';
import { filesWriteSaga } from './slices/files/sagas/files-write-saga';
import { gitEventsIpcSaga } from './slices/git-events/sagas/git-events-ipc-saga';
import { gitReadSaga } from './slices/git/sagas/git-read-saga';
import { gitWriteSaga } from './slices/git/sagas/git-write-saga';
import { hudSaga } from './slices/hud/sagas/hud-saga';
import { acceptWorkflowSaga } from './slices/accept-workflow/sagas/accept-workflow-saga';
import { acceptWorkflowObserverSaga } from './slices/accept-workflow/sagas/accept-workflow-observer-saga';
import { prWorkflowSaga } from './slices/pr-workflow/sagas/pr-workflow-saga';
import { chatChangesSaga } from './slices/chat-changes/sagas/chat-changes-saga';
import { acceptChangesStatusSaga } from './slices/git/sagas/accept-changes-status-saga';
import { gitRootsSaga } from './slices/git-roots/sagas/git-roots-saga';
import { githubRepoSearchSaga } from './slices/github-repo-search/sagas/github-repo-search-saga';
import { importableSessionsSaga } from './slices/importable-sessions/sagas/importable-sessions-saga';
import { githubUserSearchSaga } from './slices/github-user-search/sagas/github-user-search-saga';
import { linearAuthSaga } from './slices/linear-auth/sagas/linear-auth-saga';
import { collaborationAuthSaga } from '$features/collaboration-auth/renderer/collaboration-auth-saga';
import { identitySaga } from './slices/identity/sagas/identity-saga';
import { mcpSettingsSaga } from './slices/mcp-settings/sagas/mcp-settings-saga';
import { modelBootSaga } from './slices/model/sagas/model-boot-saga';
import { modelReloadSaga } from './slices/model/sagas/model-reload-saga';
import { modelSelectionSaga } from './slices/model/sagas/model-selection-saga';
import { noteReadTrackingSaga } from './slices/note-read-tracking/sagas/note-read-tracking-saga';
import {
  notificationIpcSaga,
  webNotificationSaga,
} from './slices/notifications/sagas/notifications-saga';
import { browserTabRegistrySaga } from './slices/panel-layout/sagas/browser-tab-registry-saga';
import { panelLayoutSaga } from './slices/panel-layout/sagas/panel-layout-saga';
import { permissionResponseSaga } from './slices/permission/sagas/permission-response-saga';
import { powerSaga } from './slices/power/sagas/power-saga';
import { devicePasskeysSaga } from './slices/device-passkeys/sagas/device-passkeys-saga';
import {
  localAssistantRequestSaga,
  machineRailSaga,
} from './slices/machine-rail/sagas/machine-rail-saga';
import { browserViewsLabSaga } from './slices/browser-views-lab/sagas/browser-views-lab-saga';
import { tabWindowSaga } from './slices/tab-window/sagas/tab-window-saga';
import { recentAgentsSaga } from './slices/recent-agents/sagas/recent-agents-saga';
import { intentAppsSaga } from './slices/intent-apps/sagas/intent-apps-saga';
import { cloudAccountSaga } from './slices/cloud-account/sagas/cloud-account-saga';
import { agentMessageApprovalSaga } from './slices/agent-message-approval/sagas/agent-message-approval-saga';
import { proposalLifecycleSaga } from './slices/proposal-lifecycle/sagas/proposal-lifecycle-saga';
import { remoteWorkspaceCardsSaga } from './slices/remote-workspace-cards/sagas/remote-workspace-cards-saga';
import { questionUiPersistenceSaga } from './slices/question-ui/sagas/question-ui-persistence-saga';
import { secretRequestsSaga } from './slices/secret-requests/sagas/secret-requests-saga';
import { providerSettingsSaga } from './slices/provider-settings/sagas/provider-settings-saga';
import { scriptMonitorSaga } from './slices/script-monitor/sagas/script-monitor-saga';
import { agentWorkersSaga } from './slices/agent-workers/sagas/agent-workers-saga';
import { prMonitorSaga } from './slices/pr-monitor/sagas/pr-monitor-saga';
import { releaseNotesSaga } from './slices/release-notes/sagas/release-notes-saga';
import { sentryAuthSaga } from './slices/sentry-auth/sagas/sentry-auth-saga';
import { scriptsOperationSaga } from './slices/scripts/sagas/scripts-operation-saga';
import { settingsHydrationSaga } from './slices/settings-events/sagas/settings-hydration-saga';
import { settingsProposalHistorySaga } from './slices/settings-proposal-history/sagas/settings-proposal-history-saga';
import { setupPromptSaga } from './slices/setup-prompt/sagas/setup-prompt-saga';
import { sidebarNavSaga } from './slices/sidebar-nav/sagas/sidebar-nav-saga';
import { specialistProposalHistorySaga } from './slices/specialist-proposal-history/sagas/specialist-proposal-history-saga';
import { workspaceCatalogSaga } from './slices/provider-catalog/workspace-catalog-saga';
import { agentSkillsSaga } from './slices/skills/agent-skills-saga';
import { specialistsSaga } from './slices/specialists/sagas/specialists-saga';
import { statsReadSaga } from './slices/stats/sagas/stats-read-saga';
import { pluginsSettingsSaga } from './slices/plugins-settings/sagas/plugins-settings-saga';
import { tabStateSaga } from './slices/tab-state/sagas/tab-state-saga';
import { paletteMemorySaga } from './slices/palette/sagas/palette-memory-saga';
import { proposalWorkspaceTabSaga } from './slices/tab-state/sagas/proposal-workspace-tab-saga';
import { workspaceTabReconciliationSaga } from './slices/tab-state/sagas/workspace-tab-reconciliation-saga';
import { workspaceTabCleanupSaga } from './slices/workspace-lifecycle/sagas/workspace-tab-cleanup-saga';
import { workspaceLoadSaga } from './slices/workspace-lifecycle/sagas/workspace-load-saga';
import { workspaceReconnectSaga } from './slices/workspace-lifecycle/sagas/workspace-reconnect-saga';
import { taskAgentAssociationsSaga } from './slices/task-agent-associations/sagas/task-agent-associations-saga';
import { terminalCommandsSaga } from './slices/terminals/sagas/terminal-commands-saga';
import { terminalCreationSaga } from './slices/terminals/sagas/terminal-creation-saga';
import { terminalPersistenceSaga } from './slices/terminals/sagas/terminal-persistence-saga';
import { themeSaga } from './slices/theme/sagas/theme-saga';
import { uiLayoutPersistenceSaga } from './slices/ui-layout/sagas/ui-layout-persistence-saga';
import { unreadTrackingSaga } from './slices/unread-tracking/sagas/unread-tracking-saga';
import { updateChannelSaga } from './slices/user-preferences/sagas/update-channel-saga';
import { userPreferencesPersistenceSaga } from './slices/user-preferences/sagas/user-preferences-persistence-saga';
import { zoomIpcSaga } from './slices/user-preferences/sagas/zoom-ipc-saga';
import { windowTranslucencySaga } from './slices/user-preferences/sagas/window-translucency-saga';
import { activeStreamsSaga } from './slices/workspace-agents/sagas/active-streams-saga';
import { agentCreationSaga } from './slices/workspace-agents/sagas/agent-creation-saga';
import { agentReadSaga } from './slices/workspace-agents/sagas/agent-read-saga';
import { daemonEventsSaga } from './slices/workspace-events/sagas/daemon-events-saga';
import { workspaceInitializerSaga } from './slices/workspace-initializer/sagas/workspace-initializer-saga';
import { setupScriptsSaga } from './slices/setup-scripts/sagas/setup-scripts-saga';
import { lifecycleIpcReadSaga } from './slices/workspace-lifecycle/sagas/lifecycle-ipc-read-saga';
import { lifecycleReadSaga } from './slices/workspace-lifecycle/sagas/lifecycle-read-saga';
import { workspaceNavigationLayoutSaga } from './slices/workspace-navigation/sagas/workspace-navigation-layout-saga';
import { workspaceNavigationTabSaga } from './slices/workspace-navigation/sagas/workspace-navigation-tab-saga';
import { workspaceNotesSaga } from './slices/workspace-notes/sagas/workspace-notes-saga';
import { workspaceOperationsSaga } from './slices/workspace-operations/sagas/workspace-operations-saga';
import { workspaceSettingsSaga } from './slices/workspace-settings/sagas/workspace-settings-saga';
import { workspaceTransferSaga } from './slices/workspace-transfer/sagas/workspace-transfer-saga';
import { workspaceBulkTransferSaga } from './slices/workspace-bulk-transfer/sagas/workspace-bulk-transfer-saga';
import { workspaceShareSaga } from './slices/workspace-share/sagas/workspace-share-saga';
import { workspaceImportSaga } from './slices/workspace-import/sagas/workspace-import-saga';

export type AppSaga = Parameters<Store<any, any>['runSaga']>[0];
export type AppSagaCancel = ReturnType<Store<any, any>['runSaga']>;

/** App-owned sagas in audited startup order. Each production owner appears once. */
export const sagas = [
  desktopControlSaga,
  modelNameCacheSaga,
  pendingRetentionSaga,
  homeIntegrationsSaga,
  homeWorkspacesSaga,
  workspaceHomeSaga,
  daemonEventsSaga,
  daemonHealthSaga,
  connectionsSaga,
  hudSaga,
  guestSessionsSaga,
  presenceSaga,
  workspaceDiscussionSaga,
  presenceFollowSaga,
  principalSaga,
  hostExecutionSaga,
  repositoryContextSaga,
  repositoryCheckoutSaga,
  settingsHydrationSaga,
  activeStreamsSaga,
  agentReadSaga,
  agentSubscriptionReadSaga,
  chatReadSaga,
  chatSubscribeSaga,
  chatSendSaga,
  chatScrollbackSaga,
  condensedTimelineSaga,
  chatDraftsSaga,
  inlineVisualsSaga,
  chatPanelUiSaga,
  switchTimingSaga,
  permissionResponseSaga,
  agentStreamSaga,
  agentCreationSaga,
  backgroundExecutorSaga,
  agentMutationSaga,
  conversationGoalSaga,
  resumeCostSaga,
  agentModelSaga,
  editRegenerateSaga,
  regenerateFromMessageSaga,
  agentFailureToastSaga,
  gitReadSaga,
  gitWriteSaga,
  acceptWorkflowSaga,
  acceptWorkflowObserverSaga,
  prWorkflowSaga,
  chatChangesSaga,
  acceptChangesStatusSaga,
  fileExplorerSaga,
  filesReadSaga,
  pdfPreviewSaga,
  videoPreviewSaga,
  filesWriteSaga,
  workspaceNotesSaga,
  noteReadTrackingSaga,
  contextSaga,
  taskAgentAssociationsSaga,
  appLayoutNavigationSaga,
  workspaceNavigationTabSaga,
  workspaceNavigationLayoutSaga,
  workspaceOperationsSaga,
  workspaceTransferSaga,
  workspaceBulkTransferSaga,
  workspaceShareSaga,
  invitationAccountSearchSaga,
  hostMembershipSaga,
  hostUserPresenceSaga,
  workspaceImportSaga,
  scriptsOperationSaga,
  lifecycleReadSaga,
  lifecycleIpcReadSaga,
  workspaceLoadSaga,
  workspaceReconnectSaga,
  modelSelectionSaga,
  backgroundAgentSettingsSaga,
  providerSettingsSaga,
  modelBootSaga,
  modelReloadSaga,
  providerAvailabilitySaga,
  providerAdapterPreparationSaga,
  setupPromptSaga,
  setupScriptsSaga,
  backgroundHooksSaga,
  mcpEventsSaga,
  hostOwnerServicesSaga,
  dockConversationSaga,
  themeSaga,
  powerSaga,
  devicePasskeysSaga,
  machineRailSaga,
  localAssistantRequestSaga,
  browserViewsLabSaga,
  tabWindowSaga,
  recentAgentsSaga,
  intentAppsSaga,
  cloudAccountSaga,
  autoUpdateSaga,
  specialistsSaga,
  workspaceCatalogSaga,
  agentSkillsSaga,
  proposalLifecycleSaga,
  agentMessageApprovalSaga,
  remoteWorkspaceCardsSaga,
  questionUiPersistenceSaga,
  secretRequestsSaga,
  settingsProposalHistorySaga,
  specialistProposalHistorySaga,
  githubRepoSearchSaga,
  importableSessionsSaga,
  githubUserSearchSaga,
  sentryAuthSaga,
  linearAuthSaga,
  identitySaga,
  collaborationAuthSaga,
  mcpSettingsSaga,
  directoryPickerSaga,
  inAppFileDialogSaga,
  statsReadSaga,
  pluginsSettingsSaga,
  prMonitorSaga,
  scriptMonitorSaga,
  agentWorkersSaga,
  gitRootsSaga,
  uiLayoutPersistenceSaga,
  tabStateSaga,
  paletteMemorySaga,
  workspaceTabReconciliationSaga,
  proposalWorkspaceTabSaga,
  workspaceTabCleanupSaga,
  sidebarNavSaga,
  panelLayoutSaga,
  browserTabRegistrySaga,
  unreadTrackingSaga,
  releaseNotesSaga,
  browserPersistenceSaga,
  browserClientsSaga,
  personalDevicesSaga,
  remoteMachinesSaga,
  setupRetrySaga,
  nodesSaga,
  cloudMachinesSaga,
  machineSetupSaga,
  providerAuthFlowSaga,
  storageSaga,
  fileContentPruneSaga,
  terminalCreationSaga,
  terminalPersistenceSaga,
  terminalCommandsSaga,
  externalEditorsPersistenceSaga,
  workspaceSettingsSaga,
  updateChannelSaga,
  userPreferencesPersistenceSaga,
  workspaceInitializerSaga,
  zoomIpcSaga,
  windowTranslucencySaga,
  menuIpcSaga,
  deepLinksSaga,
  browserIpcSaga,
  notificationIpcSaga,
  webNotificationSaga,
  agentEventsIpcSaga,
  gitEventsIpcSaga,
] as const satisfies readonly AppSaga[];

export function startAllAppSagas(store: Store<any, any>): AppSagaCancel[] {
  return sagas.map((saga) => store.runSaga(saga));
}
