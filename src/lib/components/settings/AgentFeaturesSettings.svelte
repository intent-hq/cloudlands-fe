<script lang="ts">
  import { selectCanAdministerHost } from '$store/renderer/slices/principal/principal-selectors';
  /**
   * Agent Features Settings Component
   *
   * Reads/writes the daemon-owned `agentFeatures.*` settings via
   * settings.list / settings.update (PROTOCOL §5.12). One switch per FEATURES
   * entry, coerced to its FEATURE_DEFAULTS value when the daemon omits it;
   * explicit values win. Peer agents, cross-workspace search and secret
   * requests require their registered settings.list entry, so an older daemon
   * that omits one keeps that control unavailable. Secret requests also shows
   * off and unavailable, with a hint, while host command execution is off,
   * because the daemon only exposes ws.secret alongside ws.host.exec.
   *
   * Each switch adds or removes its daemon-provided `tokenImpact` from the
   * starting system prompt; the meter sums the enabled ones, including features
   * too cheap to list. Toggles are
   * captured at agent-session creation, so changes apply to new sessions only.
   */
  import { onMount } from 'svelte';
  import {
    SettingsFieldRow,
    SettingsForm,
    defineSettings,
    defineSettingsCustomControls,
  } from '$lib/components/patterns/settings';
  import { Button, Switch } from '$lib/components/patterns/settings/custom-controls';
  import { store as appStore } from '$store/renderer/store';
  import {
    settingsFormOpened,
    settingsFormClosed,
    settingsFormLoadRequested,
    settingsFormSaveRequested,
    settingsFormDraftChanged,
  } from '$store/renderer/slices/settings-events/settings-events-slice';
  import {
    selectSettingsForm,
    selectSettingsFormEntries,
  } from '$store/renderer/slices/settings-events/settings-events-selectors';
  import { m } from '$shared/paraglide/messages.js';
  import DesktopOsChecklist from '$features/desktop/renderer/DesktopOsChecklist.svelte';
  import {
    selectDesktopOsPermissions,
    selectDesktopOsPermissionsChecking,
  } from '$store/renderer/slices/desktop-control/desktop-control-selectors';
  import {
    desktopOsPermissionsCleared,
    desktopOsPermissionsRequested,
  } from '$store/renderer/slices/desktop-control/desktop-control-slice';

  import {
    FEATURE_DEFAULTS,
    FEATURE_PATHS,
    FEATURES,
    type FeaturePath,
  } from '$lib/components/settings/agent-feature-definitions';
  import { formatInteger } from '$lib/i18n/format';
  import { parseTokenImpact } from '$lib/components/settings/utils/token-impact';

  // Coerce values to daemon defaults; peer-agent support is checked separately.
  function coerceValue(path: FeaturePath, value: unknown): boolean {
    return typeof value === 'boolean' ? value : FEATURE_DEFAULTS[path];
  }

  const canEdit$ = selectCanAdministerHost();
  const identity = { formId: crypto.randomUUID(), sessionId: crypto.randomUUID() };
  const form$ = selectSettingsForm(identity);
  const entries$ = selectSettingsFormEntries(identity);
  const loading = $derived(!$canEdit$ || !$form$?.loaded);
  const values = $derived(
    Object.fromEntries(
      FEATURE_PATHS.map((path) => [
        path,
        coerceValue(path, $form$?.drafts[path] ?? $entries$[path]?.value),
      ]),
    ) as Record<FeaturePath, boolean>,
  );
  // settings.list includes registered defaults even without a stored preference.
  const peerAgentsSupported = $derived($entries$['agentFeatures.peerAgents'] !== undefined);
  const secretRequestsSupported = $derived($entries$['agentFeatures.secretRequests'] !== undefined);
  const secretRequestsAvailable = $derived(
    secretRequestsSupported && values['agentFeatures.hostExec'],
  );
  const crossWorkspaceSearchSupported = $derived(
    $entries$['agentFeatures.crossWorkspaceSearch'] !== undefined,
  );

  function isAvailable(path: FeaturePath): boolean {
    if (path === 'agentFeatures.peerAgents') return peerAgentsSupported;
    if (path === 'agentFeatures.secretRequests') return secretRequestsAvailable;
    if (path === 'agentFeatures.crossWorkspaceSearch') return crossWorkspaceSearchSupported;
    return true;
  }

  const enabled = $derived(
    Object.fromEntries(
      FEATURE_PATHS.map((path) => [path, isAvailable(path) && values[path]]),
    ) as Record<FeaturePath, boolean>,
  );

  // Daemon-provided approximate token cost per toggle (§5.12 `tokenImpact`);
  // absent on older daemons or unannotated entries → no line and no meter.
  const tokenImpacts = $derived(
    Object.fromEntries(FEATURE_PATHS.map((path) => [path, $entries$[path]?.tokenImpact])),
  );
  const tokenBudget = $derived.by(() => {
    let used = 0;
    let total = 0;
    for (const path of FEATURE_PATHS) {
      const tokens = parseTokenImpact(tokenImpacts[path]);
      if (tokens === null) continue;
      total += tokens;
      if (enabled[path]) used += tokens;
    }
    return { used, total };
  });
  const usedPercent = $derived(
    tokenBudget.total > 0 ? Math.round((tokenBudget.used / tokenBudget.total) * 100) : 0,
  );

  // Cheapest features (≤ MIN_LISTED_TOKENS) are left out; the rest list by cost, largest first.
  const MIN_LISTED_TOKENS = 50;
  const listedFeatures = $derived.by(() => {
    const costed = FEATURES.map((feature, index) => ({
      feature,
      index,
      tokens: parseTokenImpact(tokenImpacts[feature.path]),
    }));
    return costed
      .filter(({ tokens }) => tokens === null || tokens > MIN_LISTED_TOKENS)
      .sort((a, b) => (b.tokens ?? -1) - (a.tokens ?? -1) || a.index - b.index)
      .map(({ feature }) => feature);
  });
  const desktopControlListed = $derived(
    listedFeatures.some((feature) => feature.path === 'agentFeatures.desktopControl'),
  );

  // This computer's missing OS grants for desktop control; set only while something is missing.
  const osPermissions$ = selectDesktopOsPermissions();
  const osPermissionsChecking$ = selectDesktopOsPermissionsChecking();
  const osPermissions = $derived($osPermissions$);
  const osPermissionsChecking = $derived($osPermissionsChecking$);
  const requestOsPermissions = () => appStore.dispatch(desktopOsPermissionsRequested());

  const schema = $derived(
    defineSettings({
      sections: [
        {
          id: 'agent-features',
          title: m.settings_section_agentFeatures(),
          description: m.settings_agentFeatures_newSessionsNote(),
          entries: [
            {
              kind: 'custom',
              id: 'agent-features-switches',
              label: m.settings_section_agentFeatures(),
              layout: 'full-width',
            },
            {
              kind: 'custom',
              id: 'desktop-os-permissions',
              label: m.desktop_os_checklist_title(),
              description: osPermissions?.guidance,
              busy: osPermissionsChecking,
              when: () =>
                Boolean(osPermissions) &&
                desktopControlListed &&
                values['agentFeatures.desktopControl'],
            },
          ],
        },
      ],
    }),
  );

  onMount(() => {
    appStore.dispatch(settingsFormOpened(identity, 'agent-features'));
    appStore.dispatch(
      settingsFormLoadRequested({ ...identity, requestId: crypto.randomUUID(), resource: 'load' }),
    );
    return () => appStore.dispatch(settingsFormClosed(identity));
  });

  function handleToggle(path: FeaturePath, checked: boolean) {
    const form = selectSettingsForm.select(appStore.state, identity);
    const entries = selectSettingsFormEntries.select(appStore.state, identity);
    if (
      !selectCanAdministerHost.select(appStore.state) ||
      !form?.loaded ||
      (path === 'agentFeatures.peerAgents' && !entries[path]) ||
      (path === 'agentFeatures.crossWorkspaceSearch' && !entries[path]) ||
      (path === 'agentFeatures.secretRequests' &&
        (!entries[path] ||
          !coerceValue(
            'agentFeatures.hostExec',
            form.drafts['agentFeatures.hostExec'] ?? entries['agentFeatures.hostExec']?.value,
          )))
    )
      return;
    appStore.dispatch(settingsFormDraftChanged(identity, path, checked));
    appStore.dispatch(
      settingsFormSaveRequested({ ...identity, resource: path, requestId: crypto.randomUUID() }, [
        { path, value: checked },
      ]),
    );
    if (path === 'agentFeatures.desktopControl') {
      appStore.dispatch(checked ? desktopOsPermissionsRequested() : desktopOsPermissionsCleared());
    }
  }
</script>

{#snippet featuresControl()}
  {#if tokenBudget.total > 0}
    <div class="space-y-2 border-b border-border pb-4" data-testid="agent-features-token-meter">
      <div class="flex items-baseline justify-between gap-4">
        <span id="agent-features-token-meter-label" class="type-body font-medium text-foreground">
          {m.settings_agentFeatures_tokenMeter_label()}
        </span>
        <span class="type-body text-muted-foreground tabular-nums">
          {m.settings_agentFeatures_tokenMeter_value({
            used: formatInteger(tokenBudget.used),
            total: formatInteger(tokenBudget.total),
          })}
        </span>
      </div>
      <div
        class="h-1.5 w-full overflow-hidden rounded-full bg-accent/50 dark:bg-accent"
        role="meter"
        aria-labelledby="agent-features-token-meter-label"
        aria-valuemin={0}
        aria-valuemax={tokenBudget.total}
        aria-valuenow={tokenBudget.used}
      >
        <div
          class="h-full rounded-full bg-primary transition-[width] duration-spring-moderate ease-spring-moderate motion-reduce:transition-none"
          style:width="{usedPercent}%"
        ></div>
      </div>
    </div>
  {/if}
  <div class="divide-y divide-border" data-testid="agent-features-list">
    {#each listedFeatures as feature (feature.path)}
      {@const needsHostExec =
        feature.path === 'agentFeatures.secretRequests' &&
        secretRequestsSupported &&
        !values['agentFeatures.hostExec']}
      {@const disabled = loading || !isAvailable(feature.path)}
      {@const tokens = parseTokenImpact(tokenImpacts[feature.path])}
      <SettingsFieldRow
        id={feature.path}
        label={feature.label()}
        description={feature.description()}
        info={feature.info?.()}
        featureCode={feature.path}
        searchText={[feature.label(), feature.description(), feature.path].join(' ')}
        status={needsHostExec
          ? m.settings_agentFeatures_secretRequests_needsHostExec_hint()
          : undefined}
        statusTone="subtle"
        {disabled}
        class="group/feature"
      >
        {#snippet control({ labelId })}
          <div class="flex items-center gap-3">
            {#if tokens !== null}
              <span
                class="type-body text-muted-foreground/50 tabular-nums opacity-0 transition-opacity duration-spring-fast ease-spring-fast group-focus-within/feature:opacity-100 group-hover/feature:opacity-100 motion-reduce:transition-none"
              >
                {m.settings_agentFeatures_featureCost({ count: formatInteger(tokens) })}
              </span>
            {/if}
            <Switch
              id="setting-{feature.path}"
              bind:checked={
                () => enabled[feature.path], (checked) => handleToggle(feature.path, checked)
              }
              {disabled}
              ariaLabelledby={labelId}
            />
          </div>
        {/snippet}
      </SettingsFieldRow>
    {/each}
  </div>
{/snippet}

{#snippet osPermissionsControl()}
  {#if osPermissions}
    <div class="flex w-64 max-w-full flex-col items-end gap-2">
      <DesktopOsChecklist checklist={osPermissions.checklist} />
      <Button
        variant="secondary"
        size="xs"
        onclick={requestOsPermissions}
        disabled={osPermissionsChecking}
      >
        {m.desktop_os_settings_checkAgain()}
      </Button>
    </div>
  {/if}
{/snippet}

<SettingsForm
  {schema}
  compact={false}
  custom={defineSettingsCustomControls({
    'agent-features-switches': featuresControl,
    'desktop-os-permissions': osPermissionsControl,
  })}
/>
