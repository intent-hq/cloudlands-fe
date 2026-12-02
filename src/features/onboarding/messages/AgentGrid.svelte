<script lang="ts">
  /**
   * AgentGrid
   *
   * Product-card style horizontal wrapping grid showing ACP providers.
   * Each card has a brand-color top area with provider logo, and a bottom
   * area with name + connection status / connect controls.
   *
   * Connected cards use their brand color (feel active).
   * Disconnected cards use grey (muted).
   */
  import { onMount } from 'svelte';
  import {
    selectEffectiveDefaultProviderId,
    selectProviderCatalogEntries,
  } from '$store/renderer/slices/provider-catalog/provider-catalog-selectors';
  import ProviderCard from './ProviderCard.svelte';
  import type { ProviderBrandColors } from './ProviderCard.svelte';
  import { commitOnboardingProviderSelection } from '../utils/commit-onboarding-provider-selection';
  import { resolveOnboardingSelectedProvider } from '../utils/resolve-onboarding-selected-provider';
  import { resolveOnboardingBackupProvider } from '../utils/resolve-onboarding-backup-provider';
  import { setProviderEnabled } from '$store/renderer/slices/provider-settings/provider-settings-slice';
  import { isOnboardingProviderVisible } from '../utils/is-onboarding-provider-visible';
  import {
    orderOnboardingProviders,
    resolveFreeOnboardingProvider,
  } from '../utils/order-onboarding-providers';
  import { isProviderAuthenticationReady } from '$shared/types/provider-availability';
  import { providerInstallCommand } from '$features/providers/utils/provider-install-commands';

  import { selectIsFeatureEnabled } from '$store/renderer/slices/feature-codes/feature-codes-selectors';
  import {
    selectActiveProviderId,
    selectEnabledProviders,
    selectSavedEnabledProviders,
  } from '$store/renderer/slices/provider-settings/provider-settings-selectors';

  import {
    selectProviderStatusMap,
    selectProviderLoadingMap,
    selectHasCheckedOnce,
    selectNpxStatus,
  } from '$store/renderer/slices/agent-availability/agent-availability-selectors';
  import {
    checkAllProvidersRequested,
    ensureProvidersChecked as ensureProvidersCheckedAction,
  } from '$store/renderer/slices/agent-availability/agent-availability-slice';

  import { selectIsOrchestratorBackend } from '$store/renderer/slices/principal/principal-selectors';
  import { fly } from '$lib/motion';
  import { flip } from 'svelte/animate';
  import { store as appStore } from '$store/renderer/store';

  interface Props {
    /** Called when user selects a provider to start using */
    onProviderSelected?: (providerId: string) => void;
    /** Called when the availability of any provider changes */
    onAvailabilityChange?: (hasAny: boolean) => void;
    /** Called whenever the card rendered as selected changes (including on
     *  first resolution and when nothing is ready → undefined). Lets the
     *  parent gate selection-dependent UI (e.g. the test-prompt checkbox)
     *  without re-deriving the resolver. */
    onSelectionChange?: (providerId: string | undefined) => void;
    /**
     * Layout mode.
     *  - `false` (default): wrapping flex grid where cards stretch via `flex-1`
     *    to share the row in wide containers.
     *  - `true`: single-row layout with fixed-width cards. The grid sizes to
     *    its content (`w-max`) so the parent can clip/scroll horizontally
     *    via `overflow-x-auto`. Used in the workspace onboarding panel where
     *    the available width is narrower than the natural width of all cards.
     */
    horizontal?: boolean;
  }

  let {
    onProviderSelected,
    onAvailabilityChange,
    onSelectionChange,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Svelte prop used by parent
    horizontal = false,
  }: Props = $props();

  // Reactive Redux selectors — init at component top level
  const providerStatusMap$ = selectProviderStatusMap();
  const providerLoadingMap$ = selectProviderLoadingMap();
  const hasCheckedOnce$ = selectHasCheckedOnce();
  const activeProviderId$ = selectActiveProviderId();
  const npxStatus$ = selectNpxStatus();
  // An orchestrator checks no provider CLI: every enabled provider runs on
  // its machines (PROTOCOL provider-profiles.md → "Profiles on an orchestrator").
  const orchestrator$ = selectIsOrchestratorBackend();

  /** Brand colors per provider for the card top area.
   *  `color` is the solid brand color; the gradient fades it vertically
   *  from full opacity at the top to transparent at the bottom so the
   *  dark card background shows through — matching the reference design. */
  const PROVIDER_BRAND_COLORS: Record<string, ProviderBrandColors> = {
    antigravity: { color1: '#4285F4', color2: '#8AB4F8' },
    auggie: { color1: '#8B8BF8cc', color2: '#8B8BF8' },
    'claude-code': { color1: '#D97757', color2: '#D97757' },
    codex: { color1: '#CBE6FF', color2: '#DDBEFC', isLight: true },
    opencode: { color1: '#000', color2: '#1E1E1E' },
    droid: { color1: '#F0822F', color2: '#E55A2B' },
    grok: { color1: '#000000', color2: '#252525' },
    unsloth: { color1: '#0FA47F', color2: '#106B55' },
    cortex: { color1: '#FFA2A3', color2: '#FFA2A3' },
    cursor: { color1: '#14120B', color2: '#26251E' },
    dsh: { color1: '#4D6BFE', color2: '#3B55D9' },
  };

  const DEFAULT_BRAND: ProviderBrandColors = { color1: '#555', color2: '#555' };

  /** Docs URL for each provider (install commands: PROVIDER_INSTALL_COMMANDS). */
  const PROVIDER_DOCS_URLS: Record<string, string> = {
    antigravity: 'https://antigravity.google/docs/ide/extensions/zed',
    auggie: 'https://docs.augmentcode.com/cli/overview',
    'claude-code': 'https://code.claude.com/docs/en/quickstart#step-1-install-claude-code',
    codex: 'https://developers.openai.com/codex/cli#cli-setup',
    opencode: 'https://opencode.ai/docs#install',
    droid: 'https://docs.factory.ai/cli/getting-started/overview',
    grok: 'https://docs.x.ai/build/overview',
    unsloth: 'https://docs.unsloth.ai',
    cursor: 'https://cursor.com/docs/cli/installation',
    dsh: 'https://github.com/deepseek-ai/deepseek-harness',
    cortex: 'https://docs.snowflake.com/en/user-guide/cortex-code/cortex-code-cli',
  };

  const catalogEntries$ = selectProviderCatalogEntries();
  const enabledProviders$ = selectEnabledProviders();
  const defaultProviderId$ = selectEffectiveDefaultProviderId();

  /** Visible providers (not hidden by env var / feature code gates),
   *  tier-ordered (confirmed-logged-in → installed-not-logged-in-or-unknown →
   *  not-installed) from the last-known statuses, then Claude Code, Codex
   *  and the rest in catalog order within each tier. Tier 1 requires `authenticated === true` — a
   *  stricter bar than `isProviderReady`, which counts unknown auth as ready.
   *  When nothing else is installed, OpenCode (free models, no sign-in) leads. */
  const visibleProviders = $derived.by(() => {
    const state = appStore.state;
    // Reactive reads from Redux selectors
    const statusMap = $providerStatusMap$;
    const loadingMap = $providerLoadingMap$;
    const hasCheckedOnce = $hasCheckedOnce$;
    const visible = $catalogEntries$.filter((p) =>
      // Feature-code gate + env-var gate (via availability status, default-deny)
      isOnboardingProviderVisible({
        provider: p,
        isFeatureEnabled: (code) => selectIsFeatureEnabled.select(state, code),
        status: statusMap[p.id],
        enabled: $enabledProviders$[p.id] === true,
        orchestrator: $orchestrator$,
      }),
    );
    const freeProviderId = resolveFreeOnboardingProvider(visible, statusMap, hasCheckedOnce);
    return orderOnboardingProviders(visible, statusMap, { promotedProviderId: freeProviderId }).map(
      (p) => {
        const status = statusMap[p.id];
        const inFlight = loadingMap[p.id];
        return {
          id: p.id,
          // "Anthropic Claude Code" truncates on the card; its short name fits.
          name: p.id === 'claude-code' ? p.shortName : p.displayName,
          available: status?.available ?? false,
          /** Whether the user is authenticated. undefined = not checked yet. */
          authenticated: status?.authenticated,
          /** Whether the availability check is still in-flight for this provider.
           *  No loading entry yet → loading until the first sweep has run.
           *  Once we have a cached status for the provider, don't flip back to
           *  "loading" on background refreshes — avoids visual jitter where the
           *  card briefly shows "Checking…" every poll cycle. */
          statusLoading: inFlight === undefined ? !hasCheckedOnce : inFlight && !status,
          /**
           * User identity extracted from the provider's CLI (email / username).
           * Only set when the provider is authenticated AND we could parse
           * something useful out of the CLI stdout — may be undefined.
           */
          authDetails: status?.authDetails,
          docsUrl: PROVIDER_DOCS_URLS[p.id] ?? p.loginDocsUrl ?? '',
          // A refused CLI (status.unavailableReason) is present: show its warning, not install steps.
          installCommand: status?.unavailableReason ? '' : (providerInstallCommand(p.id) ?? ''),
          /** Catalog-provided login command (PROTOCOL §5.38 loginCommandHint);
           *  enables the card's Log in button. */
          loginCommandHint: p.loginCommandHint,
          hasNpxFallback: status?.hasNpxFallback ?? false,
          /** Status warning surfaced by the availability check (e.g. npx missing). */
          warning: status?.warning,
          unavailableReason: status?.unavailableReason,
          free: p.id === freeProviderId,
        };
      },
    );
  });

  /** A provider is ready when installed and not explicitly unauthenticated
   *  (unknown auth verdicts count as ready, matching settings'
   *  `isProviderReadyForUse`). Matches ProviderCard's own `ready` derivation
   *  and is the gate for both "clickable to select" and "counts as available". */
  function isProviderReady(p: (typeof visibleProviders)[number]): boolean {
    if (!p.available || p.statusLoading) return false;
    return isProviderAuthenticationReady(p.id, p.authenticated);
  }

  const readyProviderIds = $derived(visibleProviders.filter(isProviderReady).map((p) => p.id));

  /** Which card should render as "selected" — mirrors the provider
   *  resolveOnboardingModel would pick for the common no-override case
   *  (active provider if ready, else Auggie, else first ready). */
  const selectedProviderId = $derived(
    resolveOnboardingSelectedProvider({
      activeProviderId: $activeProviderId$,
      defaultProviderId: $defaultProviderId$,
      readyProviderIds,
    }),
  );

  $effect(() => {
    // An unselected opt-in provider must not unlock Continue or its shortcut.
    onAvailabilityChange?.(selectedProviderId !== undefined);
  });

  $effect(() => {
    onSelectionChange?.(selectedProviderId);
  });

  async function handleSelectProvider(providerId: string) {
    // Same dispatch path as the advance commit below; `recommitActive`
    // preserves the click's historical behavior of re-committing (and
    // reloading models for) an already-active card.
    commitOnboardingProviderSelection({
      selectedProviderId: providerId,
      activeProviderId: selectActiveProviderId.select(appStore.state),
      recommitActive: true,
      dispatch: (action) => appStore.dispatch(action),
    });
    onProviderSelected?.(providerId);
  }

  /**
   * Commit the currently resolved selection as if the user had clicked its
   * card. Called by the parent when the user explicitly advances from the
   * welcome step (button or ⌘↵) so the visually-selected provider becomes
   * enabled + active (decision D1(B): commit only on an explicit user
   * action, never on mere render/detection). No-ops when nothing is ready
   * or the selection is already the active provider.
   */
  export function commitSelection(): string | undefined {
    const state = appStore.state;
    const committed = commitOnboardingProviderSelection({
      selectedProviderId,
      activeProviderId: selectActiveProviderId.select(state),
      dispatch: (action) => appStore.dispatch(action),
    });
    // OpenCode's free models need no account: keep it enabled as a backup.
    const backup = resolveOnboardingBackupProvider({
      selectedProviderId,
      statusMap: selectProviderStatusMap.select(state),
      // An explicit saved choice, not the effective state: never re-enable a
      // backup the user turned off.
      enabledProviders: selectSavedEnabledProviders.select(state),
      orchestrator: selectIsOrchestratorBackend.select(state),
    });
    if (backup) appStore.dispatch(setProviderEnabled({ providerId: backup, enabled: true }));
    return committed;
  }

  // Install and login run in the root terminal drawer (or the user's own
  // terminal); the focus/visibility listeners below re-run detection when they
  // return to the app.
  onMount(() => {
    appStore.dispatch(ensureProvidersCheckedAction());

    // Re-check all provider statuses on window focus/visibility
    // (user may have finished the manual install/login in their terminal)
    const handleFocus = () => {
      appStore.dispatch(checkAllProvidersRequested());
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        appStore.dispatch(checkAllProvidersRequested());
      }
    };
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  });
</script>

<div class="flex gap-4 w-full">
  {#each visibleProviders as provider (provider.id)}
    <!-- w-66 fixes the intrinsic width, so a fit-content parent never sizes cards by their text. -->
    <div
      data-provider-id={provider.id}
      class="overflow-hidden transition-all flex flex-col flex-1 w-66 min-w-66"
      in:fly={{ tier: 'slow', distance: 20 }}
      animate:flip={{ duration: 300 }}
    >
      <ProviderCard
        {provider}
        brand={PROVIDER_BRAND_COLORS[provider.id] ?? DEFAULT_BRAND}
        selected={provider.id === selectedProviderId}
        npxStatus={$npxStatus$}
        onSelect={handleSelectProvider}
        onMachines={$orchestrator$}
      />
    </div>
  {/each}
  <!-- Fewer than three cards (an orchestrator offers two) keep the three-card width, left-aligned. -->
  {#each Array.from({ length: Math.max(0, 3 - visibleProviders.length) }) as _, index (index)}
    <div class="flex-1 w-66 min-w-66" aria-hidden="true"></div>
  {/each}
</div>
