<script lang="ts">
  /**
   * ProviderSelector
   *
   * Settings panel for selecting which ACP provider to use.
   * Self-contained component with inline rendering
   * that can be independently tweaked for settings-specific needs.
   */
  import KebabIcon from '$lib/components/icons/KebabIcon.svelte';
  import { onDestroy, onMount } from 'svelte';
  import { shell } from '$lib/electron-bridge';
  import {
    selectFastModeSupportedProviders,
    selectActiveProviderId,
    selectEnabledProviders,
    selectProviderOrder,
    selectProviderOrderSupported,
    selectProviderPaths,
  } from '$store/renderer/slices/provider-settings/provider-settings-selectors';
  import {
    setProviderEnabled,
    setProviderOrder,
    providerSettingsSessionOpened,
    providerSettingsSessionClosed,
    providerPathsRequested,
  } from '$store/renderer/slices/provider-settings/provider-settings-slice';
  import {
    checkAllProvidersRequested,
    checkSingleProviderRequested,
    providerLoginRequested,
    providerAvailabilityPanelOpened,
    providerAvailabilityPanelClosed,
  } from '$store/renderer/slices/agent-availability/agent-availability-slice';
  import {
    selectNpxStatus,
    selectProviderLoadingMap,
    selectProviderStatusMap,
    selectProviderHiddenIds,
    selectProviderDiscoveryError,
  } from '$store/renderer/slices/agent-availability/agent-availability-selectors';

  import { selectProviderCatalogEntries } from '$store/renderer/slices/provider-catalog/provider-catalog-selectors';
  import {
    selectIsProviderEnabled,
    selectProviderDefaultConfigs,
    selectBaseIdsWithProfiles,
    selectProviderProfilesLoadStatus,
  } from '$store/renderer/slices/provider-settings/provider-settings-selectors';
  import { CLAUDE_CODE_NPX_MISSING_WARNING } from '$shared/constants/claude-code';
  import { mergeReorderedProviderIds } from '$shared/provider-order';
  import { groupProviderEntries, orderProviderEntries } from '$lib/utils/provider-list-order';
  import { displayCliVersion } from '$features/providers/utils/cli-version';
  import {
    faArrowsRotate,
    faBan,
    faCheck,
    faDownload,
    faFolder,
    faGripLines,
    faPlus,
    faSliders,
    faTerminal,
    faTriangleExclamation,
  } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import { faKey, faRightToBracket } from '$lib/icons/phosphor-icons';
  import { m } from '$shared/paraglide/messages.js';
  import {
    Button,
    GrokLogo,
    IntentMarkLoader,
    Menu,
  } from '$lib/components/patterns/settings/custom-controls';
  import AuggieLogo from '../AuggieLogo.svelte';
  import ProviderPathConfig from './ProviderPathConfig.svelte';
  import ProviderProfiles from './ProviderProfiles.svelte';
  import ProviderProfileDialog from './ProviderProfileDialog.svelte';
  import ProviderProfileAddDialog from './ProviderProfileAddDialog.svelte';
  import ProviderDefaultKeyDialog from './ProviderDefaultKeyDialog.svelte';
  import { defaultConfigLabel } from '$lib/provider-default-label';
  import { hasProfileKinds, profileProviderFromBaseId } from '$lib/provider-profile-kinds';
  import ProviderFastModeMenuItems from './ProviderFastModeMenuItems.svelte';
  import ProviderRemoteMenuItems from './ProviderRemoteMenuItems.svelte';
  import RemoteReadyPill from './RemoteReadyPill.svelte';
  import { selectRemoteReadyProfilesVisible } from '$features/remote-machines/remote-machines-selectors';
  import { providerProfilesRequested } from '$store/renderer/slices/provider-settings/provider-settings-slice';
  import AgentProviderIcon from '$features/agent/components/AgentProviderIcon.svelte';
  import { isProviderAuthenticationReady } from '$shared/types/provider-availability';
  import { store as appStore } from '$store/renderer/store';
  import { notify } from '$lib/components/patterns/notify';
  import { selectIsOrchestratorBackend } from '$store/renderer/slices/principal/principal-selectors';

  const fastModeProviders$ = selectFastModeSupportedProviders();
  const sessionId = crypto.randomUUID();
  const paths$ = selectProviderPaths();
  const hiddenProviders$ = selectProviderHiddenIds();
  const discoveryError$ = selectProviderDiscoveryError();
  const activeProviderId = selectActiveProviderId();
  const enabledProviders$ = selectEnabledProviders();
  const providerOrder$ = selectProviderOrder();
  const providerOrderSupported$ = selectProviderOrderSupported();
  const catalogEntries$ = selectProviderCatalogEntries();
  // Shared per-provider status pipeline (agent-availability slice), fed by
  // the CHECK_SINGLE fan-out so each row settles on its own probe.
  const providerStatusMap$ = selectProviderStatusMap();
  const providerLoadingMap$ = selectProviderLoadingMap();
  const npxStatus$ = selectNpxStatus();
  // An orchestrator runs no provider CLI, so it checks none: the status map
  // reports every provider as available with no sign-in, version or warning
  // (selectProviderStatusMap), and its rows have no CLI path either.
  const orchestrator$ = selectIsOrchestratorBackend();

  const checkError = $derived($discoveryError$);
  const providerPaths = $derived($paths$.configured);
  const resolvedPaths = $derived($paths$.resolved);
  const secondaryResolvedPaths = $derived($paths$.secondary);
  const npxPackages = $derived($paths$.npxPackages);
  // Path dropdowns are controlled from each provider's overflow menu.
  let pathConfigOpen = $state<Record<string, boolean>>({});

  // Provider metadata for docs URLs and auth requirements
  const PROVIDER_METADATA: Record<string, { docsUrl: string; requiresAuth: boolean }> = {
    antigravity: {
      docsUrl: 'https://antigravity.google/docs/getting-started?tab=cli',
      requiresAuth: true,
    },
    auggie: { docsUrl: 'https://docs.augmentcode.com/cli/overview', requiresAuth: true },
    'claude-code': {
      docsUrl: 'https://code.claude.com/docs/en/quickstart#step-1-install-claude-code',
      requiresAuth: false,
    },
    codex: { docsUrl: 'https://developers.openai.com/codex/cli#cli-setup', requiresAuth: false },
    opencode: { docsUrl: 'https://opencode.ai/docs#install', requiresAuth: false },
    droid: { docsUrl: 'https://docs.factory.ai/cli/getting-started/overview', requiresAuth: false },
    grok: { docsUrl: 'https://docs.x.ai/build/overview', requiresAuth: false },
    unsloth: { docsUrl: 'https://docs.unsloth.ai', requiresAuth: false },
    cortex: {
      docsUrl: 'https://docs.snowflake.com/en/developer-guide/cortex',
      requiresAuth: false,
    },
    pi: { docsUrl: 'https://pi.dev/docs/latest/quickstart', requiresAuth: false },
    cursor: { docsUrl: 'https://cursor.com/docs/cli/installation', requiresAuth: true },
    dsh: { docsUrl: 'https://github.com/deepseek-ai/deepseek-harness', requiresAuth: true },
  };

  // Helper to get provider availability from the shared status map
  function getProviderAvailable(providerId: string): boolean {
    return $providerStatusMap$[providerId]?.available ?? false;
  }

  // Helper to get provider auth status
  function getProviderAuthenticated(providerId: string): boolean | undefined {
    return $providerStatusMap$[providerId]?.authenticated;
  }

  /**
   * A row is pending only until its OWN probe first settles: once a status
   * exists the row keeps rendering it across rechecks (focus/visibility
   * refreshes stay silent). A failed probe leaves no status but clears the
   * loading flag, so the row falls through to the not-installed state.
   */
  function isProviderStatusPending(providerId: string): boolean {
    if ($providerStatusMap$[providerId] !== undefined) return false;
    return $providerLoadingMap$[providerId] !== false;
  }

  // Catalog entries shown in this panel — hidden providers filtered out
  // (env var gated and not enabled), strictly alphabetical by display name.
  // Rendered immediately from the catalog; the daemon's hiddenProviders
  // verdict refines the catalog's own `visible` flag once it arrives.
  // An orchestrator offers only the providers with profiles: its machines
  // need a profile's key or token. One still enabled stays so it can be
  // turned off.
  const orderedCatalogEntries = $derived.by(() =>
    orderProviderEntries($catalogEntries$, $hiddenProviders$).filter(
      (entry) => !$orchestrator$ || hasProfileKinds(entry) || $enabledProviders$[entry.id] === true,
    ),
  );

  // Provider options for display - dynamically generated from the catalog
  const providerOptions = $derived.by(() =>
    orderedCatalogEntries.map((provider) => {
      const status = $providerStatusMap$[provider.id];
      return {
        id: provider.id,
        name: provider.displayName,
        displayName: provider.displayName,
        command: provider.command,
        available: getProviderAvailable(provider.id),
        authenticated: getProviderAuthenticated(provider.id),
        statusPending: isProviderStatusPending(provider.id),
        requiresAuth: PROVIDER_METADATA[provider.id]?.requiresAuth ?? false,
        docsUrl: PROVIDER_METADATA[provider.id]?.docsUrl ?? '',
        loginDocsUrl: provider.loginDocsUrl,
        loginCommandHint: provider.loginCommandHint,
        hasNpxFallback: status?.hasNpxFallback ?? false,
        warning: status?.warning,
        version: displayCliVersion(status?.version),
        unavailableReason: status?.unavailableReason,
      };
    }),
  );

  const groupedProviderOptions = $derived.by(() =>
    groupProviderEntries(providerOptions, {
      isProviderEnabled,
      availabilityByProviderId: $providerStatusMap$,
      hiddenProviderIds: $hiddenProviders$,
      activeProviderId: $activeProviderId,
      providerOrder: $providerOrder$,
    }),
  );

  const canReorderProviders = $derived(
    $providerOrderSupported$ && groupedProviderOptions.enabled.length > 1,
  );
  let draggedProviderId = $state<string | null>(null);
  let dragOverProviderId = $state<string | null>(null);
  let dragOverPosition = $state<'before' | 'after' | null>(null);
  let dragPreviewElement: HTMLElement | null = null;
  let reorderAnnouncement = $state('');

  onDestroy(() => handleProviderDragEnd());

  function reorderEnabledProvider(
    providerId: string,
    targetId: string,
    position: 'before' | 'after' = 'before',
  ) {
    if (!canReorderProviders) return;
    const ids = groupedProviderOptions.enabled.map((provider) => provider.id);
    const sourceIndex = ids.indexOf(providerId);
    const targetIndex = ids.indexOf(targetId);
    if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return;
    let insertionIndex = targetIndex + (position === 'after' ? 1 : 0);
    ids.splice(sourceIndex, 1);
    if (sourceIndex < insertionIndex) insertionIndex -= 1;
    if (insertionIndex === sourceIndex) return;
    ids.splice(insertionIndex, 0, providerId);
    appStore.dispatch(setProviderOrder(mergeReorderedProviderIds($providerOrder$, ids)));
    const provider = groupedProviderOptions.enabled.find(({ id }) => id === providerId);
    if (provider) {
      reorderAnnouncement = m.settings_providers_reorderAnnouncement({
        name: provider.name,
        position: insertionIndex + 1,
      });
    }
  }

  function handleProviderReorderKeydown(event: KeyboardEvent, providerId: string) {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    if (!canReorderProviders) return;
    const direction = event.key === 'ArrowUp' ? -1 : 1;
    const index = groupedProviderOptions.enabled.findIndex(({ id }) => id === providerId);
    const target = groupedProviderOptions.enabled[index + direction];
    if (target) {
      reorderEnabledProvider(providerId, target.id, direction === -1 ? 'before' : 'after');
    }
  }

  function handleProviderDragStart(event: DragEvent, providerId: string) {
    if (!canReorderProviders) {
      event.preventDefault();
      return;
    }
    event.stopPropagation();
    draggedProviderId = providerId;
    dragOverProviderId = null;
    dragOverPosition = null;
    if (!event.dataTransfer) return;
    event.dataTransfer.setData('text/plain', providerId);
    event.dataTransfer.effectAllowed = 'move';
    const row =
      (event.currentTarget as HTMLElement | null)?.closest<HTMLElement>('[data-provider-header]') ??
      (event.currentTarget as HTMLElement | null)?.closest<HTMLElement>('[data-provider-id]');
    if (row && typeof event.dataTransfer.setDragImage === 'function') {
      const rect = row.getBoundingClientRect();
      const offset = (coordinate: number, start: number, size: number) =>
        Number.isFinite(coordinate) && size > 0 && coordinate >= start && coordinate <= start + size
          ? coordinate - start
          : size / 2;
      dragPreviewElement?.remove();
      dragPreviewElement = row.cloneNode(true) as HTMLElement;
      dragPreviewElement.removeAttribute('data-provider-id');
      dragPreviewElement.removeAttribute('data-provider-header');
      dragPreviewElement.removeAttribute('data-testid');
      dragPreviewElement.setAttribute('aria-hidden', 'true');
      Object.assign(dragPreviewElement.style, {
        position: 'fixed',
        left: '-10000px',
        top: '-10000px',
        width: `${rect.width}px`,
        height: `${rect.height}px`,
        boxSizing: 'border-box',
        pointerEvents: 'none',
        backgroundColor: 'hsl(var(--card))',
      });
      document.body.append(dragPreviewElement);
      event.dataTransfer.setDragImage(
        dragPreviewElement,
        offset(event.clientX, rect.left, rect.width),
        offset(event.clientY, rect.top, rect.height),
      );
    }
  }

  function dropPosition(event: DragEvent, row: HTMLElement): 'before' | 'after' {
    const rect = row.getBoundingClientRect();
    const clientY = Number.isFinite(event.clientY) ? event.clientY : rect.top;
    return clientY <= rect.top + rect.height / 2 ? 'before' : 'after';
  }

  function handleProviderDragOver(event: DragEvent, providerId: string) {
    if (!draggedProviderId) return;
    if (draggedProviderId === providerId) {
      dragOverProviderId = null;
      dragOverPosition = null;
      return;
    }
    event.preventDefault();
    dragOverProviderId = providerId;
    dragOverPosition = dropPosition(event, event.currentTarget as HTMLElement);
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  }

  function handleProviderDrop(event: DragEvent, targetId: string) {
    if (!draggedProviderId) return;
    event.preventDefault();
    const position =
      dragOverProviderId === targetId && dragOverPosition
        ? dragOverPosition
        : dropPosition(event, event.currentTarget as HTMLElement);
    reorderEnabledProvider(draggedProviderId, targetId, position);
    handleProviderDragEnd();
  }

  function handleProviderDragEnd() {
    draggedProviderId = null;
    dragOverProviderId = null;
    dragOverPosition = null;
    dragPreviewElement?.remove();
    dragPreviewElement = null;
  }

  const providerGroups = $derived.by(() => [
    { id: 'enabled', providers: groupedProviderOptions.enabled },
    { id: 'discovered', providers: groupedProviderOptions.discovered },
    { id: 'supported', providers: groupedProviderOptions.supported },
  ]);

  function isProviderReadyForUse(providerId: string): boolean {
    if (!getProviderAvailable(providerId)) return false;
    return isProviderAuthenticationReady(providerId, getProviderAuthenticated(providerId));
  }

  // Reactive helper to check if a provider is enabled
  function isProviderEnabled(providerId: string): boolean {
    // Reactive via $enabledProviders$; catalog metadata read via selector.
    void $enabledProviders$;
    return selectIsProviderEnabled.select(appStore.state, providerId);
  }

  // Add profile is offered only on installed rows whose catalog entry
  // advertises named profiles (§5.54); other providers never show it.
  /** Providers signed in with an API key (Set API key or a key profile) instead of a CLI login. */
  const KEY_SIGN_IN_PROVIDERS = new Set(['dsh']);
  /** Providers whose Default configuration takes an API key from Set API key. */
  const DEFAULT_KEY_PROVIDERS = new Set(['dsh', 'grok', 'cursor', 'antigravity']);

  function supportsProfiles(providerId: string): boolean {
    return $catalogEntries$.find((p) => p.id === providerId)?.supportsProfiles === true;
  }

  // One add-profile dialog for the page, opened from a row's actions menu.
  // It stays mounted after closing so a pending save still reports its outcome,
  // and a row re-rendering (status refresh) never discards a half-filled form.
  let addProfileTarget = $state<{ providerId: string; providerName: string } | null>(null);
  let addProfileOpen = $state(false);

  function openAddProfile(providerId: string, providerName: string) {
    addProfileTarget = { providerId, providerName };
    addProfileOpen = true;
  }

  // The Default configuration's name and env (§5.54), from the same menu.
  // The dialog seeds its form only once the saved list has loaded, so a save
  // can never replace overrides it has not seen.
  const defaultConfigs$ = selectProviderDefaultConfigs();
  // With no named profiles there is no Default row: its remote options and
  // Remote Ready pill move to the provider row.
  const remoteReady$ = selectRemoteReadyProfilesVisible();
  const baseIdsWithProfiles$ = selectBaseIdsWithProfiles();
  const profilesLoadStatus$ = selectProviderProfilesLoadStatus();
  // Set API key: the key on a key-sign-in provider's Default configuration.
  let defaultKeyTarget = $state<{ providerId: string; providerName: string } | null>(null);
  let defaultKeyOpen = $state(false);

  function openDefaultKey(providerId: string, providerName: string) {
    defaultKeyTarget = { providerId, providerName };
    defaultKeyOpen = true;
    if ($profilesLoadStatus$ !== 'success') appStore.dispatch(providerProfilesRequested());
  }

  let defaultTarget = $state<{ providerId: string; providerName: string } | null>(null);
  let defaultOpen = $state(false);

  function openDefaultEnv(providerId: string, providerName: string) {
    defaultTarget = { providerId, providerName };
    defaultOpen = true;
    if ($profilesLoadStatus$ !== 'success') appStore.dispatch(providerProfilesRequested());
  }

  // Saved profiles are read once per visit, and only when some provider
  // offers profiles at all.
  let profilesRequested = false;
  $effect(() => {
    if (profilesRequested || !$catalogEntries$.some((p) => p.supportsProfiles === true)) return;
    profilesRequested = true;
    appStore.dispatch(providerProfilesRequested());
  });

  function canManageProviderEnablement(providerId: string): boolean {
    return $catalogEntries$.find((p) => p.id === providerId)?.canBeDisabled !== false;
  }

  function handleToggleProvider(providerId: string, enabled: boolean) {
    appStore.dispatch(
      setProviderEnabled({ providerId, enabled }, { id: crypto.randomUUID(), sessionId }),
    );
  }

  onMount(() => {
    appStore.dispatch(providerSettingsSessionOpened(sessionId));
    appStore.dispatch(providerAvailabilityPanelOpened(sessionId));
    appStore.dispatch(providerPathsRequested());
    return () => {
      appStore.dispatch(providerAvailabilityPanelClosed(sessionId));
      appStore.dispatch(providerSettingsSessionClosed(sessionId));
    };
  });

  function openDocs(url: string) {
    shell.open(url);
  }

  /** Runs the catalog login command in a terminal; providers without one open their docs. */
  async function logIn(providerId: string, docsUrl: string | undefined) {
    const hasCommand = !!$catalogEntries$.find((p) => p.id === providerId)?.loginCommandHint;
    if (!hasCommand) {
      if (docsUrl) openDocs(docsUrl);
      return;
    }
    try {
      await appStore.dispatch(providerLoginRequested(providerId));
    } catch (cause) {
      notify.error(cause instanceof Error ? cause.message : m.terminal_adapter_openFailed_error());
    }
  }

  let pathAnchors = $state<Record<string, HTMLButtonElement | HTMLAnchorElement | null>>({});
</script>

<div class="flex flex-col gap-6">
  {#if $orchestrator$}
    <p class="max-w-2xl type-body text-muted-foreground" data-testid="providers-orchestrator-note">
      {m.settings_providers_orchestrator_description()}
    </p>
  {:else if checkError}
    <div
      data-slot="settings-section-body"
      class="flex items-center justify-between gap-4 rounded-xl bg-card px-6 py-4"
    >
      <p class="type-body text-danger">{checkError}</p>
      <Button
        variant="ghost"
        type="button"
        class="text-primary-ink hover:text-primary-ink/80 cursor-pointer transition-colors type-body font-medium"
        onclick={() => appStore.dispatch(checkAllProvidersRequested(true))}
      >
        {m.settings_providers_tryAgain()}
      </Button>
    </div>
  {/if}

  {#each providerGroups as group (group.id)}
    {#if group.providers.length > 0}
      <div>
        <h2
          id={`provider-group-${group.id}`}
          class="type-caption font-medium text-muted-foreground mb-3"
        >
          {#if group.id === 'enabled'}
            {m.settings_providers_groupEnabled_label()}
          {:else if group.id === 'discovered'}
            {m.settings_providers_groupDiscovered_label()}
          {:else}
            {m.settings_providers_groupSupported_label()}
          {/if}
        </h2>
        <div
          class="flex flex-col overflow-hidden rounded-xl bg-card divide-y divide-border"
          role="region"
          aria-labelledby={`provider-group-${group.id}`}
        >
          <!-- Rows render immediately from the catalog; each row's status area fills
               in independently as its own probe settles. -->
          {#each group.providers as provider (provider.id)}
            {@const isEnabled = isProviderEnabled(provider.id)}
            {@const isReady = isProviderReadyForUse(provider.id)}
            {@const canManageEnablement = canManageProviderEnablement(provider.id)}
            {@const canDisable = canManageEnablement && isEnabled}
            {@const canEnable = canManageEnablement && !isEnabled && isReady}
            {@const needsLogin = provider.available && provider.authenticated === false}
            {@const signsInWithKey =
              KEY_SIGN_IN_PROVIDERS.has(provider.id) && supportsProfiles(provider.id)}
            {@const canLogIn =
              needsLogin &&
              !signsInWithKey &&
              !!(provider.loginCommandHint || provider.loginDocsUrl)}
            {@const canInstall = !provider.available && !provider.unavailableReason}
            {@const canAddProfile =
              !provider.statusPending && provider.available && supportsProfiles(provider.id)}
            {@const hasDefaultRow = canAddProfile && $baseIdsWithProfiles$.includes(provider.id)}
            {@const defaultOnlyRemote = $remoteReady$ && canAddProfile && !hasDefaultRow}
            {@const remoteItems = $remoteReady$ && canAddProfile}
            {@const showSignedIn = provider.available && provider.authenticated === true}
            {@const canSetDefaultKey = canAddProfile && DEFAULT_KEY_PROVIDERS.has(provider.id)}
            {@const canRecheck = provider.available && (!$orchestrator$ || needsLogin)}
            {@const hasProviderWideItems =
              !$orchestrator$ || canAddProfile || canInstall || canDisable}
            {@const hasDefaultSection =
              showSignedIn ||
              $fastModeProviders$.includes(provider.id) ||
              remoteItems ||
              canLogIn ||
              canAddProfile ||
              canRecheck}
            {@const defaultLabel = defaultConfigLabel(
              $defaultConfigs$[provider.id]?.name,
              $providerStatusMap$[provider.id]?.authDetails,
            )}
            {#snippet defaultActions()}
              {#if showSignedIn}
                <p
                  role="status"
                  class="flex items-center gap-2 px-2 py-1.5 type-caption text-subtle"
                >
                  <span class="flex size-4 shrink-0 items-center justify-center">
                    <Fa icon={faCheck} class="size-3 text-green-500" />
                  </span>
                  {m.settings_providers_loggedInStatus()}
                </p>
              {/if}
              {#if $fastModeProviders$.includes(provider.id)}
                <ProviderFastModeMenuItems providerRef={provider.id} />
              {/if}
              {#if remoteItems}
                <ProviderRemoteMenuItems providerId={provider.id} />
              {/if}
              {#if canLogIn}
                <Menu.Item
                  class="cursor-pointer text-foreground"
                  onSelect={() => logIn(provider.id, provider.loginDocsUrl)}
                >
                  <span class="flex size-4 shrink-0 items-center justify-center">
                    <Fa icon={faRightToBracket} class="size-3.5 text-muted-foreground" />
                  </span>
                  {m.settings_providers_logIn()}
                </Menu.Item>
              {/if}
              {#if canSetDefaultKey}
                <Menu.Item
                  class="cursor-pointer text-foreground"
                  onSelect={() => openDefaultKey(provider.id, provider.name)}
                >
                  <span class="flex size-4 shrink-0 items-center justify-center">
                    <Fa icon={faKey} class="size-3.5 text-muted-foreground" />
                  </span>
                  {m.settings_providers_setApiKey_label()}
                </Menu.Item>
              {/if}
              {#if canAddProfile}
                <Menu.Item
                  class="cursor-pointer text-foreground"
                  data-testid="provider-default-env-menu-item"
                  onSelect={() => {
                    openDefaultEnv(provider.id, provider.name);
                  }}
                >
                  <span class="flex size-4 shrink-0 items-center justify-center">
                    <Fa icon={faSliders} class="size-3.5 text-muted-foreground" />
                  </span>
                  {m.settings_providerDefault_menu_label()}
                </Menu.Item>
              {/if}
              {#if canRecheck}
                <Menu.Item
                  class="cursor-pointer text-foreground"
                  disabled={$providerLoadingMap$[provider.id]}
                  onSelect={() => {
                    appStore.dispatch(checkSingleProviderRequested(provider.id));
                  }}
                >
                  <span class="flex size-4 shrink-0 items-center justify-center">
                    {#if $providerLoadingMap$[provider.id]}
                      <IntentMarkLoader size={14} class="text-muted-foreground" />
                    {:else}
                      <Fa icon={faArrowsRotate} class="size-3.5 text-muted-foreground" />
                    {/if}
                  </span>
                  {m.settings_providers_recheck_label()}
                </Menu.Item>
              {/if}
            {/snippet}
            {@const hasNodeMissing =
              !provider.statusPending &&
              provider.hasNpxFallback &&
              !provider.available &&
              $npxStatus$?.resolvedPath === null}
            {@const hasNpmOld =
              !provider.statusPending &&
              provider.hasNpxFallback &&
              !provider.available &&
              $npxStatus$?.resolvedPath !== null &&
              $npxStatus$?.versionOk === false}
            {@const hasProviderWarning = !provider.statusPending && !!provider.warning}
            {@const hasWarning = hasNodeMissing || hasNpmOld || hasProviderWarning}
            {@const warningLabel = hasNodeMissing
              ? m.settings_providers_requiresNodejs()
              : hasNpmOld
                ? m.settings_providers_npmTooOld()
                : provider.warning}
            {@const isReorderableRow = group.id === 'enabled' && canReorderProviders}
            <!-- svelte-ignore a11y_no_static_element_interactions (keyboard reordering is on the nested drag handle button) -->
            <div
              data-slot="settings-section-body"
              data-testid="provider-row"
              data-provider-id={provider.id}
              data-dragging={draggedProviderId === provider.id || undefined}
              class="relative px-6 py-4 transition-colors data-[dragging=true]:opacity-60"
              ondragover={isReorderableRow
                ? (event) => handleProviderDragOver(event, provider.id)
                : undefined}
              ondrop={isReorderableRow
                ? (event) => handleProviderDrop(event, provider.id)
                : undefined}
            >
              {#if isReorderableRow && dragOverProviderId === provider.id && dragOverPosition}
                <div
                  data-provider-insertion-line
                  data-position={dragOverPosition}
                  class="pointer-events-none absolute right-3 left-3 z-10 h-0.5 rounded-full bg-primary"
                  class:top-0={dragOverPosition === 'before'}
                  class:bottom-0={dragOverPosition === 'after'}
                ></div>
              {/if}
              <div data-provider-header class="flex items-start justify-between gap-4">
                <div class="space-y-1">
                  <div class="flex items-center gap-2 h-7">
                    {#if isReorderableRow}
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        draggable="true"
                        class="-ml-2 flex size-6 shrink-0 cursor-grab items-center justify-center text-muted-foreground active:cursor-grabbing"
                        aria-label={m.settings_providers_reorder_ariaLabel({
                          name: provider.name,
                        })}
                        aria-keyshortcuts="ArrowUp ArrowDown"
                        ondragstart={(event: DragEvent) =>
                          handleProviderDragStart(event, provider.id)}
                        ondragend={handleProviderDragEnd}
                        onkeydown={(event: KeyboardEvent) =>
                          handleProviderReorderKeydown(event, provider.id)}
                      >
                        <Fa icon={faGripLines} class="size-3" />
                      </Button>
                    {/if}
                    {@render providerIcon(provider.id)}
                    <span
                      class="type-body {provider.available || provider.statusPending
                        ? 'text-foreground'
                        : 'text-muted-foreground'}"
                    >
                      {provider.name}
                    </span>
                    {#if provider.available && provider.version}
                      <span class="type-caption text-muted-foreground">{provider.version}</span>
                    {/if}
                    {#if defaultOnlyRemote && $defaultConfigs$[provider.id]?.remoteCompatible === true}
                      <RemoteReadyPill />
                    {/if}
                  </div>
                </div>

                <div class="flex min-h-7 shrink-0 items-center gap-2 type-caption">
                  {#if provider.statusPending}
                    <!-- This row's own probe has not settled yet; the rest of the
                     row is already rendered from the catalog. -->
                    <div
                      class="h-4 w-20 bg-muted/50 rounded animate-pulse"
                      aria-label={m.settings_providers_loading()}
                    ></div>
                  {/if}

                  {#if canEnable && !provider.statusPending}
                    <Button
                      size="xs"
                      variant="secondary"
                      onclick={() => handleToggleProvider(provider.id, true)}
                    >
                      {m.settings_providers_enable()}
                    </Button>
                  {/if}

                  {#if hasWarning}
                    <span
                      role="img"
                      aria-label={warningLabel}
                      title={warningLabel}
                      class="flex size-4 items-center justify-center text-warning-ink"
                    >
                      <Fa icon={faTriangleExclamation} class="size-3.5" />
                    </span>
                  {/if}

                  <div class="relative">
                    <!-- The path panel is anchored beside the overflow trigger and
                 opened by its menu item. Unsloth remains dual-binary: its
                 overridable CLI uses the secondary discovery path while the
                 opencode runtime is shown as a read-only row. -->
                    {#if pathConfigOpen[provider.id]}
                      <div class="absolute right-0 top-0">
                        <ProviderPathConfig
                          anchor={pathAnchors[provider.id]}
                          providerId={provider.id}
                          providerName={provider.name}
                          cliCommand={provider.id === 'unsloth' ? 'unsloth' : provider.command}
                          configuredPath={providerPaths[provider.id]}
                          resolvedPath={provider.id === 'unsloth'
                            ? (secondaryResolvedPaths[provider.id] ?? undefined)
                            : (resolvedPaths[provider.id] ?? undefined)}
                          runtimeCliCommand={provider.id === 'unsloth'
                            ? provider.command
                            : undefined}
                          runtimeResolvedPath={provider.id === 'unsloth'
                            ? (resolvedPaths[provider.id] ?? undefined)
                            : undefined}
                          npxPackage={npxPackages[provider.id]}
                          isInstalled={provider.available}
                          bind:open={pathConfigOpen[provider.id]}
                        />
                      </div>
                    {/if}

                    <Menu.Root>
                      <Menu.Trigger>
                        {#snippet child({ props })}
                          <Button
                            {...props}
                            bind:ref={pathAnchors[provider.id]}
                            variant="ghost-light"
                            size="icon-xs"
                            aria-label={m.settings_providers_actionsFor_ariaLabel({
                              name: provider.name,
                            })}
                          >
                            <KebabIcon class="size-3.5" />
                          </Button>
                        {/snippet}
                      </Menu.Trigger>
                      <Menu.Content
                        align="end"
                        aria-label={m.settings_providers_actionsFor_ariaLabel({
                          name: provider.name,
                        })}
                        onCloseAutoFocus={(event) => {
                          if (pathConfigOpen[provider.id]) {
                            event.preventDefault();
                          }
                        }}
                      >
                        <div
                          class={hasWarning ||
                          remoteItems ||
                          ($fastModeProviders$.includes(provider.id) && provider.id !== 'codex')
                            ? 'w-64'
                            : canAddProfile
                              ? 'w-56'
                              : 'w-44'}
                        >
                          {#if hasWarning}
                            <div class="border-b border-border pb-1">
                              {#if hasNodeMissing}
                                <p class="px-2 py-1.5 type-body text-warning-ink">
                                  {m.settings_providers_requiresNodejs()}
                                </p>
                                <Menu.Item
                                  class="cursor-pointer text-foreground"
                                  onSelect={() => {
                                    void shell.open('https://nodejs.org');
                                  }}
                                >
                                  <span class="size-4 shrink-0" aria-hidden="true"></span>
                                  {m.settings_providers_installFromNodejs()}
                                </Menu.Item>
                              {/if}

                              {#if hasNpmOld}
                                <p class="px-2 py-1.5 type-body text-warning-ink">
                                  {m.settings_providers_npmTooOld()}
                                </p>
                              {/if}

                              {#if hasProviderWarning}
                                <p class="px-2 py-1.5 type-body text-warning-ink">
                                  {provider.warning}
                                </p>
                                {#if provider.warning === CLAUDE_CODE_NPX_MISSING_WARNING}
                                  <Menu.Item
                                    class="cursor-pointer text-foreground"
                                    onSelect={() => {
                                      void shell.open('https://nodejs.org');
                                    }}
                                  >
                                    <span class="size-4 shrink-0" aria-hidden="true"></span>
                                    {m.settings_providers_installFromNodejs()}
                                  </Menu.Item>
                                {/if}
                              {/if}
                            </div>
                          {/if}
                          {#if !$orchestrator$}
                            <!-- An orchestrator runs no CLI, so it has no CLI path. -->
                            <Menu.Item
                              class="cursor-pointer text-foreground"
                              onSelect={() => {
                                pathConfigOpen = { [provider.id]: true };
                              }}
                            >
                              <span class="flex size-4 shrink-0 items-center justify-center">
                                <Fa icon={faFolder} class="size-3.5 text-muted-foreground" />
                              </span>
                              {m.settings_providerPath_setCustomPath_label()}
                            </Menu.Item>
                          {/if}
                          {#if canAddProfile}
                            <Menu.Item
                              class="cursor-pointer text-foreground"
                              onSelect={() => {
                                openAddProfile(provider.id, provider.name);
                              }}
                            >
                              <span class="flex size-4 shrink-0 items-center justify-center">
                                <Fa icon={faPlus} class="size-3.5 text-muted-foreground" />
                              </span>
                              {m.settings_providerProfiles_add_label()}
                            </Menu.Item>
                          {/if}
                          {#if canInstall}
                            <Menu.Item
                              class="cursor-pointer text-foreground"
                              onSelect={() => {
                                openDocs(provider.docsUrl);
                              }}
                            >
                              <span class="flex size-4 shrink-0 items-center justify-center">
                                <Fa icon={faDownload} class="size-3.5 text-muted-foreground" />
                              </span>
                              {m.settings_providers_install()}
                            </Menu.Item>
                          {/if}
                          {#if canDisable}
                            <Menu.Item
                              class="cursor-pointer text-foreground"
                              onSelect={() => {
                                handleToggleProvider(provider.id, false);
                              }}
                            >
                              <span class="flex size-4 shrink-0 items-center justify-center">
                                <Fa icon={faBan} class="size-3.5 text-muted-foreground" />
                              </span>
                              {m.settings_providers_disable()}
                            </Menu.Item>
                          {/if}
                          <!-- Everything under the heading changes only the Default configuration.
                               An orchestrator runs no probe: Recheck there only retries a sign-in. -->
                          {#if hasDefaultSection && !hasDefaultRow}
                            {#if hasProviderWideItems}
                              <Menu.Separator />
                            {/if}
                            <Menu.Group>
                              <Menu.GroupHeading
                                class="px-2 py-1.5 type-caption font-medium text-muted-foreground"
                                data-testid="provider-default-menu-heading"
                              >
                                {m.settings_providers_defaultSection_label({ name: defaultLabel })}
                              </Menu.GroupHeading>
                              {@render defaultActions()}
                            </Menu.Group>
                          {/if}
                        </div>
                      </Menu.Content>
                    </Menu.Root>
                  </div>
                </div>
              </div>
              {#if canAddProfile}
                <ProviderProfiles
                  {defaultActions}
                  providerId={provider.id}
                  providerName={provider.name}
                />
              {/if}
            </div>
          {/each}
        </div>
        {#if group.id === 'enabled' && canReorderProviders}
          <span class="sr-only" aria-live="polite">{reorderAnnouncement}</span>
        {/if}
      </div>
    {/if}
  {/each}
</div>

{#if addProfileTarget}
  {@const kindProvider = profileProviderFromBaseId(addProfileTarget.providerId)}
  {#if kindProvider}
    <!-- Claude Code and Codex: pick a kind (Different login, API key, Token, Advanced). -->
    {#key addProfileTarget.providerId}
      <ProviderProfileAddDialog
        bind:open={addProfileOpen}
        providerId={addProfileTarget.providerId}
        providerName={addProfileTarget.providerName}
        provider={kindProvider}
      />
    {/key}
  {:else}
    <ProviderProfileDialog
      bind:open={addProfileOpen}
      providerId={addProfileTarget.providerId}
      providerName={addProfileTarget.providerName}
    />
  {/if}
{/if}

{#if defaultKeyTarget}
  {@const keyProvider = profileProviderFromBaseId(defaultKeyTarget.providerId)}
  {#if keyProvider}
    <ProviderDefaultKeyDialog
      bind:open={defaultKeyOpen}
      providerId={defaultKeyTarget.providerId}
      providerName={defaultKeyTarget.providerName}
      provider={keyProvider}
      defaultConfig={$defaultConfigs$[defaultKeyTarget.providerId]}
      defaultsLoad={$profilesLoadStatus$}
    />
  {/if}
{/if}

{#if defaultTarget}
  <ProviderProfileDialog
    bind:open={defaultOpen}
    providerId={defaultTarget.providerId}
    providerName={defaultTarget.providerName}
    isDefault
    defaultConfig={$defaultConfigs$[defaultTarget.providerId]}
    defaultsLoad={$profilesLoadStatus$}
  />
{/if}

{#snippet providerIcon(providerId: string)}
  <span class="w-7 text-subtle">
    {#if providerId === 'antigravity' || providerId === 'cursor' || providerId === 'dsh'}
      <AgentProviderIcon {providerId} size={20} class="size-5" />
    {:else if providerId === 'auggie'}
      <AuggieLogo width={22} />
    {:else if providerId === 'claude-code'}
      <svg class="size-5" viewBox="0 0 1200 1200" xmlns="http://www.w3.org/2000/svg">
        <g id="g314">
          <path
            id="path147"
            fill="currentColor"
            stroke="none"
            d="M 233.959793 800.214905 L 468.644287 668.536987 L 472.590637 657.100647 L 468.644287 650.738403 L 457.208069 650.738403 L 417.986633 648.322144 L 283.892639 644.69812 L 167.597321 639.865845 L 54.926208 633.825623 L 26.577238 627.785339 L 3.3e-05 592.751709 L 2.73832 575.27533 L 26.577238 559.248352 L 60.724873 562.228149 L 136.187973 567.382629 L 249.422867 575.194763 L 331.570496 580.026978 L 453.261841 592.671082 L 472.590637 592.671082 L 475.328857 584.859009 L 468.724915 580.026978 L 463.570557 575.194763 L 346.389313 495.785217 L 219.543671 411.865906 L 153.100723 363.543762 L 117.181267 339.060425 L 99.060455 316.107361 L 91.248367 266.01355 L 123.865784 230.093994 L 167.677887 233.073853 L 178.872513 236.053772 L 223.248367 270.201477 L 318.040283 343.570496 L 441.825592 434.738342 L 459.946411 449.798706 L 467.194672 444.64447 L 468.080597 441.020203 L 459.946411 427.409485 L 392.617493 305.718323 L 320.778564 181.932983 L 288.80542 130.630859 L 280.348999 99.865845 C 277.369171 87.221436 275.194641 76.590698 275.194641 63.624268 L 312.322174 13.20813 L 332.8591 6.604126 L 382.389313 13.20813 L 403.248352 31.328979 L 434.013519 101.71814 L 483.865753 212.537048 L 561.181274 363.221497 L 583.812134 407.919434 L 595.892639 449.315491 L 600.40271 461.959839 L 608.214783 461.959839 L 608.214783 454.711609 L 614.577271 369.825623 L 626.335632 265.61084 L 637.771851 131.516846 L 641.718201 93.745117 L 660.402832 48.483276 L 697.530334 24.000122 L 726.52356 37.852417 L 750.362549 72 L 747.060486 94.067139 L 732.886047 186.201416 L 705.100708 330.52356 L 686.979919 427.167847 L 697.530334 427.167847 L 709.61084 415.087341 L 758.496704 350.174561 L 840.644348 247.490051 L 876.885925 206.738342 L 919.167847 161.71814 L 946.308838 140.29541 L 997.61084 140.29541 L 1035.38269 196.429626 L 1018.469849 254.416199 L 965.637634 321.422852 L 921.825562 378.201538 L 859.006714 462.765259 L 819.785278 530.41626 L 823.409424 535.812073 L 832.75177 534.92627 L 974.657776 504.724915 L 1051.328979 490.872559 L 1142.818848 475.167786 L 1184.214844 494.496582 L 1188.724854 514.147644 L 1172.456421 554.335693 L 1074.604126 578.496765 L 959.838989 601.449829 L 788.939636 641.879272 L 786.845764 643.409485 L 789.261841 646.389343 L 866.255127 653.637634 L 899.194702 655.409424 L 979.812134 655.409424 L 1129.932861 666.604187 L 1169.154419 692.537109 L 1192.671265 724.268677 L 1188.724854 748.429688 L 1128.322144 779.194641 L 1046.818848 759.865845 L 856.590759 714.604126 L 791.355774 698.335754 L 782.335693 698.335754 L 782.335693 703.731567 L 836.69812 756.885986 L 936.322205 846.845581 L 1061.073975 962.81897 L 1067.436279 991.490112 L 1051.409424 1014.120911 L 1034.496704 1011.704712 L 924.885986 929.234924 L 882.604126 892.107544 L 786.845764 811.48999 L 780.483276 811.48999 L 780.483276 819.946289 L 802.550415 852.241699 L 919.087341 1027.409424 L 925.127625 1081.127686 L 916.671204 1098.604126 L 886.469849 1109.154419 L 853.288696 1103.114136 L 785.073914 1007.355835 L 714.684631 899.516785 L 657.906067 802.872498 L 650.979858 806.81897 L 617.476624 1167.704834 L 601.771851 1186.147705 L 565.530212 1200 L 535.328857 1177.046997 L 519.302124 1139.919556 L 535.328857 1066.550537 L 554.657776 970.792053 L 570.362488 894.68457 L 584.536926 800.134277 L 592.993347 768.724976 L 592.429626 766.630859 L 585.503479 767.516968 L 514.22821 865.369263 L 405.825531 1011.865906 L 320.053711 1103.677979 L 299.516815 1111.812256 L 263.919525 1093.369263 L 267.221497 1060.429688 L 287.114136 1031.114136 L 405.825531 880.107361 L 477.422913 786.52356 L 523.651062 732.483276 L 523.328918 724.671265 L 520.590698 724.671265 L 205.288605 929.395935 L 149.154434 936.644409 L 124.993355 914.01355 L 127.973183 876.885986 L 139.409409 864.80542 L 234.201385 799.570435 L 233.879227 799.8927 Z"
          />
        </g>
      </svg>
    {:else if providerId === 'codex'}
      <svg
        fill="currentColor"
        class="size-5"
        viewBox="0 0 24 24"
        role="img"
        xmlns="http://www.w3.org/2000/svg"
        ><!-- i18n-ignore (brand name) --><title>OpenAI icon</title><path
          fill-rule="evenodd"
          clip-rule="evenodd"
          d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z"
        /></svg
      >
    {:else if providerId === 'opencode'}
      <svg class="size-5" viewBox="0 0 240 300" fill="none" xmlns="http://www.w3.org/2000/svg"
        ><g clip-path="url(#clip0_1401_86283)"
          ><mask
            id="mask0_1401_86283"
            style="mask-type:luminance"
            maskUnits="userSpaceOnUse"
            x="0"
            y="0"
            width="240"
            height="300"><path d="M240 0H0V300H240V0Z" fill="currentColor" /></mask
          ><g mask="url(#mask0_1401_86283)"
            ><path d="M180 240H60V120H180V240Z" fill="#4B4646" /><path
              d="M180 60H60V240H180V60ZM240 300H0V0H240V300Z"
              fill="#F1ECEC"
            /></g
          ></g
        ><defs
          ><clipPath id="clip0_1401_86283"
            ><rect width="240" height="300" fill="currentColor" /></clipPath
          ></defs
        ></svg
      >
    {:else if providerId === 'droid'}
      <svg
        class="size-5"
        viewBox="0 0 24 24"
        fill="currentColor"
        xmlns="http://www.w3.org/2000/svg"
      >
        <path
          fill-rule="evenodd"
          clip-rule="evenodd"
          d="M12 2a1.5 1.5 0 0 1 .75 2.8V7h3.75A3.5 3.5 0 0 1 20 10.5v6a3.5 3.5 0 0 1-3.5 3.5h-9A3.5 3.5 0 0 1 4 16.5v-6A3.5 3.5 0 0 1 7.5 7h3.75V4.8A1.5 1.5 0 0 1 12 2ZM8.75 11.5a1.75 1.75 0 1 0 0 3.5 1.75 1.75 0 0 0 0-3.5Zm6.5 0a1.75 1.75 0 1 0 0 3.5 1.75 1.75 0 0 0 0-3.5Z"
        />
      </svg>
    {:else if providerId === 'grok'}
      <GrokLogo class="size-5" size={20} />
    {:else if providerId === 'unsloth'}
      <!-- Unsloth's brand mark is the sloth emoji (per their brand guidelines) -->
      <span class="size-5 inline-flex items-center justify-center leading-none type-title">🦥</span>
    {:else if providerId === 'cortex'}
      <svg
        class="size-5"
        viewBox="0 0 24 24"
        fill="currentColor"
        xmlns="http://www.w3.org/2000/svg"
      >
        <path
          d="M12 2L13.09 4.26L15.5 3.5L14.74 5.91L17 7L14.74 8.09L15.5 10.5L13.09 9.74L12 12L10.91 9.74L8.5 10.5L9.26 8.09L7 7L9.26 5.91L8.5 3.5L10.91 4.26L12 2Z"
        />
        <path
          d="M12 12L13.09 14.26L15.5 13.5L14.74 15.91L17 17L14.74 18.09L15.5 20.5L13.09 19.74L12 22L10.91 19.74L8.5 20.5L9.26 18.09L7 17L9.26 15.91L8.5 13.5L10.91 14.26L12 12Z"
        />
        <path
          d="M2 12L4.26 13.09L3.5 15.5L5.91 14.74L7 17L8.09 14.74L10.5 15.5L9.74 13.09L12 12L9.74 10.91L10.5 8.5L8.09 9.26L7 7L5.91 9.26L3.5 8.5L4.26 10.91L2 12Z"
        />
        <path
          d="M12 12L14.26 13.09L13.5 15.5L15.91 14.74L17 17L18.09 14.74L20.5 15.5L19.74 13.09L22 12L19.74 10.91L20.5 8.5L18.09 9.26L17 7L15.91 9.26L13.5 8.5L14.26 10.91L12 12Z"
        />
      </svg>
    {:else if providerId === 'pi'}
      <svg class="size-5" viewBox="0 0 800 800" xmlns="http://www.w3.org/2000/svg">
        <rect width="800" height="800" rx="120" fill="#09090b" />
        <path
          fill="#fff"
          fill-rule="evenodd"
          d="M165.29 165.29 H517.36 V400 H400 V517.36 H282.65 V634.72 H165.29 Z M282.65 282.65 V400 H400 V282.65 Z"
        />
        <path fill="#fff" d="M517.36 400 H634.72 V634.72 H517.36 Z" />
      </svg>
    {:else}
      <!-- Fallback for unknown providers -->
      <Fa icon={faTerminal} class="size-5" />
    {/if}
  </span>
{/snippet}
