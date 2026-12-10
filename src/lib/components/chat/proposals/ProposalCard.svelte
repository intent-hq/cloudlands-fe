<script lang="ts">
  import { truncatedTitle } from '$lib/actions/observe-overflow';
  import { getWorkspaceRouteContext } from '$lib/utils/workspace-route-context';
  /* eslint-disable max-lines -- sibling mode remains in the single shared proposal renderer */
  import { tick, untrack } from 'svelte';
  import Fa from 'svelte-fa';
  import {
    faCircleCheck,
    faCodeBranch,
    faFolderPlus,
    faListCheck,
    faBrain,
    faPencil,
    faRobot,
  } from '@fortawesome/free-solid-svg-icons';
  import { Button } from '$lib/components/ui/button';
  import { getSpecialistById } from '$lib/constants/specialists';
  import { DiffViewer } from '$features/file-tracking/components/diff';
  import { Input } from '$lib/components/ui/input';
  import { Textarea } from '$lib/components/ui/textarea';
  import type {
    Proposal,
    ProposalActionDetail,
    ProposalEditableField,
    WorkspaceCreateProposalFields,
    WorkspaceCreateRepoType,
  } from '$shared/types/proposal';
  import {
    isSettingsChangeProposal,
    isSpecialistEditProposal,
    isWorkspaceCreateProposal,
  } from '$shared/types/proposal';
  import WorkspaceTransferProposalCard from '$features/workspace-transfer/components/WorkspaceTransferProposalCard.svelte';
  import BulkProposalItems from './BulkProposalItems.svelte';
  import SettingsChangeCard from './SettingsChangeCard.svelte';
  import SpecialistChangeCard from './SpecialistChangeCard.svelte';
  import { openCreatedWorkspace } from './open-created-workspace';
  import ProposalCardHeader from './ProposalCardHeader.svelte';
  import { getProposalId } from './proposal-id';
  import type { ProposalCardDraft } from './proposal-draft-storage';
  import {
    selectProposalError,
    selectProposalErrorCode,
    selectProposalResult,
    selectProposalStatus,
  } from '$store/renderer/slices/proposal-lifecycle/proposal-lifecycle-selectors';
  import { invoke } from '$lib/electron-bridge';
  import {
    getPrBranchLookupKey,
    prBranchLookupFailed as prBranchLookupFailedAction,
    prBranchLookupStarted,
    prBranchLookupSucceeded,
  } from '$store/renderer/slices/pr-branch-lookup/pr-branch-lookup-slice';
  import { selectPrBranchLookupEntries } from '$store/renderer/slices/pr-branch-lookup/pr-branch-lookup-selectors';
  import type { PrBranchLookupRequest } from '$store/renderer/slices/pr-branch-lookup/pr-branch-lookup-types';
  import {
    selectNewWorkspaceDefaultSpecialist,
    selectWorkspaceInitializerAgentByRepo,
    selectWorkspaceInitializerHydrated,
  } from '$store/renderer/slices/workspace-initializer/workspace-initializer-selectors';
  import {
    selectOrchestratorSpecialist,
    selectSpecialists,
  } from '$store/renderer/slices/specialists/specialists-selectors';
  import {
    adoptableProposalAgentSetup,
    proposalRepoKeys,
    resolveProposalRepoAgentDefault,
    type ProposalRepoAgentDefault,
  } from './proposal-repo-agent';
  import { store as appStore } from '$store/renderer/store';
  import {
    selectActiveProviderId,
    selectEnabledProviders,
  } from '$store/renderer/slices/provider-settings/provider-settings-selectors';
  import { isProviderTurnedOff } from '$lib/components/chat/input/model-picker-utils';
  import ModelPicker from '$lib/components/chat/input/ModelPicker.svelte';
  import { startOnModelMachineId } from '$features/remote-machines/start-on';
  import {
    selectEffectiveDefaultProviderId,
    selectProviderCatalogEntries,
    selectProviderCatalogProfiles,
  } from '$store/renderer/slices/provider-catalog/provider-catalog-selectors';
  import {
    selectProviderModels,
    selectSelectedModel,
  } from '$store/renderer/slices/model/model-selectors';
  import { selectProviderModelsCacheMap } from '$store/renderer/slices/provider-models/provider-models-selectors';
  import { splitLegacyCompoundId } from '$shared/utils/legacy-model-id';
  import {
    getProviderAvailability,
    type ProviderAvailabilityResult,
  } from '$features/providers/provider-availability.client';
  import {
    availableInitialAgentProviders,
    defaultInitialAgentProvider,
    initialAgentDefaultModel,
    type ProviderAvailabilityContext,
  } from '$lib/components/workspace/initializer/initial-agent-defaults';
  import { SpecialistDefaultPreviews } from '$lib/components/workspace/initializer/specialist-default-previews.svelte';
  import { navigateToSettings } from '$lib/utils/workspace-navigation';
  import {
    providerNotEnabledFromError,
    specialistPinnedProvider,
  } from './proposal-pinned-provider';
  import ProposalProviderAlert from './ProposalProviderAlert.svelte';
  import type { ProposalAgentSetup } from './proposal-repo-agent';
  import RepoAndBranchPicker from '$lib/components/workspace/initializer/RepoAndBranchPicker.svelte';
  import { workspacePickerStyles } from '$lib/components/workspace/initializer/workspace-picker-styles';
  import type { BranchListInfo } from '$lib/components/workspace/initializer/BranchSelector.svelte';
  import SpecialistDropdown from '$lib/components/chat/SpecialistDropdown.svelte';
  import type { AgentSession } from '$shared/types';
  import ProposalStartOn from './ProposalStartOn.svelte';
  import { proposalStartOnDefault } from './proposal-start-on';
  import type { StartOnPlacement } from '$features/remote-machines/start-on';
  import { m } from '$shared/paraglide/messages.js';
  import { selectLabsCondensedConversationEnabled } from '$store/renderer/slices/user-preferences/user-preferences-selectors';

  interface Props {
    proposal: Proposal;
    disabled?: boolean;
    onApply?: (detail: ProposalActionDetail) => void;
    onDiscard?: (detail: ProposalActionDetail) => void;
    onUndo?: (proposalId: string) => void;
    /**
     * Tray-hosted restore: transient edits (field values, bulk selections,
     * workspace-create text edits) captured by a previous mount. Applied
     * once at init — later changes to the prop are ignored, so the tray
     * remounts the card (`{#key proposalId}`) to change it.
     */
    initialDraft?: ProposalCardDraft | null;
    /** Reports every transient-edit change so the tray can persist it. */
    onDraftChange?: (draft: ProposalCardDraft) => void;
    /**
     * Tray-hosted Dismiss: skip the local "Discarded" tombstone state so the
     * host can route discard through its own confirm dialog + resolve flow.
     */
    suppressLocalDiscard?: boolean;
    /** Host-provided card-scoped lifecycle key (`getCardProposalId`). */
    lifecycleId?: string;
    /**
     * Daemon-recorded workspace this card created
     * (`metadata.proposalCreatedWorkspaces`), used when the local apply
     * result has none (applied by the agent, another client, or before a
     * restart).
     */
    resolvedCreatedWorkspaceId?: string;
    /** The proposing agent: its location is the Start on default when the proposal has none. */
    proposer?: AgentSession | null;
  }

  type EditorHandle = {
    focus: () => void;
    setSelectionRange?: (
      start: number,
      end: number,
      direction?: 'forward' | 'backward' | 'none',
    ) => void;
  };

  let {
    proposal,
    disabled = false,
    onApply,
    onDiscard,
    onUndo,
    initialDraft = null,
    onDraftChange,
    suppressLocalDiscard = false,
    lifecycleId,
    resolvedCreatedWorkspaceId,
    proposer = null,
  }: Props = $props();
  // Labs: a narrow card stacks the branch under the repo so neither truncates.
  const stackProjectLine$ = selectLabsCondensedConversationEnabled();

  // Captured once at init (tray remounts per proposal via {#key}), so a
  // teardown-frame prop change can never re-overlay stale edits.
  // svelte-ignore state_referenced_locally
  const restoredDraft = initialDraft;

  let rootElement = $state<HTMLElement | undefined>();
  let statusElement = $state<HTMLElement | undefined>();
  let isDismissed = $state(false);
  let fieldValues = $state<Record<string, string>>({});
  // Settings proposals delegate field editing to SettingsChangeCard; its
  // string-serialized enum edits stand in for `fieldValues` in the draft.
  let settingsEditedFields = $state<Record<string, string> | null>(null);
  let selectedBulkItemIds = $state<string[]>([]);
  let editingFieldKey = $state<string | null>(null);
  let draftFieldValue = $state('');
  let activeEditor = $state<EditorHandle | undefined>();
  let syncedWorkspaceProposal: Proposal | undefined;
  let workspaceTitle = $state('');
  let workspaceInitialPrompt = $state('');
  let workspaceShortcutEditorFocused = $state(false);
  let workspaceRepoPath = $state('');
  let workspaceRepoType = $state<WorkspaceCreateRepoType>('local');
  let workspaceGithubUrl = $state('');
  let workspaceClonePath = $state('');
  let workspaceBranch = $state('');
  let workspaceIsNewRepo = $state(false);
  let workspaceIsValidPath = $state(false);
  let workspaceScope = $state('');
  let workspaceSpecialist = $state<string | null>(null);
  let workspaceStartOn = $state('');
  let startOnDefault = $state('');
  let startOnPlacement = $state<StartOnPlacement | null | undefined>();
  let startOnUnavailable = $state(false);
  let prBranchLookupKey = $state('');
  let prBranchLookupRequest = $state<PrBranchLookupRequest | undefined>();
  let prBranchUserEdited = $state(false);
  let branchRowElement = $state<HTMLElement | undefined>();
  let proposedBranchMissing = $state('');
  let branchListDefault = $state('');
  const BEFORE_AFTER_STACK_THRESHOLD = 40;
  // Cross-render dedup for direct PR-branch lookups; the store's `loading`
  // entry (written synchronously by prBranchLookupStarted) dedups across
  // component instances.
  const prBranchLookupInFlightKeys = new Set<string>();

  const prBranchLookupEntries = selectPrBranchLookupEntries();
  // The New Workspace modal's effective initial agent is the fallback when a
  // workspace-create proposal does not name a specialist. It is read (not
  // subscribed) so later modal edits never rewrite a card's selection; the
  // only re-reads are the late-hydration ones below.
  const workspaceInitializerHydrated = selectWorkspaceInitializerHydrated();
  const specialists = selectSpecialists();
  // True while the card's specialist is still that fallback: never edited by
  // the user, restored from a draft, or named by the proposal.
  let specialistIsModalDefault = false;
  // Whether the proposal itself named the initial agent; its own choice is
  // never combined with a remembered provider/model/effort.
  let proposalNamesAgent = false;
  // The setup New Workspace last used to create a workspace in the card's
  // repository (read, not subscribed, like the modal default above).
  let repoAgentDefault = $state<ProposalRepoAgentDefault | null>(null);
  const enabledProviders = selectEnabledProviders();
  const providerCatalogEntries = selectProviderCatalogEntries();
  const providerProfiles = selectProviderCatalogProfiles();
  const activeProviderId = selectActiveProviderId();
  const effectiveDefaultProviderId = selectEffectiveDefaultProviderId();
  const configuredModels = selectProviderModels();
  const globalSelectedModel = selectSelectedModel();
  const providerModelsCache = selectProviderModelsCacheMap();
  // Loaded on mount, like New Workspace; `null` until then.
  let providerAvailability = $state<ProviderAvailabilityResult | null>(null);
  const defaultModelPreviews = new SpecialistDefaultPreviews();
  // Provider/model/effort picked in the Model row, for this workspace only.
  // Cleared when the agent changes, like New Workspace.
  let pickedSetup = $state<ProposalAgentSetup | null>(null);
  // The user picked another agent on the card: the proposal's own
  // provider/model/effort described the agent it named, so the row falls back
  // to New Workspace's default for the new one.
  let agentPickedOnCard = $state(false);
  // The agent was changed after the last Apply/Retry, so a refusal no longer
  // describes the selected one.
  let agentChangedSinceApply = $state(false);

  function readRepoAgentDefault(): ProposalRepoAgentDefault | null {
    const state = appStore.state;
    const repoKeys = proposalRepoKeys({
      repoType: workspaceRepoType,
      repoPath: workspaceRepoPath,
      clonePath: workspaceClonePath,
      githubUrl: workspaceGithubUrl,
    });
    const agentByRepo = selectWorkspaceInitializerAgentByRepo.select(state);
    if (!repoKeys.some((key) => agentByRepo[key])) return null;
    return resolveProposalRepoAgentDefault({
      repoKeys,
      agentByRepo,
      specialists: selectSpecialists.select(state),
      orchestratorId: selectOrchestratorSpecialist.select(state)?.id ?? null,
    });
  }

  /** The card's starting agent: the repository's remembered one, else the modal default. */
  function readDefaultSpecialist(): string | null {
    repoAgentDefault = readRepoAgentDefault();
    return repoAgentDefault
      ? repoAgentDefault.specialist
      : selectNewWorkspaceDefaultSpecialist.select(appStore.state);
  }

  const fields = $derived(proposal.preview.fields ?? []);
  const bulkItems = $derived(proposal.preview.bulkItems ?? []);
  const diff = $derived(proposal.preview.diff);
  const proposalId = $derived(lifecycleId ?? getProposalId(proposal));
  const lifecycleStatus = selectProposalStatus(untrack(() => proposalId));
  const lifecycleError = selectProposalError(untrack(() => proposalId));
  const lifecycleErrorCode = selectProposalErrorCode(untrack(() => proposalId));
  const lifecycleResult = selectProposalResult(untrack(() => proposalId));
  const isWorkspaceCreate = $derived(proposal.kind === 'workspace-create');
  const isSiblingWorkspaceCreate = $derived(
    isWorkspaceCreate && proposal.preview.workspaceCreate?.mode === 'sibling',
  );
  const settingsProposal = $derived(isSettingsChangeProposal(proposal) ? proposal : undefined);
  const specialistProposal = $derived(isSpecialistEditProposal(proposal) ? proposal : undefined);
  const shortcutModifier = $derived(
    typeof navigator !== 'undefined' && navigator.userAgent?.includes('Mac') ? '⌘' : 'Ctrl',
  );
  const isApplying = $derived($lifecycleStatus === 'applying');
  const isUndoing = $derived($lifecycleStatus === 'undoing');
  const isFailed = $derived($lifecycleStatus === 'failed');
  const isApplied = $derived($lifecycleStatus === 'applied');
  const showDismissed = $derived(isDismissed);
  const createdWorkspaceId = $derived($lifecycleResult?.workspaceId ?? resolvedCreatedWorkspaceId);
  const isWorkspaceCreated = $derived(isWorkspaceCreate && isApplied);
  const workspaceHeading = $derived(
    isSiblingWorkspaceCreate ? workspaceTitle : proposal.preview.title,
  );
  const createdRepoLabel = $derived.by(() => {
    if (workspaceRepoType === 'github' && workspaceGithubUrl) {
      const ownerRepo = parseGithubOwnerRepo(workspaceGithubUrl);
      return ownerRepo ? `${ownerRepo.owner}/${ownerRepo.repo}` : workspaceGithubUrl;
    }
    return workspaceRepoPath;
  });
  const createdSpecialistLabel = $derived(
    workspaceSpecialist
      ? (getSpecialistById(workspaceSpecialist)?.name ?? workspaceSpecialist)
      : '',
  );
  // Provider/model/effort adopted from the repository's remembered setup while
  // the card still starts that remembered agent; `null` when there is nothing
  // to send or its provider has since been turned off. Re-derived when
  // provider enablement changes, so Apply/Retry never sends a disabled one.
  // Shown in the Model row when the proposal set none of its own.
  const adoptedAgentSetup = $derived.by(() => {
    if (!repoAgentDefault || proposalNamesAgent) return null;
    if (workspaceSpecialist !== repoAgentDefault.specialist) return null;
    return adoptableProposalAgentSetup(repoAgentDefault.settings, $enabledProviders);
  });
  // The Model row's pick, while its provider (if any) is still turned on.
  const agentPick = $derived(
    pickedSetup &&
      !(pickedSetup.provider && isProviderTurnedOff($enabledProviders, pickedSetup.provider))
      ? pickedSetup
      : null,
  );
  // The proposal's own triple when it set any of it, while its provider is
  // turned on and until another agent is picked.
  const proposalSetup = $derived.by((): ProposalAgentSetup | null => {
    if (agentPickedOnCard) return null;
    const provider = proposalProviderRef();
    const model = getInitialAgentValue('model');
    const effort = getInitialAgentValue('reasoningEffort');
    if (provider === undefined && model === undefined && effort === undefined) return null;
    const named = typeof model === 'string' && model ? model : undefined;
    // A model named without its provider is sent only with a provider whose
    // loaded catalog lists it; otherwise it (and its effort) is dropped and
    // the row shows the default provider's default model until catalogs load.
    const owned = !provider && named ? modelOwner(named) : undefined;
    if (!provider && named && !owned) return null;
    const setupProvider = provider ?? owned?.provider;
    const setupModel = owned?.model ?? named;
    if (setupProvider && isProviderTurnedOff($enabledProviders, setupProvider)) return null;
    return {
      ...(setupProvider ? { provider: setupProvider } : {}),
      ...(setupModel ? { model: setupModel } : {}),
      ...(typeof effort === 'string' ? { reasoningEffort: effort } : {}),
    };
  });

  /**
   * The provider a bare (or legacy `provider:model`) model id is sent with:
   * the only loaded catalog that lists it, else the default provider when its
   * catalog is one of several that do; `undefined` when no loaded catalog
   * pairs it safely.
   */
  function modelOwner(model: string): { provider: string; model: string } | undefined {
    const split = splitLegacyCompoundId(model);
    if (split.providerId) return { provider: split.providerId, model: split.modelId };
    const owners = Object.entries($providerModelsCache)
      .filter(([, entry]) => entry?.models?.some((row) => row.value === model))
      .map(([providerId]) => providerId);
    if (owners.length === 1) return { provider: owners[0], model };
    return defaultProvider && owners.includes(defaultProvider)
      ? { provider: defaultProvider, model }
      : undefined;
  }
  const providerContext = $derived<ProviderAvailabilityContext>({
    availability: providerAvailability,
    enabledProviders: $enabledProviders,
    profiles: $providerProfiles,
  });
  // The provider New Workspace starts a newly picked agent on: never a
  // turned-off one, so the agent's own pin is never resolved by the daemon.
  const defaultProvider = $derived(
    defaultInitialAgentProvider({
      ...providerContext,
      activeProviderId: $activeProviderId,
      defaultProviderId: $effectiveDefaultProviderId,
      availableProviders: availableInitialAgentProviders($providerCatalogEntries, providerContext),
    }),
  );
  // The setup the Model row shows and Apply sends as a whole: the pick, else
  // the proposal's, else the adopted remembered setup, else New Workspace's
  // default, always on a concrete provider.
  const shownSetup = $derived.by((): ProposalAgentSetup => {
    const setup = agentPick ?? proposalSetup ?? adoptedAgentSetup ?? {};
    return setup.provider || !defaultProvider ? setup : { ...setup, provider: defaultProvider };
  });
  // The model New Workspace names for this agent on the shown provider.
  const defaultModelId = $derived(
    initialAgentDefaultModel({
      specialist: workspaceSpecialist,
      provider: shownSetup.provider ?? '',
      providerView: defaultModelPreviews.byProvider[shownSetup.provider ?? ''],
      specialists: $specialists,
      configuredModels: $configuredModels,
      activeProviderId: $activeProviderId,
      selectedModel: $globalSelectedModel,
    }),
  );
  // workspace.create still refused a turned-off provider (settings changed
  // elsewhere): the alert replaces the raw error, while the agent that
  // failed is still selected.
  const refusedProviderOff = $derived.by(() => {
    if (!isWorkspaceCreate || !isFailed || agentChangedSinceApply) return null;
    const refused = providerNotEnabledFromError($lifecycleError);
    if (refused === undefined) return null;
    // The row moved to another provider since: the refusal no longer applies.
    if (refused && shownSetup.provider && refused !== shownSetup.provider) return null;
    return (
      refused ??
      shownSetup.provider ??
      specialistPinnedProvider($specialists, workspaceSpecialist) ??
      ''
    );
  });
  // A remote Start on machine lists its own models, like New Workspace.
  const modelRowMachineId = $derived(
    startOnPlacement ? startOnModelMachineId(workspaceStartOn, [], false) : undefined,
  );
  const statusMessage = $derived(getStatusMessage());
  const prBranchLookup = $derived(
    prBranchLookupKey ? $prBranchLookupEntries[prBranchLookupKey] : undefined,
  );
  const prBranchLoading = $derived(prBranchLookup?.status === 'loading');
  const prBranchLookupFailed = $derived(prBranchLookup?.status === 'failed');
  const isAwaitingPrBranchLookup = $derived(
    isWorkspaceCreate &&
      Boolean(prBranchLookupRequest) &&
      canUseElectronPrLookup() &&
      prBranchLookup?.status !== 'succeeded' &&
      !prBranchLookupFailed,
  );
  // Structured detection first: the daemon marks unresolvable base refs with
  // `error.data.code === "base-ref-unresolvable"` on workspace.create failures
  // (monorepo#761), threaded into the lifecycle slice as `errorCode`. The prose
  // match on "cannot resolve base ref '<ref>'" is kept as a fallback for older
  // daemons that predate the structured code.
  const isBaseRefFailure = $derived(
    isWorkspaceCreate &&
      isFailed &&
      ($lifecycleErrorCode === 'base-ref-unresolvable' ||
        /cannot resolve base ref/i.test($lifecycleError ?? '')),
  );
  const branchNeedsAttention = $derived(Boolean(proposedBranchMissing) || isBaseRefFailure);
  const actionDisabled = $derived(
    disabled || isApplying || isUndoing || isApplied || isAwaitingPrBranchLookup || prBranchLoading,
  );
  const applyDisabled = $derived(actionDisabled || (isWorkspaceCreate && startOnUnavailable));
  const showWorkspaceShortcutHint = $derived(
    isSiblingWorkspaceCreate && workspaceShortcutEditorFocused && !actionDisabled,
  );
  const metadataIdPrefix = $derived(`proposal-${toDomId(proposalId)}`);
  const cardClass = $derived.by(() => {
    if (isWorkspaceCreate) {
      return isWorkspaceCreated
        ? 'min-w-0 w-full rounded-(--radius-large) border border-success/40 bg-card p-4 shadow-(--elevation-raised) sm:p-5'
        : 'min-w-0 w-full overflow-hidden rounded-(--radius-large) border border-border bg-card shadow-(--elevation-raised)';
    }
    return isApplied
      ? 'min-w-0 w-full overflow-hidden rounded-(--radius-large) border border-success/40 bg-card shadow-(--elevation-raised)'
      : 'min-w-0 w-full overflow-hidden rounded-(--radius-large) border border-border bg-card shadow-(--elevation-raised)';
  });

  // One-shot restored-draft overlays: consumed on the first run of the
  // matching sync effect so a later proposal identity change (remount-less
  // hosts) resets cleanly from the proposal itself.
  let pendingFieldDraft = restoredDraft;
  let pendingWorkspaceDraft = restoredDraft?.workspace ?? null;

  $effect(() => {
    const defaults = Object.fromEntries(
      fields.map((field) => [field.key, formatValue(getFieldValue(field))]),
    );
    const defaultBulkIds = bulkItems
      .filter((item) => item.selected !== false && !item.disabled)
      .map((item) => item.id);
    if (pendingFieldDraft) {
      const draft = pendingFieldDraft;
      pendingFieldDraft = null;
      const knownKeys = new Set(Object.keys(defaults));
      const knownBulkIds = new Set(bulkItems.map((item) => item.id));
      fieldValues = {
        ...defaults,
        ...Object.fromEntries(
          Object.entries(draft.fieldValues).filter(([key]) => knownKeys.has(key)),
        ),
      };
      selectedBulkItemIds =
        bulkItems.length > 0
          ? draft.selectedBulkItemIds.filter((id) => knownBulkIds.has(id))
          : defaultBulkIds;
      return;
    }
    fieldValues = defaults;
    selectedBulkItemIds = defaultBulkIds;
  });

  // Report transient edits to a tray host so they survive unmount/reload.
  // The first run only captures the initial (possibly restored) snapshot.
  // Settings proposals report the child card's enum edits in place of the
  // outer card's (unused) fieldValues.
  let draftReportPrimed = false;
  $effect(() => {
    const snapshot: ProposalCardDraft = {
      fieldValues: settingsProposal
        ? { ...(settingsEditedFields ?? restoredDraft?.fieldValues ?? {}) }
        : { ...fieldValues },
      selectedBulkItemIds: [...selectedBulkItemIds],
      ...(isWorkspaceCreate
        ? {
            workspace: {
              title: workspaceTitle,
              initialPrompt: workspaceInitialPrompt,
              branch: workspaceBranch,
              specialist: workspaceSpecialist,
              startOn: workspaceStartOn,
            },
          }
        : {}),
    };
    if (!draftReportPrimed) {
      draftReportPrimed = true;
      return;
    }
    onDraftChange?.(snapshot);
  });

  $effect(() => {
    if (!statusMessage || isBaseRefFailure) return;
    void tick().then(() => statusElement?.focus());
  });

  // Provider availability and default-model previews for the Model row, as
  // New Workspace loads them.
  let providerAvailabilityRequested = false;
  $effect(() => {
    if (!isWorkspaceCreate || providerAvailabilityRequested) return;
    providerAvailabilityRequested = true;
    void getProviderAvailability()
      .then((result) => (providerAvailability = result))
      .catch(() => {});
  });
  $effect(() => defaultModelPreviews.invalidate($specialists));
  $effect(() => {
    if (isWorkspaceCreate && shownSetup.provider) defaultModelPreviews.load(shownSetup.provider);
  });

  // On a base-ref apply failure, direct attention at the Base branch field
  // instead of the status line — Retry alone can never succeed here.
  $effect(() => {
    if (!isBaseRefFailure) return;
    void tick().then(() => branchRowElement?.focus());
  });

  $effect(() => {
    if (!isWorkspaceCreate || syncedWorkspaceProposal === proposal) return;
    syncedWorkspaceProposal = proposal;
    const workspaceCreate = getWorkspaceCreateFields();
    workspaceTitle = workspaceCreate.title ?? '';
    workspaceInitialPrompt = workspaceCreate.initialPrompt ?? '';
    workspaceShortcutEditorFocused = false;
    workspaceRepoPath = workspaceCreate.repoPath ?? '';
    workspaceRepoType = workspaceCreate.repoType ?? 'local';
    workspaceGithubUrl = workspaceCreate.githubUrl ?? '';
    workspaceClonePath = workspaceCreate.clonePath ?? '';
    workspaceBranch = workspaceCreate.branch ?? '';
    workspaceIsNewRepo = workspaceCreate.isNewRepo ?? false;
    workspaceIsValidPath = workspaceCreate.isValidPath ?? false;
    workspaceScope = workspaceCreate.scope ?? '';
    specialistIsModalDefault = workspaceCreate.specialist === undefined;
    proposalNamesAgent = !specialistIsModalDefault;
    workspaceSpecialist = specialistIsModalDefault
      ? readDefaultSpecialist()
      : (workspaceCreate.specialist ?? null);
    startOnDefault = proposalStartOnDefault(
      proposal,
      untrack(() => proposer),
    );
    workspaceStartOn = startOnDefault;
    prBranchUserEdited = false;
    prBranchLookupKey = '';
    prBranchLookupRequest = undefined;
    proposedBranchMissing = '';
    branchListDefault = '';
    if (pendingWorkspaceDraft) {
      const draft = pendingWorkspaceDraft;
      pendingWorkspaceDraft = null;
      workspaceTitle = draft.title;
      workspaceInitialPrompt = draft.initialPrompt;
      workspaceSpecialist = draft.specialist;
      specialistIsModalDefault = false;
      if (draft.startOn !== undefined) workspaceStartOn = draft.startOn;
      if (draft.branch && draft.branch !== workspaceBranch) {
        // Restored user-chosen branch: suppress the PR-head lookup override.
        workspaceBranch = draft.branch;
        prBranchUserEdited = true;
      }
    }
  });

  // The initializer's remembered settings and the specialist catalog hydrate
  // asynchronously, so a card mounted before they settle resolved the
  // first-launch default. Re-resolve once hydrated (and as the catalog loads)
  // while the selection is still that fallback — never over an explicit
  // specialist, a restored draft, or a user edit. Ordinary later modal edits
  // do not re-run this: the default itself is read untracked.
  $effect(() => {
    if (!$workspaceInitializerHydrated) return;
    void $specialists;
    // The repository can change on a non-sibling card before it is created.
    void [workspaceRepoType, workspaceRepoPath, workspaceClonePath, workspaceGithubUrl];
    if (!isWorkspaceCreate) return;
    if (!specialistIsModalDefault) {
      // Keep the user's agent, but follow the repository for its remembered
      // model and effort (sent on create when that agent is selected).
      repoAgentDefault = untrack(readRepoAgentDefault);
      return;
    }
    workspaceSpecialist = untrack(readDefaultSpecialist);
  });

  $effect(() => {
    if (!isWorkspaceCreate) {
      prBranchLookupKey = '';
      prBranchLookupRequest = undefined;
      return;
    }

    const { githubUrl, prNumber } = getWorkspaceCreateFields();
    const ownerRepo = parseGithubOwnerRepo(githubUrl);
    if (!ownerRepo || !prNumber || prBranchUserEdited || workspaceBranch !== 'main') {
      prBranchLookupKey = '';
      prBranchLookupRequest = undefined;
      return;
    }

    const lookupKey = `${ownerRepo.owner}/${ownerRepo.repo}#${prNumber}`;
    prBranchLookupKey = lookupKey;
    prBranchLookupRequest = { owner: ownerRepo.owner, repo: ownerRepo.repo, prNumber };
  });

  $effect(() => {
    if (!prBranchLookupRequest || !prBranchLookupKey || prBranchLookup) return;
    if (!canUseElectronPrLookup()) return;

    void performPrBranchLookup(prBranchLookupRequest);
  });

  $effect(() => {
    const branch = prBranchLookup?.status === 'succeeded' ? prBranchLookup.branch?.trim() : '';
    if (!branch || prBranchUserEdited || workspaceBranch !== 'main') return;

    workspaceBranch = branch;
    // The PR head branch replaces any default we preselected, so a
    // missing-branch warning claiming "using default" would now be stale.
    proposedBranchMissing = '';
  });

  function getFieldValue(field: ProposalEditableField): unknown {
    return (
      field.value ?? field.after ?? (proposal.payload as Record<string, unknown>)[field.key] ?? ''
    );
  }

  function getPayloadParams(): Record<string, unknown> {
    if (!isWorkspaceCreateProposal(proposal)) return {};
    const params = proposal.payload.params;
    return params && typeof params === 'object' && !Array.isArray(params)
      ? (params as Record<string, unknown>)
      : {};
  }

  function getFieldString(key: string): string | undefined {
    const field = fields.find((item) => item.key === key);
    const value = field ? getFieldValue(field) : undefined;
    return typeof value === 'string' ? value : undefined;
  }

  function getInitialAgentValue(key: string): unknown {
    const initialAgent = getPayloadParams().initialAgent;
    return initialAgent && typeof initialAgent === 'object'
      ? (initialAgent as Record<string, unknown>)[key]
      : undefined;
  }

  const GITHUB_OWNER_REPO_PATTERN = /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/;

  function normalizeGithubRepository(repoInput: string): string | undefined {
    const trimmed = repoInput.trim().replace(/\.git$/, '');
    if (GITHUB_OWNER_REPO_PATTERN.test(trimmed)) return `https://github.com/${trimmed}`;

    if (/^https?:\/\/github\.com\//i.test(trimmed)) {
      try {
        const url = new URL(trimmed);
        const [owner, repo] = url.pathname.split('/').filter(Boolean);
        if (owner && repo) return `https://github.com/${owner}/${repo.replace(/\.git$/, '')}`;
      } catch {
        return undefined;
      }
    }

    if (/^git@github\.com:/i.test(trimmed)) {
      const [owner, repo] = trimmed.replace(/^git@github\.com:/i, '').split('/');
      if (owner && repo) return `https://github.com/${owner}/${repo.replace(/\.git$/, '')}`;
    }

    return undefined;
  }

  function repositoryFallbackPath(repoInput: string, githubUrl?: string): string | undefined {
    if (githubUrl) return undefined;
    const trimmed = repoInput.trim();
    if (!trimmed) return undefined;
    if (/^(~|\.\/|\/|[a-zA-Z]:[\\/])/.test(trimmed)) return trimmed;
    if (!trimmed.includes('/')) return trimmed;
    return undefined;
  }

  function repositoryOwnerNameToGithubUrl(owner?: string, name?: string): string | undefined {
    if (!owner || !name) return undefined;
    return `https://github.com/${owner}/${name.replace(/\.git$/, '')}`;
  }

  function parseGithubPrUrl(prUrl?: string):
    | {
        githubUrl: string;
        prNumber: number;
      }
    | undefined {
    if (!prUrl) return undefined;
    try {
      const url = new URL(prUrl.trim());
      if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'github.com')
        return undefined;
      const [owner, repo, segment, number] = url.pathname.split('/').filter(Boolean);
      if (!owner || !repo || segment !== 'pull') return undefined;
      const prNumber = Number(number);
      if (!Number.isSafeInteger(prNumber) || prNumber <= 0) return undefined;
      return { githubUrl: `https://github.com/${owner}/${repo.replace(/\.git$/, '')}`, prNumber };
    } catch {
      return undefined;
    }
  }

  function parseGithubOwnerRepo(githubUrl?: string): { owner: string; repo: string } | undefined {
    const stripped = githubUrl
      ?.trim()
      .replace(/^https?:\/\/github\.com\//i, '')
      .replace(/\.git$/i, '');
    if (!stripped) return undefined;
    const [owner, repo] = stripped.split('/').filter(Boolean);
    return owner && repo ? { owner, repo } : undefined;
  }

  function canUseElectronPrLookup(): boolean {
    if (typeof window === 'undefined' || !window.electronAPI) return false;
    return window.electronAPI.versions?.electron !== '0.0.0-browser';
  }

  async function performPrBranchLookup(request: PrBranchLookupRequest): Promise<void> {
    const payload = { ...request, key: getPrBranchLookupKey(request) };
    if (prBranchLookupInFlightKeys.has(payload.key)) return;

    prBranchLookupInFlightKeys.add(payload.key);
    appStore.dispatch(prBranchLookupStarted(payload));

    try {
      const response = await invoke<{
        success: boolean;
        data?: { sourceBranch?: string };
        error?: string;
      }>('git-tracking:get-pull-request', {
        owner: payload.owner,
        repo: payload.repo,
        number: payload.prNumber,
      });
      const branch = response?.success ? response.data?.sourceBranch?.trim() : undefined;

      if (branch) {
        appStore.dispatch(prBranchLookupSucceeded(payload, branch));
        return;
      }

      appStore.dispatch(
        // i18n-ignore — internal store error string, never rendered directly
        prBranchLookupFailedAction(payload, response?.error ?? 'Could not detect PR branch'),
      );
    } catch (error) {
      appStore.dispatch(
        prBranchLookupFailedAction(
          payload,
          // i18n-ignore — internal store error string, never rendered directly
          error instanceof Error ? error.message : 'PR branch lookup failed',
        ),
      );
    } finally {
      prBranchLookupInFlightKeys.delete(payload.key);
    }
  }

  function toDomId(value: string): string {
    return value.replace(/[^a-zA-Z0-9_-]+/g, '-');
  }

  function providerAlertAgentName(): string {
    if (!workspaceSpecialist) return '';
    return (
      $specialists.find((s) => s.id === workspaceSpecialist)?.name ??
      getSpecialistById(workspaceSpecialist)?.name ??
      workspaceSpecialist
    );
  }

  // A model pick starts on that model's own effort: levels differ per model,
  // and an effort the model doesn't list would be refused.
  function handleModelPick(_model: string, pick?: { providerId: string; modelId: string }) {
    if (!pick) return;
    pickedSetup = { provider: pick.providerId, model: pick.modelId };
    agentChangedSinceApply = true;
  }

  // An effort pick keeps the provider and model the row shows with it.
  function handleEffortPick(effort: string | null): boolean {
    const { reasoningEffort: _shown, ...shown } = shownSetup;
    // A blank value is the wire's explicit clear, like New Workspace.
    pickedSetup = { ...shown, reasoningEffort: effort ?? '' };
    agentChangedSinceApply = true;
    return true;
  }

  function proposalProviderRef(): string | undefined {
    const provider = getInitialAgentValue('provider');
    return typeof provider === 'string' && provider ? provider : undefined;
  }

  function stringParam(key: string): string | undefined {
    const value = getPayloadParams()[key];
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
  }

  function getWorkspaceCreateFields(): WorkspaceCreateProposalFields {
    const params = getPayloadParams();
    const preview = proposal.preview.workspaceCreate ?? {};
    const repoInput = stringParam('repository');
    const fallbackGithubUrl = repoInput ? normalizeGithubRepository(repoInput) : undefined;
    const ownerNameGithubUrl = repositoryOwnerNameToGithubUrl(
      stringParam('repositoryOwner'),
      stringParam('repositoryName'),
    );
    const parsedPr = parseGithubPrUrl(stringParam('prUrl'));
    const githubUrl =
      preview.githubUrl ??
      stringParam('githubUrl') ??
      getFieldString('githubUrl') ??
      fallbackGithubUrl ??
      ownerNameGithubUrl ??
      parsedPr?.githubUrl;
    const repoPath =
      preview.repoPath ??
      stringParam('repoPath') ??
      stringParam('repositoryPath') ??
      getFieldString('repositoryPath') ??
      (repoInput ? repositoryFallbackPath(repoInput, githubUrl) : undefined);
    return {
      mode: preview.mode,
      title: preview.title ?? stringParam('title'),
      initialPrompt:
        preview.initialPrompt ??
        (typeof getInitialAgentValue('prompt') === 'string'
          ? (getInitialAgentValue('prompt') as string)
          : (stringParam('initialMessage') ??
            stringParam('prompt') ??
            getFieldString('initialPrompt'))),
      repoPath,
      repoType: githubUrl
        ? 'github'
        : (preview.repoType ?? (params.environmentConfig ? 'remote' : 'local')),
      githubUrl,
      prNumber: preview.prNumber ?? parsedPr?.prNumber,
      clonePath: preview.clonePath ?? stringParam('clonePath') ?? '',
      branch:
        preview.branch ??
        stringParam('branch') ??
        stringParam('baseRef') ??
        getFieldString('branch') ??
        'main',
      isNewRepo:
        preview.isNewRepo ?? (typeof params.isNewRepo === 'boolean' ? params.isNewRepo : false),
      isValidPath:
        preview.isValidPath ??
        (typeof params.isValidPath === 'boolean' ? params.isValidPath : false),
      scope: preview.scope ?? stringParam('scope') ?? '',
      specialist:
        'specialist' in preview
          ? preview.specialist
          : typeof getInitialAgentValue('specialist') === 'string'
            ? (getInitialAgentValue('specialist') as string)
            : stringParam('specialist'),
    };
  }

  function formatValue(value: unknown): string {
    if (value === undefined || value === null) return '';
    if (typeof value === 'string') return value;
    return JSON.stringify(value, null, 2);
  }

  function getEmptyFieldLabel(field: ProposalEditableField): string {
    if (field.editable !== false && field.key === 'title')
      return m.chat_proposalCard_addTitle_placeholder();
    return field.editable !== false ? m.chat_proposalCard_notSet_label() : '—';
  }

  function isMultilineEditor(field: ProposalEditableField): boolean {
    return field.multiline === true;
  }

  function isFieldEditable(field: ProposalEditableField): boolean {
    return field.editable !== false && !actionDisabled;
  }

  function getEditableValue(field: ProposalEditableField): string {
    return fieldValues[field.key] ?? formatValue(getFieldValue(field));
  }

  function getAfterDisplayValue(field: ProposalEditableField): string {
    return getEditableValue(field);
  }

  function shouldStackBeforeAfter(field: ProposalEditableField): boolean {
    return [formatValue(field.before), getAfterDisplayValue(field)].some(
      (value) => value.length > BEFORE_AFTER_STACK_THRESHOLD || value.includes('\n'),
    );
  }

  function getFieldDisplayValue(field: ProposalEditableField): string {
    return getEditableValue(field);
  }

  async function startEditing(field: ProposalEditableField) {
    if (!isFieldEditable(field)) return;
    editingFieldKey = field.key;
    draftFieldValue = getEditableValue(field);
    await tick();
    activeEditor?.focus();
    await tick();
    if (typeof document === 'undefined') return;
    const element = document.activeElement;
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      const end = element.value.length;
      element.setSelectionRange(end, end);
    }
  }

  function commitEditing(field: ProposalEditableField) {
    if (editingFieldKey !== field.key) return;
    fieldValues = { ...fieldValues, [field.key]: draftFieldValue };
    editingFieldKey = null;
    draftFieldValue = '';
    activeEditor = undefined;
  }

  function cancelEditing(field: ProposalEditableField) {
    if (editingFieldKey !== field.key) return;
    editingFieldKey = null;
    draftFieldValue = '';
    activeEditor = undefined;
  }

  function handleEditableKeydown(event: KeyboardEvent, field: ProposalEditableField) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    void startEditing(field);
  }

  function handleEditorKeydown(event: KeyboardEvent, field: ProposalEditableField) {
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelEditing(field);
      return;
    }
    if (event.key !== 'Enter') return;
    if (isMultilineEditor(field) && !event.metaKey && !event.ctrlKey) return;
    event.preventDefault();
    commitEditing(field);
  }

  function handleRepoChange(
    event: CustomEvent<{
      path: string;
      type: WorkspaceCreateRepoType;
      githubUrl?: string;
      clonePath?: string;
      isNewRepo?: boolean;
      isValidPath?: boolean;
      scope?: string;
    }>,
  ) {
    workspaceRepoPath = event.detail.path;
    workspaceRepoType = event.detail.type;
    workspaceGithubUrl = event.detail.githubUrl ?? '';
    workspaceClonePath = event.detail.clonePath ?? '';
    workspaceIsNewRepo = event.detail.isNewRepo ?? false;
    workspaceIsValidPath = event.detail.isValidPath ?? false;
    workspaceScope = event.detail.scope ?? '';
    workspaceBranch = workspaceIsNewRepo ? 'main' : '';
    proposedBranchMissing = '';
    branchListDefault = '';
  }

  function handleBranchChange(event: CustomEvent<{ branch: string }>) {
    prBranchUserEdited = true;
    prBranchLookupKey = '';
    prBranchLookupRequest = undefined;
    proposedBranchMissing = '';
    workspaceBranch = event.detail.branch;
  }

  function handleBranchesLoaded(info: BranchListInfo) {
    if (!isWorkspaceCreate || workspaceIsNewRepo) return;
    if (info.branches.length === 0 && info.remoteBranches.length === 0) return;
    branchListDefault = info.defaultBranch;
    const known = new Set([...info.branches, ...info.remoteBranches]);
    if (workspaceBranch && !known.has(workspaceBranch)) {
      // The proposed base branch doesn't exist in this repo: warn (keeping the
      // proposed name visible) and preselect the repo's default branch. Apply
      // is never blocked — the daemon stays the enforcement point.
      proposedBranchMissing = workspaceBranch;
      if (info.defaultBranch) workspaceBranch = info.defaultBranch;
    } else {
      proposedBranchMissing = '';
    }
  }

  function addPopulatedField(
    editedFields: Record<string, unknown>,
    key: keyof WorkspaceCreateProposalFields,
    value: unknown,
  ) {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed) editedFields[key] = trimmed;
      return;
    }
    if (value !== undefined) editedFields[key] = value;
  }

  function buildWorkspaceEditedFields(): Record<string, unknown> {
    const editedFields: Record<string, unknown> = {};
    if (isSiblingWorkspaceCreate) editedFields.title = workspaceTitle.trim();
    addPopulatedField(editedFields, 'initialPrompt', workspaceInitialPrompt);
    if (!isSiblingWorkspaceCreate) {
      addPopulatedField(editedFields, 'repoPath', workspaceRepoPath);
      addPopulatedField(editedFields, 'repoType', workspaceRepoType);
      addPopulatedField(editedFields, 'githubUrl', workspaceGithubUrl);
      addPopulatedField(editedFields, 'clonePath', workspaceClonePath);
      addPopulatedField(editedFields, 'isNewRepo', workspaceIsNewRepo);
      addPopulatedField(editedFields, 'isValidPath', workspaceIsValidPath);
      addPopulatedField(editedFields, 'scope', workspaceScope);
    }
    addPopulatedField(editedFields, 'branch', workspaceBranch);
    addPopulatedField(editedFields, 'specialist', workspaceSpecialist);
    // Exactly what the Model row shows, replacing the proposal's own triple.
    editedFields.agentPick = { ...shownSetup };
    if (startOnPlacement !== undefined) editedFields.placement = startOnPlacement;
    return editedFields;
  }

  function handleCardKeydown(event: KeyboardEvent) {
    if (!isWorkspaceCreate || disabled || isWorkspaceCreated) return;
    if (event.key !== 'Enter' || (!event.metaKey && !event.ctrlKey)) return;
    event.preventDefault();
    handleApply();
  }

  function handleWorkspaceEditorFocus() {
    if (isSiblingWorkspaceCreate && !actionDisabled) workspaceShortcutEditorFocused = true;
  }

  function handleWorkspaceEditorBlur(event: FocusEvent) {
    const nextElement = event.relatedTarget;
    if (
      nextElement instanceof HTMLElement &&
      nextElement.hasAttribute('data-workspace-shortcut-editor')
    ) {
      return;
    }
    workspaceShortcutEditorFocused = false;
  }

  function cardKeyboardShortcut(node: HTMLElement) {
    node.addEventListener('keydown', handleCardKeydown);
    return {
      destroy() {
        node.removeEventListener('keydown', handleCardKeydown);
      },
    };
  }

  const workspaceContext = getWorkspaceRouteContext();

  function buildDetail(): ProposalActionDetail {
    return {
      workspaceId: workspaceContext?.workspaceId ?? undefined,
      proposal,
      editedFields: isWorkspaceCreate ? buildWorkspaceEditedFields() : fieldValues,
      selectedBulkItemIds,
      ...(lifecycleId ? { lifecycleId } : {}),
    };
  }

  function emitAction(name: string, detail: ProposalActionDetail) {
    rootElement?.dispatchEvent(new CustomEvent(name, { bubbles: true, composed: true, detail }));
  }

  function getStatusMessage(): string {
    // Workspace-create gets neutral, user-facing wording — the user shouldn't see
    // internal "proposal" terminology, and the success state is signalled by the
    // "Open workspace" link rather than a status line.
    if (isWorkspaceCreate) {
      if (isAwaitingPrBranchLookup) return m.chat_proposalCard_detectingPrBranch_label();
      if (isApplying) return m.chat_proposalCard_creatingWorkspace_label();
      if (isFailed) {
        // The provider alert below explains the refusal and offers the fixes.
        if (refusedProviderOff !== null) return m.chat_proposalCard_workspaceCreationFailed_label();
        const message = `${m.chat_proposalCard_workspaceCreationFailed_label()}${$lifecycleError ? `: ${$lifecycleError}` : ''}`;
        return isBaseRefFailure
          ? `${message}${m.chat_proposalCard_chooseDifferentBranch_label()}`
          : message;
      }
      return '';
    }
    if (isApplying) return m.chat_shared_applying_label();
    if (isUndoing) return m.chat_shared_undoing_label();
    if (isFailed)
      return `${m.chat_shared_actionFailed_label()}${$lifecycleError ? `: ${$lifecycleError}` : ''}`;
    if (isApplied) return m.chat_shared_appliedStatus_label();
    return '';
  }

  function handleApply() {
    if (applyDisabled) return;
    agentChangedSinceApply = false;
    const detail = buildDetail();
    onApply?.(detail);
    emitAction('proposalapply', detail);
  }

  function handleDiscard() {
    if (actionDisabled) return;
    const detail = buildDetail();
    if (!suppressLocalDiscard) isDismissed = true;
    onDiscard?.(detail);
    emitAction('proposaldiscard', detail);
  }

  async function handleOpenCreatedWorkspace(event: MouseEvent) {
    if (!createdWorkspaceId) return;
    event.preventDefault();
    await openCreatedWorkspace(createdWorkspaceId);
  }
</script>

{#if showDismissed}
  <div class="type-body px-3 py-2 text-muted-foreground">
    {m.chat_shared_discarded_label()}
    {proposal.preview.title}
  </div>
{:else if proposal.kind === 'workspace-transfer'}
  <WorkspaceTransferProposalCard
    {proposal}
    {disabled}
    {onApply}
    {onDiscard}
    {suppressLocalDiscard}
  />
{:else if settingsProposal}
  <SettingsChangeCard
    proposal={settingsProposal}
    {disabled}
    {onApply}
    {onDiscard}
    {onUndo}
    {suppressLocalDiscard}
    initialEditedFields={restoredDraft?.fieldValues ?? null}
    onEditedFieldsChange={(fields) => (settingsEditedFields = fields)}
  />
{:else if specialistProposal}
  <SpecialistChangeCard
    proposal={specialistProposal}
    {disabled}
    {onApply}
    {onDiscard}
    {onUndo}
    {suppressLocalDiscard}
  />
{:else}
  <section
    bind:this={rootElement}
    class={cardClass}
    data-proposal-kind={proposal.kind}
    data-lifecycle-status={$lifecycleStatus}
    data-apply-tool-call-id={proposal.applyToolCallId}
    title={proposal.applyToolCallId
      ? m.chat_shared_tool_title({ id: proposal.applyToolCallId })
      : undefined}
    use:cardKeyboardShortcut
  >
    {#if isWorkspaceCreate}
      {#if isWorkspaceCreated}
        <div class="space-y-3" data-state="workspace-created">
          <div class="flex items-start gap-2">
            <span aria-hidden="true" class="mt-0.5 flex shrink-0 items-center">
              <Fa icon={faCircleCheck} class="h-4 w-4 text-success" />
            </span>
            <h3 class="type-body min-w-0 font-medium leading-snug text-foreground">
              {workspaceHeading}
            </h3>
          </div>

          {#if $lifecycleResult?.launchError}
            <p
              class="type-caption text-warning-ink"
              role="status"
              data-testid="proposal-launch-error"
            >
              {$lifecycleResult.launchError}
            </p>
          {/if}

          {#if workspaceInitialPrompt}
            <p class="type-body line-clamp-3 whitespace-pre-wrap text-muted-foreground">
              {workspaceInitialPrompt}
            </p>
          {/if}

          <dl class="type-caption space-y-1">
            {#if createdRepoLabel}
              <div class="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-2">
                <dt class="text-muted-foreground">{m.chat_proposalCard_repo_label()}</dt>
                <dd class="min-w-0 truncate text-foreground">{createdRepoLabel}</dd>
              </div>
            {/if}
            {#if workspaceBranch}
              <div class="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-2">
                <dt class="text-muted-foreground">{m.chat_proposalCard_baseBranch_label()}</dt>
                <dd class="min-w-0 truncate text-foreground">{workspaceBranch}</dd>
              </div>
            {/if}
            {#if createdSpecialistLabel}
              <div class="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-2">
                <dt class="text-muted-foreground">{m.chat_proposalCard_specialist_label()}</dt>
                <dd class="min-w-0 truncate text-foreground">{createdSpecialistLabel}</dd>
              </div>
            {/if}
          </dl>

          <div class="flex items-center justify-end pt-1">
            {#if createdWorkspaceId}
              <a
                href={`/workspace/${createdWorkspaceId}`}
                onclick={handleOpenCreatedWorkspace}
                data-testid="proposal-open-created-workspace"
                class="inline-flex"
              >
                <Button size="sm">{m.chat_proposalCard_openWorkspace_label()}</Button>
              </a>
            {:else}
              <span
                class="type-caption text-muted-foreground"
                data-testid="proposal-workspace-created"
                >{m.chat_proposalCard_workspaceCreated_label()}</span
              >
            {/if}
          </div>
        </div>
      {:else}
        <div class="space-y-5 p-5">
          <ProposalCardHeader
            icon={faFolderPlus}
            title={m.chat_proposalCard_createNewWorkspace_title()}
          />

          {#if isSiblingWorkspaceCreate}
            <label class="block space-y-2">
              <span class="type-caption font-medium text-muted-foreground">
                {m.chat_proposalCard_workspaceName_label()}
              </span>
              <Input
                bind:value={workspaceTitle}
                aria-label={m.workspace_page_space_title()}
                placeholder={m.ui_editableName_placeholder()}
                maxlength={100}
                disabled={actionDisabled}
                data-testid="proposal-workspace-title"
                data-workspace-shortcut-editor
                class="font-medium"
                onfocus={handleWorkspaceEditorFocus}
                onblur={handleWorkspaceEditorBlur}
              />
            </label>
          {:else}
            <p class="type-body font-medium leading-snug text-foreground">
              {proposal.preview.title}
            </p>
          {/if}

          <label class="block space-y-2">
            <span class="type-caption font-medium text-muted-foreground">
              {m.chat_proposalCard_task_label()}
            </span>
            <Textarea
              bind:value={workspaceInitialPrompt}
              placeholder={m.chat_proposalCard_initialPrompt_placeholder()}
              minHeight={112}
              maxHeight={240}
              doesExpandToFit
              noFocusStyle
              disabled={actionDisabled}
              data-workspace-shortcut-editor={isSiblingWorkspaceCreate ? '' : undefined}
              class="resize-y px-3.5 py-3"
              onfocus={handleWorkspaceEditorFocus}
              onblur={handleWorkspaceEditorBlur}
            />
          </label>

          <div
            class="overflow-hidden rounded-(--radius-large) border border-border bg-muted/30 divide-y divide-border"
            data-testid="proposal-metadata-group"
          >
            <div
              class="flex min-w-0 items-center gap-3 px-3 py-2.5"
              data-row="metadata"
              role="group"
              aria-labelledby={`${metadataIdPrefix}-project-label`}
            >
              <span
                class="flex size-8 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground shadow-xs"
                aria-hidden="true"
              >
                <Fa icon={faCodeBranch} class="size-3.5" />
              </span>
              <div class="min-w-0 flex-1 {$stackProjectLine$ ? '@container/project' : ''}">
                <span
                  id={`${metadataIdPrefix}-project-label`}
                  class={workspacePickerStyles.metadataLabel}
                  data-metadata-label
                >
                  {m.chat_proposalCard_project_label()}
                </span>
                <!-- A narrow card stacks the branch under the repo so neither truncates. -->
                <div
                  class="flex min-w-0 items-center gap-1 {$stackProjectLine$
                    ? '@max-[16rem]/project:flex-col @max-[16rem]/project:items-start @max-[16rem]/project:gap-0.5 @max-[16rem]/project:*:max-w-full'
                    : ''}"
                  data-testid="proposal-project-line"
                >
                  {#if isSiblingWorkspaceCreate}
                    <span
                      class="type-body min-w-0 truncate font-normal text-foreground"
                      data-testid="proposal-repo-locked"
                      use:truncatedTitle={createdRepoLabel}
                    >
                      {createdRepoLabel}
                    </span>
                  {:else}
                    <div class="min-w-0 flex-1" data-testid="proposal-repo-picker">
                      <RepoAndBranchPicker
                        repoPath={workspaceRepoPath}
                        repoType={workspaceRepoType}
                        githubUrl={workspaceGithubUrl}
                        isNewRepo={workspaceIsNewRepo}
                        presentation="metadata"
                        field="repo"
                        onRepoChange={handleRepoChange}
                      />
                    </div>
                  {/if}
                  <span
                    class="type-body shrink-0 text-muted-foreground {$stackProjectLine$
                      ? '@max-[16rem]/project:hidden'
                      : ''}"
                    aria-hidden="true">/</span
                  >
                  <div
                    bind:this={branchRowElement}
                    class="min-w-0 max-w-[50%] focus:outline-none {$stackProjectLine$
                      ? '@max-[16rem]/project:max-w-full'
                      : ''} {branchNeedsAttention ? 'rounded-md ring-1 ring-warning/30' : ''}"
                    data-testid="proposal-branch-picker"
                    data-branch-warning={branchNeedsAttention ? 'true' : undefined}
                    tabindex="-1"
                    role="group"
                    aria-label={m.chat_proposalCard_baseBranch_label()}
                    aria-describedby={proposedBranchMissing
                      ? `${metadataIdPrefix}-branch-mismatch`
                      : undefined}
                  >
                    <RepoAndBranchPicker
                      repoPath={workspaceRepoPath}
                      branch={workspaceBranch}
                      repoType={workspaceRepoType}
                      githubUrl={workspaceGithubUrl}
                      presentation="metadata"
                      field="branch"
                      isLoading={prBranchLoading}
                      onBranchChange={handleBranchChange}
                      onBranchesLoaded={handleBranchesLoaded}
                    />
                  </div>
                </div>
                {#if proposedBranchMissing}
                  <p
                    id={`${metadataIdPrefix}-branch-mismatch`}
                    class="type-caption mt-1 text-warning-ink"
                    data-testid="proposal-branch-mismatch-warning"
                  >
                    {m.chat_proposalCard_branchNotFound_label({
                      branch: proposedBranchMissing,
                    })}{#if branchListDefault}&nbsp;{m.chat_proposalCard_usingDefault_label({
                        branch: branchListDefault,
                      })}{/if}.
                  </p>
                {/if}
                {#if prBranchLookupFailed}
                  <p
                    class="type-caption mt-1 text-muted-foreground"
                    data-testid="proposal-branch-lookup-failure"
                  >
                    {m.chat_proposalCard_branchLookupFailed_label()}
                  </p>
                {/if}
              </div>
            </div>

            <div
              class="flex min-w-0 items-center gap-3 px-3 py-2.5"
              data-row="metadata"
              data-testid="proposal-specialist-dropdown"
              role="group"
              aria-labelledby={`${metadataIdPrefix}-specialist-label`}
            >
              <span
                class="flex size-8 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground shadow-xs"
                aria-hidden="true"
              >
                <Fa icon={faRobot} class="size-3.5" />
              </span>
              <span
                id={`${metadataIdPrefix}-specialist-label`}
                class="type-caption sr-only font-medium text-muted-foreground"
                data-metadata-label
              >
                {m.chat_proposalCard_initialAgent_label()}
              </span>
              <div class="flex min-w-0 flex-1 flex-col">
                <SpecialistDropdown
                  value={workspaceSpecialist}
                  variant="bare"
                  class="w-full"
                  onchange={(id) => {
                    workspaceSpecialist = id;
                    specialistIsModalDefault = false;
                    agentChangedSinceApply = true;
                    agentPickedOnCard = true;
                    pickedSetup = null;
                  }}
                />
              </div>
            </div>

            <div
              class="flex min-w-0 items-center gap-3 px-3 py-2.5"
              data-row="metadata"
              data-testid="proposal-model-row"
              role="group"
              aria-labelledby={`${metadataIdPrefix}-model-label`}
            >
              <span
                class="flex size-8 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground shadow-xs"
                aria-hidden="true"
              >
                <Fa icon={faBrain} class="size-3.5" />
              </span>
              <span
                id={`${metadataIdPrefix}-model-label`}
                class="type-caption sr-only font-medium text-muted-foreground"
                data-metadata-label
              >
                {m.workspace_initialAgentPicker_model_label()}
              </span>
              <div class="flex min-w-0 flex-1 flex-col">
                {#key `${workspaceSpecialist ?? ''}:${shownSetup.provider ?? ''}:${defaultModelId ?? ''}`}
                  <ModelPicker
                    selectedModel={shownSetup.model}
                    providerId={shownSetup.provider}
                    onModelChange={handleModelPick}
                    variant="ghost-light"
                    size="sm"
                    fullWidth
                    rowLabel={m.workspace_initialAgentPicker_model_label()}
                    showRowLabel={false}
                    showTriggerIcons={false}
                    showProfileName={false}
                    menuMaxHeight={440}
                    triggerClass={`${workspacePickerStyles.bareTrigger} w-full`}
                    showReasoning
                    reasoningEffort={shownSetup.reasoningEffort === undefined
                      ? null
                      : shownSetup.reasoningEffort || null}
                    onReasoningChange={handleEffortPick}
                    reasoningDisabled={actionDisabled}
                    isLocked={actionDisabled}
                    {defaultModelId}
                    defaultModelLabel={m.chat_modelPicker_providerDefault_label()}
                    fallbackToCatalogDefault
                    fallbackProviderId={shownSetup.provider}
                    machineId={modelRowMachineId}
                    showMachine={false}
                    portal={true}
                    collisionBoundary="viewport"
                  />
                {/key}
              </div>
            </div>

            <ProposalStartOn
              bind:value={workspaceStartOn}
              bind:placement={startOnPlacement}
              bind:unavailable={startOnUnavailable}
              defaultValue={startOnDefault}
              {proposer}
              providerRef={shownSetup.provider}
              backendOnly={workspaceIsNewRepo}
            />
          </div>

          {#if refusedProviderOff !== null}
            <ProposalProviderAlert
              agentName={providerAlertAgentName()}
              providerName={$providerCatalogEntries.find((entry) => entry.id === refusedProviderOff)
                ?.displayName ?? refusedProviderOff}
              onopensettings={() => void navigateToSettings({ tab: 'providers' })}
            />
          {/if}

          {#if proposal.preview.warnings?.length}
            <div class="type-caption text-warning-ink">
              {#each proposal.preview.warnings as warning}
                <div>⚠ {warning}</div>
              {/each}
            </div>
          {/if}

          {#if statusMessage}
            <div
              bind:this={statusElement}
              class={isFailed
                ? 'type-caption text-danger focus:outline-none'
                : 'type-caption text-muted-foreground focus:outline-none'}
              role="status"
              aria-live={isFailed ? 'assertive' : 'polite'}
              tabindex="-1"
            >
              {statusMessage}
            </div>
          {/if}
        </div>
        <div
          class="flex items-center justify-end gap-2 border-t border-border bg-muted/30 px-5 py-4"
        >
          <Button variant="outline" size="sm" disabled={actionDisabled} onclick={handleDiscard}
            >{m.chat_shared_discard_label()}</Button
          >
          <Button
            variant="primary"
            size="sm"
            disabled={applyDisabled}
            onclick={handleApply}
            aria-keyshortcuts="Enter"
          >
            <span>
              {isAwaitingPrBranchLookup
                ? m.chat_proposalCard_detectingBranch_label()
                : isApplying
                  ? m.chat_shared_applying_label()
                  : isFailed
                    ? m.chat_shared_retry_label()
                    : m.chat_proposalCard_createWorkspace_label()}
            </span>
            {#if isSiblingWorkspaceCreate ? showWorkspaceShortcutHint : !isApplying && !isFailed}
              <span>{shortcutModifier}+↵</span>
            {/if}
          </Button>
        </div>
      {/if}
    {:else}
      <div class="px-5 pt-5">
        <ProposalCardHeader
          icon={faListCheck}
          title={m.chat_proposalCard_bulkQuestion_title()}
          summary={proposal.preview.summary}
        />
      </div>

      <div class="space-y-3 px-5 py-4">
        <p class="type-body font-medium text-foreground">{proposal.preview.title}</p>
        {#if fields.length > 0}
          <div class="space-y-1.5">
            {#each fields as field (field.key)}
              <div class="field-row" data-proposal-field={field.key}>
                {#if field.before !== undefined || field.after !== undefined}
                  <div class="type-caption mb-1 font-medium text-muted-foreground">
                    {field.label}
                  </div>
                  <div
                    class={shouldStackBeforeAfter(field)
                      ? 'type-body flex flex-col gap-1.5'
                      : 'type-body flex min-w-0 items-center gap-2'}
                    data-proposal-before-after-row={field.key}
                  >
                    <div
                      class="min-w-0 rounded-(--radius-small) border border-border bg-muted/30 px-2 py-1.5 text-muted-foreground"
                    >
                      <span class="sr-only">{m.chat_shared_before_label()} </span>
                      <div class="whitespace-pre-wrap break-words line-through">
                        {formatValue(field.before) || '—'}
                      </div>
                    </div>
                    <div
                      class="shrink-0 px-1 text-muted-foreground"
                      data-proposal-before-after-arrow
                      aria-hidden="true"
                    >
                      →
                    </div>
                    {#if editingFieldKey === field.key}
                      <div class="min-w-0 flex-1 rounded-(--radius-small) text-foreground">
                        <span class="sr-only">{m.chat_shared_after_label()} </span>
                        {#if field.multiline}
                          <Textarea
                            bind:this={activeEditor}
                            bind:value={draftFieldValue}
                            minHeight={72}
                            noFocusStyle
                            onblur={() => commitEditing(field)}
                            onkeydown={(event) => handleEditorKeydown(event, field)}
                          />
                        {:else}
                          <Input
                            bind:this={activeEditor}
                            bind:value={draftFieldValue}
                            noFocusStyle
                            onblur={() => commitEditing(field)}
                            onkeydown={(event) => handleEditorKeydown(event, field)}
                          />
                        {/if}
                      </div>
                    {:else if isFieldEditable(field)}
                      <div
                        class="group min-w-0 flex-1 rounded-(--radius-small) border border-transparent px-2 py-1.5 text-foreground transition-[border-color,background-color,box-shadow] duration-(--motion-fast) hover:border-border hover:bg-accent/60 focus-visible:border-ring focus-visible:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 motion-reduce:transition-none"
                        data-proposal-field-value={field.key}
                        role="button"
                        tabindex="0"
                        aria-label={m.chat_proposalCard_editField_ariaLabel({ label: field.label })}
                        onclick={() => void startEditing(field)}
                        onkeydown={(event) => handleEditableKeydown(event, field)}
                      >
                        <span class="sr-only">{m.chat_shared_after_label()} </span>
                        <div
                          class="flex cursor-text items-start gap-1.5 whitespace-pre-wrap break-words"
                        >
                          <span class="min-w-0 flex-1">
                            {#if getAfterDisplayValue(field)}
                              {getAfterDisplayValue(field)}
                            {:else}
                              <span class="text-muted-foreground">{getEmptyFieldLabel(field)}</span>
                            {/if}
                          </span>
                          <Fa
                            icon={faPencil}
                            size="xs"
                            class="mt-0.5 shrink-0 text-muted-foreground opacity-0 transition-opacity duration-(--motion-fast) group-hover:opacity-70 group-focus-visible:opacity-70 motion-reduce:transition-none"
                          />
                        </div>
                      </div>
                    {:else}
                      <div
                        class="min-w-0 flex-1 rounded-(--radius-small) border border-border bg-background px-2 py-1.5 text-foreground"
                        data-proposal-field-value={field.key}
                      >
                        <span class="sr-only">{m.chat_shared_after_label()} </span>
                        <div class="whitespace-pre-wrap break-words">
                          {#if getAfterDisplayValue(field)}
                            {getAfterDisplayValue(field)}
                          {:else}
                            {getEmptyFieldLabel(field)}
                          {/if}
                        </div>
                      </div>
                    {/if}
                  </div>
                {:else if editingFieldKey === field.key}
                  <div>
                    <div class="type-caption mb-1 font-medium text-muted-foreground">
                      {field.label}
                    </div>
                    {#if field.multiline}
                      <Textarea
                        bind:this={activeEditor}
                        bind:value={draftFieldValue}
                        minHeight={72}
                        noFocusStyle
                        onblur={() => commitEditing(field)}
                        onkeydown={(event) => handleEditorKeydown(event, field)}
                      />
                    {:else}
                      <Input
                        bind:this={activeEditor}
                        bind:value={draftFieldValue}
                        noFocusStyle
                        onblur={() => commitEditing(field)}
                        onkeydown={(event) => handleEditorKeydown(event, field)}
                      />
                    {/if}
                  </div>
                {:else if isFieldEditable(field)}
                  <div
                    class="group rounded-(--radius-small) border border-transparent px-2 py-1.5 transition-[border-color,background-color,box-shadow] duration-(--motion-fast) hover:border-border hover:bg-accent/60 focus-visible:border-ring focus-visible:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 motion-reduce:transition-none"
                    data-proposal-field-value={field.key}
                    role="button"
                    tabindex="0"
                    aria-label={m.chat_proposalCard_editField_ariaLabel({ label: field.label })}
                    onclick={() => void startEditing(field)}
                    onkeydown={(event) => handleEditableKeydown(event, field)}
                  >
                    <div class="type-caption font-medium text-muted-foreground">{field.label}</div>
                    <div
                      class="type-body flex cursor-text items-start gap-1.5 whitespace-pre-wrap break-words text-foreground"
                    >
                      <span class="min-w-0 flex-1">
                        {#if getFieldDisplayValue(field)}
                          {getFieldDisplayValue(field)}
                        {:else}
                          <span class="text-muted-foreground">{getEmptyFieldLabel(field)}</span>
                        {/if}
                      </span>
                      <Fa
                        icon={faPencil}
                        size="xs"
                        class="mt-0.5 shrink-0 text-muted-foreground opacity-0 transition-opacity duration-(--motion-fast) group-hover:opacity-70 group-focus-visible:opacity-70 motion-reduce:transition-none"
                      />
                    </div>
                  </div>
                {:else}
                  <div data-proposal-field-value={field.key}>
                    <div class="type-caption mb-1 font-medium text-muted-foreground">
                      {field.label}
                    </div>
                    <div class="type-body whitespace-pre-wrap break-words text-foreground">
                      {#if getFieldDisplayValue(field)}
                        {getFieldDisplayValue(field)}
                      {:else}
                        {getEmptyFieldLabel(field)}
                      {/if}
                    </div>
                  </div>
                {/if}
              </div>
            {/each}
          </div>
        {/if}

        {#if diff}
          <div class="overflow-hidden rounded-(--radius-medium) border border-border">
            {#if diff.patch}
              <DiffViewer
                patch={diff.patch}
                fileName={diff.fileName ?? m.chat_proposalCard_proposalFile_fallback()}
                language={diff.language}
                viewMode="unified"
                showHeader={true}
                showStats={true}
                maxHeight="280px"
              />
            {:else if diff.oldContent !== undefined && diff.newContent !== undefined}
              <DiffViewer
                oldContent={diff.oldContent}
                newContent={diff.newContent}
                fileName={diff.fileName ?? m.chat_proposalCard_proposalFile_fallback()}
                language={diff.language}
                viewMode="unified"
                showHeader={true}
                showStats={true}
                maxHeight="280px"
              />
            {/if}
          </div>
        {/if}

        {#if bulkItems.length > 0}
          <BulkProposalItems
            items={bulkItems}
            bind:selectedIds={selectedBulkItemIds}
            disabled={actionDisabled}
          />
        {/if}

        {#if proposal.preview.warnings?.length}
          <div class="type-caption text-warning-ink">
            {#each proposal.preview.warnings as warning}
              <div>⚠ {warning}</div>
            {/each}
          </div>
        {/if}
      </div>

      {#if statusMessage}
        <div
          bind:this={statusElement}
          class={isApplied
            ? 'type-caption border-t border-success/30 bg-success/10 px-3 py-2 text-success focus:outline-none'
            : isFailed
              ? 'type-caption border-t border-border px-3 py-2 text-danger focus:outline-none'
              : 'type-caption border-t border-border px-3 py-2 text-muted-foreground focus:outline-none'}
          role="status"
          aria-live={isFailed ? 'assertive' : 'polite'}
          tabindex="-1"
        >
          {#if isApplied}
            <span
              class="inline-flex items-center gap-1.5 rounded-full border border-success/30 bg-success/10 px-2 py-1 font-medium"
            >
              <Fa icon={faCircleCheck} class="h-3 w-3" />
              <span>{statusMessage}</span>
            </span>
          {:else}
            {statusMessage}
          {/if}
        </div>
      {/if}

      {#if !isApplied}
        <div
          class="flex items-center justify-end gap-2 border-t border-border bg-muted/30 px-5 py-4"
        >
          <Button variant="outline" size="sm" disabled={actionDisabled} onclick={handleDiscard}
            >{m.chat_shared_discard_label()}</Button
          >
          <Button
            variant="primary"
            size="sm"
            disabled={actionDisabled}
            onclick={handleApply}
            aria-keyshortcuts="Enter"
          >
            {isApplying
              ? m.chat_shared_applying_label()
              : isFailed
                ? m.chat_shared_retry_label()
                : (proposal.preview.applyLabel ?? m.chat_shared_apply_label())}
          </Button>
        </div>
      {/if}
    {/if}
  </section>
{/if}
