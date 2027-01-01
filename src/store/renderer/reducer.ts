import { benchSectionsReducer } from '$features/bench/bench-sections-slice';
import { benchInboxReducer } from '$features/bench/bench-inbox-slice';
import { dockConversationReducer } from './slices/dock-conversation/dock-conversation-slice';
import { desktopControlReducer } from './slices/desktop-control/desktop-control-slice';
import { homeWorkspacesReducer } from '$features/home/home-workspaces-slice';
import { homeIntegrationsReducer } from '$features/home/home-integrations-slice';
import { workspaceHomeReducer } from '$features/workspace-home/workspace-home-slice';
import { remoteMachinesReducer } from '$features/remote-machines/remote-machines-slice';
import { resumeCostReducer } from '$features/resume-cost/resume-cost-slice';
import { nodesReducer } from '$features/nodes/nodes-slice';
import { cloudMachinesReducer } from '$features/cloud-machines/cloud-machines-slice';
import { machineSetupReducer } from '$features/machine-setup/machine-setup-slice';
import { providerAuthFlowReducer } from '$features/providers/provider-auth-flow-slice';
import { pendingSubmissionsReducer } from './slices/pending-submissions/pending-submissions-slice';
import { repositoryContextReducer } from './slices/repository-context/repository-context-slice';
import { repositoryCheckoutReducer } from './slices/repository-checkout/repository-checkout-slice';
import { invitationAccountSearchReducer } from './slices/invitation-account-search/invitation-account-search-slice';
import { hostMembershipReducer } from './slices/host-membership/host-membership-slice';
import { hostExecutionReducer } from './slices/host-execution/host-execution-slice';
import { providerSettingsReducer } from './slices/provider-settings/provider-settings-slice';
import { settingsEventsReducer } from './slices/settings-events/settings-events-slice';
import { providerCatalogReducer } from './slices/provider-catalog/provider-catalog-slice';
import { providerModelsReducer } from './slices/provider-models/provider-models-slice';
import { agentModelReducer } from './slices/agent-model/agent-model-slice';
import { backgroundAgentSettingsReducer } from './slices/background-agent-settings/background-agent-settings-slice';
import { externalEditorsReducer } from './slices/external-editors/external-editors-slice';
import { uiLayoutReducer } from './slices/ui-layout/ui-layout-slice';
import { shortcutsCheatSheetReducer } from './slices/shortcuts-cheatsheet/shortcuts-cheatsheet-slice';
import { tabStateReducer } from './slices/tab-state/tab-state-slice';
import { terminalsReducer } from './slices/terminals/terminals-slice';
import { userPreferencesReducer } from './slices/user-preferences/user-preferences-slice';
import { workspaceSettingsReducer } from './slices/workspace-settings/workspace-settings-slice';
import { noteReadTrackingReducer } from './slices/note-read-tracking/note-read-tracking-slice';
import { multiPanelContextReducer } from './slices/multi-panel-context/multi-panel-context-slice';
import { permissionReducer } from './slices/permission/permission-slice';
import { pipReducer } from './slices/pip/pip-slice';
import { powerReducer } from './slices/power/power-slice';
import { devicePasskeysReducer } from './slices/device-passkeys/device-passkeys-slice';
import { machineRailReducer } from './slices/machine-rail/machine-rail-slice';
import { recentAgentsReducer } from './slices/recent-agents/recent-agents-slice';
import { intentAppsReducer } from './slices/intent-apps/intent-apps-slice';
import { cloudAccountReducer } from './slices/cloud-account/cloud-account-slice';
import { featureCodesReducer } from './slices/feature-codes/feature-codes-slice';
import { globalModalsReducer } from './slices/global-modals/global-modals-slice';
import { knownReposReducer } from './slices/known-repos/known-repos-slice';
import { pluginsSettingsReducer } from './slices/plugins-settings/plugins-settings-slice';
import { deepLinksReducer } from './slices/deep-links/deep-links-slice';
import { modelReducer } from './slices/model/model-slice';
import { specialistsReducer } from './slices/specialists/specialists-slice';
import { systemStatusReducer } from './slices/system-status/system-status-slice';
import { transientUiReducer } from './slices/transient-ui/transient-ui-slice';
import { workspaceOperationsReducer } from './slices/workspace-operations/workspace-operations-slice';
import { workspaceAgentsReducer } from './slices/workspace-agents/workspace-agents-slice';
import { agentMutationUiReducer } from './slices/agent-mutation-ui/agent-mutation-ui-slice';
import { chatPanelUiReducer } from './slices/chat-panel-ui/chat-panel-ui-slice';
import { inlineVisualsReducer } from './slices/inline-visuals/inline-visuals-slice';
import { chatDraftsReducer } from './slices/chat-drafts/chat-drafts-slice';
import { questionUiReducer } from './slices/question-ui/question-ui-slice';
import { secretRequestsReducer } from './slices/secret-requests/secret-requests-slice';
import { workspaceNavigationReducer } from './slices/workspace-navigation/workspace-navigation-slice';
import { workspaceNotesReducer } from './slices/workspace-notes/workspace-notes-slice';
import { workspaceTasksReducer } from './slices/workspace-tasks/workspace-tasks-slice';
import { workspaceSummariesReducer } from './slices/workspace-summaries/workspace-summaries-slice';
import { workspaceEventsReducer } from './slices/workspace-events/workspace-events-slice';
import { paletteReducer } from './slices/palette/palette-slice';
import { releaseNotesReducer } from './slices/release-notes/release-notes-slice';
import { skillsReducer } from './slices/skills/skills-slice';
import { workspaceReducer } from './slices/workspace/workspace-slice';
import { githubAuthReducer } from './slices/github-auth/github-auth-slice';
import { gitlabAuthReducer } from './slices/gitlab-auth/gitlab-auth-slice';
import { githubReposReducer } from './slices/github-repos/github-repos-slice';
import { githubRepoSearchReducer } from './slices/github-repo-search/github-repo-search-slice';
import { importableSessionsReducer } from './slices/importable-sessions/importable-sessions-slice';
import { githubUserSearchReducer } from './slices/github-user-search/github-user-search-slice';
import { directoryPickerReducer } from './slices/directory-picker/directory-picker-slice';
import { inAppFileDialogReducer } from './slices/in-app-file-dialog/in-app-file-dialog-slice';
import { linearAuthReducer } from './slices/linear-auth/linear-auth-slice';
import { identityReducer } from './slices/identity/identity-slice';
import { voiceSettingsReducer } from './slices/voice-settings/voice-settings-slice';
import { autocompleteSettingsReducer } from './slices/autocomplete-settings/autocomplete-settings-slice';
import { browserReducer } from './slices/browser/browser-slice';
import { browserClientsReducer } from './slices/browser-clients/browser-clients-slice';
import { browserTabRegistryReducer } from './slices/browser-tab-registry/browser-tab-registry-slice';
import { sentryAuthReducer } from './slices/sentry-auth/sentry-auth-slice';
import { contextReducer } from './slices/context/context-slice';
import { setupScriptsReducer } from './slices/setup-scripts/setup-scripts-slice';
import { mcpSettingsReducer } from './slices/mcp-settings/mcp-settings-slice';
import { commentsReducer } from './slices/comments/comments-slice';
import { taskAgentAssociationsReducer } from './slices/task-agent-associations/task-agent-associations-slice';
import { workspaceLifecycleReducer } from './slices/workspace-lifecycle/workspace-lifecycle-slice';

import { autoUpdateReducer } from './slices/auto-update/auto-update-slice';
import { sidebarNavReducer } from './slices/sidebar-nav/sidebar-nav-slice';
import { scriptsReducer } from './slices/scripts/scripts-slice';
import { statsReducer } from './slices/stats/stats-slice';
import { storageReducer } from './slices/storage/storage-slice';
import { backgroundHooksReducer } from './slices/background-hooks/background-hooks-slice';
import { mcpEventsReducer } from './slices/mcp-events/mcp-events-slice';
import { scriptMonitorReducer } from './slices/script-monitor/script-monitor-slice';
import { agentWorkersReducer } from './slices/agent-workers/agent-workers-slice';
import { prMonitorReducer } from './slices/pr-monitor/pr-monitor-slice';
import { agentFollowReducer } from './slices/agent-follow/agent-follow-slice';
import { gitReducer } from './slices/git/git-slice';
import { gitWriteReducer } from './slices/git/git-write-slice';
import { acceptWorkflowReducer } from './slices/accept-workflow/accept-workflow-slice';
import { prWorkflowReducer } from './slices/pr-workflow/pr-workflow-slice';
import { gitRootsReducer } from './slices/git-roots/git-roots-slice';
import { fileTrackingReducer } from './slices/changes/changes-slice';
import { agentLockReducer } from './slices/agent-lock/agent-lock-slice';
import { hardwareConsoleReducer } from './slices/hardware-console/hardware-console-slice';
import { panelLayoutReducer } from './slices/panel-layout/panel-layout-slice';
import { streamingConfigReducer } from './slices/streaming-config/streaming-config-slice';
import { unreadTrackingReducer } from './slices/unread-tracking/unread-tracking-slice';
import { prStatusReducer } from './slices/pr-status/pr-status-slice';
import { backgroundAgentExecutorReducer } from './slices/background-agent-executor/background-agent-executor-slice';
import { chatStateReducer } from './slices/chat-state/chat-state-slice';
import { condensedTimelineReducer } from './slices/condensed-timeline/condensed-timeline-slice';
import { chatChangesReducer } from './slices/chat-changes/chat-changes-slice';
import { fileExplorerReducer } from './slices/file-explorer/file-explorer-slice';
import { pdfPreviewReducer } from './slices/pdf-preview/pdf-preview-slice';
import { videoPreviewReducer } from './slices/video-preview/video-preview-slice';
import { filesReducer } from './slices/files/files-slice';
import { agentSessionReducer } from './slices/agent-session/agent-session-slice';
import { agentQueueReducer } from './slices/agent-queue/agent-queue-slice';
import { agentSubscriptionUIReducer } from './slices/agent-subscription-ui/agent-subscription-ui-slice';
import { onboardingReducer } from './slices/onboarding/onboarding-slice';
import { agentAvailabilityReducer } from './slices/agent-availability/agent-availability-slice';
import { appLayoutReducer } from './slices/app-layout/app-layout-slice';
import { tokenUsageReducer } from './slices/token-usage/token-usage-slice';
import { workspaceInitializerReducer } from './slices/workspace-initializer/workspace-initializer-slice';
import { workspaceCreateProgressReducer } from './slices/workspace-create-progress/workspace-create-progress-slice';
import { themeReducer } from './slices/theme/theme-slice';
import { websocketApiReducer } from './slices/websocket-api/websocket-api-slice';
import { uiHighlightReducer } from './slices/ui-highlight/ui-highlight-slice';
import { settingsProposalHistoryReducer } from './slices/settings-proposal-history/settings-proposal-history-slice';
import { specialistProposalHistoryReducer } from './slices/specialist-proposal-history/specialist-proposal-history-slice';
import { agentMessageApprovalReducer } from './slices/agent-message-approval/agent-message-approval-slice';
import { proposalLifecycleReducer } from './slices/proposal-lifecycle/proposal-lifecycle-slice';
import { prBranchLookupReducer } from './slices/pr-branch-lookup/pr-branch-lookup-slice';
import { remoteWorkspaceCardsReducer } from './slices/remote-workspace-cards/remote-workspace-cards-slice';
import { daemonHealthReducer } from './slices/daemon-health/daemon-health-slice';
import { connectionsReducer } from './slices/connections/connections-slice';
import { guestSessionsReducer } from './slices/guest-sessions/guest-sessions-slice';
import { principalReducer } from './slices/principal/principal-slice';
import { presenceFollowReducer } from './slices/presence-follow/presence-follow-slice';
import { workspaceDiscussionReducer } from './slices/workspace-discussion/workspace-discussion-slice';
import { presenceReducer } from './slices/presence/presence-slice';
import { hostRequirementsReducer } from './slices/host-requirements/host-requirements-slice';
import { hudReducer } from './slices/hud/hud-slice';
import { setupPromptReducer } from './slices/setup-prompt/setup-prompt-slice';
import { workspaceTransferReducer } from './slices/workspace-transfer/workspace-transfer-slice';
import { workspaceBulkTransferReducer } from './slices/workspace-bulk-transfer/workspace-bulk-transfer-slice';
import { providerSwitchDialogReducer } from './slices/provider-switch-dialog/provider-switch-dialog-slice';
import { workspaceImportReducer } from './slices/workspace-import/workspace-import-slice';
import { workspaceShareReducer } from './slices/workspace-share/workspace-share-slice';

export const reducers = {
  desktopControl: desktopControlReducer,
  homeIntegrations: homeIntegrationsReducer,
  homeWorkspaces: homeWorkspacesReducer,
  benchSections: benchSectionsReducer,
  benchInbox: benchInboxReducer,
  workspaceHome: workspaceHomeReducer,
  repositoryContext: repositoryContextReducer,
  repositoryCheckout: repositoryCheckoutReducer,
  providerSettings: providerSettingsReducer,
  settingsEvents: settingsEventsReducer,
  providerCatalog: providerCatalogReducer,
  providerModels: providerModelsReducer,
  backgroundAgentSettings: backgroundAgentSettingsReducer,
  externalEditors: externalEditorsReducer,
  uiLayout: uiLayoutReducer,
  shortcutsCheatSheet: shortcutsCheatSheetReducer,
  tabState: tabStateReducer,
  terminals: terminalsReducer,
  noteReadTracking: noteReadTrackingReducer,
  multiPanelContext: multiPanelContextReducer,
  permission: permissionReducer,
  featureCodes: featureCodesReducer,
  globalModals: globalModalsReducer,
  knownRepos: knownReposReducer,
  pluginsSettings: pluginsSettingsReducer,
  deepLinks: deepLinksReducer,
  model: modelReducer,
  agentModel: agentModelReducer,
  pip: pipReducer,
  dockConversation: dockConversationReducer,
  power: powerReducer,
  devicePasskeys: devicePasskeysReducer,
  machineRail: machineRailReducer,
  recentAgents: recentAgentsReducer,
  intentApps: intentAppsReducer,
  cloudAccount: cloudAccountReducer,
  specialists: specialistsReducer,
  systemStatus: systemStatusReducer,
  transientUi: transientUiReducer,
  userPreferences: userPreferencesReducer,
  workspaceAgents: workspaceAgentsReducer,
  agentMutationUi: agentMutationUiReducer,
  chatPanelUi: chatPanelUiReducer,
  chatDrafts: chatDraftsReducer,
  inlineVisuals: inlineVisualsReducer,
  questionUi: questionUiReducer,
  secretRequests: secretRequestsReducer,
  workspaceNavigation: workspaceNavigationReducer,
  workspaceNotes: workspaceNotesReducer,
  workspaceTasks: workspaceTasksReducer,
  workspaceSummaries: workspaceSummariesReducer,
  workspaceOperations: workspaceOperationsReducer,
  workspaceSettings: workspaceSettingsReducer,
  workspaceEvents: workspaceEventsReducer,
  palette: paletteReducer,
  releaseNotes: releaseNotesReducer,
  workspace: workspaceReducer,
  skills: skillsReducer,
  githubAuth: githubAuthReducer,
  gitlabAuth: gitlabAuthReducer,
  githubRepos: githubReposReducer,
  githubRepoSearch: githubRepoSearchReducer,
  importableSessions: importableSessionsReducer,
  githubUserSearch: githubUserSearchReducer,
  directoryPicker: directoryPickerReducer,
  inAppFileDialog: inAppFileDialogReducer,
  linearAuth: linearAuthReducer,
  identity: identityReducer,
  voiceSettings: voiceSettingsReducer,
  autocompleteSettings: autocompleteSettingsReducer,
  sentryAuth: sentryAuthReducer,
  browser: browserReducer,
  browserClients: browserClientsReducer,
  browserTabRegistry: browserTabRegistryReducer,
  context: contextReducer,
  setupScripts: setupScriptsReducer,
  mcpSettings: mcpSettingsReducer,
  comments: commentsReducer,
  taskAgentAssociations: taskAgentAssociationsReducer,
  workspaceLifecycle: workspaceLifecycleReducer,

  autoUpdate: autoUpdateReducer,
  sidebarNav: sidebarNavReducer,
  scripts: scriptsReducer,
  stats: statsReducer,
  storage: storageReducer,
  backgroundHooks: backgroundHooksReducer,
  mcpEvents: mcpEventsReducer,
  prMonitor: prMonitorReducer,
  scriptMonitor: scriptMonitorReducer,
  agentWorkers: agentWorkersReducer,
  agentFollow: agentFollowReducer,
  git: gitReducer,
  gitWrite: gitWriteReducer,
  acceptWorkflow: acceptWorkflowReducer,
  prWorkflow: prWorkflowReducer,
  gitRoots: gitRootsReducer,
  changes: fileTrackingReducer,
  agentLock: agentLockReducer,
  hardwareConsole: hardwareConsoleReducer,
  panelLayout: panelLayoutReducer,
  streamingConfig: streamingConfigReducer,
  unreadTracking: unreadTrackingReducer,
  prStatus: prStatusReducer,
  bgExecutor: backgroundAgentExecutorReducer,
  chatState: chatStateReducer,
  condensedTimeline: condensedTimelineReducer,
  chatChanges: chatChangesReducer,
  fileExplorer: fileExplorerReducer,
  files: filesReducer,
  pdfPreview: pdfPreviewReducer,
  videoPreview: videoPreviewReducer,
  agentSessions: agentSessionReducer,
  agentQueue: agentQueueReducer,
  pendingSubmissions: pendingSubmissionsReducer,
  agentSubscriptionUI: agentSubscriptionUIReducer,
  onboarding: onboardingReducer,
  workspaceInitializer: workspaceInitializerReducer,
  workspaceCreateProgress: workspaceCreateProgressReducer,
  agentAvailability: agentAvailabilityReducer,
  appLayout: appLayoutReducer,
  tokenUsage: tokenUsageReducer,
  theme: themeReducer,
  websocketApi: websocketApiReducer,
  uiHighlight: uiHighlightReducer,
  settingsProposalHistory: settingsProposalHistoryReducer,
  specialistProposalHistory: specialistProposalHistoryReducer,
  proposalLifecycle: proposalLifecycleReducer,
  agentMessageApproval: agentMessageApprovalReducer,
  prBranchLookup: prBranchLookupReducer,
  remoteWorkspaceCards: remoteWorkspaceCardsReducer,
  daemonHealth: daemonHealthReducer,
  connections: connectionsReducer,
  guestSessions: guestSessionsReducer,
  presence: presenceReducer,
  workspaceDiscussion: workspaceDiscussionReducer,
  presenceFollow: presenceFollowReducer,
  principal: principalReducer,
  hostExecution: hostExecutionReducer,
  hostRequirements: hostRequirementsReducer,
  hud: hudReducer,
  setupPrompt: setupPromptReducer,
  workspaceTransfer: workspaceTransferReducer,
  workspaceBulkTransfer: workspaceBulkTransferReducer,
  providerSwitchDialog: providerSwitchDialogReducer,
  workspaceImport: workspaceImportReducer,
  workspaceShare: workspaceShareReducer,
  invitationAccountSearch: invitationAccountSearchReducer,
  hostMembership: hostMembershipReducer,
  remoteMachines: remoteMachinesReducer,
  nodes: nodesReducer,
  cloudMachines: cloudMachinesReducer,
  machineSetup: machineSetupReducer,
  providerAuthFlow: providerAuthFlowReducer,
  resumeCost: resumeCostReducer,
} as const;
