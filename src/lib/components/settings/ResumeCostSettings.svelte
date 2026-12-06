<script lang="ts">
  /**
   * Resume cost settings (PROTOCOL `methods/settings.md`, `agentCompact: 1`):
   * the resume prompt switch and threshold, and idle auto-compaction (off by
   * default) and its threshold. Daemon-owned `agents.*` keys read through
   * settings.list / settings.update; the section shows only when the daemon
   * lists them. Thresholds are edited in thousands of tokens.
   */
  import { onMount } from 'svelte';
  import { SettingsForm, defineSettings } from '$lib/components/patterns/settings';
  import { m } from '$shared/paraglide/messages.js';
  import { selectCanAdministerHost } from '$store/renderer/slices/principal/principal-selectors';
  import {
    settingsFormClosed,
    settingsFormDraftChanged,
    settingsFormLoadRequested,
    settingsFormOpened,
    settingsFormSaveRequested,
  } from '$store/renderer/slices/settings-events/settings-events-slice';
  import {
    selectSettingsForm,
    selectSettingsFormEntries,
  } from '$store/renderer/slices/settings-events/settings-events-selectors';
  import type { SettingsFormValue } from '$store/renderer/slices/settings-events/settings-events-types';
  import { store as appStore } from '$store/renderer/store';

  // i18n-ignore (wire setting paths, not user-facing text)
  const PROMPT_ENABLED = 'agents.resumePromptEnabled';
  // i18n-ignore (wire setting path)
  const PROMPT_THRESHOLD = 'agents.resumePromptThresholdTokens';
  // i18n-ignore (wire setting path)
  const AUTO_ENABLED = 'agents.autoCompactEnabled';
  // i18n-ignore (wire setting path)
  const AUTO_THRESHOLD = 'agents.autoCompactThresholdTokens';
  // Registered bounds (tokens) and the default, shown in thousands.
  const MIN_K = 10;
  const MAX_K = 10_000;
  const DEFAULT_TOKENS = 200_000;

  const canEdit$ = selectCanAdministerHost();
  const identity = { formId: crypto.randomUUID(), sessionId: crypto.randomUUID() };
  const form$ = selectSettingsForm(identity);
  const entries$ = selectSettingsFormEntries(identity);

  onMount(() => {
    appStore.dispatch(settingsFormOpened(identity, 'agent-features'));
    appStore.dispatch(
      settingsFormLoadRequested({ ...identity, requestId: crypto.randomUUID(), resource: 'load' }),
    );
    return () => appStore.dispatch(settingsFormClosed(identity));
  });

  function value(path: string): unknown {
    const drafts = $form$?.drafts ?? {};
    return path in drafts ? drafts[path] : $entries$[path]?.value;
  }

  // Older daemons (no `agentCompact`) list none of these keys.
  const supported = $derived(!!$form$?.loaded && $entries$[PROMPT_ENABLED] !== undefined);
  const disabled = $derived(!$canEdit$ || !$form$?.loaded);
  const promptEnabled = $derived(value(PROMPT_ENABLED) !== false);
  const autoEnabled = $derived(value(AUTO_ENABLED) === true);
  const thousands = (path: string) => {
    const tokens = value(path);
    return Math.round((typeof tokens === 'number' ? tokens : DEFAULT_TOKENS) / 1_000);
  };

  function save(path: string, next: SettingsFormValue) {
    if (!selectCanAdministerHost.select(appStore.state)) return;
    if (!selectSettingsForm.select(appStore.state, identity)?.loaded) return;
    appStore.dispatch(settingsFormDraftChanged(identity, path, next));
    appStore.dispatch(
      settingsFormSaveRequested({ ...identity, requestId: crypto.randomUUID(), resource: path }, [
        { path, value: next },
      ]),
    );
  }

  function saveThreshold(path: string, k: number) {
    if (Number.isFinite(k) && k >= MIN_K && k <= MAX_K) save(path, Math.round(k) * 1_000);
  }

  const schema = $derived(
    defineSettings({
      sections: supported
        ? [
            {
              id: 'resume-cost',
              title: m.settings_section_resumeCost(),
              description: m.settings_resumeCost_description(),
              entries: [
                {
                  kind: 'switch',
                  id: PROMPT_ENABLED,
                  label: m.settings_resumeCost_prompt_label(),
                  description: m.settings_resumeCost_prompt_description(),
                  disabled,
                  get: () => promptEnabled,
                  set: (checked: boolean) => save(PROMPT_ENABLED, checked),
                },
                {
                  kind: 'number',
                  id: PROMPT_THRESHOLD,
                  label: m.settings_resumeCost_promptThreshold_label(),
                  description: m.settings_resumeCost_promptThreshold_description(),
                  min: MIN_K,
                  max: MAX_K,
                  step: 10,
                  disabled: disabled || !promptEnabled,
                  get: () => thousands(PROMPT_THRESHOLD),
                  set: (k: number) => saveThreshold(PROMPT_THRESHOLD, k),
                },
                {
                  kind: 'switch',
                  id: AUTO_ENABLED,
                  label: m.settings_resumeCost_autoCompact_label(),
                  description: m.settings_resumeCost_autoCompact_description(),
                  disabled,
                  get: () => autoEnabled,
                  set: (checked: boolean) => save(AUTO_ENABLED, checked),
                },
                {
                  kind: 'number',
                  id: AUTO_THRESHOLD,
                  label: m.settings_resumeCost_autoCompactThreshold_label(),
                  description: m.settings_resumeCost_autoCompactThreshold_description(),
                  min: MIN_K,
                  max: MAX_K,
                  step: 10,
                  disabled: disabled || !autoEnabled,
                  get: () => thousands(AUTO_THRESHOLD),
                  set: (k: number) => saveThreshold(AUTO_THRESHOLD, k),
                },
              ],
            },
          ]
        : [],
    }),
  );
</script>

{#if supported}
  <SettingsForm {schema} compact={false} />
{/if}
