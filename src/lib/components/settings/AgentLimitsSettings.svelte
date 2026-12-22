<script lang="ts">
  /**
   * Numeric agent limits (PROTOCOL §5.12 / §6.9): `prMonitor.debounceSeconds`
   * (10–86400), `agents.maxTopLevelAgents` (min 1, the runaway-spawn guard)
   * and `agents.maxDelegationDepth` (0–10; hidden when an older daemon omits
   * it). `prMonitor.pollSeconds` deliberately gets no UI — it is config-file
   * only.
   */
  import { onMount } from 'svelte';
  import {
    SettingsForm,
    defineSettings,
    defineSettingsCustomControls,
    type SettingsControlContext,
  } from '$lib/components/patterns/settings';
  import { Button, Input } from '$lib/components/patterns/settings/custom-controls';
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
    selectSettingsFormOperation,
  } from '$store/renderer/slices/settings-events/settings-events-selectors';
  import { selectCanAdministerHost } from '$store/renderer/slices/principal/principal-selectors';
  import { m } from '$shared/paraglide/messages.js';

  interface Limit {
    id: string;
    path: string;
    min: number;
    max?: number;
    fallback: number;
    optional?: boolean;
    label: () => string;
    description?: () => string;
    ariaLabel: () => string;
    invalid: () => string;
  }

  // i18n-ignore (wire setting paths, not user-facing text)
  const LIMITS: Limit[] = [
    {
      id: 'pr-monitor-debounce',
      path: 'prMonitor.debounceSeconds',
      min: 10,
      max: 86400,
      fallback: 60,
      label: () => m.settings_agentLimits_prMonitorDebounce_label(),
      ariaLabel: () => m.settings_agentFeatures_prMonitorDebounce_ariaLabel(),
      invalid: () => m.settings_agentFeatures_prMonitorDebounce_invalid(),
    },
    {
      id: 'max-top-level-agents',
      path: 'agents.maxTopLevelAgents',
      min: 1,
      fallback: 20,
      label: () => m.settings_agentFeatures_maxTopLevelAgents_label(),
      ariaLabel: () => m.settings_agentFeatures_maxTopLevelAgents_ariaLabel(),
      invalid: () => m.settings_agentFeatures_maxTopLevelAgents_invalid(),
    },
    {
      id: 'max-delegation-depth',
      path: 'agents.maxDelegationDepth',
      min: 0,
      max: 10,
      fallback: 2,
      optional: true,
      label: () => m.settings_delegation_maxDepth_label(),
      description: () => m.settings_delegation_description(),
      ariaLabel: () => m.settings_delegation_maxDepth_ariaLabel(),
      invalid: () => m.settings_delegation_maxDepth_invalid(),
    },
  ];

  const canEdit$ = selectCanAdministerHost();
  const identity = { formId: crypto.randomUUID(), sessionId: crypto.randomUUID() };
  const form$ = selectSettingsForm(identity);
  const entries$ = selectSettingsFormEntries(identity);
  const debounceOperation$ = selectSettingsFormOperation(identity, LIMITS[0].path);
  const maxAgentsOperation$ = selectSettingsFormOperation(identity, LIMITS[1].path);
  const delegationOperation$ = selectSettingsFormOperation(identity, LIMITS[2].path);
  const saving = $derived<Record<string, boolean>>({
    [LIMITS[0].path]: $debounceOperation$?.status === 'pending',
    [LIMITS[1].path]: $maxAgentsOperation$?.status === 'pending',
    [LIMITS[2].path]: $delegationOperation$?.status === 'pending',
  });
  const loading = $derived(!$canEdit$ || !$form$?.loaded);

  onMount(() => {
    appStore.dispatch(settingsFormOpened(identity, 'agent-features'));
    appStore.dispatch(
      settingsFormLoadRequested({ ...identity, requestId: crypto.randomUUID(), resource: 'load' }),
    );
    return () => appStore.dispatch(settingsFormClosed(identity));
  });

  function parseInteger(raw: unknown): number {
    const text = String(raw ?? '');
    return text.trim() === '' ? Number.NaN : Number(text);
  }

  function isValid(limit: Limit, value: number): boolean {
    return (
      Number.isInteger(value) &&
      value >= limit.min &&
      (limit.max === undefined || value <= limit.max)
    );
  }

  function persisted(limit: Limit): number {
    return Number($entries$[limit.path]?.value ?? limit.fallback);
  }

  function edited(limit: Limit): string {
    return String($form$?.drafts[limit.path] ?? persisted(limit));
  }

  function save(limit: Limit) {
    const form = selectSettingsForm.select(appStore.state, identity);
    const entries = selectSettingsFormEntries.select(appStore.state, identity);
    if (!selectCanAdministerHost.select(appStore.state) || !form?.loaded) return;
    if (limit.optional && !entries[limit.path]) return;
    const value = parseInteger(form.drafts[limit.path] ?? entries[limit.path]?.value);
    if (!isValid(limit, value)) return;
    appStore.dispatch(
      settingsFormSaveRequested(
        { ...identity, resource: limit.path, requestId: crypto.randomUUID() },
        [{ path: limit.path, value }],
      ),
    );
  }

  const visibleLimits = $derived(
    LIMITS.filter(
      (limit) => !limit.optional || !$form$?.loaded || $entries$[limit.path] !== undefined,
    ),
  );

  const schema = $derived(
    defineSettings({
      sections: [
        {
          id: 'agent-limits',
          title: m.settings_section_agentLimits(),
          entries: visibleLimits.map((limit) => ({
            kind: 'custom' as const,
            id: limit.id,
            label: limit.label(),
            description: limit.description?.(),
            disabled: loading || saving[limit.path],
            busy: saving[limit.path],
          })),
        },
      ],
    }),
  );
</script>

{#snippet limitControl({ entry }: SettingsControlContext)}
  {@const limit = LIMITS.find((candidate) => candidate.id === entry.id)!}
  {@const busy = saving[limit.path]}
  {@const draft = edited(limit)}
  {@const value = parseInteger(draft)}
  {@const valid = isValid(limit, value)}
  <div class="flex flex-col items-end gap-1">
    <div class="flex items-center gap-2">
      <Input
        type="number"
        min={limit.min}
        max={limit.max}
        value={draft}
        oninput={(event) =>
          appStore.dispatch(
            settingsFormDraftChanged(identity, limit.path, event.currentTarget.value),
          )}
        disabled={loading || busy}
        aria-label={limit.ariaLabel()}
        class="w-24"
      />
      {#if value !== persisted(limit)}
        <Button
          variant="secondary"
          size="xs"
          onclick={() => save(limit)}
          disabled={loading || busy || !valid}
        >
          {busy
            ? m.settings_agentFeatures_maxTopLevelAgents_saving()
            : m.settings_agentFeatures_maxTopLevelAgents_save()}
        </Button>
      {/if}
    </div>
    {#if !valid}<p class="type-caption text-warning-ink">{limit.invalid()}</p>{/if}
  </div>
{/snippet}

<SettingsForm
  {schema}
  compact={false}
  custom={defineSettingsCustomControls(
    Object.fromEntries(LIMITS.map((limit) => [limit.id, limitControl])),
  )}
/>
