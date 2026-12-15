<script lang="ts">
  import {
    selectWorkspaceCreationVisible,
    selectPrincipalActionContext,
    selectPrincipalDraftProvenance,
    selectHostRole,
    selectRepoCreateSupported,
    selectWorkspaceLineageSupported,
  } from '$store/renderer/slices/principal/principal-selectors';
  const canCreateWorkspace$ = selectWorkspaceCreationVisible();
  const currentHostRole$ = selectHostRole();
  /* eslint-disable max-lines */
  import { selectHomeWorkspaceRepository } from '$features/home/home-workspaces-selectors';
  import {
    readSkipIsolation,
    resolveSidebarRepositoryDefault,
  } from './initializer/sidebar-repository-default';
  import {
    type WorkspaceCheckoutPaths,
    isOwnedOrDaemonManagedRepoPath,
  } from './initializer/recent-repo-display';
  import { tick, untrack, onMount, onDestroy } from 'svelte';
  import {
    type InitialRepoInfo,
    getLastSelectedRepoHydrationAction,
    getInitialRepoKey,
    mapInitialRepoToFormState,
    mapRecentRepoToSelection,
  } from './initializer/initial-repo-utils';
  import { goto } from '$app/navigation';
  import { v4 as uuidv4 } from 'uuid';
  import { registerWorkspaceInitializationPreparation } from './initializer/workspace-initialization-preparation';
  import SetupScriptPicker from './initializer/SetupScriptPicker.svelte';
  import {
    SETUP_SCRIPT_TEMPLATES,
    getTemplateContent,
    chooseDefaultSetupScript,
    createRepoConfigProbeScheduler,
    probeIdentityKey,
    repoIdentityKey,
    toRepoConfigSubset,
    type RepoIdentity,
    REPO_CONFIG_SCRIPT_NAME,
    type SetupScriptChoice,
    type SetupScriptNameSource,
  } from '$features/setup-scripts';
  import { getLastUsedSetupScript } from '$features/setup-scripts/last-used';
  import {
    clearWorkspaceInitializationOutcome,
    workspaceInitializationDetached,
    workspaceInitializerGitCheckRequested,
    setCompactWorkspaceInitializerFormState,
    clearWorkspaceInitializerPendingGitHubPrefill,
    setWorkspaceInitializerLastSelectedRepo,
    workspaceInitializerDraftClearRequested,
    workspaceInitializerDraftFlushRequested,
    workspaceInitializerDraftOwnerReleased,
    workspaceInitializerDraftRestoreRequested,
    workspaceInitializerDraftSaveCancelled,
    workspaceInitializerDraftSaveScheduled,
    clearWorkspaceInitializationResume,
    workspaceInitializationResumeRequested,
    workspaceInitializationSubmitted,
  } from '$store/renderer/slices/workspace-initializer/workspace-initializer-slice';
  import {
    selectWorkspaceInitializerGitAvailability,
    selectCompactWorkspaceInitializerFormState,
    selectWorkspaceInitializerHydrated,
    selectWorkspaceInitializerLastSelectedRepo,
    selectWorkspaceInitializerLastSubmittedAgent,
    selectWorkspaceInitializerAgentForRepo,
    selectWorkspaceInitializerPendingGitHubPrefill,
    selectWorkspaceInitializerRecentRepos,
    selectWorkspaceInitializerDefaultParentPath,
    selectWorkspaceInitializerDraftAuthority,
    selectWorkspaceInitializationOutcomeForConsumer,
    selectWorkspaceInitializationResume,
  } from '$store/renderer/slices/workspace-initializer/workspace-initializer-selectors';
  import type {
    CompactWorkspaceInitializerFormState,
    CompactWorkspaceInitializationSubmission,
    WorkspaceInitializationJson,
    WorkspaceInitializationOutcome,
    WorkspaceInitializerAgentSettings,
    WorkspaceInitializationStagedItem,
    WorkspaceInitializationStaleBase,
    WorkspaceInitializerRepoSelection,
  } from '$store/renderer/slices/workspace-initializer/workspace-initializer-types';
  import type { BaseRefreshFailure } from '$shared/types/base-refresh-failure';
  import WorkspaceCreationError from '$features/onboarding/steps/WorkspaceCreationError.svelte';
  import RichTextarea from '$lib/components/ui/RichTextarea.svelte';
  import { Input } from '$lib/components/ui/input';
  import { debugConfig } from '$lib/config/debug';
  import type { StarterPrompt } from '$lib/data/starter-prompts';

  import {
    selectSpecialists,
    selectOrchestratorSpecialist,
    selectCustomSpecialistsLoaded,
    selectFileSpecialistsLoaded,
  } from '$store/renderer/slices/specialists/specialists-selectors';
  import {
    ensureSpecialistsLoaded,
    refetchSpecialistsRequested,
  } from '$store/renderer/slices/specialists/specialists-slice';
  import { DEFAULT_NEW_WORKSPACE_SPECIALIST_ID } from '$lib/constants/specialists';
  import { createLogger } from '$lib/utils/client-logger';
  import { getGitErrorMessage, parseGitHubUrl } from '$lib/utils/workspace-validation';
  import {
    faMagicWandSparkles,
    faMicrophone,
    faPaperclip,
    faStop,
    faExclamationTriangle,
    faCodeBranch,
    faXmark,
  } from '@fortawesome/free-solid-svg-icons';
  import { Select } from '$lib/components/ui/select';
  import type { PromptDictationIssue } from '$features/hardware-console/voice/prompt-dictation-target';
  import { voiceSettingsToastAction } from '$features/hardware-console/voice/voice-setup-toast';
  import { changeVoiceInputDevice } from '$store/renderer/slices/voice-settings/voice-settings-slice';
  import {
    selectVoiceInputDeviceId,
    selectVoiceInputDevices,
  } from '$store/renderer/slices/voice-settings/voice-settings-selectors';
  import { selectPttInputSilent } from '$store/renderer/slices/hardware-console/hardware-console-selectors';
  import {
    selectPttRecording,
    selectVoiceTranscribing,
  } from '$store/renderer/slices/hardware-console/hardware-console-selectors';
  import { selectEffectiveVoiceEngine } from '$store/renderer/slices/voice-settings/voice-settings-selectors';
  import {
    cancelPromptMicRecording,
    isPromptMicRecording,
    togglePromptMicRecording,
  } from '$features/hardware-console/voice/prompt-mic-controller';
  import { cancelActiveTranscription } from '$features/hardware-console/voice/transcription-cancellation';
  import type { PttContext } from '$features/hardware-console/voice/ptt-controller';
  import { invoke } from '$lib/electron-bridge';
  import {
    enhancePrompt,
    EnhancePromptUnavailableError,
    enhanceUnavailableDetail,
    isEnhancePromptAvailable,
  } from '$lib/client/live/live-prompt-enhancement';
  import Fa from 'svelte-fa';
  import PullConflictDialog, { type PullErrorType } from '../modals/PullConflictDialog.svelte';

  import { notify } from '$lib/components/patterns/notify';
  import { fade, slide } from '$lib/motion';
  import Button from '../ui/button/button.svelte';
  import DictationStopButton from '$features/voice/components/DictationStopButton.svelte';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';
  import CreateButtonProgress from './initializer/CreateButtonProgress.svelte';
  import WorkspaceCreateButton from './initializer/WorkspaceCreateButton.svelte';
  import { selectSubmittedStartOn } from '$features/remote-machines/remote-machines-selectors';
  import InitialAgentPicker from './initializer/InitialAgentPicker.svelte';
  import type { SessionImportSelection } from '$features/session-import/importable-session';
  import {
    gitRootFromSubdirectory,
    matchSessionRepository,
    sessionBaseBranch,
  } from '$features/session-import/utils/session-import-match';
  import { appClient } from '$lib/client';
  import IssueSuggestions, {
    preloadIssues,
    type IssueSelectionData,
  } from './initializer/IssueSuggestions.svelte';
  import RepoAndBranchPicker from './initializer/RepoAndBranchPicker.svelte';
  import type { BranchListInfo } from './initializer/BranchSelector.svelte';
  import { createParentDefaultBranch } from './initializer/parent-default-branch';
  import { createInitializeGitChoice } from './initializer/initialize-git-choice.svelte';
  import { confirmPlainFolderInPlace } from './initializer/plain-folder-confirm';
  import { skipIsolationForPick } from './initializer/plain-folder-create';
  import { selectWorkspaceItems as selectPlainFolderWorkspaceItems } from '$store/renderer/slices/workspace/workspace-selectors';
  import type {
    GitLabProjectPickerProps,
    GitLabBranchPickerProps,
  } from './initializer/gitlab-picker-types';
  import type { RepoCreateSource } from './initializer/forge-repo-create';
  import type { CheckoutUnavailable } from '$shared/types/repository-checkout';
  import {
    checkoutPickerCopy,
    checkoutPickerPage,
    checkoutFailureMessage,
  } from './initializer/gitlab-checkout-presentation';
  import { readRepositoryCheckoutDraft } from '$store/renderer/slices/repository-checkout/repository-checkout-draft';
  import type { RepositoryCheckoutDraft } from '$store/renderer/slices/repository-checkout/repository-checkout-types';
  import {
    opened as checkoutOpened,
    checkoutRepoConfigRequested,
    checkoutNamespacesRequested,
    checkoutProjectNameChecked,
    checkoutProjectCreateRequested,
    closed as checkoutClosed,
    invalidDraftOpened,
    projectQueryChanged,
    projectsMoreRequested,
    projectSelected,
    urlSubmitted,
    branchQueryChanged,
    branchesMoreRequested,
    branchSelected,
    recoveryRequested,
  } from '$store/renderer/slices/repository-checkout/repository-checkout-slice';
  import {
    selectCheckoutForm,
    selectCheckoutProjects,
    selectCheckoutBranches,
    selectCheckoutSelection,
    selectCheckoutCanCreate,
  } from '$store/renderer/slices/repository-checkout/repository-checkout-selectors';
  import {
    selectGitLabAuthInstanceBaseUrl,
    selectGitLabAuthIsConfigured,
    selectGitLabInstanceSetupSupported,
    selectGitLabStatusReady,
  } from '$store/renderer/slices/gitlab-auth/gitlab-auth-selectors';
  import SetupScriptModal from '../modals/SetupScriptModal.svelte';
  import { noteUrl } from '$shared/constants/intent-links';
  import { selectActiveProviderId } from '$store/renderer/slices/provider-settings/provider-settings-selectors';
  import { agentSettingsRepoKey } from '$store/renderer/slices/workspace-initializer/utils/agent-settings-repo-key';
  import { repoAgentSettingsToApply } from './initializer/repo-agent-settings';
  import { selectEffectiveDefaultProviderId } from '$store/renderer/slices/provider-catalog/provider-catalog-selectors';
  import { splitLegacyCompoundId } from '$shared/utils/legacy-model-id';
  import { store as appStore } from '$store/renderer/store';
  import { m } from '$shared/paraglide/messages.js';
  import { hasBlockingAttachments, type ContextItem } from '$lib/components/chat/input/context-api';
  import { canUseHostFilePaths } from '$lib/components/chat/input/attachment-placement';
  import { splitDroppedItems } from '$lib/utils/drop-split';
  import {
    imageFilesToContextItems,
    admitImageItems,
    REFERENCE_IMAGE_MAX_BYTES,
  } from '$lib/components/chat/input/image-context-items';
  import AttachmentPreview from '$lib/components/chat/AttachmentPreview.svelte';
  import ParentWorkspaceChip from '$features/workspace-lineage/ParentWorkspaceChip.svelte';
  import {
    readParentPrefill,
    type ParentWorkspaceChip as ParentWorkspaceChipValue,
  } from '$features/workspace-lineage/workspace-lineage';
  import {
    buildNewWorkspaceDraftPayload,
    LEGACY_PROMPT_SESSION_KEY,
  } from './initializer/new-workspace-draft';
  import { deserializeDraftAttachments } from '$lib/components/chat/chat-draft-attachments';
  import { resolveGitHubPrefillSelection } from './initializer/github-prefill';
  import { createRepoCacheWarmer } from './initializer/warm-repo-cache';
  import { sourcePathForFile } from '$lib/in-app-file-inputs';
  import {
    matchGitHubPrefillRepo,
    type GitHubPrefillRepoCandidate,
  } from './initializer/github-prefill-repo-match';

  const activeProviderId$ = selectActiveProviderId();
  const defaultProviderId$ = selectEffectiveDefaultProviderId();
  const pttRecording$ = selectPttRecording();
  const voiceTranscribing$ = selectVoiceTranscribing();
  const logger = createLogger('CompactWorkspaceInitializer');
  const draftOwnerId = 'compact-workspace-initializer';
  const draftAuthority$ = selectWorkspaceInitializerDraftAuthority(draftOwnerId);
  const draftAdmission$ = selectPrincipalActionContext();
  const draftProvenance$ = selectPrincipalDraftProvenance();

  // Constants
  const PREFILL_KEY = 'workspace-prefill';
  const UNKNOWN_SPECIALIST_ERROR_PREFIX = 'unknown specialist:'; // i18n-ignore (daemon error prefix)

  function hasWorkspacePrefillData({ repositoryOnly = false } = {}): boolean {
    try {
      const prefill = typeof sessionStorage !== 'undefined' && sessionStorage.getItem(PREFILL_KEY);
      if (!prefill) return false;
      if (!repositoryOnly) return true;
      const data = JSON.parse(prefill);
      return !!(
        data &&
        (data.repoPath ||
          data.githubUrl ||
          data.repositoryCheckoutDraft !== undefined ||
          data.environmentType === 'remote')
      );
    } catch {
      return false;
    }
  }

  /**
   * Supported file extensions for file attachments.
   * Includes image files and common code/text-based files.
   */
  const SUPPORTED_FILE_EXTENSIONS = [
    // Image files
    '.png',
    '.jpg',
    '.jpeg',
    '.gif',
    '.webp',
    '.svg',
    '.bmp',
    // Programming languages
    '.js',
    '.jsx',
    '.ts',
    '.tsx',
    '.py',
    '.java',
    '.c',
    '.cpp',
    '.h',
    '.hpp',
    '.cs',
    '.go',
    '.rs',
    '.swift',
    '.kt',
    '.scala',
    '.rb',
    '.php',
    '.html',
    '.css',
    '.scss',
    '.sass',
    '.less',
    '.svelte',
    '.vue',
    // Configuration and data files
    '.json',
    '.yaml',
    '.yml',
    '.toml',
    '.ini',
    '.cfg',
    '.conf',
    '.xml',
    '.plist',
    '.properties',
    '.env',
    // Documentation and text files
    '.md',
    '.txt',
    '.rst',
    '.tex',
    // Shell scripts
    '.sh',
    '.bash',
    '.zsh',
    '.fish',
    // Database and query files
    '.sql',
    '.graphql',
    // Build and project files
    '.gradle',
    '.pom',
    '.bazel',
    '.bzl',
    '.dockerfile',
    '.makefile',
    // Other common text files
    '.proto',
    '.mod',
    '.hs',
    '.lua',
    '.dart',
    '.r',
    '.m',
    '.pl',
    '.ps1',
  ] as const;

  export type { InitialRepoInfo };

  interface Props {
    isExpanded: boolean;
    initialRepo?: InitialRepoInfo;
    /** Use the sidebar repository once when mounting the New Workspace dialog. */
    defaultToSidebarRepository?: boolean;
    oncreate?: () => void;
    /** Let a containing dialog own initial focus instead of focusing the prompt. */
    autoFocus?: boolean;
    /** Show contextual hints for first-time users */
    showFirstTimeHints?: boolean;
  }
  let {
    isExpanded = $bindable(false),
    initialRepo,
    defaultToSidebarRepository = false,
    oncreate,
    autoFocus = true,
    showFirstTimeHints = false,
  }: Props = $props();

  /**
   * Focus the prompt textarea (e.g., triggered by Cmd+N menu or ?create=true)
   */
  export function focus() {
    richTextarea?.focus();
  }

  /**
   * Focus the prompt textarea and select all existing content
   * (used by the modal to highlight pre-filled text)
   */
  export function focusAndSelectAll() {
    richTextarea?.focusAndSelectAll();
  }

  /**
   * Apply a starter prompt - sets the prompt text and configures a new repo
   */
  export function applyStarterPrompt(prompt: StarterPrompt) {
    // Set the repo path for a new project
    repoPath = `~/Developer/${prompt.repoName}`;
    repoType = 'local';
    isNewRepo = true;
    isValidPath = true;
    branch = 'main';

    // Set the prompt text in the rich textarea
    richTextarea?.setContent(prompt.prompt);

    // Focus the textarea
    richTextarea?.focus();
  }

  /**
   * Apply prefill data from sessionStorage (used by deep links)
   * This is called after the component is mounted to apply prefill data
   */
  export async function applyPrefill() {
    const prefillData = sessionStorage.getItem(PREFILL_KEY);
    if (prefillData) {
      submissionGeneration++;
      appStore.dispatch(clearWorkspaceInitializationResume(initializationConsumerId));
      pullContinuation = null;
      try {
        const data = JSON.parse(prefillData);
        // A parent prefill without a branch arms the default; any other prefill cancels it.
        parentDefault.prefill({
          repoPath: data.repoPath,
          branch: data.branch,
          parent: readParentPrefill(data) !== null,
        });
        logger.debug('Applying prefill data from sessionStorage', { data });

        // Apply repo and branch settings. An explicit prefill wins over form
        // state restored from persistence, so no `!repoPath` guard here — the
        // onMount reader applies the same data first, making this idempotent.
        const hasCheckoutDraft = data.repositoryCheckoutDraft !== undefined;
        const checkoutDraft = readRepositoryCheckoutDraft(data.repositoryCheckoutDraft);
        if (hasCheckoutDraft) restoreCheckout(checkoutDraft, !checkoutDraft);
        else if (data.repoPath) {
          const repositoryChanged = repositorySelectionChanged({
            repoPath: data.repoPath,
            repoType: 'local',
            githubUrl: '',
            isNewRepo: false,
          });
          repoPath = data.repoPath;
          repoType = 'local';
          githubUrl = '';
          isNewRepo = false;
          isValidPath = true;
          // Reset scope when changing repos - scope is repo-specific
          scope = '';
          // Clear stale remote/branch state from a persisted prior selection:
          // submission reads remoteSetup.workspacePath and branch regardless of
          // repoType, so a leftover value would create against the wrong
          // checkout or a branch that doesn't exist in the local repo. An
          // explicit data.branch (applied below) still wins.
          remoteSetup = null;
          // A parent prefill ("New workspace from this") starts from the default branch.
          const fromParent = readParentPrefill(data) !== null;
          if (repositoryChanged || fromParent) branch = '';
          if (fromParent) applyKnownParentDefaultBranch(data.repoPath);
        } else if (data.githubUrl) {
          // A GitHub repo from a deep link (clone, "Fix in Intent"): select it
          // the same way the Home GitHub prefill does — a local checkout of
          // that repo when one is known, else the GitHub repo itself. This
          // must override a repo restored from persisted form state, or the
          // form would create the workspace on the previously used repo.
          const match = data.githubUrl
            .trim()
            .match(
              /^(?:https?:\/\/github\.com\/|git@github\.com:)([^/]+)\/([^/]+?)(?:\.git)?(?:\/.*)?$/i,
            );
          if (match) {
            try {
              // The command palette's GitHub rows ask for the remote itself
              // (`exactRemote`); other links may resolve to a local clone.
              await preselectGitHubPrefillRepo(
                { owner: match[1], repo: match[2] },
                undefined,
                data.exactRemote === true,
              );
            } catch (e) {
              logger.warn('Failed to select the GitHub repo from prefill', { error: e });
            }
          }
        }
        if (!hasCheckoutDraft && data.branch) branch = data.branch;
        // A link for a folder with no workspace (the `intent` CLI) asks for
        // no worktree: the workspace works in the folder itself.
        if (!hasCheckoutDraft && data.repoPath && data.skipIsolation === true) skipIsolation = true;
        // A plain-folder prefill (the palette's Folder rows) runs the picker's
        // folder check, so a non-git folder opens as a plain folder (Labs).
        if (!hasCheckoutDraft && data.repoPath && data.plainFolder === true) {
          folderSelectionRevision++;
          void restoreRememberedPlainFolder(data.repoPath, true);
        }

        // Apply remote environment settings
        if (!hasCheckoutDraft && data.environmentType === 'remote' && data.sshConfig) {
          remoteSetup = {
            type: 'remote',
            ssh: data.sshConfig,
          };
        }

        // Apply prompt if provided. Push it into the editor too: the editor
        // ignores external `value` changes while focused (it protects typing),
        // and the modal focuses it on open — so the binding alone left a
        // prefilled prompt (deep links, integrations) invisible.
        if (data.prompt) {
          initialPrompt = data.prompt;
          void richTextarea?.setContent(data.prompt);
        }

        // Apply specialist if provided (match by specialist ID)
        if (data.specialist) {
          const specialists = selectSpecialists.select(appStore.state);
          const matchedSpecialist = specialists.find((s) => s.id === data.specialist);
          if (matchedSpecialist) {
            selectedSpecialist = matchedSpecialist.id;
            setupPickedThisSession = true;
            // Switch team mode based on specialist - the orchestrator uses team orchestration, everything else is single agent
            isTeamMode =
              data.specialist === selectOrchestratorSpecialist.select(appStore.state)?.id;
            logger.debug('Applied specialist from prefill', { specialistId: matchedSpecialist.id });
          } else {
            logger.warn('Specialist from prefill not found, ignoring', {
              specialist: data.specialist,
            });
          }
        }

        // Apply title if provided (used by handleSubmit instead of hardcoded '')
        if (data.title) {
          prefillTitle = data.title;
        }

        // If we have previous workspace info, set up the pending mention
        if (data.previousWorkspaceId && data.previousWorkspaceTitle) {
          pendingPreviousWorkspace = {
            id: data.previousWorkspaceId,
            title: data.previousWorkspaceTitle,
          };
        }

        // "New workspace from this": every prefill replaces the parent chip.
        parentWorkspace = readParentPrefill(data);

        // Clear the prefill data so it doesn't get reapplied on next mount
        sessionStorage.removeItem(PREFILL_KEY);

        // If autoCreate is set, signal the reactive $effect to auto-submit
        // once isValid becomes true (avoids flaky setTimeout).
        if (data.autoCreate === true || data.autoCreate === 'true') {
          logger.info('autoCreate is set, will auto-submit once form is valid');
          pendingAutoCreate = true;
        } else if (autoFocus) {
          // Focus the prompt textarea so the user can immediately type what to do
          setTimeout(() => {
            richTextarea?.focus();
          }, 100);
        }
      } catch (e) {
        logger.error('Failed to parse prefill data:', e);
        // Clear malformed data to prevent repeated failures
        sessionStorage.removeItem(PREFILL_KEY);
      }
    }
  }

  const workspaceInitializerHydrated$ = selectWorkspaceInitializerHydrated();
  const specialists$ = selectSpecialists();
  const customSpecialistsLoaded$ = selectCustomSpecialistsLoaded();
  const fileSpecialistsLoaded$ = selectFileSpecialistsLoaded();
  const compactFormState$ = selectCompactWorkspaceInitializerFormState();
  const lastSelectedRepo$ = selectWorkspaceInitializerLastSelectedRepo();
  const lastSubmittedAgent$ = selectWorkspaceInitializerLastSubmittedAgent();
  const recentRepos$ = selectWorkspaceInitializerRecentRepos();
  const defaultParentPath$ = selectWorkspaceInitializerDefaultParentPath();
  const pendingGitHubPrefill$ = selectWorkspaceInitializerPendingGitHubPrefill();

  const sidebarRepo = untrack(() =>
    defaultToSidebarRepository &&
    !initialRepo &&
    !hasWorkspacePrefillData({ repositoryOnly: true }) &&
    !$pendingGitHubPrefill$
      ? selectHomeWorkspaceRepository.select(appStore.state)
      : undefined,
  );
  const savedState = untrack(() => {
    const saved = $compactFormState$;
    if (!sidebarRepo) return saved;
    return resolveSidebarRepositoryDefault(sidebarRepo, saved);
  });
  const sidebarClearedOwnedSelection = untrack(
    () => !!sidebarRepo && savedState !== $compactFormState$ && !savedState?.repoPath,
  );
  const savedAgentSettings = $compactFormState$ ?? $lastSubmittedAgent$;

  // Form state - initialize from saved state if available
  let repoPath = $state(savedState?.repoPath ?? '');
  let repoType: 'local' | 'github' | 'gitlab' | 'remote' = $state(savedState?.repoType ?? 'local');
  let githubUrl = $state(savedState?.githubUrl ?? '');
  let branch = $state(savedState?.branch ?? '');
  let isNewRepo = $state(savedState?.isNewRepo ?? false);
  let isValidPath = $state(savedState?.isValidPath ?? false);

  function repositorySelectionChanged(
    next: Pick<
      CompactWorkspaceInitializerFormState,
      'repoPath' | 'repoType' | 'githubUrl' | 'isNewRepo'
    >,
  ): boolean {
    return (
      (next.repoPath ?? repoPath) !== repoPath ||
      (next.repoType ?? repoType) !== repoType ||
      (next.githubUrl ?? githubUrl) !== githubUrl ||
      (next.isNewRepo ?? isNewRepo) !== isNewRepo
    );
  }
  // Plain-folder workspaces (Labs). The pick is bound to its path, so any other
  // repo change (restore, prefill, new pick) drops it.
  const initializeGitChoice = createInitializeGitChoice();
  const plainFolderMode = $derived(!initializeGitChoice.initializeGit);
  let plainFolderPick = $state<{ path: string; kind: 'existing' | 'new' } | null>(null);
  let isConfirmingPlainFolder = $state(false);
  const plainFolder = $derived(
    plainFolderMode && repoType === 'local' && plainFolderPick && plainFolderPick.path === repoPath
      ? plainFolderPick.kind
      : null,
  );
  // What the picker's git switch acts on in the Existing folder tab.
  const gitSwitchFolder = $derived<'git-repo' | 'folder' | null>(
    repoType !== 'local' || !repoPath
      ? null
      : plainFolder !== null || isNewRepo
        ? 'folder'
        : 'git-repo',
  );
  // With the toggle off, git-only controls are hidden until a git repo is picked.
  const plainFolderCreate = $derived(
    plainFolderMode && repoType === 'local' && (plainFolder !== null || !repoPath),
  );
  const plainFolderWorkspaces$ = selectPlainFolderWorkspaceItems();
  const checkoutFormId = uuidv4();
  const gitlabInstance$ = selectGitLabAuthInstanceBaseUrl();
  const gitlabConfigured$ = selectGitLabAuthIsConfigured();
  const gitlabStatusReady$ = selectGitLabStatusReady();
  // GitLab projects need the host's checkout contract; main refuses capture without it.
  const gitlabCheckoutSupported$ = selectGitLabInstanceSetupSupported();
  const checkoutForm$ = selectCheckoutForm(checkoutFormId);
  const checkoutSelection$ = selectCheckoutSelection(checkoutFormId);
  const checkoutProjects$ = selectCheckoutProjects(checkoutFormId);
  const checkoutBranches$ = selectCheckoutBranches(checkoutFormId);
  const checkoutCanCreate$ = selectCheckoutCanCreate(checkoutFormId);
  const checkoutScope = $derived($checkoutForm$?.scopeKey ?? '');
  const repoCreateSupported$ = selectRepoCreateSupported();
  const workspaceLineageSupported$ = selectWorkspaceLineageSupported();
  /** "Add GitLab repo → Create": every call uses the current capture; a new one rejects. */
  function gitlabCreateSource(): RepoCreateSource {
    const scopeKey = () => {
      const form = selectCheckoutForm.select(appStore.state, checkoutFormId);
      if (form?.status !== 'ready' || !form.scopeKey)
        throw new Error(m.gitlabCheckout_retired_description());
      return form.scopeKey;
    };
    return {
      forge: 'gitlab',
      get prefix() {
        return `${($gitlabInstance$ ?? '').replace(/^https:\/\//, '').replace(/\/$/, '')}/`;
      },
      async loadOwners() {
        ensureCheckout();
        // The capture may still be pending when Create opens first.
        for (let waited = 0; waited < 15_000; waited += 100) {
          const form = selectCheckoutForm.select(appStore.state, checkoutFormId);
          if (form?.status === 'ready' && form.scopeKey) break;
          if (form?.status === 'unavailable') break;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        const action = checkoutNamespacesRequested(checkoutFormId, scopeKey());
        appStore.dispatch(action);
        const result = await action.promise;
        if (result.status !== 'ready') throw new Error(checkoutCreateFailure(result));
        return result.value.items.map((namespace) => ({
          id: namespace.fullPath,
          label: namespace.fullPath,
          kind: namespace.kind,
          ...(namespace.avatarUrl ? { avatarUrl: namespace.avatarUrl } : {}),
        }));
      },
      async checkName(owner, name) {
        const form = selectCheckoutForm.select(appStore.state, checkoutFormId);
        if (form?.status !== 'ready' || !form.scopeKey) return 'unknown';
        const action = checkoutProjectNameChecked(
          checkoutFormId,
          form.scopeKey,
          `${owner}/${name}`,
        );
        appStore.dispatch(action);
        return action.promise;
      },
      async create(request) {
        const scope = scopeKey();
        const action = checkoutProjectCreateRequested(checkoutFormId, scope, {
          namespacePath: request.owner,
          name: request.name,
          visibility: request.private ? 'private' : 'public',
        });
        appStore.dispatch(action);
        const result = await action.promise;
        if (result.status === 'ready') {
          pickCheckoutProject(result.value.project.projectPath, scope);
          return;
        }
        throw Object.assign(new Error(checkoutCreateFailure(result)), {
          reason: result.status === 'unavailable' ? result.reason : undefined,
        });
      },
    };
  }
  const gitlabCreate = gitlabCreateSource();
  function checkoutCreateFailure(result: CheckoutUnavailable | { status: 'unsupported' }): string {
    return result.status === 'unavailable'
      ? checkoutFailureMessage(result)
      : m.workspace_repoCreate_failed_label();
  }
  function restoreCheckout(draft: RepositoryCheckoutDraft | undefined, invalid = false) {
    repoType = 'gitlab';
    repoPath = '';
    branch = '';
    githubUrl = '';
    remoteSetup = null;
    isNewRepo = false;
    isValidPath = false;
    scope = '';
    skipIsolation = false;
    selectedPRBranch = '';
    selectedPRTargetBranch = '';
    selectedPRNumber = null;
    appStore.dispatch(
      invalid ? invalidDraftOpened(checkoutFormId) : checkoutOpened(checkoutFormId, draft),
    );
  }
  function ensureCheckout() {
    if (!selectCheckoutForm.select(appStore.state, checkoutFormId))
      appStore.dispatch(checkoutOpened(checkoutFormId));
  }
  function recoverCheckout(scopeKey: string) {
    const form = selectCheckoutForm.select(appStore.state, checkoutFormId);
    if ((form?.scopeKey ?? '') !== scopeKey) return;
    error = null;
    if (form?.scopeKey) appStore.dispatch(recoveryRequested(checkoutFormId, scopeKey));
    else appStore.dispatch(checkoutOpened(checkoutFormId, form?.draft ?? undefined));
  }
  function pickCheckoutProject(path: string, scopeKey: string) {
    if (selectCheckoutForm.select(appStore.state, checkoutFormId)?.scopeKey !== scopeKey) return;
    repoType = 'gitlab';
    repoPath = path;
    githubUrl = '';
    remoteSetup = null;
    branch = '';
    scope = '';
    isNewRepo = false;
    isValidPath = false;
    skipIsolation = false;
    selectedPRBranch = '';
    selectedPRTargetBranch = '';
    selectedPRNumber = null;
    appStore.dispatch(projectSelected(checkoutFormId, scopeKey, path));
  }
  function pickRecentCheckoutProject(projectPath: string, instanceBaseUrl: string) {
    if (!$gitlabStatusReady$ || !$gitlabConfigured$ || instanceBaseUrl !== $gitlabInstance$) return;
    const form = selectCheckoutForm.select(appStore.state, checkoutFormId);
    if (form?.status === 'unavailable') return;
    if (form?.scopeKey) {
      if (form.status === 'ready' && form.capture?.instanceBaseUrl === instanceBaseUrl)
        pickCheckoutProject(projectPath, form.scopeKey);
      return;
    }
    restoreCheckout({ instanceBaseUrl, projectPath, mode: form?.mode });
  }
  const gitlabPicker = $derived<GitLabProjectPickerProps>({
    authenticated: $gitlabStatusReady$ && $gitlabConfigured$,
    scopeKey: checkoutScope,
    instanceBaseUrl: $gitlabInstance$,
    query: $checkoutForm$?.projectQuery ?? '',
    page: checkoutPickerPage($checkoutForm$, $checkoutProjects$, 'projects'),
    copy: checkoutPickerCopy('projects'),
    selectedProjectPath: $checkoutForm$?.project?.projectPath,
    selectedProject:
      $checkoutForm$?.status === 'ready' &&
      $checkoutForm$.capture?.instanceBaseUrl === $gitlabInstance$
        ? ($checkoutForm$.project ?? undefined)
        : undefined,
    onOpenChange: (open) => {
      if (open) ensureCheckout();
    },
    onSearch: (query, scopeKey) =>
      appStore.dispatch(projectQueryChanged(checkoutFormId, scopeKey, query)),
    submitLabel: m.gitlabCheckout_useLink_label(),
    onSubmit: /^https?:\/\//i.test($checkoutForm$?.projectQuery.trim() ?? '')
      ? (query, scopeKey) => {
          if (selectCheckoutForm.select(appStore.state, checkoutFormId)?.scopeKey !== scopeKey)
            return;
          repoType = 'gitlab';
          repoPath = '';
          githubUrl = '';
          remoteSetup = null;
          branch = '';
          scope = '';
          isNewRepo = false;
          isValidPath = false;
          skipIsolation = false;
          selectedPRBranch = '';
          selectedPRTargetBranch = '';
          selectedPRNumber = null;
          appStore.dispatch(urlSubmitted(checkoutFormId, scopeKey, query.trim()));
        }
      : undefined,
    onMore: (scopeKey) => appStore.dispatch(projectsMoreRequested(checkoutFormId, scopeKey)),
    onSelect: pickCheckoutProject,
    onSelectRecent: pickRecentCheckoutProject,
    onRecover: recoverCheckout,
    // The capture's own daemon must create; the hello alone could name another socket.
    ...($repoCreateSupported$ && $checkoutForm$?.repoCreateSupported
      ? { create: gitlabCreate }
      : {}),
  });
  const gitlabBranchPicker = $derived<GitLabBranchPickerProps>({
    isLoading: $checkoutForm$?.resolvingBranch,
    scopeKey: checkoutScope,
    instanceBaseUrl: $checkoutForm$?.capture?.instanceBaseUrl,
    projectPath: $checkoutForm$?.project?.projectPath ?? '',
    query: $checkoutForm$?.branchQuery ?? '',
    page: checkoutPickerPage($checkoutForm$, $checkoutBranches$, 'branches'),
    copy: checkoutPickerCopy('branches'),
    selectedBranch: $checkoutForm$?.branch ?? undefined,
    placeholder: m.workspace_branchSelector_selectBranch_label(),
    protectedLabel: m.gitlabCheckout_protected_label(),
    onSearch: (query, scopeKey) =>
      appStore.dispatch(branchQueryChanged(checkoutFormId, scopeKey, query)),
    onMore: (scopeKey) => appStore.dispatch(branchesMoreRequested(checkoutFormId, scopeKey)),
    onSelect: (choice, scopeKey) =>
      appStore.dispatch(branchSelected(checkoutFormId, scopeKey, choice)),
    onRecover: recoverCheckout,
  });
  onDestroy(() => appStore.dispatch(checkoutClosed(checkoutFormId)));
  // Scope is repo-specific - only restore if saved for the same repo
  let scope = $state(
    savedState?.scope && savedState?.repoPath === savedState?.scopeRepoPath ? savedState.scope : '',
  ); // Scope for subdirectories of git repos
  let remoteSetup: any = $state(savedState?.remoteSetup ?? null);
  // Prompt text drafts live in the daemon (drafts.*, PROTOCOL §5.16) and are
  // restored asynchronously below so they survive full app restarts
  let initialPrompt = $state('');
  // Context items for attachments: images (thumbnail pills) and staged
  // non-image files (path-only until placed at workspace.create redemption)
  let contextItems = $state<ContextItem[]>([]);
  // Start On: a remote agent starts from the workspace's last commit, which a
  // new repository or a plain folder lacks, so then the first agent stays here.
  const startOnBackendOnly = $derived<'new-repo' | 'plain-folder' | null>(
    plainFolder !== null ? 'plain-folder' : isNewRepo ? 'new-repo' : null,
  );
  // Use saved state first, then fall back to last submitted values, then defaults
  // NOTE: selectedSpecialist can be null (meaning "General / no specialist").
  // We check !== undefined instead of using ?? because null is a valid value
  // and ?? treats null as nullish, which would incorrectly fall through to the
  // first-launch default.
  // First-launch default: single-agent Developer when the resolved specialist
  // set carries it, else General (null).
  const defaultSingleAgentSpecialist: string | null = $specialists$.some(
    ({ id }) => id === DEFAULT_NEW_WORKSPACE_SPECIALIST_ID,
  )
    ? DEFAULT_NEW_WORKSPACE_SPECIALIST_ID
    : null;
  let selectedSpecialist = $state<string | null>(
    savedState?.selectedSpecialist !== undefined
      ? savedState.selectedSpecialist
      : savedAgentSettings?.selectedSpecialist !== undefined
        ? savedAgentSettings.selectedSpecialist
        : defaultSingleAgentSpecialist,
  );
  // Restore agent settings as one record so an absent/cleared override cannot
  // fall through to a stale last-submitted effort for a different model.
  // A persisted bare model id is attributed to the provider persisted alongside it;
  // only a legacy pre-triple compound id carries its own prefix.
  const restoredModel = savedAgentSettings?.selectedModel;
  const restoredModelProvider = savedAgentSettings?.selectedProvider;
  const currentProviderAtInit = restoredModelProvider || $activeProviderId$ || $defaultProviderId$;
  const isModelForCurrentProvider =
    !restoredModel ||
    (splitLegacyCompoundId(restoredModel).providerId ??
      restoredModelProvider ??
      $defaultProviderId$) === currentProviderAtInit;

  let selectedModel = $state<string | undefined>(
    isModelForCurrentProvider ? restoredModel : undefined,
  );
  // Track if user explicitly overrode the model (vs using specialist default)
  let modelWasOverridden = $state<boolean>(
    isModelForCurrentProvider ? (savedAgentSettings?.modelWasOverridden ?? false) : false,
  );
  let selectedReasoningEffort = $state<string | undefined>(
    isModelForCurrentProvider ? savedAgentSettings?.selectedReasoningEffort : undefined,
  );
  // Track if team mode is selected (the orchestrator specialist coordinates).
  // Defaults to single-agent mode on first launch; a remembered choice wins.
  let isTeamMode = $state<boolean>(savedAgentSettings?.isTeamMode ?? false);
  // Start On: remembered machine id ('' = the current backend). The row
  // resolves it against the machines available now (selectEffectiveStartOn).
  let startOnMachineId = $state<string>(savedAgentSettings?.startOnMachineId ?? '');

  function resetUnavailableSpecialist(): void {
    selectedSpecialist = isTeamMode
      ? (selectOrchestratorSpecialist.select(appStore.state)?.id ?? null)
      : null;
  }
  // Track which provider the user selected for the initial agent
  // Keep the remembered provider/model pair; otherwise inherit Settings.
  // The effect below adopts a default after Settings hydration when unselected.
  let selectedProvider = $state<string>(currentProviderAtInit);
  let prefillTitle = $state('');
  /** "New workspace from this": the parent chip; removing it keeps the repo and branch. */
  let parentWorkspace = $state<ParentWorkspaceChipValue | null>(null);

  // Funnel tracking — fires at most once per form session, reset in clearForm()
  let hasFiredClick = $state(false);
  let hasFiredType = $state(false);

  // Setup script state — session-local: the default is restored per repo
  // from the repo config / localStorage last-used, never from persisted
  // form state.
  let setupScript = $state('');
  let showSetupScript = $state(false); // Always collapsed on mount
  let showSetupScriptPicker = $state(false);
  let createSetupScript = $state(false);
  function openSetupScript(createNew = false) {
    // The editor captures the persistent field as its focus-return target.
    controlsContainer?.querySelector<HTMLElement>('[data-setup-script-trigger]')?.focus();
    createSetupScript = createNew;
    showSetupScript = true;
  }
  let setupScriptName = $state('Custom');
  let setupScriptNameSource = $state<SetupScriptNameSource>('custom');
  let isCustomSetupScript = $state(false);
  let setupScriptExplicit = false;
  let repoConfigError = $state(false);

  function selectSetupScript(choice: SetupScriptChoice) {
    setupScript = choice.content;
    setupScriptName = choice.name;
    setupScriptNameSource = choice.source;
    isCustomSetupScript = choice.source === 'custom';
    setupScriptExplicit = true;
  }

  // Repo-committed setup script from <repo>/.intent/config.json (local repos
  // read the file over IPC; GitHub repos use `github.repoConfig.get`).
  // Cached alongside the repo it was fetched for so stale results are never applied.
  let repoConfigScript = $state<string | null>(null);
  let repoConfigScriptRepo = $state<string | null>(null);
  // True while the repo-config probe is in flight (spinner on the setup-script control).
  let isRepoConfigLoading = $state(false);

  const setupScriptIdentity = $derived<RepoIdentity>({
    path: repoPath,
    type: repoType,
    githubUrl: repoType === 'github' ? githubUrl : null,
    branch: repoType === 'gitlab' ? $checkoutSelection$?.branch : branch,
    gitlab:
      repoType === 'gitlab' &&
      $checkoutForm$?.status === 'ready' &&
      $checkoutForm$.capture &&
      $checkoutForm$.project
        ? {
            instanceBaseUrl: $checkoutForm$.capture.instanceBaseUrl,
            projectPath: $checkoutForm$.project.projectPath,
            checkoutId: $checkoutForm$.capture.checkoutId,
            revision: $checkoutForm$.capture.revision,
            commitSha: $checkoutSelection$?.commitSha,
          }
        : null,
  });
  const setupScriptRepoKey = $derived(
    repoType === 'gitlab' ? repoIdentityKey(setupScriptIdentity) : repoPath,
  );
  const setupScriptProbeKey = $derived(probeIdentityKey(setupScriptIdentity));

  // Helper to restore the default setup script for a repo.
  // Priority: repo-committed `.intent/config.json` setupScript > last used for
  // this repo > generic "Copy config files only" template.
  function restoreLastUsedSetupScript(repo: string) {
    // GitHub selections key last-used by path + source URL: the path is only
    // the clone destination, which two different repos can share.
    const ghUrl = repoType === 'github' ? githubUrl : undefined;
    const lastUsed = repo ? getLastUsedSetupScript(repo, ghUrl) : undefined;
    const genericTemplate = SETUP_SCRIPT_TEMPLATES.find((t) => t.id === 'generic');
    const choice = chooseDefaultSetupScript({
      repoConfigScript: repoConfigScriptRepo === setupScriptProbeKey ? repoConfigScript : null,
      lastUsed,
      genericTemplate: genericTemplate
        ? { name: genericTemplate.name, content: getTemplateContent(genericTemplate) }
        : undefined,
    });
    setupScript = choice.content;
    setupScriptName = choice.name;
    setupScriptNameSource = choice.source;
    isCustomSetupScript = false;
  }

  // Skip isolation toggle (work directly in the repo folder, no isolated checkout)
  let skipIsolation = $state(readSkipIsolation(savedState) ?? false);

  // Git availability state: null = checking, true = found, false = not found,
  // 'unknown' = the probe couldn't run (transport failure / daemon unreachable)
  const gitAvailability$ = selectWorkspaceInitializerGitAvailability();
  const gitAvailable = $derived($gitAvailability$);
  // A plain-folder create needs no git, so it never shows the git banners or hint.
  const gitNoticeAvailability = $derived(plainFolderCreate ? true : gitAvailable);

  // GitHub auth state - tracks if user needs to authenticate for private repos
  let githubAuthNeeded = $state<'none' | 'not-authenticated' | 'no-access'>('none');

  // Branch status - received from BranchSelector
  // We always auto-pull when behind, so we just need to track the status for the pull operation
  let branchBehind = $state(0);
  let shouldPullBeforeCreate = $state(true);
  let pullError = $state<string | null>(null);
  let showPullConflictDialog = $state(false);
  let isPulling = $state(false);
  // Track the selected PR's source branch and number (for "Use PR branch" suggestion and auto-linking)
  let selectedPRBranch = $state<string>('');
  let selectedPRNumber = $state<number | null>(null);
  // The PR's target (base) branch — sent as `baseRef` on create so the
  // workspace diffs/merges against the PR's merge target (PROTOCOL §5.1)
  let selectedPRTargetBranch = $state<string>('');

  function usePrBranch() {
    if (!selectedPRBranch) return;
    branch = selectedPRBranch;
    document.dispatchEvent(
      new CustomEvent('initializer-branch-updated', { detail: { branch: selectedPRBranch } }),
    );
  }

  let didApplyHydratedCompactState = $state(false);
  let didApplyHydratedLastSelectedRepo = $state(false);
  let hasInitialPrefillData = $state(hasWorkspacePrefillData());

  // Whether the user explicitly picked a model in this form session. Late
  // hydration (the applyAgentSettings re-application below) must not
  // overwrite an in-session pick with restored state (intent-hq/monorepo#2678).
  let modelPickedThisSession = $state(false);
  let effortPickedThisSession = $state(false);
  // Whether the user (or a prefill naming an agent) chose any part of the
  // agent setup in this form session. Repository switches never override it;
  // unlike the flags above it is not set by automatic effort reconciliation.
  let setupPickedThisSession = $state(false);
  const agentSetupPinned = () =>
    modelPickedThisSession || effortPickedThisSession || setupPickedThisSession;

  function applyAgentSettings(settings: CompactWorkspaceInitializerFormState | null | undefined) {
    if (!settings || agentSetupPinned()) return;
    if (settings.selectedSpecialist !== undefined) selectedSpecialist = settings.selectedSpecialist;
    if (settings.isTeamMode !== undefined) isTeamMode = settings.isTeamMode;
    if (settings.startOnMachineId !== undefined) startOnMachineId = settings.startOnMachineId;
    selectedProvider = settings.selectedProvider ?? selectedProvider;
    const model = settings.selectedModel;
    // A persisted bare model id belongs to the provider persisted with it;
    // only a legacy pre-triple compound id carries its own prefix.
    const savedModelAccepted =
      !!model &&
      (splitLegacyCompoundId(model).providerId ??
        settings.selectedProvider ??
        $defaultProviderId$) === selectedProvider;
    if (savedModelAccepted) {
      selectedModel = model;
      modelWasOverridden = settings.modelWasOverridden ?? modelWasOverridden;
    }
    selectedReasoningEffort =
      !model || savedModelAccepted ? settings.selectedReasoningEffort : undefined;
  }

  function applyCompactFormState(formState: CompactWorkspaceInitializerFormState) {
    if (formState.repoType === 'gitlab')
      restoreCheckout(readRepositoryCheckoutDraft(formState.repositoryCheckoutDraft));
    repoPath = formState.repoPath ?? repoPath;
    repoType = formState.repoType ?? repoType;
    githubUrl = formState.githubUrl ?? githubUrl;
    branch = formState.branch ?? branch;
    isNewRepo = formState.isNewRepo ?? isNewRepo;
    isValidPath = formState.isValidPath ?? isValidPath;
    scope =
      formState.scope && formState.repoPath === formState.scopeRepoPath ? formState.scope : scope;
    remoteSetup = formState.remoteSetup ?? remoteSetup;
    // Keep the provider paired with an in-session pick: restoring a different
    // provider would trip the picker's provider-mismatch effect and clear it.
    if (!agentSetupPinned()) {
      selectedProvider = formState.selectedProvider ?? selectedProvider;
    }
    skipIsolation = readSkipIsolation(formState) ?? skipIsolation;
    applyAgentSettings(formState);
  }

  function applyLastSelectedRepo(data: WorkspaceInitializerRepoSelection) {
    appStore.dispatch(checkoutClosed(checkoutFormId));
    repoPath = data.path || '';
    repoType = data.type || 'local';
    githubUrl = data.githubUrl || '';
    isNewRepo = data.isNewRepo || false;
    isValidPath = data.isValidPath ?? false;
    scope = data.scope || '';
  }

  /**
   * Reopen a plain folder remembered from the last create (Labs) as an
   * existing plain folder with the git switch off. The folder is checked
   * first: one that has become a git repository opens as a git repo, and a
   * missing or unreadable one, or Labs off, preselects nothing.
   * With `prefilled`, `path` is already selected as a local repo (a palette
   * Folder row): the same check then only upgrades it to a plain folder.
   */
  let folderSelectionRevision = 0;

  async function restoreRememberedPlainFolder(path: string, prefilled = false) {
    const revision = folderSelectionRevision;
    let status: {
      exists: boolean;
      isDirectory: boolean;
      isGitRepo: boolean;
      isSubdirectoryOfGitRepo?: boolean;
      relativePathFromGitRoot?: string;
    } | null = null;
    try {
      const result = await invoke<any>('file:getDirectoryStatus', { path });
      status = result?.success && result.data ? result.data : null;
    } catch (err) {
      logger.warn('Failed to check the remembered plain folder', err);
    }
    // Anything picked while the folder was checked wins.
    const selectionTaken = prefilled ? repoPath !== path || repoType !== 'local' : !!repoPath;
    if (!mounted || revision !== folderSelectionRevision || selectionTaken || repoType === 'gitlab')
      return;
    if (!status?.exists || !status.isDirectory) return;
    if (status.isGitRepo || status.isSubdirectoryOfGitRepo) {
      applyLastSelectedRepo({
        path,
        type: 'local',
        isValidPath: true,
        scope: status.isSubdirectoryOfGitRepo ? status.relativePathFromGitRoot : undefined,
      });
      return;
    }
    if (!initializeGitChoice.available) return;
    if (initializeGitChoice.initializeGit) initializeGitChoice.set(false);
    applyLastSelectedRepo({ path, type: 'local', isValidPath: true });
    plainFolderPick = { path, kind: 'existing' };
  }

  function isBlockedLocalRepoSelection(
    type: string | undefined,
    path: string | undefined,
  ): boolean {
    if ((type && type !== 'local') || !path) return false;
    const workspaces: WorkspaceCheckoutPaths[] = [
      ...(appStore.state?.workspace?.workspaces &&
      typeof selectPlainFolderWorkspaceItems.select === 'function'
        ? selectPlainFolderWorkspaceItems.select(appStore.state)
        : []),
      ...(sidebarRepo?.workspaces ?? []),
    ];
    return isOwnedOrDaemonManagedRepoPath(path, workspaces);
  }

  $effect(() => {
    if (!$workspaceInitializerHydrated$ || didApplyHydratedCompactState) return;
    if ($compactFormState$) {
      const savedBlocked =
        sidebarClearedOwnedSelection ||
        isBlockedLocalRepoSelection($compactFormState$.repoType, $compactFormState$.repoPath);
      if (!repoPath && !savedBlocked) applyCompactFormState($compactFormState$);
      else applyAgentSettings($compactFormState$);
    } else if ($lastSubmittedAgent$) {
      applyAgentSettings($lastSubmittedAgent$);
    }
    didApplyHydratedCompactState = true;
  });

  /**
   * Replace the whole agent setup (mode, specialist, provider, model, effort)
   * with a remembered one, so nothing from the previous repository's setup
   * leaks through fields the remembered setup leaves unset.
   */
  async function replaceAgentSettings(settings: WorkspaceInitializerAgentSettings) {
    if (setupPickedThisSession) return;
    const provider = settings.selectedProvider || $activeProviderId$ || $defaultProviderId$;
    const model = settings.selectedModel;
    const modelAccepted =
      !!model &&
      (splitLegacyCompoundId(model).providerId ??
        settings.selectedProvider ??
        $defaultProviderId$) === provider;
    isTeamMode = settings.isTeamMode ?? false;
    startOnMachineId = settings.startOnMachineId ?? '';
    selectedSpecialist =
      settings.selectedSpecialist !== undefined
        ? settings.selectedSpecialist
        : defaultSingleAgentSpecialist;
    if (provider !== selectedProvider && modelAccepted && selectedModel === model) {
      // Same model id under another provider: let the picker drop the previous
      // override first, so the remembered one pairs with the new provider (a
      // different id re-pairs on its own).
      selectedModel = undefined;
      modelWasOverridden = false;
      selectedProvider = provider;
      await tick();
      if (setupPickedThisSession) return;
    }
    selectedProvider = provider;
    selectedModel = modelAccepted ? model : undefined;
    modelWasOverridden = modelAccepted ? (settings.modelWasOverridden ?? false) : false;
    selectedReasoningEffort =
      !model || modelAccepted ? settings.selectedReasoningEffort : undefined;
  }

  // Remember-per-repository: when the selected repository settles on a new
  // identity, switch to the agent setup last used to create a workspace there
  // (or back to the global last-used setup for a repository with none).
  const agentRepoKey = $derived(
    agentSettingsRepoKey({
      type: repoType,
      path: repoPath,
      githubUrl,
      remote: remoteSetup
        ? { host: remoteSetup.host, workspacePath: remoteSetup.workspacePath }
        : null,
      gitlab:
        repoType === 'gitlab' && $checkoutForm$?.capture && $checkoutForm$.project
          ? {
              instanceBaseUrl: $checkoutForm$.capture.instanceBaseUrl,
              projectPath: $checkoutForm$.project.projectPath,
            }
          : null,
    }),
  );
  let lastAgentRepoKey: string | undefined;
  $effect(() => {
    const repoKey = agentRepoKey;
    if (!$workspaceInitializerHydrated$ || !didApplyHydratedCompactState) return;
    untrack(() => {
      const settings = repoAgentSettingsToApply({
        previousRepoKey: lastAgentRepoKey,
        repoKey,
        remembered: repoKey
          ? selectWorkspaceInitializerAgentForRepo.select(appStore.state, repoKey)
          : null,
        fallback: $compactFormState$ ?? $lastSubmittedAgent$,
      });
      if (repoKey !== null) lastAgentRepoKey = repoKey;
      if (settings) void replaceAgentSettings(settings);
    });
  });

  $effect(() => {
    const lastSelectedRepo = $lastSelectedRepo$;
    const recentRepos = $recentRepos$;
    const usableLastSelectedRepo =
      !sidebarClearedOwnedSelection &&
      lastSelectedRepo &&
      !isBlockedLocalRepoSelection(lastSelectedRepo.type, lastSelectedRepo.path)
        ? lastSelectedRepo
        : null;
    const usableRecentRepos = sidebarClearedOwnedSelection
      ? []
      : recentRepos.filter((repo) => !isBlockedLocalRepoSelection(repo.type, repo.path));
    const hydrationAction = getLastSelectedRepoHydrationAction({
      isHydrated: $workspaceInitializerHydrated$,
      alreadyHandled: didApplyHydratedLastSelectedRepo,
      hasPrefillData: hasInitialPrefillData,
      isFormPersistenceEnabled: debugConfig.get('enableFormPersistence'),
      currentRepoPath: repoType === 'gitlab' ? 'gitlab' : repoPath,
      hasLastSelectedRepo: !!usableLastSelectedRepo,
      recentRepos: usableRecentRepos,
      canCreateMember: $currentHostRole$ === 'member' && $canCreateWorkspace$,
    });

    if (hydrationAction === 'wait') return;

    didApplyHydratedLastSelectedRepo = true;
    if (hydrationAction === 'restore' && usableLastSelectedRepo?.plainFolder) {
      void restoreRememberedPlainFolder(usableLastSelectedRepo.path);
    } else if (hydrationAction === 'restore' && usableLastSelectedRepo) {
      applyLastSelectedRepo(usableLastSelectedRepo);
    } else if (hydrationAction === 'restore-recent' && usableRecentRepos.length > 0) {
      // Fall back to the most recently used repository
      applyLastSelectedRepo(mapRecentRepoToSelection(usableRecentRepos[0]));
    } else if (hydrationAction === 'create-member-default') {
      // Ordinary editable New selection, under the member's local default.
      // Workspace and agent IDs still come only from the daemon's create reply.
      const parent = $defaultParentPath$ || '~/Developer';
      const separator = parent.includes('\\') ? '\\' : '/';
      applyLastSelectedRepo({
        path: `${parent.replace(/[\\/]+$/, '')}${separator}workspace-${crypto.randomUUID()}`,
        type: 'local',
        isNewRepo: true,
        isValidPath: true,
      });
    }
  });

  // Restore the modal draft (prompt text + image attachments) from the daemon
  // (drafts.get under the reserved sentinel keys, PROTOCOL §5.16) so it
  // survives app restarts. Gates the save effect below until it settles so an
  // initial empty save cannot clear a not-yet-restored draft. Non-fatal.
  let draftRestored = $state(false);
  let draftRestoreCancelled = false;
  let draftRestoreApplied = false;
  let draftRestoreRequestId = $state(crypto.randomUUID());
  let draftOwnerAdmission: string | null | undefined = undefined;
  let draftProvenance: string | undefined;
  // The initialization saga clears the daemon draft on a successful create.
  // Prevent the emptied local form and teardown from scheduling a second write.
  let draftCleared = false;
  $effect(() => {
    const admission = $draftAdmission$;
    const provenance = $draftProvenance$;
    if (draftOwnerAdmission === admission) return;
    const priorRequestId = draftRestoreRequestId;
    const hadOwner = draftOwnerAdmission !== undefined && draftOwnerAdmission !== null;
    draftOwnerAdmission = admission;
    draftRestored = false;
    draftRestoreApplied = false;
    if (hadOwner)
      appStore.dispatch(workspaceInitializerDraftOwnerReleased(draftOwnerId, priorRequestId));
    if (admission === null) return;
    const provenanceReplaced = draftProvenance !== undefined && provenance !== draftProvenance;
    if (provenanceReplaced) {
      initialPrompt = '';
      contextItems = [];
      richTextarea?.clear();
    }
    if (provenance !== null) draftProvenance = provenance;
    draftRestoreRequestId = crypto.randomUUID();
    appStore.dispatch(
      workspaceInitializerDraftRestoreRequested(
        draftOwnerId,
        draftRestoreRequestId,
        LEGACY_PROMPT_SESSION_KEY,
        admission,
        provenanceReplaced,
        provenance ?? undefined,
      ),
    );
  });
  $effect(() => {
    const restore = $draftAuthority$.restore;
    const restoreRequestId = draftRestoreRequestId;
    if (
      !restore ||
      restore.requestId !== restoreRequestId ||
      restore.status === 'pending' ||
      draftRestoreApplied ||
      draftRestoreCancelled
    )
      return;
    draftRestoreApplied = true;
    if (restore.status === 'restored') {
      const restoredItems = deserializeDraftAttachments(restore.attachments);
      if (restoredItems.length > 0 && contextItems.length === 0) contextItems = restoredItems;
      if (restore.text && !initialPrompt) {
        initialPrompt = restore.text;
        setTimeout(() => {
          if (!draftRestoreCancelled && draftRestoreRequestId === restoreRequestId)
            richTextarea?.setContent(restore.text);
        }, 50);
      }
    }
    draftRestored = true;
  });

  // Save the draft to the daemon (debounced) so it survives app restarts.
  // Empty text with no attachments is the documented clear (PROTOCOL §5.16).
  // Only the cheap dependency reads run per keystroke. `contextItems` is only
  // ever reassigned wholesale, so the reference read is sufficient for
  // reactivity. If the restore failed, the saver skips an empty save so it
  // can't clear a daemon draft we never got to read.
  $effect(() => {
    if (!draftRestored || draftCleared) return;
    const payload = buildNewWorkspaceDraftPayload(initialPrompt, contextItems);
    if (payload)
      appStore.dispatch(
        workspaceInitializerDraftSaveScheduled(
          draftOwnerId,
          payload,
          draftRestoreRequestId,
          selectPrincipalActionContext.select(appStore.state) ?? undefined,
        ),
      );
  });

  // A reload (cmd+R) or window close inside the debounce window would drop
  // the newest keystrokes — flush the pending save on unload and destroy.
  const flushDraftSave = () => {
    if (draftCleared) return;
    appStore.dispatch(
      workspaceInitializerDraftFlushRequested(
        draftOwnerId,
        draftRestoreRequestId,
        selectPrincipalActionContext.select(appStore.state) ?? undefined,
      ),
    );
  };
  onMount(() => {
    window.addEventListener('beforeunload', flushDraftSave);
    return () => window.removeEventListener('beforeunload', flushDraftSave);
  });
  onDestroy(() => {
    draftRestoreCancelled = true;
    if (isDetachingInitialization()) {
      if (!draftCleared) {
        draftCleared = true;
        const admission = selectPrincipalActionContext.select(appStore.state) ?? undefined;
        appStore.dispatch(
          workspaceInitializerDraftSaveCancelled(draftOwnerId, draftRestoreRequestId, admission),
        );
        appStore.dispatch(
          workspaceInitializerDraftClearRequested(
            draftOwnerId,
            crypto.randomUUID(),
            draftRestoreRequestId,
            admission,
          ),
        );
      }
    } else {
      flushDraftSave();
    }
    appStore.dispatch(workspaceInitializerDraftOwnerReleased(draftOwnerId, draftRestoreRequestId));
  });

  // Notify context mention pills when the branch changes (for switch-to-pr-branch feature)
  $effect(() => {
    if (branch) {
      document.dispatchEvent(
        new CustomEvent('initializer-branch-updated', {
          detail: { branch },
        }),
      );
    }
  });

  // Repo, branch and agent choices are saved only after a successful create
  // (clearForm), so cancelling New space keeps the last-created choices. The
  // message and attachment draft above is saved as the user types.

  // When the active provider changes externally (e.g. user switches in settings),
  // update the form's selected provider and clear the stale model selection.
  let previousActiveProvider = $activeProviderId$;
  $effect(() => {
    const newProviderId = $activeProviderId$;
    const currentProvider = untrack(() => selectedProvider);
    if (
      newProviderId &&
      newProviderId !== currentProvider &&
      (!currentProvider || (previousActiveProvider && newProviderId !== previousActiveProvider))
    ) {
      selectedProvider = newProviderId;
    }
    previousActiveProvider = newProviderId;
  });

  // A specialist can disappear while this form is closed. Only discard a
  // persisted selection after both custom/file rosters are authoritative;
  // the bundled-only startup fallback cannot prove a custom id disappeared.
  $effect(() => {
    if (
      $customSpecialistsLoaded$ &&
      $fileSpecialistsLoaded$ &&
      selectedSpecialist &&
      !$specialists$.some(({ id }) => id === selectedSpecialist)
    ) {
      resetUnavailableSpecialist();
    }
  });

  // Track previous workspace info for inserting @ mention after mount
  let pendingPreviousWorkspace: { id: string; title: string } | null = $state(null);

  // Flag for reactive auto-submit: set by applyPrefill() when autoCreate is requested.
  // The $effect below watches this + isValid to submit once form validation settles.
  let pendingAutoCreate = $state(false);

  // Ref to RepoAndBranchPicker for focusing the input after prefill
  let repoAndBranchPicker: any = $state(null);

  // Preload Linear and Sentry issues as soon as this component mounts
  // so they're ready when the user expands the form
  onMount(() => {
    appStore.dispatch(ensureSpecialistsLoaded());
    if (repoType === 'gitlab' && !selectCheckoutForm.select(appStore.state, checkoutFormId))
      restoreCheckout(readRepositoryCheckoutDraft(savedState?.repositoryCheckoutDraft));
    logger.debug('Preloading issues on mount');
    preloadIssues();

    appStore.dispatch(workspaceInitializerGitCheckRequested());

    // First check for prefill data from sessionStorage (takes priority over persisted Redux state)
    // This is set when:
    // - User clicks "Archive and start new space"
    // - Deep links with create params
    // - Other navigation patterns that need to prefill the form
    const prefillData = sessionStorage.getItem(PREFILL_KEY);
    if (prefillData) {
      try {
        const data = JSON.parse(prefillData);
        // A parent prefill without a branch arms the default; any other prefill cancels it.
        parentDefault.prefill({
          repoPath: data.repoPath,
          branch: data.branch,
          parent: readParentPrefill(data) !== null,
        });
        logger.debug('Applying prefill data from sessionStorage', { data });

        // Apply repo and branch settings — a repoPath prefill is always a
        // local repo, so set the full selection (clearing any restored
        // github state) so the picker opens on the Existing folder tab
        const hasCheckoutDraft = data.repositoryCheckoutDraft !== undefined;
        const checkoutDraft = readRepositoryCheckoutDraft(data.repositoryCheckoutDraft);
        if (hasCheckoutDraft) restoreCheckout(checkoutDraft, !checkoutDraft);
        else if (data.repoPath) {
          const repositoryChanged = repositorySelectionChanged({
            repoPath: data.repoPath,
            repoType: 'local',
            githubUrl: '',
            isNewRepo: false,
          });
          repoPath = data.repoPath;
          repoType = 'local';
          githubUrl = '';
          isNewRepo = false;
          isValidPath = true;
          // Reset scope when changing repos - scope is repo-specific
          scope = '';
          // Clear stale remote/branch state from a persisted prior selection:
          // submission reads remoteSetup.workspacePath and branch regardless of
          // repoType, so a leftover value would create against the wrong
          // checkout or a branch that doesn't exist in the local repo. An
          // explicit data.branch (applied below) still wins.
          remoteSetup = null;
          // A parent prefill ("New workspace from this") starts from the default branch.
          const fromParent = readParentPrefill(data) !== null;
          if (repositoryChanged || fromParent) branch = '';
          if (fromParent) applyKnownParentDefaultBranch(data.repoPath);
        }
        if (!hasCheckoutDraft && data.branch) branch = data.branch;
        // A link for a folder with no workspace (the `intent` CLI) asks for
        // no worktree: the workspace works in the folder itself.
        if (!hasCheckoutDraft && data.repoPath && data.skipIsolation === true) skipIsolation = true;

        // Apply remote environment settings
        if (!hasCheckoutDraft && data.environmentType === 'remote' && data.sshConfig) {
          remoteSetup = {
            type: 'remote',
            ssh: data.sshConfig,
          };
        }

        // Apply prompt if provided
        if (data.prompt) {
          initialPrompt = data.prompt;
        }

        // Apply specialist if provided (match by specialist ID)
        if (data.specialist) {
          const specialists = selectSpecialists.select(appStore.state);
          const matchedSpecialist = specialists.find(
            (s: { id: string }) => s.id === data.specialist,
          );
          if (matchedSpecialist) {
            selectedSpecialist = matchedSpecialist.id;
            setupPickedThisSession = true;
            // Switch team mode based on specialist - the orchestrator uses team orchestration, everything else is single agent
            isTeamMode =
              data.specialist === selectOrchestratorSpecialist.select(appStore.state)?.id;
            logger.debug('Applied specialist from prefill (onMount)', {
              specialistId: matchedSpecialist.id,
            });
          } else {
            logger.warn('Specialist from prefill not found (onMount), ignoring', {
              specialist: data.specialist,
            });
          }
        }

        // If we have previous workspace info, set up the pending mention
        // This will trigger the $effect that inserts the @ mention with the seed prompt
        if (data.previousWorkspaceId && data.previousWorkspaceTitle) {
          pendingPreviousWorkspace = {
            id: data.previousWorkspaceId,
            title: data.previousWorkspaceTitle,
          };
        }

        parentWorkspace = readParentPrefill(data);

        // Do NOT remove PREFILL_KEY here — applyPrefill() (called by +page.svelte
        // after tick()) still needs to read it for autoCreate and other fields.
        // applyPrefill() is the single owner that reads and removes the key.
      } catch (e) {
        logger.error('Failed to parse prefill data:', e);
        // Clear malformed data to prevent repeated failures
        sessionStorage.removeItem(PREFILL_KEY);
        hasInitialPrefillData = false;
      }
    }
  });

  // Reactive auto-submit: when applyPrefill() sets pendingAutoCreate, this $effect
  // fires once isValid becomes true, avoiding the flaky setTimeout approach.
  $effect(() => {
    if (pendingAutoCreate && isValid) {
      pendingAutoCreate = false;
      logger.info('Auto-submitting workspace creation form');
      handleSubmit();
    }
  });

  // Insert the @ mention for previous workspace after the RichTextarea is ready
  $effect(() => {
    if (pendingPreviousWorkspace && richTextarea) {
      const workspaceInfo = pendingPreviousWorkspace;
      // Clear immediately to prevent re-running
      pendingPreviousWorkspace = null;

      // Wait for the editor to be fully initialized, then set content and insert mention
      setTimeout(async () => {
        if (richTextarea) {
          // Clear any existing content first to ensure we start fresh
          richTextarea.clear();

          // Build the content by inserting text segments and mention inline
          // Note: We use insertText for the prefix to avoid HTML stripping trailing whitespace
          // that can happen with setContent + markdown processing
          richTextarea.insertText('I just finished ');

          // Then insert the mention at the end (insertMention adds a space after)
          // Use shared constants for URL construction
          const specUrl = noteUrl('spec', workspaceInfo.id);
          richTextarea.insertMention({
            id: 'spec',
            label: workspaceInfo.title,
            type: 'note',
            uri: specUrl,
            meta: {
              workspaceId: workspaceInfo.id,
              isExternalLink: true,
              // Also store the full URL in meta for fallback
              fullUrl: specUrl,
            },
          });

          // Insert the trailing text inline (not using setContent to avoid newlines)
          richTextarea.insertText(m.workspace_compactInitializer_nextIWantTo_text());
        }
      }, 200);
    }
  });

  // Preselect the repo matching a pending prefill's owner/repo: current +
  // recent repos first (stored metadata, then git-remote probes), GitHub clone
  // flow when nothing matches, and 'keep' (no change) on errors so the
  // last-used repo stays selected (non-fatal).
  async function preselectGitHubPrefillRepo(
    target: { owner: string; repo: string },
    isStale?: () => boolean,
    exactRemote = false,
  ) {
    const candidates: GitHubPrefillRepoCandidate[] = [];
    if (repoPath && repoType !== 'remote' && repoType !== 'gitlab') {
      candidates.push({ path: repoPath, type: repoType, githubUrl: githubUrl || undefined });
    }
    for (const recent of $recentRepos$) {
      candidates.push({
        path: recent.path,
        type: recent.type,
        name: recent.name,
        owner: recent.owner,
        githubUrl: recent.githubUrl,
      });
    }
    const selection = await matchGitHubPrefillRepo({
      owner: target.owner,
      repo: target.repo,
      exactRemote,
      candidates,
      probeRemote: async (path) => {
        if (typeof window === 'undefined' || !window.electronAPI) return null;
        const response = await invoke<{
          success?: boolean;
          data?: { owner?: string; repo?: string };
        }>('git-tracking:get-remote-url', { repoPath: path });
        return response?.success && response.data?.owner && response.data?.repo
          ? { owner: response.data.owner, repo: response.data.repo }
          : null;
      },
    });
    if (isStale?.()) return;
    if (selection.kind === 'keep') return;
    if (selection.kind === 'local') {
      // Already selected — leave the form (incl. branch) untouched
      if (repoType === 'local' && repoPath === selection.path) return;
      const detail = { path: selection.path, type: 'local' as const, isValidPath: true };
      handleRepoChange({ detail } as CustomEvent<typeof detail>);
    } else {
      // Picked-repo GitHub selection: `path` carries the owner/repo shorthand
      // (mirroring RepoSelector's path-less GitHub picks), no local path.
      const detail = {
        path: selection.path,
        type: 'github' as const,
        githubUrl: selection.githubUrl,
        isValidPath: true,
      };
      handleRepoChange({ detail } as CustomEvent<typeof detail>);
    }
  }

  // Consume a pending GitHub issue/PR prefill (set by the chat link action menu's
  // "Start new workspace…"): clear it from the store immediately so it never
  // re-applies, preselect the repo matching the link's owner/repo, resolve PR
  // branch info via git-tracking:get-pull-request (fetch failures degrade to a
  // minimal mention), then insert the context mention pill through the same
  // path as the Add-context issue picker.
  //
  // The pending value is cleared before the awaited work, so a rapid second
  // prefill can start while an earlier one is still resolving. A generation
  // counter drops stale runs after each await: only the latest prefill may
  // change the repo selection or insert its mention.
  let gitHubPrefillGeneration = 0;
  $effect(() => {
    const prefill = $pendingGitHubPrefill$;
    if (prefill && richTextarea) {
      appStore.dispatch(clearWorkspaceInitializerPendingGitHubPrefill());
      const generation = ++gitHubPrefillGeneration;
      const isStale = () => generation !== gitHubPrefillGeneration;
      void (async () => {
        try {
          const snapshot = $state.snapshot(prefill);
          await preselectGitHubPrefillRepo(snapshot, isStale);
          if (isStale()) return;
          const selection = await resolveGitHubPrefillSelection(snapshot);
          if (isStale()) return;
          handleIssueSelect(`#${prefill.number}`, selection);
          // Home already read the PR head. Reflect that exact branch in the form
          // as well as selectedPRBranch, which the create request submits.
          if (snapshot.kind === 'pr' && snapshot.sourceBranch) {
            handleBranchChange(
              new CustomEvent('branchChange', { detail: { branch: snapshot.sourceBranch } }),
            );
          }
          if (autoFocus) richTextarea?.focus();
        } catch (err) {
          logger.error('Failed to apply GitHub prefill', err);
        }
      })();
    }
  });

  // Detected GitHub owner/repo from local git remote
  let detectedGitHubOwner = $state<string | null>(null);
  let detectedGitHubRepo = $state<string | null>(null);

  // Track last applied initial repo to avoid re-applying (string key avoids $state proxy mismatch)
  let lastAppliedInitialRepoKey = '__uninitialized__';

  // Apply initial repo when provided and focus the prompt input
  $effect(() => {
    const repoKey = getInitialRepoKey(initialRepo);
    if (initialRepo && repoKey !== lastAppliedInitialRepoKey) {
      const repo = initialRepo;
      // Defer state writes to break the synchronous effect cascade.
      // untrack() does NOT help here — it only prevents reads from tracking,
      // but writes to $state still propagate synchronously to subscribers.
      // queueMicrotask breaks out of the synchronous effect execution context.
      queueMicrotask(() => {
        lastAppliedInitialRepoKey = repoKey;
        const formState = mapInitialRepoToFormState(repo);
        const repositoryChanged = repositorySelectionChanged(formState);
        if (formState.repoType === 'gitlab')
          restoreCheckout(formState.repositoryCheckoutDraft, formState.invalidCheckoutDraft);

        if (formState.repoPath !== undefined) repoPath = formState.repoPath;
        if (formState.isValidPath !== undefined) isValidPath = formState.isValidPath;
        if (formState.isNewRepo !== undefined) isNewRepo = formState.isNewRepo;
        if (formState.scope !== undefined) scope = formState.scope;
        if (formState.branch !== undefined && (repositoryChanged || formState.branch !== ''))
          branch = formState.branch;
        if (formState.repoType !== undefined) repoType = formState.repoType;
        if (formState.githubUrl !== undefined) githubUrl = formState.githubUrl;
        if (formState.remoteSetup) remoteSetup = formState.remoteSetup;
        if (formState.pendingPreviousWorkspace) {
          pendingPreviousWorkspace = formState.pendingPreviousWorkspace;
        }
      });
    }
  });

  $effect(() => {
    if (!isExpanded || !autoFocus) return;
    // Focus the prompt input after the form expands
    const focusTimer = setTimeout(() => {
      richTextarea?.focus();
    }, 100);
    return () => clearTimeout(focusTimer);
  });

  // Listen for global enhance prompt shortcut (Cmd+/)
  $effect(() => {
    if (!isExpanded) return;
    if (typeof window === 'undefined') return;

    const handleEnhancePromptEvent = () => {
      handleEnhancePrompt();
    };

    window.addEventListener('chat:enhance-prompt', handleEnhancePromptEvent);

    return () => {
      window.removeEventListener('chat:enhance-prompt', handleEnhancePromptEvent);
    };
  });

  // Check for GitHub PRs with source branches when editor content is restored from sessionStorage
  // This ensures the "Use PR branch" suggestion appears for restored context mentions
  // Also fetches branch info for PRs that are missing it (e.g., from base64 context)
  $effect(() => {
    if (!richTextarea) return;

    // Small delay to ensure the editor has parsed the content
    setTimeout(async () => {
      const contextMentions = richTextarea?.getContextMentions() ?? [];
      logger.debug('Checking for GitHub PRs in restored content', {
        mentionCount: contextMentions.length,
        selectedPRBranch,
      });

      // Early return if there are no context mentions (no need to process)
      if (contextMentions.length === 0) return;

      // First, look for PRs that already have sourceBranch set
      const prWithBranch = contextMentions.find((mention: any) => {
        if (mention.itemType !== 'github-issue' && mention.itemType !== 'github-pr') return false;
        try {
          const metadata = mention.metadata ? JSON.parse(mention.metadata) : null;
          return metadata?.sourceBranch && metadata.sourceBranch.length > 0;
        } catch {
          return false;
        }
      });

      if (prWithBranch) {
        try {
          const metadata = prWithBranch.metadata ? JSON.parse(prWithBranch.metadata) : null;
          if (metadata?.sourceBranch) {
            // Always update both branch and PR number together to avoid race conditions
            // where handleContentChange sets selectedPRBranch but not selectedPRNumber
            if (!selectedPRBranch) {
              selectedPRBranch = metadata.sourceBranch;
            }
            if (selectedPRBranch === metadata.sourceBranch) {
              // Re-sync the target even when the source matched an existing
              // selection — same head, different merge target must not go stale.
              selectedPRTargetBranch = metadata.targetBranch ?? '';
            }
            const prNumMatch = prWithBranch.identifier?.match(/#(\d+)$/);
            selectedPRNumber = prNumMatch ? parseInt(prNumMatch[1], 10) : null;
            logger.debug('Restored selectedPRBranch from context mention', {
              branch: metadata.sourceBranch,
              prNumber: selectedPRNumber,
            });
          }
        } catch {
          // Ignore parse errors
        }
        return; // Already have a branch, no need to fetch
      }

      // If no PR with branch found, look for GitHub PRs without sourceBranch and fetch it
      const prWithoutBranch = contextMentions.find((mention: any) => {
        if (mention.itemType !== 'github-issue' && mention.itemType !== 'github-pr') return false;
        if (mention.provider !== 'github') return false;
        try {
          const metadata = mention.metadata ? JSON.parse(mention.metadata) : null;
          // PR without sourceBranch or with empty sourceBranch
          return !metadata?.sourceBranch || metadata.sourceBranch.length === 0;
        } catch {
          return true; // If we can't parse metadata, it likely needs fetching
        }
      });

      logger.debug('PR detection result', {
        prWithBranch: prWithBranch?.identifier ?? null,
        prWithoutBranch: prWithoutBranch?.identifier ?? null,
        selectedPRBranch,
      });

      if (
        prWithoutBranch &&
        !selectedPRBranch &&
        typeof window !== 'undefined' &&
        window.electronAPI
      ) {
        // Parse identifier: format is "owner/repo#number"
        const identifier = prWithoutBranch.identifier;
        const match = identifier?.match(/^([^/]+)\/([^#]+)#(\d+)$/);
        if (!match) {
          logger.debug('Could not parse PR identifier', { identifier });
          return;
        }

        const [, owner, repo, numberStr] = match;
        const number = parseInt(numberStr, 10);

        try {
          logger.debug('Fetching PR branch info for restored context mention', {
            owner,
            repo,
            number,
          });
          const response = await invoke<any>('git-tracking:get-pull-request', {
            owner,
            repo,
            number,
          });
          if (response?.success && response.data?.sourceBranch) {
            selectedPRBranch = response.data.sourceBranch;
            selectedPRTargetBranch = response.data.targetBranch ?? '';
            selectedPRNumber = number;
            logger.debug('Fetched and set selectedPRBranch from restored context mention', {
              branch: response.data.sourceBranch,
              prNumber: number,
            });
          }
        } catch (err) {
          logger.warn('Failed to fetch PR branch info for restored context mention', {
            identifier,
            error: err,
          });
        }
      }
    }, 200);
  });

  // §5.31 gate — enhance is auggie-only; an unresolved effective provider
  // ('') resolves the gate closed (mirrors the daemon: unset never defaults
  // to auggie).
  const enhanceAvailable = $derived(isEnhancePromptAvailable($defaultProviderId$));

  // Enhance prompt state
  let isEnhancing = $state(false);
  let enhanceRequestId = $state(0);
  let cancelledRequestId = $state(-1);

  // UI state
  let isCreating = $state(false);
  // Non-zero while dropped/pasted/selected files are being converted to
  // context items (FileReader is async) — submit is gated on it so a create
  // can't race the conversion and silently drop the attachment. A counter
  // (not a boolean) so overlapping conversions don't clear the gate early.
  let processingImageCount = $state(0);
  const isProcessingImages = $derived(processingImageCount > 0);
  let creationStage = $state(0); // 0-3 for progress stages
  const initializationConsumerId = `compact-workspace-initializer:${uuidv4()}`;
  const initializationOutcome$ =
    selectWorkspaceInitializationOutcomeForConsumer(initializationConsumerId);
  let activeInitializationSeq: number | null = null;
  let activeInitialization = $state.raw<{
    seq: number;
    resourceId: string;
    generation: number;
    current: () => boolean;
  } | null>(null);
  let consumedInitializationSeq: number | null = null;

  function isDetachingInitialization(): boolean {
    if (activeInitializationSeq === null || !isCreating) return false;
    const outcome =
      typeof selectWorkspaceInitializationOutcomeForConsumer.select === 'function'
        ? selectWorkspaceInitializationOutcomeForConsumer.select(
            appStore.state,
            initializationConsumerId,
          )
        : $initializationOutcome$;
    return outcome?.seq === activeInitializationSeq && outcome.status === 'pending';
  }

  function releaseInitialization(seq: number) {
    appStore.dispatch(clearWorkspaceInitializationOutcome(initializationConsumerId, seq));
    if (activeInitializationSeq === seq) activeInitializationSeq = null;
    if (activeInitialization?.seq === seq) activeInitialization = null;
  }

  $effect(() => {
    const outcome = $initializationOutcome$;
    const active = activeInitialization;
    if (
      !active ||
      !outcome ||
      outcome.seq !== active.seq ||
      outcome.resourceId !== active.resourceId
    )
      return;
    if (outcome.status === 'pending') {
      if (outcome.prepared) isPulling = outcome.prepared.pull;
      return;
    }
    if (consumedInitializationSeq === outcome.seq) return;
    consumedInitializationSeq = outcome.seq;
    void tick().then(() => consumeWorkspaceInitialization(active, outcome));
  });
  // progressId of the in-flight create — drives the live progress label/bar
  // on the Create button; null when no create is running.
  let activeCreateProgressId: string | null = $state(null);
  let error: string | null = $state(null);
  // The create failure behind `error`, shown in the shared creation error box
  // (cause, guidance, Try again, and Continue for `base-refresh-failed`). It
  // applies only while `error` still holds its message, so every existing
  // `error = null` reset also hides the box.
  let createFailure: {
    message: string;
    errorCode: string | null;
    baseRefreshFailure: BaseRefreshFailure | null;
    /** The repository and base the failed create used; see `createFormKey`. */
    formKey: string;
  } | null = $state(null);
  // Repository and base of the latest submitted create. Continue re-sends the
  // same create, so it is offered only while the form still matches it.
  let submittedFormKey = '';
  const createFormKey = $derived(
    JSON.stringify([
      repoType,
      repoPath,
      githubUrl,
      branch,
      selectedPRBranch,
      selectedPRTargetBranch,
    ]),
  );
  let controlsContainer: HTMLDivElement | null = $state(null);
  let richTextarea: RichTextarea | null = $state(null);

  // Image upload state
  let fileInputRef: HTMLInputElement | undefined = $state();
  let isDraggingOver = $state(false);

  // Progress messages to show during creation - makes wait feel shorter
  const CREATION_STAGES = [
    m.workspace_compactInitializer_stagePreparing_label(),
    m.workspace_compactInitializer_stageGitBranch_label(),
    m.workspace_compactInitializer_stageEnvironment_label(),
    m.workspace_compactInitializer_stageAlmostReady_label(),
  ];

  // Cycle through creation stages while creating
  $effect(() => {
    if (!isCreating) {
      creationStage = 0;
      return;
    }

    // Advance through stages every ~1.5 seconds
    const interval = setInterval(() => {
      creationStage = Math.min(creationStage + 1, CREATION_STAGES.length - 1);
    }, 1500);

    return () => clearInterval(interval);
  });

  // Generation counter guarding the remote-URL probe against out-of-order
  // async responses after rapid repo switches
  let remoteUrlProbeGeneration = 0;

  // Fetch remote URL when local repo path changes
  $effect(() => {
    const path = repoPath;
    const type = repoType;
    const generation = ++remoteUrlProbeGeneration;

    // Clear synchronously so a repo switch never briefly shows the previous
    // repo's detected owner/repo
    detectedGitHubOwner = null;
    detectedGitHubRepo = null;

    // Only fetch for local repos with valid paths
    if (type !== 'local' || !path || (!path.startsWith('/') && !path.startsWith('~'))) {
      return;
    }

    // Fetch the remote URL for the local repo
    (async () => {
      try {
        const response =
          typeof window !== 'undefined' && window.electronAPI
            ? await invoke<any>('git-tracking:get-remote-url', {
                repoPath: path,
              })
            : undefined;
        // Drop stale responses: the repo changed while this probe was in flight
        if (generation !== remoteUrlProbeGeneration) {
          return;
        }
        if (response?.success && response.data?.owner && response.data?.repo) {
          detectedGitHubOwner = response.data.owner;
          detectedGitHubRepo = response.data.repo;
          logger.debug('Detected GitHub from local repo', {
            path,
            owner: response.data.owner,
            repo: response.data.repo,
          });
        }
      } catch (err) {
        logger.debug('Failed to get remote URL for repo', { path, error: err });
      }
    })();
  });

  // Opportunistically warm the daemon's repo cache whenever a GitHub repo is
  // selected (restored form state, prefill, or an explicit pick), so a
  // subsequent create hydrates from an already-fresh cache. Fire-and-forget:
  // dedupes per githubUrl within this form instance and swallows all errors.
  const repoCacheWarmer = createRepoCacheWarmer();
  $effect(() => {
    const type = repoType;
    // Only read githubUrl for GitHub selections so the effect doesn't track
    // it (and re-run) while a local/remote repo is selected.
    if (type !== 'gitlab')
      repoCacheWarmer.warm({ repoType: type, githubUrl: type === 'github' ? githubUrl : '' });
  });

  // Auto-restore last used setup script when the repo changes, and re-probe
  // the repo config when the GitHub branch changes (monorepo#835). This
  // ensures the setup script name/content are correct in the button bar
  // without requiring the user to open the setup script modal. The scheduler
  // keys runs on repo identity + ref: repo switches restore and probe at
  // once, branch-only changes re-probe debounced.
  const setupScriptProbeScheduler = createRepoConfigProbeScheduler();
  let previousSetupScriptProbeKey: string | null = null;
  let disposeProbeAfterInitialization = false;
  onDestroy(() => {
    if (isDetachingInitialization() && releaseCompactPreparation !== null) {
      disposeProbeAfterInitialization = true;
      return;
    }
    setupScriptProbeScheduler.dispose();
  });
  $effect(() => {
    const identity = setupScriptIdentity;
    const path = setupScriptRepoKey;
    const key = setupScriptProbeKey;
    const scope = checkoutScope;
    const selected = repoType === 'gitlab' ? $checkoutSelection$ : null;
    untrack(() => {
      if (previousSetupScriptProbeKey !== key) {
        showSetupScript = false;
        showSetupScriptPicker = false;
        previousSetupScriptProbeKey = key;
        repoConfigScript = null;
        repoConfigScriptRepo = null;
        repoConfigError = false;
        if (setupScriptNameSource === 'repo-config' && !isCustomSetupScript) {
          setupScriptExplicit = false;
          restoreLastUsedSetupScript(path ?? '');
        }
      }
    });

    setupScriptProbeScheduler.onSelectionChange({
      identity,
      onRepoChange: ({ preservedRestoredState }) => {
        // Repo changed — invalidate any cached repo-config script
        repoConfigScript = null;
        repoConfigScriptRepo = null;
        setupScriptExplicit = false;
        showSetupScript = false;
        showSetupScriptPicker = false;

        // On initial mount, don't override if there's already a setup script
        // set (e.g., from restored form state). On repo switches, always
        // restore.
        if (!preservedRestoredState) {
          // Restore last used script for this repo (or clear if no saved script exists)
          if (path) {
            restoreLastUsedSetupScript(path);
          } else {
            setupScript = '';
            setupScriptName = 'Custom';
            setupScriptNameSource = 'custom';
            isCustomSetupScript = false;
          }
        }
      },
      getCurrentIdentity: () => setupScriptIdentity,
      readScript: selected
        ? async () => {
            const { mode: _mode, ...query } = selected;
            const action = checkoutRepoConfigRequested(checkoutFormId, scope, query);
            appStore.dispatch(action);
            const result = await action.promise;
            if (result.status !== 'ready') throw new Error('REPOSITORY_CONFIG_UNAVAILABLE');
            return toRepoConfigSubset(result.value.config).setupScript;
          }
        : undefined,
      onProbeError: () => {
        repoConfigError = true;
      },
      getSetupScript: () => setupScript,
      isSetupScriptModalOpen: () => showSetupScript,
      isCustomSetupScript: () => isCustomSetupScript || setupScriptExplicit,
      setLoading: (loading) => (isRepoConfigLoading = loading),
      onProbeResult: (script) => {
        repoConfigScript = script;
        repoConfigScriptRepo = key;
        repoConfigError = false;
      },
      applyScript: (script) => {
        setupScript = script;
        setupScriptName = REPO_CONFIG_SCRIPT_NAME;
        setupScriptNameSource = 'repo-config';
        isCustomSetupScript = false;
      },
    });
  });

  // Derived validation
  // For GitHub repos, also require successful branch fetch (no auth issues)
  // `gitAvailable === 'unknown'` (probe couldn't run) does NOT block: only a
  // daemon-confirmed missing git (false) or a still-pending probe (null) gates.
  // A failed/placing attachment pill also blocks (retry or remove to proceed).
  // New Workspace → Import a session: Create waits while the picked session's
  // repository and branch are still being matched (see selectImportSession).
  let importSessionMatching = $state(false);
  const isValid = $derived(
    $canCreateWorkspace$ &&
      // A plain folder needs no git.
      (plainFolder !== null || gitAvailable === true || gitAvailable === 'unknown') &&
      (plainFolder !== null
        ? !!repoPath && isValidPath
        : repoType === 'gitlab'
          ? $checkoutCanCreate$
          : !!repoPath &&
            isValidPath &&
            // No worktree on a local folder needs no branch (it may not be a repo).
            (isNewRepo ||
              !!branch ||
              repoType === 'remote' ||
              (skipIsolation && repoType === 'local')) &&
            (repoType !== 'github' || githubAuthNeeded === 'none')) &&
      !hasBlockingAttachments(contextItems) &&
      !importSessionMatching,
  );

  /**
   * The user flipped the git switch in the picker's Existing folder or New tab.
   * For a picked git repo it is the isolation setting (on: its own worktree;
   * off: in place on its current branch), shared with the branch selector.
   * Otherwise it drops a pick made for the other mode and reopens that tab. A
   * GitHub/GitLab selection stays until a folder is picked (cloning is always git).
   */
  function handleInitializeGitChange(value: boolean, tab: 'local' | 'new') {
    folderSelectionRevision++;
    // Read before the choice flips: the plain-folder kind derives from it.
    const folder = gitSwitchFolder;
    initializeGitChoice.set(value);
    if (repoType !== 'local' || !repoPath) return;
    if (tab === 'local' && folder === 'git-repo') {
      skipIsolation = !value;
      return;
    }
    if (plainFolderPick?.path === repoPath || isNewRepo) {
      repoPath = '';
      isNewRepo = false;
      isValidPath = false;
      branch = '';
      scope = '';
      plainFolderPick = null;
      // Clearing the pick remounts the picker; keep the user in the same tab.
      void tick().then(() => repoAndBranchPicker?.openFolderSelection?.(tab));
    }
  }

  // Derived GitHub repo info for IssueSuggestions
  const githubRepoInfo = $derived.by(() => {
    if (repoType === 'gitlab') return null;
    // First try the explicit GitHub URL
    if (githubUrl) {
      return parseGitHubUrl(githubUrl);
    }
    // Try detected owner/repo from local repo's remote URL
    if (detectedGitHubOwner && detectedGitHubRepo) {
      return { owner: detectedGitHubOwner, repo: detectedGitHubRepo };
    }
    // Then try the repoPath (might be owner/repo format from GitHub selection)
    if (repoPath) {
      return parseGitHubUrl(repoPath);
    }
    return null;
  });

  // Collapse handler - blurs textarea and collapses
  function collapse() {
    isExpanded = false;
    // Blur any focused element within the container
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  }

  // Global keyboard shortcuts when expanded
  $effect(() => {
    if (!isExpanded) return;

    function handleGlobalKeydown(e: KeyboardEvent) {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      // The containing dialog owns dismissal; menus own their own Escape.
      if (controlsContainer?.closest('[data-slot="dialog-content"]')) return;
      if (e.target instanceof Element && e.target.closest('[role="menu"], [role="listbox"]'))
        return;
      e.preventDefault();
      collapse();
    }

    window.addEventListener('keydown', handleGlobalKeydown);
    return () => window.removeEventListener('keydown', handleGlobalKeydown);
  });

  // Listen for switch-to-pr-branch events from context mention pills
  $effect(() => {
    function handleSwitchToPRBranch(e: CustomEvent<{ branch: string; prIdentifier: string }>) {
      const newBranch = e.detail.branch;
      logger.debug('Switching to PR branch', { newBranch, prIdentifier: e.detail.prIdentifier });
      branch = newBranch;

      // Dispatch event to update context mention pills about the new branch
      document.dispatchEvent(
        new CustomEvent('initializer-branch-updated', {
          detail: { branch: newBranch },
        }),
      );
    }

    document.addEventListener('switch-to-pr-branch', handleSwitchToPRBranch as EventListener);
    return () => {
      document.removeEventListener('switch-to-pr-branch', handleSwitchToPRBranch as EventListener);
    };
  });

  function handleBlur() {
    // Use a small delay to check if focus moved to a control within the expanded area
    // This prevents the UI from collapsing when clicking on controls like RepoSelector
    setTimeout(() => {
      const activeElement = document.activeElement;
      // If focus moved to an element within the controls container, keep isFocused true
      if (controlsContainer && activeElement && controlsContainer.contains(activeElement)) {
        return; // Don't set isFocused to false
      }
      // Also check if focus is still within the main container (for portal-rendered dropdowns)
      const mainContainer = controlsContainer?.closest('.relative');
      if (mainContainer && activeElement && mainContainer.contains(activeElement)) {
        // Check if we're interacting with a Select or Popover (common UI components)
        const isSelectOrPopover = activeElement.closest(
          '[role="listbox"], [role="dialog"], [data-radix-portal]',
        );
        if (isSelectOrPopover) {
          return; // Don't set isFocused to false when interacting with dropdowns
        }
      }
    }, 100);
  }
  function handleRepoChange(
    event: CustomEvent<{
      path: string;
      type: 'local' | 'github' | 'remote';
      githubUrl?: string;
      isNewRepo?: boolean;
      isValidPath?: boolean;
      scope?: string;
      remoteSetup?: any;
      plainFolder?: 'existing' | 'new';
    }>,
  ) {
    // Another codebase pick replaces the session's codebase: drop the import.
    if (!applyingImportSessionMatch) {
      cancelImportSessionMatch();
      importSessionPick = null;
    }
    const repositoryChanged =
      repositorySelectionChanged({
        repoPath: event.detail.path,
        repoType: event.detail.type,
        githubUrl: event.detail.githubUrl || '',
        isNewRepo: !!event.detail.isNewRepo,
      }) || plainFolderPick?.kind !== event.detail.plainFolder;
    appStore.dispatch(checkoutClosed(checkoutFormId));
    folderSelectionRevision++;
    repoPath = event.detail.path;
    repoType = event.detail.type === 'remote' ? 'remote' : event.detail.type;
    plainFolderPick = event.detail.plainFolder
      ? { path: event.detail.path, kind: event.detail.plainFolder }
      : null;
    // A plain folder has no PR context; drop one picked before switching.
    if (plainFolderPick) selectedPRNumber = null;
    isNewRepo = event.detail.isNewRepo || false;
    isValidPath = event.detail.isValidPath ?? false;
    scope = event.detail.scope || '';
    githubUrl = event.detail.githubUrl || '';
    if (repositoryChanged || event.detail.type === 'remote') {
      branch = isNewRepo
        ? 'main'
        : event.detail.type === 'remote'
          ? event.detail.remoteSetup?.branch || 'main'
          : '';
    }

    // Handle remote setup from repo selector
    if (event.detail.type === 'remote' && event.detail.remoteSetup) {
      remoteSetup = event.detail.remoteSetup;
      logger.info('Remote setup selected via repo selector', { setup: remoteSetup });
    } else {
      // Clear remote setup when switching to local or github
      remoteSetup = null;
    }

    // GitHub repos require an isolated checkout - reset skipIsolation if switching to github type
    if (event.detail.type === 'github') {
      skipIsolation = false;
    }
    // The git switch decides how a local pick is worked on (Labs): a git repo
    // follows it, a new repository works in place on main with no new branch.
    if (initializeGitChoice.visible && event.detail.type === 'local') {
      const next = skipIsolationForPick(
        plainFolderPick && plainFolderMode ? 'plain' : isNewRepo ? 'new-repo' : 'git-repo',
        initializeGitChoice.initializeGit,
      );
      if (next !== null) skipIsolation = next;
    }

    // Reselecting the same repository does not reload BranchSelector.
    if (repositoryChanged) {
      githubAuthNeeded = 'none';
      branchBehind = 0;
      pullError = null;
      selectedPRBranch = '';
      selectedPRTargetBranch = '';
    }
  }

  // New Workspace → Import a session: the picked session becomes the first agent.
  let importSessionPick = $state<SessionImportSelection | null>(null);
  // Each repo/branch match for a picked session gets a revision. Any other
  // repo or branch change, a new pick, or a submit bumps it, so a late result
  // never overrides the user's choice or a create already under way.
  let importSessionRevision = 0;
  // True only while a match result is being applied through the shared handlers.
  let applyingImportSessionMatch = false;

  function cancelImportSessionMatch() {
    importSessionRevision++;
    importSessionMatching = false;
  }

  function applyImportSessionMatch(apply: () => void) {
    applyingImportSessionMatch = true;
    try {
      apply();
    } finally {
      applyingImportSessionMatch = false;
    }
  }

  /**
   * The git root holding the session: the daemon's `repoRoot` (the tab picks it),
   * else a known repository or the folder's status on the daemon host.
   */
  async function sessionRepositoryRoot(pick: SessionImportSelection): Promise<string | null> {
    if (pick.repoRoot) return pick.repoRoot;
    const cwd = pick.cwd;
    const recent = matchSessionRepository(cwd, [
      ...(repoPath && repoType === 'local' ? [{ path: repoPath, type: 'local' as const }] : []),
      ...$recentRepos$,
    ]);
    if (recent) return recent.path;
    try {
      const result = await invoke<{
        success?: boolean;
        data?: {
          exists?: boolean;
          isGitRepo?: boolean;
          isSubdirectoryOfGitRepo?: boolean;
          relativePathFromGitRoot?: string;
        };
      }>('file:getDirectoryStatus', { path: cwd });
      const status = result?.success ? result.data : undefined;
      if (!status?.exists) return null;
      if (status.isGitRepo) return cwd;
      if (status.isSubdirectoryOfGitRepo && status.relativePathFromGitRoot)
        return gitRootFromSubdirectory(cwd, status.relativePathFromGitRoot);
    } catch (err) {
      logger.debug('Could not check the imported session folder', err);
    }
    return null;
  }

  /**
   * Pick (or clear) a session to import. Preselects the repository holding the
   * session's cwd and, when it still exists there, its last branch as the base.
   */
  async function selectImportSession(pick: SessionImportSelection | null) {
    const revision = ++importSessionRevision;
    importSessionPick = pick;
    importSessionMatching = !!pick;
    if (!pick) return;
    const current = () => mounted && revision === importSessionRevision;
    try {
      const root = await sessionRepositoryRoot(pick);
      if (!current() || !root) return;
      if (repoType !== 'local' || repoPath !== root) {
        const detail = { path: root, type: 'local' as const, isValidPath: true };
        applyImportSessionMatch(() => handleRepoChange({ detail } as CustomEvent<typeof detail>));
      }
      if (!pick.gitBranch) return;
      const listing = await appClient.git.getBranches(root, true);
      if (!current() || repoPath !== root) return;
      const base = sessionBaseBranch(pick.gitBranch, listing);
      if (base)
        applyImportSessionMatch(() =>
          handleBranchChange(new CustomEvent('branch', { detail: { branch: base } })),
        );
    } finally {
      if (revision === importSessionRevision) importSessionMatching = false;
    }
  }

  // A GitLab or other non-local pick also replaces the session's codebase.
  $effect(() => {
    if (importSessionPick && !importSessionMatching && repoType !== 'local')
      untrack(() => (importSessionPick = null));
  });

  const importSessionChoice = {
    get selected() {
      return importSessionPick;
    },
    onSelect: (pick: SessionImportSelection) => void selectImportSession(pick),
  };

  // "New workspace from this" starts from the repository's default branch, ahead of the
  // picker's saved or checked-out branch (`parent-default-branch.ts`).
  const parentDefault = createParentDefaultBranch();
  let lastBranchList: { repoPath: string; info: BranchListInfo } | null = null;
  /** The parent's repository list is already here: select its default now. */
  function applyKnownParentDefaultBranch(path: string) {
    if (lastBranchList?.repoPath !== path) return;
    const selected = parentDefault.take(path, lastBranchList.info.defaultBranch);
    if (selected) branch = selected;
  }
  function handleBranchesLoaded(info: BranchListInfo) {
    lastBranchList = { repoPath, info };
    const selected = parentDefault.take(repoPath, info.defaultBranch);
    if (selected) branch = selected;
  }

  function handleBranchChange(event: CustomEvent<{ branch: string; explicit?: boolean }>) {
    // A branch the user picks wins over a pending parent default.
    if (event.detail.explicit) parentDefault.cancel();
    logger.debug('handleBranchChange called', { branch: event.detail.branch });
    if (!applyingImportSessionMatch) cancelImportSessionMatch();
    branch = event.detail.branch;

    // Dispatch event for context mention pills to know the current branch
    document.dispatchEvent(
      new CustomEvent('initializer-branch-updated', {
        detail: { branch: event.detail.branch },
      }),
    );

    // Reset pull error when branch changes
    pullError = null;
  }

  /**
   * Handle branch status updates from BranchSelector
   * BranchSelector now manages fetching and provides accurate status
   */
  function handleBranchStatusChange(
    status: import('./initializer/BranchSelector.svelte').BranchStatus,
  ) {
    logger.debug('Branch status updated from BranchSelector', status);
    branchBehind = status.behind;
    // Note: hasUncommittedChanges and isCurrentBranch are now handled by BranchSelector's UI
  }

  // Extract repo name from GitHub URL for display

  let submissionGeneration = 0;
  let mounted = true;
  let releaseCompactPreparation: (() => void) | null = null;
  onDestroy(() => {
    mounted = false;
    if (isDetachingInitialization() && activeInitializationSeq !== null) {
      appStore.dispatch(
        workspaceInitializationDetached(initializationConsumerId, activeInitializationSeq),
      );
      activeInitializationSeq = null;
      activeInitialization = null;
      return;
    }
    submissionGeneration++;
    if (activeInitializationSeq !== null) releaseInitialization(activeInitializationSeq);
    releaseCompactPreparation?.();
    releaseCompactPreparation = null;
  });

  let pullContinuation: (() => boolean) | null = null;

  async function handleSubmit() {
    await submitWorkspace();
  }

  /** Continue from last-fetched: the same create, without refreshing its base (PROTOCOL §9.2). */
  async function handleContinueFromLastFetched() {
    const failure =
      createFailure?.message === error && createFailure.formKey === createFormKey
        ? createFailure.baseRefreshFailure
        : null;
    if (!failure) return;
    await submitWorkspace(undefined, { baseRef: failure.baseRef, remote: failure.remote });
  }

  /**
   * The cause of a failed create as the daemon sent it: never rewritten into
   * generic git text. Only the client-side transport timeout keeps its
   * "may still be finishing" wording.
   */
  function createFailureMessage(failureMessage: string): string {
    return failureMessage.toLowerCase().includes('json-rpc request timed out: workspace.create') // i18n-ignore (transport error text)
      ? getGitErrorMessage(failureMessage)
      : failureMessage;
  }

  async function submitWorkspace(
    continuation?: () => boolean,
    continueFromLastFetched?: WorkspaceInitializationStaleBase,
  ) {
    if (continuation && !continuation()) return;
    if (selectWorkspaceInitializationResume.select(appStore.state, initializationConsumerId)) {
      await retryPendingFirstMessage();
      return;
    }
    const admission = selectPrincipalActionContext.select(appStore.state);
    if (
      admission === null ||
      !selectWorkspaceCreationVisible.select(appStore.state) ||
      !isValid ||
      isCreating ||
      isEnhancing ||
      isProcessingImages ||
      hasBlockingAttachments(contextItems)
    )
      return;
    // Agents edit an existing plain folder in place with no undo: confirm first.
    // Cancel creates nothing.
    if (!continuation && plainFolder === 'existing') {
      if (isConfirmingPlainFolder) return;
      const confirmedPath = repoPath;
      isConfirmingPlainFolder = true;
      let confirmed = false;
      try {
        confirmed = await confirmPlainFolderInPlace(confirmedPath, $plainFolderWorkspaces$);
      } finally {
        isConfirmingPlainFolder = false;
      }
      if (!confirmed || !mounted || plainFolder !== 'existing' || repoPath !== confirmedPath)
        return;
      if (!isValid || isCreating) return;
    }
    const repositoryCheckout =
      repoType === 'gitlab' ? selectCheckoutSelection.select(appStore.state, checkoutFormId) : null;
    if (repoType === 'gitlab' && !repositoryCheckout) return;
    const rememberAgentRepoKey = agentRepoKey ?? undefined;
    const checkoutContextUrl = repositoryCheckout
      ? selectCheckoutForm.select(appStore.state, checkoutFormId)?.contextUrl
      : null;
    // Preparation may await runtime widgets and the repo-config probe while the
    // picker remains editable. Bind it to this exact repository/ref so live
    // setup-script state can never be combined with an older submission.
    const preparationRepoKey = setupScriptProbeKey;
    const generation = continuation ? submissionGeneration : ++submissionGeneration;
    const dispatch = appStore.dispatch;
    const current =
      continuation ??
      (() => {
        try {
          return (
            mounted &&
            generation === submissionGeneration &&
            appStore.dispatch === dispatch &&
            admission === selectPrincipalActionContext.select(appStore.state) &&
            (!repositoryCheckout ||
              JSON.stringify(repositoryCheckout) ===
                JSON.stringify(selectCheckoutSelection.select(appStore.state, checkoutFormId))) &&
            selectWorkspaceCreationVisible.select(appStore.state)
          );
        } catch {
          return false;
        }
      });
    const preparationCurrent = () => current() && setupScriptProbeKey === preparationRepoKey;
    const preparationAdmitted = () => {
      try {
        return (
          appStore.dispatch === dispatch &&
          admission === selectPrincipalActionContext.select(appStore.state) &&
          selectWorkspaceCreationVisible.select(appStore.state) &&
          (!mounted ||
            (generation === submissionGeneration &&
              setupScriptProbeKey === preparationRepoKey &&
              (!repositoryCheckout ||
                JSON.stringify(repositoryCheckout) ===
                  JSON.stringify(selectCheckoutSelection.select(appStore.state, checkoutFormId)))))
        );
      } catch {
        return false;
      }
    };
    pullContinuation = null;
    // A create is under way: a match still in flight must not change the form.
    cancelImportSessionMatch();
    isCreating = true;
    error = null;
    submittedFormKey = createFormKey;

    const initializationResourceId = `${admission}:${generation}`;
    let handedOff = false;

    try {
      const remoteSetupSnapshot =
        !repositoryCheckout && remoteSetup ? $state.snapshot(remoteSetup) : null;

      // Extract context mentions from the editor (Linear issues, GitHub issues, etc.)
      logger.info('[CompactWorkspaceInitializer] Extracting context mentions', {
        hasRichTextarea: !!richTextarea,
      });
      const contextMentions = richTextarea?.getContextMentions() ?? [];
      logger.info('[CompactWorkspaceInitializer] Extracted context mentions', {
        mentionCount: contextMentions.length,
        mentions: contextMentions.map((m: { itemType: string; identifier: string }) => ({
          itemType: m.itemType,
          identifier: m.identifier,
        })),
      });

      // Extract file/folder/note mentions from the editor
      const fileMentions = richTextarea?.getMentions() ?? [];
      logger.info('[CompactWorkspaceInitializer] Extracted file mentions', {
        mentionCount: fileMentions.length,
        mentions: fileMentions.map((m: { type: string; label: string }) => ({
          type: m.type,
          label: m.label,
        })),
      });

      releaseCompactPreparation?.();
      const preparationId = crypto.randomUUID();
      const releasePreparation = registerWorkspaceInitializationPreparation(
        preparationId,
        async () => {
          const runtimeReferences: WorkspaceInitializationJson[] = [];
          // Resolve terminal and script widget state while the component still owns the widgets.
          for (const mention of fileMentions) {
            if (mention.type === 'terminal') {
              try {
                const { terminalManager } =
                  await import('$features/terminal/terminal-manager.svelte');
                if (!preparationAdmitted()) return null;
                const wsId = (mention.meta?.workspaceId as string) || '';
                const bufferContent = await terminalManager.getBufferContent(mention.id, wsId);
                if (!preparationAdmitted()) return null;
                if (bufferContent) {
                  const contextRef = {
                    type: 'terminal',
                    content: bufferContent, // For stdinContext builder compatibility
                    terminalContent: bufferContent,
                    title: mention.label,
                    metadata: { terminalName: mention.label, terminalId: mention.id },
                  };
                  runtimeReferences.push(contextRef as WorkspaceInitializationJson);
                }
              } catch (error) {
                logger.warn('[CompactWorkspaceInitializer] Failed to read terminal buffer:', error);
              }
            }

            if (mention.type === 'script') {
              try {
                const { selectScriptById, selectScriptRuntime } =
                  await import('$store/renderer/slices/scripts/scripts-selectors');
                if (!preparationAdmitted()) return null;
                const { readScriptContextOutputLines } =
                  await import('$features/scripts/utils/script-context-output');
                if (!preparationAdmitted()) return null;
                const scriptId = mention.id;
                const wsId = (mention.meta?.workspaceId as string) || null;
                const outputLines = await readScriptContextOutputLines(
                  appStore.state,
                  wsId,
                  scriptId,
                );
                if (!preparationAdmitted()) return null;
                const state = appStore.state;
                const script = selectScriptById.select(state, wsId, scriptId);
                const runtime = selectScriptRuntime.select(state, wsId, scriptId);

                let content = `Script: ${script?.name || mention.label}\n`;
                content += `Command: ${script?.command || 'unknown'}\n`;
                content += `Status: ${runtime.status}`;
                if (runtime.exitCode !== null && runtime.exitCode !== undefined) {
                  content += ` (exit code: ${runtime.exitCode})`;
                }
                content += '\n';
                if (runtime.detectedUrl) {
                  content += `URL: ${runtime.detectedUrl}\n`;
                }
                if (outputLines.length > 0) {
                  const lastLines = outputLines.slice(-100).join('\n');
                  content += `\nOutput (last ${Math.min(outputLines.length, 100)} lines):\n${lastLines}`;
                } else {
                  content += '\nNo output yet.'; // i18n-ignore (agent-facing context content)
                }

                const contextRef = {
                  type: 'script',
                  content,
                  title: script?.name || mention.label,
                  metadata: {
                    scriptId,
                    command: script?.command,
                    status: runtime.status,
                    exitCode: runtime.exitCode,
                    detectedUrl: runtime.detectedUrl,
                  },
                };
                runtimeReferences.push(contextRef as WorkspaceInitializationJson);
              } catch (error) {
                logger.warn('[ScriptMention] Failed to resolve script context:', error);
              }
            }
          }

          if (!preparationAdmitted()) return null;
          // Await any in-flight repo-config probe (bounded, sub-second) so the
          // setup-script decision below sees the committed `.intent/config.json`
          // instead of racing the probe (monorepo#1862).
          await setupScriptProbeScheduler.settled();
          if (!preparationAdmitted()) return null;
          return {
            runtimeReferences,
            setupScript,
            setupScriptName,
            setupScriptNameSource,
            repoConfigScript: repoConfigScript ?? null,
            repoConfigScriptRepo: repoConfigScriptRepo ?? null,
            repoConfigUnavailable: isRepoConfigLoading,
          };
        },
      );
      releaseCompactPreparation = releasePreparation;
      const checkoutInstanceBaseUrl = selectCheckoutForm.select(appStore.state, checkoutFormId)
        ?.capture?.instanceBaseUrl;
      const repositoryCheckoutDraft =
        repoType === 'gitlab'
          ? readRepositoryCheckoutDraft(
              selectCheckoutForm.select(appStore.state, checkoutFormId)?.draft,
            )
          : undefined;
      const submission: CompactWorkspaceInitializationSubmission = {
        entrypoint: 'compact',
        admission,
        preparationId,
        prompt: initialPrompt,
        contextMentions: $state.snapshot(
          contextMentions,
        ) as CompactWorkspaceInitializationSubmission['contextMentions'],
        fileMentions: $state.snapshot(
          fileMentions,
        ) as CompactWorkspaceInitializationSubmission['fileMentions'],
        runtimeReferences: [],
        stagedItems: $state.snapshot(contextItems) as WorkspaceInitializationStagedItem[],
        setupScript,
        setupScriptName,
        setupScriptNameSource,
        repoConfigScript: repoConfigScript ?? null,
        repoConfigScriptRepo: repoConfigScriptRepo ?? null,
        branchBehind,
        pullEnabled: shouldPullBeforeCreate,
        skipIsolation,
        plainFolder,
        selectedPrNumber: selectedPRNumber,
        draft: {
          ownerId: draftOwnerId,
          restoreRequestId: draftRestoreRequestId,
          clear: true,
        },
        repoType,
        repoPath,
        githubUrl,
        branch,
        isNewRepo,
        isValidPath,
        scope,
        prefillTitle,
        remoteSetup: remoteSetupSnapshot,
        checkoutFormId,
        repositoryCheckout,
        repositoryCheckoutDraft,
        checkoutContextUrl: checkoutContextUrl ?? null,
        checkoutInstanceBaseUrl: checkoutInstanceBaseUrl ?? null,
        selectedPRBranch,
        selectedPRTargetBranch,
        agent: {
          selectedSpecialist,
          selectedModel,
          modelWasOverridden,
          selectedReasoningEffort,
          isTeamMode,
          selectedProvider,
          // A new repository or a plain folder has no commit for a remote agent to start from.
          startOnMachineId: selectSubmittedStartOn.select(
            appStore.state,
            startOnMachineId,
            selectedProvider,
            startOnBackendOnly !== null,
          ),
        },
        // The default follows the host's order on the next form, so remember the raw choice.
        rememberStartOn: startOnBackendOnly ? '' : startOnMachineId,
        rememberAgentRepoKey,
        setupScriptExplicit,
        repoConfigError,
        repoConfigUnavailable: isRepoConfigLoading,
        setupScriptProbeKey: setupScriptProbeKey ?? null,
        setupScriptRepoKey: setupScriptRepoKey ?? null,
        formPersistence: debugConfig.get('enableFormPersistence'),
        importSession: importSessionPick
          ? {
              provider: importSessionPick.provider,
              sessionId: importSessionPick.sessionId,
              title: importSessionPick.title,
            }
          : null,
        parentWorkspaceId: $workspaceLineageSupported$ ? (parentWorkspace?.id ?? null) : null,
        ...(continueFromLastFetched ? { continueFromLastFetched } : {}),
      };
      if (!preparationCurrent()) return;
      const initialization = workspaceInitializationSubmitted(submission, {
        id: initializationConsumerId,
        resourceId: initializationResourceId,
      });
      activeInitializationSeq = initialization.seq;
      activeCreateProgressId = initialization.payload.progressId;
      activeInitialization = {
        seq: initialization.seq,
        resourceId: initializationResourceId,
        generation,
        current,
      };
      handedOff = true;
      dispatch(initialization);
      void initialization.promise.catch(() => {
        // Correlated selector outcomes own UI settlement, including reset removal.
      });
      const releaseSettledPreparation = () => {
        releasePreparation();
        if (releaseCompactPreparation === releasePreparation) releaseCompactPreparation = null;
        if (disposeProbeAfterInitialization) {
          disposeProbeAfterInitialization = false;
          setupScriptProbeScheduler.dispose();
        }
      };
      void initialization.promise.then(releaseSettledPreparation, releaseSettledPreparation);
    } catch (err) {
      if (!current()) return;
      const failureMessage = err instanceof Error ? err.message : '';
      if (failureMessage.startsWith(UNKNOWN_SPECIALIST_ERROR_PREFIX)) {
        appStore.dispatch(refetchSpecialistsRequested());
        resetUnavailableSpecialist();
        error = m.workspace_compactInitializer_specialistUnavailable_error();
      } else {
        error = failureMessage
          ? getGitErrorMessage(failureMessage)
          : m.workspace_compactInitializer_createFailed_error();
      }
    } finally {
      if (!handedOff) {
        releaseCompactPreparation?.();
        releaseCompactPreparation = null;
      }
      if (!handedOff && mounted && generation === submissionGeneration) {
        isCreating = false;
        activeCreateProgressId = null;
      }
    }
  }

  async function consumeWorkspaceInitialization(
    active: NonNullable<typeof activeInitialization>,
    outcome: WorkspaceInitializationOutcome,
  ) {
    try {
      if (!active.current()) return;
      isPulling = false;
      if (outcome.status === 'success' && outcome.workspaceId) {
        // Clear before navigation can unmount the form and flush its draft, and
        // release before goto/oncreate so unmount never treats completion as a detach.
        draftCleared = true;
        isCreating = false;
        activeCreateProgressId = null;
        releaseInitialization(active.seq);
        clearForm(true);
        if (!active.current()) return;
        // eslint-disable-next-line intent/no-raw-workspace-navigation -- the initialization saga's installWorkspace already opened this new workspace's tab.
        const navigation = goto(`/workspace/${outcome.workspaceId}`);
        if (active.current()) oncreate?.();
        await navigation;
        return;
      }
      if (outcome.status === 'cancelled') return;
      if (outcome.pullCompleted) branchBehind = 0;
      if (outcome.stage === 'pull') {
        pullError = outcome.error || m.workspace_compactInitializer_pullFailed_error();
        pullContinuation = active.current;
        showPullConflictDialog = true;
        return;
      }
      if (outcome.resumable) {
        if (outcome.stagedItems) contextItems = outcome.stagedItems as ContextItem[];
        error =
          outcome.stage === 'attachments'
            ? m.workspace_compactInitializer_attachmentPlacementFailed_error()
            : outcome.error
              ? m.workspace_compactInitializer_firstMessageSendFailedDetail_error({
                  detail: outcome.error,
                })
              : m.workspace_compactInitializer_firstMessageSendFailed_error();
        return;
      }
      const failureMessage = outcome.error ?? '';
      if (failureMessage.startsWith(UNKNOWN_SPECIALIST_ERROR_PREFIX)) {
        appStore.dispatch(refetchSpecialistsRequested());
        resetUnavailableSpecialist();
        error = m.workspace_compactInitializer_specialistUnavailable_error();
      } else if (outcome.stage === 'create') {
        const message = failureMessage
          ? createFailureMessage(failureMessage)
          : m.workspace_compactInitializer_createFailed_error();
        error = message;
        createFailure = {
          message,
          errorCode: outcome.errorCode ?? null,
          baseRefreshFailure: outcome.baseRefreshFailure ?? null,
          formKey: submittedFormKey,
        };
      } else {
        error = failureMessage
          ? getGitErrorMessage(failureMessage)
          : m.workspace_compactInitializer_createFailed_error();
      }
    } finally {
      releaseInitialization(active.seq);
      if (mounted && active.generation === submissionGeneration) {
        isCreating = false;
        activeCreateProgressId = null;
      }
    }
  }

  function clearForm(preserveSubmission = false) {
    if (!preserveSubmission) {
      submissionGeneration++;
      appStore.dispatch(clearWorkspaceInitializationResume(initializationConsumerId));
    }
    // Note: NOT resetting the repo selection (repoPath, repoType, githubUrl,
    // branch, isNewRepo, isValidPath, scope) — it is preserved so the next
    // new-workspace form re-opens on the same repo (intent-hq/monorepo#2148).
    // remoteSetup IS cleared: it is per-create connection state and stale
    // values must not leak into the next create. Because a 'remote' selection
    // is unusable without its remoteSetup (submission reads
    // remoteSetup.workspacePath/environmentConfig, and isValid waives the
    // branch requirement for remote), a remote selection cannot be preserved —
    // reset it to defaults instead of leaving a valid-looking broken form.
    // This runs only after a successful create, so it is where the repo,
    // branch and agent choices are saved for the next form. A newly created
    // repository now exists, so the next form opens it as an existing repo.
    if (isNewRepo && repoPath) {
      isNewRepo = false;
      isValidPath = true;
    }
    // A plain folder now exists (one made with New too), so it stays selected
    // as an existing plain folder; the in-place warning still guards each create.
    const keptPlainFolder = !preserveSubmission && plainFolder !== null && !!repoPath;
    if (keptPlainFolder) {
      plainFolderPick = { path: repoPath, kind: 'existing' };
      isValidPath = true;
      branch = '';
      scope = '';
    }
    if (
      !preserveSubmission &&
      debugConfig.get('enableFormPersistence') &&
      repoPath &&
      (repoType === 'local' || repoType === 'github')
    ) {
      appStore.dispatch(
        setWorkspaceInitializerLastSelectedRepo({
          path: repoPath,
          type: repoType,
          ...(githubUrl ? { githubUrl } : {}),
          isValidPath,
          ...(scope ? { scope } : {}),
          ...(keptPlainFolder ? { plainFolder: true as const } : {}),
        }),
      );
    }
    if (repoType === 'remote') {
      repoPath = '';
      repoType = 'local';
      githubUrl = '';
      branch = '';
      isNewRepo = false;
      isValidPath = false;
      scope = '';
    }
    remoteSetup = null;
    cancelImportSessionMatch();
    importSessionPick = null;
    parentWorkspace = null;
    // A late drafts.get or its delayed editor update must not refill the form.
    draftRestoreCancelled = true;
    initialPrompt = '';
    contextItems = []; // Clear attachment items
    richTextarea?.clear(); // Clear the TipTap editor content
    // Keep selectedSpecialist, selectedModel, modelWasOverridden, selectedReasoningEffort, isTeamMode
    // These are preserved so the user's last agent selection persists across workspace creations
    setupScript = '';
    showSetupScript = false;
    showSetupScriptPicker = false;
    setupScriptName = 'Custom';
    setupScriptNameSource = 'custom';
    isCustomSetupScript = false;

    // Restore the last used setup script for the preserved repo so the next
    // workspace creation defaults to the same script
    if (repoPath && repoType !== 'gitlab' && !keptPlainFolder) {
      restoreLastUsedSetupScript(repoPath);
    }

    hasFiredClick = false;
    hasFiredType = false;
    error = null;
    // Reset branch status state
    branchBehind = 0;
    pullError = null;
    showPullConflictDialog = false;
    // Note: intentionally not resetting shouldPullBeforeCreate — this preference should persist.

    // The created setup is now remembered (globally and for its repository),
    // so the next form session may again follow repository switches.
    modelPickedThisSession = false;
    effortPickedThisSession = false;
    setupPickedThisSession = false;

    // Save the created choices for the next form now, before navigation can
    // unmount the component. remoteSetup is already cleared above.
    const cleanedState: CompactWorkspaceInitializerFormState = {
      repositoryCheckoutDraft:
        repoType === 'gitlab'
          ? readRepositoryCheckoutDraft(
              selectCheckoutForm.select(appStore.state, checkoutFormId)?.draft,
            )
          : undefined,
      // Agent prefs — always preserved
      selectedSpecialist,
      selectedModel,
      modelWasOverridden,
      selectedReasoningEffort,
      isTeamMode,
      selectedProvider,
      // The user's own choice ('' until they pick), so the next form follows the
      // host's order again; a choice that is gone falls back to that order too.
      startOnMachineId: startOnBackendOnly ? '' : startOnMachineId,
      skipIsolation,
      remoteSetup, // null at this point
      // Repo selection — preserved so the next form re-opens on the same repo.
      // A plain folder is not saved here (it would reopen as a git pick): the
      // next form restores it from the last selected repo after re-checking it.
      repoPath: keptPlainFolder ? '' : repoPath,
      repoType,
      githubUrl,
      branch,
      isNewRepo,
      isValidPath: keptPlainFolder ? false : isValidPath,
      scope,
      scopeRepoPath: scope ? repoPath : undefined,
    };
    // Snapshot to strip $state proxies: Redux state must be structured-cloneable
    // for daemon persistence (src/store/renderer/AGENTS.md §2).
    if (!preserveSubmission)
      appStore.dispatch(setCompactWorkspaceInitializerFormState($state.snapshot(cleanedState)));
  }

  function handleIssueSelect(_text: string, metadata?: IssueSelectionData) {
    if (!metadata) return;

    // Serialize metadata to JSON string for TipTap node storage
    const metadataJson = metadata.metadata ? JSON.stringify(metadata.metadata) : undefined;

    // Track the selected PR's source branch and number for auto-linking
    if (metadata.type === 'github' && metadata.metadata?.sourceBranch) {
      selectedPRBranch = metadata.metadata.sourceBranch;
      selectedPRTargetBranch = metadata.metadata.targetBranch ?? '';
      // Extract PR number from identifier (format: "owner/repo#123")
      const prNumMatch = metadata.identifier?.match(/#(\d+)$/);
      selectedPRNumber = prNumMatch ? parseInt(prNumMatch[1], 10) : null;
    } else {
      selectedPRBranch = '';
      selectedPRTargetBranch = '';
      selectedPRNumber = null;
    }

    // Insert context mention pill into the editor
    if (richTextarea) {
      if (metadata.type === 'linear') {
        richTextarea.insertContextMention({
          itemType: 'linear-issue',
          provider: 'linear',
          title: metadata.title,
          url: metadata.url ?? `https://linear.app/issue/${metadata.identifier}`,
          identifier: metadata.identifier,
          description: metadata.description,
          metadata: metadataJson,
        });
      } else if (metadata.type === 'sentry') {
        richTextarea.insertContextMention({
          itemType: 'sentry-issue',
          provider: 'sentry',
          title: metadata.title,
          url: metadata.url ?? '',
          identifier: metadata.identifier,
          description: metadata.description,
          metadata: metadataJson,
        });
      } else if (metadata.type === 'github') {
        richTextarea.insertContextMention({
          itemType: 'github-issue',
          provider: 'github',
          title: metadata.title,
          url: metadata.url ?? '',
          identifier: metadata.identifier,
          description: metadata.description,
          metadata: metadataJson,
        });
      }
    }
  }

  // File input handler for image selection button
  function handleImageButtonClick() {
    fileInputRef?.click();
  }

  async function handleFileInputChange(e: Event) {
    const target = e.target as HTMLInputElement;
    const files = target.files;
    if (!files || files.length === 0) return;

    await processImageFiles(Array.from(files));
    target.value = ''; // Reset for re-selection
  }

  // Drag and drop handlers
  function handleDragOver(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    isDraggingOver = true;
  }

  function handleDragLeave(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    isDraggingOver = false;
  }

  async function handleDrop(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    isDraggingOver = false;

    // Folder detection must happen HERE, synchronously in the drop event —
    // webkitGetAsEntry() returns null once the event loop turns.
    const { files, folderFiles } = splitDroppedItems(e.dataTransfer);
    if (files.length === 0 && folderFiles.length === 0) return;

    if (folderFiles.length > 0) {
      // Folders are path-only references — the agent reads them off the
      // host filesystem, which remote daemons and orchestrators cannot do.
      // Any folder in the drop rejects the WHOLE drop when host paths are
      // unavailable (files included). Mirrors OnboardingPromptStep's behavior.
      if (!canUseHostFilePaths()) {
        notify.error(m.chat_richInput_folderDropRemote_error());
        return;
      }
      for (const folder of folderFiles) {
        stageFolderReference(folder);
      }
    }
    if (files.length > 0) {
      await processImageFiles(files);
    }
  }

  /**
   * Stage a dropped folder as a path-only context item (local daemon only).
   * Never placed via `file.placeAttachment` (the daemon rejects directories)
   * — the submit path carries the absolute host path as a context reference
   * on the initial message instead.
   *
   * When the Electron `getPathForFile` bridge is unavailable or returns ''
   * the folder is SKIPPED with a toast: a bare folder name would ride
   * `contextReferences` as if it were an absolute host path the agent
   * cannot resolve. Mirrors OnboardingPromptStep.stageFolderReference.
   */
  function stageFolderReference(folder: File) {
    const absolutePath = (window as any).electronAPI?.getPathForFile?.(folder) || '';
    if (!absolutePath) {
      logger.warn('Dropped folder has no resolvable absolute path; skipping', {
        name: folder.name,
      });
      notify.error(
        m.workspace_compactInitializer_attachmentNoPath_error({ fileName: folder.name }),
      );
      return;
    }
    // Path-keyed like folder @-mentions, so two dropped folders sharing a
    // basename stay distinct. Re-dropping the SAME folder is a no-op: the
    // strip is keyed by item.id, so a duplicate id would break keyed
    // rendering and make one remove drop both pills while both references
    // still ride the submit.
    const id = `staged-folder-${absolutePath}`;
    if (contextItems.some((item) => item.id === id)) return;
    // Windows-aware basename fallback ('\' or '/' separators).
    const label = folder.name || absolutePath.split(/[/\\]/).pop() || absolutePath;
    contextItems = [...contextItems, { id, type: 'folder', label, path: absolutePath }];
  }

  // Handle clipboard paste for images
  async function handlePaste(e: ClipboardEvent) {
    const items = e.clipboardData?.items;
    if (!items) return;

    const imageFiles: File[] = [];
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          imageFiles.push(file);
        }
      }
    }

    if (imageFiles.length > 0) {
      e.preventDefault(); // Prevent default paste behavior for images
      await processImageFiles(imageFiles);
    }
  }

  // Shared file processing logic - images become attachment items, other files as mentions
  async function processImageFiles(files: File[]) {
    processingImageCount += 1;
    try {
      await processImageFilesInner(files);
    } finally {
      processingImageCount -= 1;
    }
  }

  async function processImageFilesInner(files: File[]) {
    const imageFiles: File[] = [];
    const insertedFileCount = { value: 0 };

    // Helper to format file sizes - hoisted outside loop
    function formatFileSize(bytes: number): string {
      if (bytes < 1024) return `${bytes} B`;
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
      return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }

    for (const file of files) {
      // Images become attachment context items (not inline nodes); the
      // shared helper converts them and enforces the size cap (they cross
      // the wire as base64) — staged non-image files are placed daemon-side
      // from their sourcePath, so any size is fine.
      if (file.type.startsWith('image/')) {
        imageFiles.push(file);
      } else {
        // Non-image files are STAGED as path-only context items: no workspace
        // exists yet, so `file.placeAttachment` (PROTOCOL §5.9) runs at
        // workspace.create redemption in handleSubmit, and the first message
        // carries the resulting attachment-reference block. No bytes are ever
        // read or kept — sourcePath only. A drop with no resolvable host path
        // (e.g. clipboard bytes without a backing file) is a failed pill
        // immediately: it blocks create until retried or removed.
        const sourcePath = sourcePathForFile(file);
        const fileName = file.name || `pasted-file-${Date.now()}`;

        const contextItem: ContextItem = {
          id: `staged-file-${Date.now()}-${contextItems.length}`,
          type: 'file',
          label: fileName,
          description: `${file.type || 'file'} • ${formatFileSize(file.size)}`,
          path: fileName,
          attachmentMimeType: file.type || undefined,
          attachmentSize: file.size,
          sourcePath,
          placementStatus: sourcePath ? undefined : 'failed',
        };
        contextItems = [...contextItems, contextItem];
        if (!sourcePath) {
          notify.error(m.workspace_compactInitializer_attachmentNoPath_error({ fileName }));
        }
        insertedFileCount.value++;
      }
    }

    // Images travel as attachment-reference blocks via the held first
    // message (image-attachment-placement.ts), so the cap is the daemon's
    // 30 MiB reference-image limit — not the old 10 MB inline budget.
    const added = await imageFilesToContextItems(imageFiles, {
      maxBytes: REFERENCE_IMAGE_MAX_BYTES,
    });
    const admitted = admitImageItems(contextItems, added, REFERENCE_IMAGE_MAX_BYTES);
    if (admitted.length > 0) {
      contextItems = [...contextItems, ...admitted];
    }

    if (insertedFileCount.value > 0) {
      logger.debug(`Staged ${insertedFileCount.value} file(s) for placement at create`);
    }
  }

  // Remove a context item (for attachment removal)
  function removeContextItem(id: string) {
    contextItems = contextItems.filter((item) => item.id !== id);
  }

  // A context item the attachment strip should render: image attachments
  // (thumbnails) plus staged/placed/failed non-image files (chips with
  // placement state) and staged folder references (path-only chips).
  function isPreviewableAttachment(item: ContextItem): boolean {
    if (item.type === 'folder') return true;
    if (item.type !== 'file') return false;
    if (item.imageData && item.imageMimeType) return true;
    if (item.file && item.file.type?.startsWith('image/')) return true;
    return (
      item.sourcePath !== undefined ||
      item.placementStatus !== undefined ||
      item.attachmentId !== undefined
    );
  }

  function isImageAttachment(item: ContextItem): boolean {
    return Boolean((item.imageData && item.imageMimeType) || item.file?.type?.startsWith('image/'));
  }

  /**
   * Resume a create whose staged-attachment placement failed: re-place the
   * remaining failed items and send the held first message, then run the
   * normal post-create navigation (the workspace already exists).
   */
  async function retryPendingFirstMessage(): Promise<void> {
    const pending = selectWorkspaceInitializationResume.select(
      appStore.state,
      initializationConsumerId,
    );
    const admission = pending?.request.admission;
    if (
      !pending ||
      admission === null ||
      admission !== selectPrincipalActionContext.select(appStore.state) ||
      !selectWorkspaceCreationVisible.select(appStore.state)
    )
      return;
    const generation = ++submissionGeneration;
    const dispatch = appStore.dispatch;
    const current = () =>
      mounted &&
      generation === submissionGeneration &&
      appStore.dispatch === dispatch &&
      admission === selectPrincipalActionContext.select(appStore.state) &&
      selectWorkspaceCreationVisible.select(appStore.state);
    const resourceId = `${admission}:${generation}`;
    isCreating = true;
    error = null;
    const initialization = workspaceInitializationResumeRequested(
      {
        entrypoint: 'compact',
        admission,
        stagedItems: $state.snapshot(contextItems) as WorkspaceInitializationStagedItem[],
      },
      { id: initializationConsumerId, resourceId },
    );
    activeInitializationSeq = initialization.seq;
    activeInitialization = {
      seq: initialization.seq,
      resourceId,
      generation,
      current,
    };
    dispatch(initialization);
    void initialization.promise.catch(() => {
      // Correlated selector outcomes own UI settlement, including reset removal.
    });
  }

  /**
   * Retry a single failed attachment pill. Before the workspace exists the
   * failure means no resolvable sourcePath was captured — nothing to retry
   * against, so the pill stays failed (remove is the way out). After a
   * create whose placement failed (a retained saga resume exists), retry
   * re-runs the redemption + held first-message send.
   */
  async function retryStagedItem(id: string) {
    const item = contextItems.find((i) => i.id === id);
    if (!item) return;
    if (selectWorkspaceInitializationResume.select(appStore.state, initializationConsumerId)) {
      // Workspace exists: reset this pill to staged and re-run the flow.
      contextItems = contextItems.map((i) =>
        i.id === id ? { ...i, placementStatus: undefined } : i,
      );
      await retryPendingFirstMessage();
      return;
    }
    if (!item.sourcePath) {
      notify.error(m.workspace_compactInitializer_attachmentNoPath_error({ fileName: item.label }));
      return;
    }
    // Pre-create failure with a sourcePath (shouldn't normally happen):
    // clear the failed state — the path is re-validated at create.
    contextItems = contextItems.map((i) =>
      i.id === id ? { ...i, placementStatus: undefined } : i,
    );
  }

  // Track the last PR identifier we attempted to fetch branch info for
  // This prevents repeated fetch attempts for the same PR
  let lastFetchedPRIdentifier: string | null = null;

  // Debounce timer for content change handler
  let contentChangeTimer: ReturnType<typeof setTimeout> | null = null;

  // Handle content changes - check for PRs and fetch branch info if needed
  // Debounced to avoid expensive ProseMirror traversals on every keystroke
  function handleContentChange() {
    if (contentChangeTimer) clearTimeout(contentChangeTimer);
    contentChangeTimer = setTimeout(handleContentChangeImmediate, 300);
  }

  function handleContentChangeImmediate() {
    // Check for GitHub PRs with source branches in the content
    const contextMentions = richTextarea?.getContextMentions() ?? [];

    // First, look for PRs that already have sourceBranch set
    const prWithBranch = contextMentions.find((mention: any) => {
      if (mention.itemType !== 'github-issue' && mention.itemType !== 'github-pr') return false;
      try {
        const metadata = mention.metadata ? JSON.parse(mention.metadata) : null;
        return metadata?.sourceBranch && metadata.sourceBranch.length > 0;
      } catch {
        return false;
      }
    });

    if (prWithBranch) {
      // Found a PR with a source branch - extract and set it
      try {
        const metadata = prWithBranch.metadata ? JSON.parse(prWithBranch.metadata) : null;
        if (metadata?.sourceBranch) {
          if (metadata.sourceBranch !== selectedPRBranch) {
            selectedPRBranch = metadata.sourceBranch;
          }
          // Re-sync the target branch unconditionally: a remaining PR can share
          // the removed PR's source branch while targeting a different base.
          selectedPRTargetBranch = metadata.targetBranch ?? '';
        }
        // Always extract PR number so workspace creation can store it for PR discovery
        const prNumMatch = prWithBranch.identifier?.match(/#(\d+)$/);
        selectedPRNumber = prNumMatch ? parseInt(prNumMatch[1], 10) : null;
      } catch {
        // Ignore parse errors
      }
      return;
    }

    const githubMentions = contextMentions.filter(
      (mention: any) =>
        (mention.itemType === 'github-issue' || mention.itemType === 'github-pr') &&
        mention.provider === 'github',
    );

    // Clear the selection when the mention that provided it is gone: a leftover
    // issue mention must not keep sending the removed PR's head/target branches.
    const selectionStillPresent =
      selectedPRNumber !== null
        ? githubMentions.some((mention: any) =>
            mention.identifier?.endsWith(`#${selectedPRNumber}`),
          )
        : githubMentions.length > 0;

    if (!selectionStillPresent) {
      if (selectedPRBranch) {
        selectedPRBranch = '';
      }
      selectedPRTargetBranch = '';
      selectedPRNumber = null;
      lastFetchedPRIdentifier = null;
      if (githubMentions.length === 0) return;
    }

    // Look for GitHub PRs without sourceBranch and fetch it
    const prWithoutBranch = contextMentions.find((mention: any) => {
      if (mention.itemType !== 'github-issue' && mention.itemType !== 'github-pr') return false;
      if (mention.provider !== 'github') return false;
      try {
        const metadata = mention.metadata ? JSON.parse(mention.metadata) : null;
        return !metadata?.sourceBranch || metadata.sourceBranch.length === 0;
      } catch {
        return true; // If we can't parse metadata, it likely needs fetching
      }
    });

    if (
      prWithoutBranch &&
      !selectedPRBranch &&
      prWithoutBranch.identifier !== lastFetchedPRIdentifier &&
      typeof window !== 'undefined' &&
      window.electronAPI
    ) {
      // Parse identifier: format is "owner/repo#number"
      const identifier = prWithoutBranch.identifier;
      const match = identifier?.match(/^([^/]+)\/([^#]+)#(\d+)$/);
      if (!match) {
        logger.debug('handleContentChange: could not parse PR identifier', { identifier });
        return;
      }

      const [, owner, repo, numberStr] = match;
      const number = parseInt(numberStr, 10);

      // Mark as fetched to prevent duplicate requests
      lastFetchedPRIdentifier = identifier;

      // Fetch asynchronously without blocking the change handler
      (async () => {
        try {
          const response = await invoke<any>('git-tracking:get-pull-request', {
            owner,
            repo,
            number,
          });
          if (response?.success && response.data?.sourceBranch) {
            selectedPRBranch = response.data.sourceBranch;
            selectedPRTargetBranch = response.data.targetBranch ?? '';
            selectedPRNumber = number;
          }
        } catch (err) {
          logger.warn('handleContentChange: failed to fetch PR branch info', {
            identifier,
            error: err,
          });
        }
      })();
    }
  }

  async function handleEnhancePrompt() {
    if (!enhanceAvailable) return;
    if (!initialPrompt.trim() || isEnhancing) return;

    isEnhancing = true;
    const currentRequestId = ++enhanceRequestId;

    try {
      // Daemon-side enhancement (agent.enhancePrompt, PROTOCOL §5.31)
      const result = await enhancePrompt(initialPrompt);

      if (currentRequestId === cancelledRequestId) return;

      initialPrompt = result.enhanced;
      await richTextarea?.setContent(result.enhanced);
      notify.success(m.workspace_compactInitializer_promptEnhanced_toast());
    } catch (error) {
      if (currentRequestId === cancelledRequestId) return;
      logger.error('Failed to enhance prompt:', error);
      notify.error(
        error instanceof EnhancePromptUnavailableError
          ? m.workspace_compactInitializer_enhanceUnavailable_error()
          : error instanceof Error && error.message
            ? m.workspace_compactInitializer_enhanceFailedWithMessage_error({
                message: error.message,
              })
            : m.workspace_compactInitializer_enhanceFailed_error(),
        enhanceUnavailableDetail(error),
      );
    } finally {
      if (currentRequestId !== cancelledRequestId) {
        isEnhancing = false;
      }
    }
  }

  function handleCancelEnhance() {
    if (isEnhancing) {
      cancelledRequestId = enhanceRequestId;
      isEnhancing = false;
    }
  }

  // Prompt mic latch button: same three states as the chat composer's mic
  // (idle / recording pulse / transcribing spinner). "Recording" renders
  // only for the session THIS prompt started (ownership via the controller's
  // session token); `$pttRecording$` drives re-evaluation.
  const micRecording = $derived($pttRecording$ && isPromptMicRecording());
  const micTranscribing = $derived($voiceTranscribing$);

  // Dictation problems show inline: app toasts render under the modal scrim.
  let micIssue = $state<PromptDictationIssue | null>(null);
  const micInputSilent$ = selectPttInputSilent();
  const micSilent = $derived(micRecording && $micInputSilent$);
  const micDeviceId$ = selectVoiceInputDeviceId();
  const micDevices$ = selectVoiceInputDevices();
  const micDeviceLabel = $derived.by(() => {
    const index = $micDevices$.findIndex((device) => device.deviceId === $micDeviceId$);
    if (index < 0) return m.settings_voice_inputDevice_default();
    return $micDevices$[index].label || m.settings_voice_inputDevice_unnamed({ number: index + 1 });
  });

  /** Dispatch + hint context for the shared PTT session API. */
  const micContext: PttContext = {
    dispatch: (action) => appStore.dispatch(action as { type: string }),
    showHint: (message) => (micIssue = { message }),
  };

  function handleMicDeviceChange(next: string) {
    appStore.dispatch(changeVoiceInputDevice(next === '' ? null : next));
  }

  function handleMicOpenSettings() {
    micIssue = null;
    voiceSettingsToastAction().onClick();
  }

  function handleMicRetry() {
    const retry = micIssue?.retry;
    micIssue = null;
    retry?.();
  }

  function handleMicSaveAudio() {
    const recording = micIssue?.recording;
    if (!recording) return;
    const extension = recording.mimeType.match(/^audio\/([a-z0-9]+)/i)?.[1] ?? 'webm';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const url = URL.createObjectURL(recording.blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `dictation-${stamp}.${extension}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  function handleMicClick() {
    // No engine can transcribe (daemon selected, key missing, no OS
    // fallback): surface the actionable setup toast instead of recording
    // audio that could never be transcribed. A live recording is never
    // gated — its stop-click must always land.
    if (!micRecording && selectEffectiveVoiceEngine.select(appStore.state) === 'unavailable') {
      micIssue = {
        message:
          appStore.state.voiceSettings?.provider === 'whisper'
            ? m.hardwareConsole_voice_whisperModelMissing_error()
            : m.hardwareConsole_voice_noKey_error(),
        needsSettings: true,
      };
      return;
    }
    if (!micRecording) micIssue = null;
    togglePromptMicRecording(micContext, {
      focus: () => richTextarea?.focusEnd(),
      onIssue: (issue) => (micIssue = issue),
    });
  }

  function handleMicEscape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !micRecording) return;
    if (cancelPromptMicRecording(micContext)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  // Cancel-while-transcribing: abandon the in-flight session so a hung or
  // slow transcribe can never insert a late result — the transcribing state
  // clears immediately and a new recording can start right away.
  function handleMicCancelTranscription() {
    cancelActiveTranscription();
  }

  // A recording left running when this prompt unmounts (modal closed) can
  // never insert into it — discard the session instead of transcribing into
  // whatever holds focus later.
  onDestroy(() => {
    cancelPromptMicRecording(micContext);
  });
</script>

<!-- Esc cancels an in-progress prompt mic recording (discard, no
     transcription). Capture phase so the modal's own Escape handling (close)
     never wins while dictation is live; a no-op unless this prompt owns the
     recording session. -->
<svelte:window onkeydowncapture={handleMicEscape} />

<!-- Compact Initializer -->
<div class="workspace-initializer w-full mx-auto" bind:this={controlsContainer}>
  <!-- Hidden file input for file attachment (images inserted inline, other files as mentions) -->
  <Input
    type="file"
    accept={SUPPORTED_FILE_EXTENSIONS.join(',')}
    multiple
    class="hidden"
    bind:ref={fileInputRef}
    onchange={handleFileInputChange}
  />

  <div class="initializer-layout" class:expanded={isExpanded}>
    <div
      class="prompt-pane min-w-0 transition-opacity duration-spring-moderate ease-spring-moderate motion-reduce:transition-none"
    >
      <!-- svelte-ignore a11y_no_static_element_interactions a11y_click_events_have_key_events a11y_no_noninteractive_element_interactions -->
      <div
        class="prompt-composer relative w-full rounded-lg {isExpanded
          ? 'bg-transparent'
          : 'bg-background'} transition-all duration-spring-moderate ease-spring-moderate motion-reduce:transition-none"
        class:collapsed={!isExpanded}
        class:drag-over={isDraggingOver}
        ondragover={handleDragOver}
        ondragleave={handleDragLeave}
        ondrop={handleDrop}
        onpaste={handlePaste}
        onclick={(event) => {
          if (event.isTrusted && !hasFiredClick) {
            hasFiredClick = true;
          }
        }}
        role="region"
      >
        <!-- Drag overlay -->
        {#if isDraggingOver}
          <div
            class="absolute inset-0 z-10 flex items-center justify-center rounded-lg bg-primary/5 pointer-events-none"
          >
            <div class="flex flex-col items-center gap-2 text-primary-ink">
              <Fa icon={faPaperclip} class="w-6 h-6" />
              <span class="text-sm font-medium"
                >{m.workspace_compactInitializer_dropFiles_label()}</span
              >
            </div>
          </div>
        {/if}

        <!-- Text area -->
        <div class="prompt-input w-full relative overflow-hidden rounded-t-xl">
          <RichTextarea
            ariaLabel={m.ui_richTextarea_prompt_ariaLabel()}
            bind:this={richTextarea}
            bind:value={initialPrompt}
            placeholder={m.workspace_compactInitializer_prompt_placeholder()}
            disabled={isEnhancing || isCreating}
            repoPath={repoType === 'local' ? repoPath : undefined}
            onfocus={() => {
              isExpanded = true;
            }}
            onkeydown={(event) => {
              if (
                event.isTrusted &&
                !hasFiredType &&
                !event.metaKey &&
                !(event.ctrlKey && !event.altKey)
              ) {
                // Allow single chars, IME (Process/Dead), and non-BMP (length > 1)
                const isTyping =
                  event.key.length === 1 ||
                  event.key === 'Process' ||
                  event.key === 'Dead' ||
                  event.key === 'Unidentified';
                if (isTyping) {
                  hasFiredType = true;
                }
              }
            }}
            onblur={handleBlur}
            onsubmit={handleSubmit}
            onchange={handleContentChange}
            minHeight={isExpanded ? 260 : 147}
            maxHeight={Math.min(window?.innerHeight * 0.5 || 400, 500)}
            class="bg-transparent border-none"
          />

          {#if isEnhancing}
            <div class="enhance-shimmer-wrapper">
              <div class="enhance-shimmer"></div>
            </div>
          {/if}
        </div>

        <!-- Attachment previews: image thumbnails plus staged non-image file
         chips (placed at workspace.create; failed pills show retry) -->
        {#if contextItems.some(isPreviewableAttachment) || (parentWorkspace && $workspaceLineageSupported$)}
          <div
            class="px-2.5 pt-2 pb-1 flex flex-wrap gap-2 items-center"
            data-testid="new-workspace-attachments"
          >
            {#if parentWorkspace && $workspaceLineageSupported$}
              <ParentWorkspaceChip
                title={parentWorkspace.title}
                onRemove={() => (parentWorkspace = null)}
              />
            {/if}
            {#each contextItems.filter(isPreviewableAttachment) as item (item.id)}
              <AttachmentPreview
                id={item.id}
                name={item.label}
                type={item.type === 'folder'
                  ? 'folder'
                  : item.file?.type || item.imageMimeType || item.attachmentMimeType || ''}
                size={item.file?.size ?? item.attachmentSize}
                file={item.file}
                imageData={item.imageData}
                imageMimeType={item.imageMimeType}
                onRemove={removeContextItem}
                variant={isImageAttachment(item) ? 'thumbnail' : 'chip'}
                placementStatus={item.placementStatus}
                placementError={item.placementError}
                onRetry={retryStagedItem}
              />
            {/each}
          </div>
        {/if}

        {#if micSilent || micIssue}
          <div
            class="dictation-notice"
            role="alert"
            data-testid="initializer-dictation-notice"
            transition:slide={{ axis: 'y', tier: 'fast' }}
          >
            <Fa icon={faExclamationTriangle} class="dictation-notice-icon" />
            <div class="dictation-notice-text">
              <span class="dictation-notice-message">
                {micSilent ? m.hardwareConsole_voice_silentInput_warning() : micIssue?.message}
              </span>
              {#if !micSilent && micIssue?.detail}
                <span class="dictation-notice-detail">{micIssue.detail}</span>
              {/if}
            </div>
            <div class="dictation-notice-actions">
              {#if micSilent}
                <Select.Root value={$micDeviceId$ ?? ''} onchange={handleMicDeviceChange}>
                  <Select.Trigger
                    class="h-7 max-w-48 type-body"
                    aria-label={m.settings_voice_inputDevice_ariaLabel()}
                  >
                    <span class="truncate">{micDeviceLabel}</span>
                  </Select.Trigger>
                  <Select.Content class="z-(--layer-modal)">
                    <Select.Item value="">
                      <span class="type-body">{m.settings_voice_inputDevice_default()}</span>
                    </Select.Item>
                    {#each $micDevices$ as device, index (device.deviceId)}
                      <Select.Item value={device.deviceId}>
                        <span class="type-body">
                          {device.label || m.settings_voice_inputDevice_unnamed({ number: index + 1 })}
                        </span>
                      </Select.Item>
                    {/each}
                  </Select.Content>
                </Select.Root>
              {:else if micIssue}
                {#if micIssue.needsSettings}
                  <Button
                    type="button"
                    size="compact"
                    variant="outline"
                    onclick={handleMicOpenSettings}
                  >
                    {m.hardwareConsole_voice_openSettings_label()}
                  </Button>
                {:else if micIssue.retry}
                  <Button type="button" size="compact" variant="outline" onclick={handleMicRetry}>
                    {m.hardwareConsole_voice_retry_label()}
                  </Button>
                {/if}
                {#if micIssue.recording}
                  <Button
                    type="button"
                    size="compact"
                    variant="ghost"
                    onclick={handleMicSaveAudio}
                  >
                    {m.hardwareConsole_voice_saveAudio_label()}
                  </Button>
                {/if}
                <Button
                  type="button"
                  size="icon-compact"
                  variant="ghost"
                  onclick={() => (micIssue = null)}
                  aria-label={m.hardwareConsole_voice_dismissIssue_ariaLabel()}
                >
                  <Fa icon={faXmark} />
                </Button>
              {/if}
            </div>
          </div>
        {/if}

        {#if isExpanded}
          <div class="prompt-footer" transition:slide={{ axis: 'y', tier: 'moderate' }}>
            <div class="prompt-context">
              {#if !plainFolderCreate}
                <IssueSuggestions
                  iconOnly
                  onSelect={handleIssueSelect}
                  repositoryOwner={githubRepoInfo?.owner}
                  repositoryName={githubRepoInfo?.repo}
                />
              {/if}
            </div>
            <div class="prompt-actions">
              <!-- Enhance prompt button (§5.31 auggie-only gate) -->
              {#if enhanceAvailable}
                <Button
                  type="button"
                  onclick={isEnhancing ? handleCancelEnhance : handleEnhancePrompt}
                  size="icon"
                  variant="ghost"
                  disabled={!initialPrompt.trim() && !isEnhancing}
                  tooltip={isEnhancing
                    ? m.workspace_compactInitializer_stopEnhancing_tooltip()
                    : m.workspace_compactInitializer_enhancePrompt_tooltip()}
                  tooltipSide="top"
                >
                  {#if isEnhancing}
                    <Fa icon={faStop} class="text-danger" />
                  {:else}
                    <Fa icon={faMagicWandSparkles} />
                  {/if}
                </Button>
              {/if}

              <!-- File upload button -->
              <Button
                type="button"
                onclick={handleImageButtonClick}
                size="icon"
                variant="ghost"
                tooltip={m.workspace_compactInitializer_addFiles_tooltip()}
                tooltipSide="top"
              >
                <Fa icon={faPaperclip} />
              </Button>
              <div class="flex items-center">
                <!-- Mic latch button: click starts dictation, click again (Esc
             cancels) stops and transcribes into this prompt at the caret. -->
                {#if micTranscribing}
                  <!-- Clickable while transcribing: cancel abandons the in-flight
                 session (a hung provider's late result is discarded) and
                 returns the button to idle immediately. -->
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    onclick={handleMicCancelTranscription}
                    tooltip={m.chat_richInput_micCancelTranscribing_label()}
                    tooltipSide="top"
                    aria-label={m.chat_richInput_micCancelTranscribing_label()}
                    data-testid="initializer-mic-button"
                  >
                    <IntentMarkLoader size={16} />
                  </Button>
                {:else if micRecording}
                  <DictationStopButton
                    type="button"
                    onclick={handleMicClick}
                    tooltip={m.chat_richInput_micStop_label()}
                    tooltipSide="top"
                    aria-label={m.chat_richInput_micStop_label()}
                    data-testid="initializer-mic-button"
                  />
                {:else}
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    onclick={handleMicClick}
                    tooltip={m.chat_richInput_micStart_label()}
                    tooltipSide="top"
                    aria-label={m.chat_richInput_micStart_label()}
                    aria-pressed="false"
                    data-testid="initializer-mic-button"
                  >
                    <Fa icon={faMicrophone} />
                  </Button>
                {/if}
              </div>
              {#if repoType !== 'gitlab' && selectedPRBranch && branch !== selectedPRBranch && !isNewRepo}
                <div class="pr-branch-slot" transition:fade={{ tier: 'moderate' }}>
                  <Button
                    type="button"
                    variant="outline"
                    size="compact"
                    class="max-w-full shrink rounded-full text-primary-ink"
                    tooltip={selectedPRBranch}
                    tooltipSide="top"
                    tooltipClass="min-w-0 max-w-full"
                    data-testid="initializer-use-pr-branch"
                    onclick={usePrBranch}
                  >
                    <Fa icon={faCodeBranch} size="sm" class="shrink-0" />
                    <span class="shrink-0">{m.workspace_branchSelector_usePrBranch_label()}</span>
                    <strong class="min-w-0 truncate font-semibold">{selectedPRBranch}</strong>
                  </Button>
                </div>
              {/if}
            </div>
          </div>
        {/if}
      </div>

      <!-- First-time user hint -->
      {#if showFirstTimeHints && !isExpanded}
        <p class="mt-3 text-xs text-subtle leading-relaxed" transition:fade={{ tier: 'moderate' }}>
          {m.workspace_compactInitializer_firstTimeHint_label()}
        </p>
      {/if}
    </div>
    {#if isExpanded}
      <div
        class="settings-pane min-w-0 transition-opacity duration-spring-moderate ease-spring-moderate motion-reduce:transition-none"
        transition:slide={{ axis: 'y', tier: 'moderate' }}
      >
        <!-- Git not installed banner -->
        {#if gitNoticeAvailability === false}
          <div
            class="mx-0 mb-3 px-4 py-3 bg-danger-background/10 border border-danger/30 rounded-md text-sm"
            transition:slide={{ axis: 'y', tier: 'moderate' }}
          >
            <div class="flex items-start gap-3">
              <Fa icon={faExclamationTriangle} class="text-danger mt-0.5 shrink-0" />
              <div>
                <p class="font-medium text-danger">
                  {m.workspace_compactInitializer_gitNotInstalled_label()}
                </p>
                <p class="text-subtle mt-1">
                  {m.workspace_compactInitializer_gitRequired_description()}
                </p>
                <Button
                  variant="ghost"
                  class="mt-2 text-primary-ink hover:text-primary-ink/80 underline cursor-pointer"
                  onclick={() => {
                    if (typeof window !== 'undefined' && window.electronAPI) {
                      invoke('shell:openExternal', {
                        url: 'https://git-scm.com/downloads',
                      });
                    }
                  }}
                >
                  {m.workspace_compactInitializer_downloadGit_label()}
                </Button>
              </div>
            </div>
          </div>
        {:else if gitNoticeAvailability === 'unknown'}
          <!-- Non-blocking notice: the git probe couldn't run (transport failure) -->
          <div
            class="mx-0 mb-3 px-4 py-3 bg-warning/10 border border-warning/30 rounded-md text-sm"
            transition:slide={{ axis: 'y', tier: 'moderate' }}
          >
            <div class="flex items-start gap-3">
              <Fa icon={faExclamationTriangle} class="text-warning-ink mt-0.5 shrink-0" />
              <div>
                <p class="font-medium text-warning-ink">
                  {m.workspace_compactInitializer_gitCheckUnknown_label()}
                </p>
                <p class="text-subtle mt-1">
                  {m.workspace_compactInitializer_gitCheckUnknown_description()}
                </p>
              </div>
            </div>
          </div>
        {/if}

        <div class="grid min-w-0 gap-1">
          <RepoAndBranchPicker
            bind:this={repoAndBranchPicker}
            presentation="form"
            repoPath={repoType === 'gitlab'
              ? ($checkoutForm$?.project?.projectPath ?? '')
              : repoPath}
            branch={repoType === 'gitlab' ? ($checkoutForm$?.branch?.name ?? '') : branch}
            gitlab={$gitlabCheckoutSupported$ || repoType === 'gitlab' ? gitlabPicker : undefined}
            gitlabBranch={gitlabBranchPicker}
            {repoType}
            {githubUrl}
            {skipIsolation}
            {isNewRepo}
            {remoteSetup}
            {detectedGitHubOwner}
            {detectedGitHubRepo}
            {plainFolderMode}
            {plainFolder}
            gitChoice={initializeGitChoice.visible
              ? {
                  checked: initializeGitChoice.initializeGit,
                  folder: gitSwitchFolder,
                  worktree: !skipIsolation,
                  disabled: isCreating,
                  onCheckedChange: handleInitializeGitChange,
                }
              : undefined}
            suggestedBranch={selectedPRBranch}
            onRepoChange={handleRepoChange}
            onBranchChange={handleBranchChange}
            onBranchesLoaded={handleBranchesLoaded}
            onSkipIsolationChange={(value) => (skipIsolation = value)}
            onGitHubAuthNeededChange={(value) => (githubAuthNeeded = value)}
            onBranchStatusChange={handleBranchStatusChange}
            sessions={importSessionChoice}
          />
          {#if importSessionPick}
            <p class="type-caption text-muted-foreground" data-testid="import-session-note">
              {m.sessionImport_picker_note_description()}
            </p>
          {/if}
        </div>
        <!-- Setup script -->
        <div
          class="grid gap-2"
          class:hidden={plainFolderCreate}
          data-testid="initializer-setup-script"
        >
          <SetupScriptPicker
            bind:open={showSetupScriptPicker}
            value={setupScript}
            scriptName={setupScriptName}
            scriptNameSource={setupScriptNameSource}
            repositoryKey={setupScriptRepoKey ?? undefined}
            githubUrl={repoType === 'github' ? githubUrl : null}
            repoConfigScript={repoConfigScriptRepo === setupScriptProbeKey
              ? repoConfigScript
              : null}
            loading={isRepoConfigLoading}
            onSelect={selectSetupScript}
            onEdit={() => openSetupScript()}
            onCreate={() => openSetupScript(true)}
          />
          {#if repoConfigError}
            <p class="text-sm text-subtle" role="status">
              {m.workspace_setupScript_configUnavailable_description()}
            </p>
          {/if}
        </div>

        {#if isExpanded && repoType === 'gitlab' && ($checkoutForm$?.status === 'unavailable' || $checkoutForm$?.warmStatus === 'warming' || $checkoutForm$?.contextUrl)}
          <div class="mt-2 flex min-w-0 flex-wrap items-center gap-2 text-sm">
            {#if $checkoutForm$?.status === 'unavailable' && $checkoutForm$.unavailable}
              <p class="text-subtle">{checkoutFailureMessage($checkoutForm$.unavailable)}</p>
              <Button variant="plain" onclick={() => recoverCheckout(checkoutScope)}
                >{m.collaboration_host_refresh_label()}</Button
              >
            {:else if $checkoutForm$?.warmStatus === 'warming'}
              <p class="text-subtle">{m.gitlabCheckout_warming_description()}</p>
            {/if}
            {#if $checkoutForm$?.contextUrl}<a
                class="min-w-0 truncate text-primary-ink"
                href={$checkoutForm$.contextUrl}
                target="_blank"
                rel="noopener noreferrer">{$checkoutForm$.contextUrl}</a
              >{/if}
          </div>
        {/if}

        <div class="mt-3 border-t border-border pt-3">
          {#if !importSessionPick}
            <InitialAgentPicker
              presentation="form"
              bind:selectedSpecialist
              {selectedModel}
              onModelChange={(model, automatic) => {
                selectedModel = model;
                // An explicit pick pins the model for this form session so late
                // hydration cannot overwrite it (intent-hq/monorepo#2678). A
                // model chosen for the Start On machine is not a user pick.
                if (model && !automatic) modelPickedThisSession = true;
              }}
              bind:startOnMachineId
              {startOnBackendOnly}
              bind:selectedReasoningEffort
              onReasoningEffortChange={() => (effortPickedThisSession = true)}
              onSetupPick={() => (setupPickedThisSession = true)}
              bind:modelWasOverridden
              bind:isTeamMode
              bind:selectedProvider
            />
          {/if}
        </div>

        <!-- Error message -->
        {#if error && createFailure?.message === error}
          <div class="mt-3 mb-3 px-4.5" transition:slide={{ axis: 'y', tier: 'moderate' }}>
            <WorkspaceCreationError
              message={createFailure.message}
              errorCode={createFailure.errorCode}
              baseRefreshFailure={createFailure.baseRefreshFailure}
              onRetry={isCreating ? undefined : handleSubmit}
              onContinue={isCreating || createFailure.formKey !== createFormKey
                ? undefined
                : handleContinueFromLastFetched}
            />
          </div>
        {:else if error}
          <div
            class="mt-3 mb-3 px-4.5 py-2 text-sm bg-danger-background text-danger"
            transition:slide={{ axis: 'y', tier: 'moderate' }}
          >
            {error}
          </div>
        {/if}
        {#if error && repoType === 'gitlab' && $checkoutForm$?.status === 'ready' && !isCreating}
          <p class="text-sm text-subtle">{m.gitlabCheckout_createRecovery_description()}</p>
          <Button variant="plain" onclick={() => recoverCheckout(checkoutScope)}
            >{m.collaboration_host_refresh_label()}</Button
          >
        {/if}
        <!-- Validation hint -->
        {#if repoType !== 'gitlab' && isExpanded && !isValid && !isCreating && !error && (gitNoticeAvailability !== true || !repoPath || !isValidPath || (repoType === 'github' && githubAuthNeeded !== 'none'))}
          <div
            class="mt-2 text-sm leading-5 text-subtle"
            transition:slide={{ axis: 'y', tier: 'moderate' }}
          >
            {#if gitNoticeAvailability === false}
              {m.workspace_compactInitializer_gitRequiredHint_label()}
            {:else if gitNoticeAvailability === null}
              {m.workspace_compactInitializer_checkingDependencies_label()}
            {:else if !repoPath}
              {m.workspace_compactInitializer_selectRepoHint_label()}
            {:else if !isValidPath}
              {m.workspace_compactInitializer_invalidPathHint_label()}
            {:else if repoType === 'github' && githubAuthNeeded !== 'none'}
              {m.workspace_compactInitializer_githubAuthRequired_label()}
            {/if}
          </div>
        {/if}
        <div class="settings-footer mt-auto pt-4 pb-2">
          <!-- Create button -->
          <div class="w-full">
            <CreateButtonProgress
              class="w-full"
              progressId={isCreating && !isPulling ? activeCreateProgressId : null}
              fallbackLabel={CREATION_STAGES[creationStage]}
            >
              {#snippet children(progressLabel)}
                <WorkspaceCreateButton
                  creating={isCreating}
                  valid={isValid}
                  onclick={handleSubmit}
                  disabled={isEnhancing || isProcessingImages}
                  label={isPulling
                    ? m.workspace_compactInitializer_pullingLatest_label()
                    : progressLabel}
                />
              {/snippet}
            </CreateButtonProgress>
          </div>
        </div>
      </div>
    {/if}
  </div>
  <SetupScriptModal
    createNew={createSetupScript}
    bind:open={showSetupScript}
    repoPath={repoType === 'gitlab' ? '' : repoPath}
    repositoryKey={setupScriptRepoKey ?? undefined}
    githubUrl={repoType === 'github' ? githubUrl : null}
    repoConfigScript={repoConfigScriptRepo === setupScriptProbeKey ? repoConfigScript : null}
    bind:value={setupScript}
    bind:scriptName={setupScriptName}
    bind:scriptNameSource={setupScriptNameSource}
    bind:isCustomScript={isCustomSetupScript}
    onCommit={() => {
      setupScriptExplicit = true;
    }}
    onClose={() => (showSetupScript = false)}
  />
</div>

<!-- Pull Conflict Dialog -->
<PullConflictDialog
  bind:open={showPullConflictDialog}
  error={pullError ?? ''}
  {repoPath}
  branchName={branch}
  onCreateWorkspace={(options) => {
    const continuation = pullContinuation;
    if (!continuation?.()) return;
    pullContinuation = null;
    // Proceed with workspace creation without pulling - user will resolve conflicts in workspace
    shouldPullBeforeCreate = false;
    showPullConflictDialog = false;
    pullError = null;

    // If resolveConflicts flag is set, configure agent for conflict resolution
    if (options?.resolveConflicts) {
      // Use a general agent with the conflict-resolution prompt
      selectedSpecialist = null;
      isTeamMode = false;

      // Generate appropriate prompt based on error type
      const getResolutionPrompt = (errorType?: PullErrorType): string => {
        switch (errorType) {
          case 'stash-conflict':
            return `The branch was updated but your local changes conflict with the pulled changes. Your changes are saved in the git stash. Please:
1. Run \`git stash pop\` to apply the stashed changes
2. Resolve any conflicts in the affected files
3. Stage the resolved files with \`git add\`
4. Continue with your work`;

          case 'unstaged-changes':
            return `This branch has unstaged local changes that prevented pulling. Please:
1. Run \`git status\` to see the current state
2. Either commit the changes (\`git add . && git commit -m "WIP"\`) or stash them (\`git stash\`)
3. Pull the latest changes (\`git pull --rebase origin ${branch}\`)
4. If you stashed, run \`git stash pop\` to restore your changes`;

          case 'merge-conflict':
            return `Fix merge conflicts in this branch. Run \`git status\` to see conflicting files, resolve them, then run \`git add\` and \`git rebase --continue\`.`;

          default:
            return `There was an issue syncing this branch with the remote. Please:
1. Run \`git status\` to understand the current state
2. Address any uncommitted changes or conflicts
3. Try pulling again with \`git pull --rebase origin ${branch}\``;
        }
      };

      richTextarea?.setContent(getResolutionPrompt(options.errorType));
    }

    submitWorkspace(continuation);
  }}
  onCancel={() => {
    submissionGeneration++;
    appStore.dispatch(clearWorkspaceInitializationResume(initializationConsumerId));
    pullContinuation = null;
    showPullConflictDialog = false;
    pullError = null;
  }}
/>

<style>
  .workspace-initializer {
    container-type: inline-size;
    position: relative;
  }

  .initializer-layout {
    display: grid;
    grid-template-areas: 'prompt';
    min-width: 0;
    gap: 1.5rem;
  }

  .initializer-layout.expanded {
    grid-template-areas: 'prompt' 'settings';
  }

  .prompt-pane {
    grid-area: prompt;
  }

  .prompt-pane,
  .prompt-composer,
  .settings-pane {
    display: flex;
    flex-direction: column;
  }

  .prompt-composer {
    flex: 1;
    min-height: 0;
  }

  .prompt-composer.collapsed {
    border: 1px solid var(--color-border);
  }

  .prompt-input {
    flex: 1;
  }

  .expanded .prompt-input :global(.rich-textarea-editor) {
    padding-inline: 0;
    line-height: 1.5;
  }

  .settings-pane {
    grid-area: settings;
    gap: 0.25rem;
    padding: 1rem;
    background: var(--color-sidebar);
  }

  :global(.dark) .settings-pane {
    background: var(--color-background);
  }

  .dictation-notice {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin: var(--space-1) var(--space-2) 0;
    padding: 0.375rem 0.375rem 0.375rem 0.625rem;
    border-radius: var(--radius);
    background: hsl(var(--warning) / 0.1);
  }

  .dictation-notice :global(.dictation-notice-icon) {
    flex: none;
    color: hsl(var(--warning));
  }

  .dictation-notice-text {
    display: flex;
    flex: 1;
    min-width: 0;
    flex-direction: column;
  }

  .dictation-notice-message {
    color: hsl(var(--foreground));
  }

  .dictation-notice-detail {
    overflow: hidden;
    color: hsl(var(--muted-foreground));
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dictation-notice-actions {
    display: flex;
    flex: none;
    align-items: center;
    gap: var(--space-1);
  }

  .prompt-footer {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: start;
    min-height: 2.75rem;
    margin-inline: 0;
    column-gap: 0.25rem;
  }

  .prompt-actions {
    grid-column: 2;
    grid-row: 1;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-start;
    min-width: 0;
    gap: 0.25rem;
    min-height: 2.75rem;
  }

  .prompt-context {
    display: contents;
  }

  .pr-branch-slot {
    display: flex;
    flex: 1 1 0;
    justify-content: flex-end;
    min-width: 9rem;
  }

  .prompt-footer :global(.context-picker-trigger) {
    grid-column: 1;
    justify-content: center;
  }

  @container (min-width: 48rem) {
    .initializer-layout.expanded {
      grid-template-areas: 'settings prompt';
      grid-template-columns: 19rem minmax(0, 1fr);
      min-height: min(32rem, calc(100dvh - 12rem));
      column-gap: 2rem;
    }

    .expanded .prompt-pane {
      padding-block: 1rem;
    }
  }

  @container (width < 48rem) {
    .settings-pane {
      margin-inline: -1rem;
    }

    .prompt-input :global(.rich-textarea-editor) {
      min-height: 10rem !important;
    }
  }

  /* Shimmer overlay for enhancement loading state */
  .enhance-shimmer-wrapper {
    position: absolute;
    inset: 0;
    overflow: hidden;
    pointer-events: none;
    border-radius: inherit;
    z-index: 1;
  }
  .enhance-shimmer {
    position: absolute;
    inset: 0;
    background: linear-gradient(
      90deg,
      transparent,
      color-mix(in srgb, var(--color-background) 80%, transparent),
      transparent
    );
    background-size: 200% 100%;
    animation: enhance-shimmer 2s infinite;
  }

  @keyframes enhance-shimmer {
    0% {
      transform: translateX(-100%);
    }
    100% {
      transform: translateX(100%);
    }
  }
</style>
