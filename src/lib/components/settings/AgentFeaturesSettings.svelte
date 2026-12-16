<script lang="ts">
  import { selectCanAdministerHost } from '$store/renderer/slices/principal/principal-selectors';
  /**
   * Agent Features Settings Component
   *
   * Reads/writes the daemon-owned `agentFeatures.*` settings via
   * settings.list / settings.update (PROTOCOL §5.12), following the
   * WorkspaceApiSettings pattern. One boolean per FEATURES entry, coerced to
   * its FEATURE_DEFAULTS value when the daemon omits it; explicit values win.
   * Peer agents and secret requests require their registered settings.list
   * entry, so an older daemon that omits one keeps that control unavailable.
   * Secret requests also shows off and unavailable, with a hint, while host
   * command execution is off, because the daemon only exposes ws.secret
   * alongside ws.host.exec.
   *
   * Toggles are captured at agent-session creation, so changes apply to
   * newly created sessions only — existing sessions keep the surface they
   * were created with.
   *
   * The PR-monitor toggle carries a companion numeric input directly
   * beneath it for `prMonitor.debounceSeconds` (§6.9, min 10 / max 86400;
   * disabled while the feature is off). `prMonitor.pollSeconds` deliberately
   * gets NO UI — it is config-file only. The peer-agents toggle likewise
   * carries a companion numeric input for `agents.maxTopLevelAgents` (min 1,
   * no max, default 20; the runaway-spawn guard on the peer-spawn path,
   * disabled while the feature is off).
   *
   * `agents.permissionPolicy` (daemon default for tool approvals) renders as
   * its own select section, hidden when settings.list has no entry for it
   * (older daemon). Unlike the feature toggles it applies on each agent's
   * next turn; a chat's own override wins over it.
   */
  import { onMount } from 'svelte';
  import {
    SettingsForm,
    defineSettings,
    defineSettingsCustomControls,
    type SettingEntry,
    type SettingsSectionSchema,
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

  // i18n-ignore (wire setting path, not user-facing text)
  const DEBOUNCE_PATH = 'prMonitor.debounceSeconds';
  // Daemon-side registered bounds for prMonitor.debounceSeconds (§6.9).
  const MIN_DEBOUNCE_SECONDS = 10;
  const MAX_DEBOUNCE_SECONDS = 86400;

  // i18n-ignore (wire setting path, not user-facing text)
  const MAX_AGENTS_PATH = 'agents.maxTopLevelAgents';
  // Daemon-side registered bound for agents.maxTopLevelAgents (min 1, no max).
  const MIN_MAX_TOP_LEVEL_AGENTS = 1;
  const DEFAULT_MAX_TOP_LEVEL_AGENTS = 20;

  // i18n-ignore (wire setting path, not user-facing text)
  const MAX_DELEGATION_DEPTH_PATH = 'agents.maxDelegationDepth';
  const MIN_MAX_DELEGATION_DEPTH = 0;
  const MAX_MAX_DELEGATION_DEPTH = 10;
  const DEFAULT_MAX_DELEGATION_DEPTH = 2;

  // i18n-ignore (wire setting path, not user-facing text)
  const PERMISSION_POLICY_PATH = 'agents.permissionPolicy';
  const PERMISSION_POLICIES = ['interactive', 'allow', 'auto', 'deny'] as const;
  type PermissionPolicy = (typeof PERMISSION_POLICIES)[number];
  // i18n-ignore (wire enum value, not user-facing text)
  const DEFAULT_PERMISSION_POLICY: PermissionPolicy = 'allow';
  const PERMISSION_POLICY_LABELS: Record<PermissionPolicy, () => string> = {
    interactive: m.settings_toolApprovals_interactive_label,
    allow: m.settings_toolApprovals_allow_label,
    auto: m.settings_toolApprovals_auto_label,
    deny: m.settings_toolApprovals_deny_label,
  };
  function isPermissionPolicy(value: unknown): value is PermissionPolicy {
    return typeof value === 'string' && (PERMISSION_POLICIES as readonly string[]).includes(value);
  }

  // Coerce values to daemon defaults; peer-agent support is checked separately.
  function coerceValue(path: FeaturePath, value: unknown): boolean {
    return typeof value === 'boolean' ? value : FEATURE_DEFAULTS[path];
  }

  const canEdit$ = selectCanAdministerHost();
  const identity = { formId: crypto.randomUUID(), sessionId: crypto.randomUUID() };
  const form$ = selectSettingsForm(identity);
  const entries$ = selectSettingsFormEntries(identity);
  const debounceOperation$ = selectSettingsFormOperation(identity, DEBOUNCE_PATH);
  const maxAgentsOperation$ = selectSettingsFormOperation(identity, MAX_AGENTS_PATH);
  const maxDelegationDepthOperation$ = selectSettingsFormOperation(
    identity,
    MAX_DELEGATION_DEPTH_PATH,
  );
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
  let peerAgentsEnabled = $derived(peerAgentsSupported && values['agentFeatures.peerAgents']);
  const secretRequestsSupported = $derived($entries$['agentFeatures.secretRequests'] !== undefined);
  const secretRequestsAvailable = $derived(
    secretRequestsSupported && values['agentFeatures.hostExec'],
  );
  const crossWorkspaceSearchSupported = $derived(
    $entries$['agentFeatures.crossWorkspaceSearch'] !== undefined,
  );
  // Daemon-provided approximate token cost per toggle (§5.12 `tokenImpact`);
  // absent on older daemons or unannotated entries → no line rendered.
  const tokenImpacts = $derived(
    Object.fromEntries(FEATURE_PATHS.map((path) => [path, $entries$[path]?.tokenImpact])),
  );

  // Debounce window (§6.9): persisted seconds + input mirror, min 10.
  const persistedDebounce = $derived(Number($entries$[DEBOUNCE_PATH]?.value ?? 60));
  const editedDebounce = $derived(String($form$?.drafts[DEBOUNCE_PATH] ?? persistedDebounce));
  const debounceSaving = $derived($debounceOperation$?.status === 'pending');

  // Top-level agent cap: persisted count + input mirror, min 1.
  const persistedMaxAgents = $derived(
    Number($entries$[MAX_AGENTS_PATH]?.value ?? DEFAULT_MAX_TOP_LEVEL_AGENTS),
  );
  const editedMaxAgents = $derived(String($form$?.drafts[MAX_AGENTS_PATH] ?? persistedMaxAgents));
  const maxAgentsSaving = $derived($maxAgentsOperation$?.status === 'pending');

  // Sub-agent delegation depth cap: persisted depth + input mirror (0-10);
  // hidden when an older daemon omits the setting.
  const maxDelegationDepthSupported = $derived(
    !$form$?.loaded || $entries$[MAX_DELEGATION_DEPTH_PATH] !== undefined,
  );
  const persistedMaxDelegationDepth = $derived(
    Number($entries$[MAX_DELEGATION_DEPTH_PATH]?.value ?? DEFAULT_MAX_DELEGATION_DEPTH),
  );
  const editedMaxDelegationDepth = $derived(
    String($form$?.drafts[MAX_DELEGATION_DEPTH_PATH] ?? persistedMaxDelegationDepth),
  );
  const maxDelegationDepthSaving = $derived($maxDelegationDepthOperation$?.status === 'pending');

  function parseIntegerInput(raw: string): number {
    if (raw.trim() === '') return Number.NaN;
    return Number(raw);
  }

  // Daemon-wide tool approval default; hidden when the daemon has no entry.
  const permissionPolicyOperation$ = selectSettingsFormOperation(identity, PERMISSION_POLICY_PATH);
  // Shown (disabled) until settings.list answers so the section does not pop in after load.
  const permissionPolicySupported = $derived(
    !$form$?.loaded || $entries$[PERMISSION_POLICY_PATH] !== undefined,
  );
  const permissionPolicy = $derived.by((): PermissionPolicy => {
    const value =
      $form$?.drafts[PERMISSION_POLICY_PATH] ?? $entries$[PERMISSION_POLICY_PATH]?.value;
    return isPermissionPolicy(value) ? value : DEFAULT_PERMISSION_POLICY;
  });
  const permissionPolicySaving = $derived($permissionPolicyOperation$?.status === 'pending');

  // This computer's missing OS grants for desktop control; set only while something is missing.
  const osPermissions$ = selectDesktopOsPermissions();
  const osPermissionsChecking$ = selectDesktopOsPermissionsChecking();
  const osPermissions = $derived($osPermissions$);
  const osPermissionsChecking = $derived($osPermissionsChecking$);
  const requestOsPermissions = () => appStore.dispatch(desktopOsPermissionsRequested());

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

  function handlePermissionPolicyChange(value: string) {
    const form = selectSettingsForm.select(appStore.state, identity);
    const entries = selectSettingsFormEntries.select(appStore.state, identity);
    if (
      !selectCanAdministerHost.select(appStore.state) ||
      !form?.loaded ||
      !entries[PERMISSION_POLICY_PATH] ||
      !isPermissionPolicy(value)
    )
      return;
    appStore.dispatch(settingsFormDraftChanged(identity, PERMISSION_POLICY_PATH, value));
    appStore.dispatch(
      settingsFormSaveRequested(
        { ...identity, resource: PERMISSION_POLICY_PATH, requestId: crypto.randomUUID() },
        [{ path: PERMISSION_POLICY_PATH, value }],
      ),
    );
  }

  function handleDebounceSave() {
    const form = selectSettingsForm.select(appStore.state, identity);
    if (!selectCanAdministerHost.select(appStore.state) || !form?.loaded) return;
    const entries = selectSettingsFormEntries.select(appStore.state, identity);
    const newValue = Number(form.drafts[DEBOUNCE_PATH] ?? entries[DEBOUNCE_PATH]?.value);
    if (
      !Number.isInteger(newValue) ||
      newValue < MIN_DEBOUNCE_SECONDS ||
      newValue > MAX_DEBOUNCE_SECONDS
    ) {
      return; // invalid input, do nothing
    }

    appStore.dispatch(
      settingsFormSaveRequested(
        { ...identity, resource: DEBOUNCE_PATH, requestId: crypto.randomUUID() },
        [{ path: DEBOUNCE_PATH, value: newValue }],
      ),
    );
  }

  function isValidDebounce(value: string): boolean {
    const debounce = Number(value);
    return (
      Number.isInteger(debounce) &&
      debounce >= MIN_DEBOUNCE_SECONDS &&
      debounce <= MAX_DEBOUNCE_SECONDS
    );
  }

  function handleMaxAgentsSave() {
    const form = selectSettingsForm.select(appStore.state, identity);
    const entries = selectSettingsFormEntries.select(appStore.state, identity);
    if (
      !selectCanAdministerHost.select(appStore.state) ||
      !form?.loaded ||
      !entries['agentFeatures.peerAgents'] ||
      !coerceValue(
        'agentFeatures.peerAgents',
        form.drafts['agentFeatures.peerAgents'] ?? entries['agentFeatures.peerAgents'].value,
      )
    )
      return;
    const newValue = Number(form.drafts[MAX_AGENTS_PATH] ?? entries[MAX_AGENTS_PATH]?.value);
    if (!Number.isInteger(newValue) || newValue < MIN_MAX_TOP_LEVEL_AGENTS) {
      return; // invalid input, do nothing
    }

    appStore.dispatch(
      settingsFormSaveRequested(
        { ...identity, resource: MAX_AGENTS_PATH, requestId: crypto.randomUUID() },
        [{ path: MAX_AGENTS_PATH, value: newValue }],
      ),
    );
  }

  function handleMaxDelegationDepthSave() {
    const form = selectSettingsForm.select(appStore.state, identity);
    const entries = selectSettingsFormEntries.select(appStore.state, identity);
    if (
      !selectCanAdministerHost.select(appStore.state) ||
      !form?.loaded ||
      !entries[MAX_DELEGATION_DEPTH_PATH]
    )
      return;
    const newValue = parseIntegerInput(
      String(
        form.drafts[MAX_DELEGATION_DEPTH_PATH] ?? entries[MAX_DELEGATION_DEPTH_PATH].value ?? '',
      ),
    );
    if (
      !Number.isInteger(newValue) ||
      newValue < MIN_MAX_DELEGATION_DEPTH ||
      newValue > MAX_MAX_DELEGATION_DEPTH
    ) {
      return;
    }

    appStore.dispatch(
      settingsFormSaveRequested(
        { ...identity, resource: MAX_DELEGATION_DEPTH_PATH, requestId: crypto.randomUUID() },
        [{ path: MAX_DELEGATION_DEPTH_PATH, value: newValue }],
      ),
    );
  }

  const schema = $derived.by(() => {
    const entries: SettingEntry[] = [];
    for (const feature of FEATURES) {
      const currentValue =
        feature.path === 'agentFeatures.peerAgents'
          ? peerAgentsEnabled
          : feature.path === 'agentFeatures.secretRequests'
            ? secretRequestsAvailable && values[feature.path]
            : feature.path === 'agentFeatures.crossWorkspaceSearch'
              ? crossWorkspaceSearchSupported && values[feature.path]
              : values[feature.path];
      const needsHostExec =
        feature.path === 'agentFeatures.secretRequests' &&
        secretRequestsSupported &&
        !values['agentFeatures.hostExec'];
      entries.push({
        kind: 'switch',
        id: feature.path,
        label: feature.label(),
        description: feature.description(),
        info: feature.info?.(),
        featureCode: feature.path,
        disabled:
          loading ||
          (feature.path === 'agentFeatures.peerAgents' && !peerAgentsSupported) ||
          (feature.path === 'agentFeatures.secretRequests' && !secretRequestsAvailable) ||
          (feature.path === 'agentFeatures.crossWorkspaceSearch' && !crossWorkspaceSearchSupported),
        status: needsHostExec
          ? m.settings_agentFeatures_secretRequests_needsHostExec_hint()
          : // i18n-ignore (daemon-provided wire text, PROTOCOL §5.12 tokenImpact)
            tokenImpacts[feature.path],
        statusTone: 'subtle',
        get: () => currentValue,
        set: (checked: boolean) => handleToggle(feature.path, checked),
      });
      if (
        feature.path === 'agentFeatures.desktopControl' &&
        osPermissions &&
        values['agentFeatures.desktopControl']
      ) {
        entries.push({
          kind: 'custom',
          id: 'desktop-os-permissions',
          label: m.desktop_os_checklist_title(),
          description: osPermissions.guidance,
          busy: osPermissionsChecking,
        });
      }
      if (feature.path === 'agentFeatures.prMonitor') {
        entries.push({
          kind: 'custom',
          id: 'pr-monitor-debounce',
          label: m.settings_agentFeatures_prMonitorDebounce_label(),
          disabled: loading || debounceSaving || !values['agentFeatures.prMonitor'],
          busy: debounceSaving,
        });
      }
      if (feature.path === 'agentFeatures.peerAgents') {
        entries.push({
          kind: 'custom',
          id: 'max-top-level-agents',
          label: m.settings_agentFeatures_maxTopLevelAgents_label(),
          disabled: loading || maxAgentsSaving || !peerAgentsEnabled,
          busy: maxAgentsSaving,
        });
      }
    }
    const sections: SettingsSectionSchema[] = [];
    if (permissionPolicySupported) {
      sections.push({
        id: 'tool-approvals',
        title: m.settings_section_toolApprovals(),
        description: m.settings_toolApprovals_description(),
        entries: [
          {
            kind: 'select',
            id: PERMISSION_POLICY_PATH,
            label: m.settings_toolApprovals_default_label(),
            disabled: loading || permissionPolicySaving,
            busy: permissionPolicySaving,
            options: PERMISSION_POLICIES.map((value) => ({
              value,
              label: PERMISSION_POLICY_LABELS[value](),
            })),
            get: () => permissionPolicy,
            set: handlePermissionPolicyChange,
          },
        ],
      });
    }
    if (maxDelegationDepthSupported) {
      sections.push({
        id: 'delegation',
        title: m.settings_section_delegation(),
        description: m.settings_delegation_description(),
        entries: [
          {
            kind: 'custom',
            id: 'max-delegation-depth',
            label: m.settings_delegation_maxDepth_label(),
            disabled: loading || maxDelegationDepthSaving,
            busy: maxDelegationDepthSaving,
          },
        ],
      });
    }
    return defineSettings({
      sections: [
        ...sections,
        {
          id: 'agent-features',
          title: m.settings_section_agentFeatures(),
          description: m.settings_agentFeatures_newSessionsNote(),
          entries,
        },
      ],
    });
  });
</script>

{#snippet debounceControl()}
  {@const valid = isValidDebounce(editedDebounce)}
  <div class="flex flex-col items-end gap-1">
    <div class="flex items-center gap-2">
      <Input
        type="number"
        min={MIN_DEBOUNCE_SECONDS}
        max={MAX_DEBOUNCE_SECONDS}
        value={editedDebounce}
        oninput={(event) =>
          appStore.dispatch(
            settingsFormDraftChanged(identity, DEBOUNCE_PATH, event.currentTarget.value),
          )}
        disabled={loading || debounceSaving || !values['agentFeatures.prMonitor']}
        aria-label={m.settings_agentFeatures_prMonitorDebounce_ariaLabel()}
        class="w-24"
      />
      {#if Number(editedDebounce) !== persistedDebounce}
        <Button
          variant="secondary"
          size="xs"
          onclick={handleDebounceSave}
          disabled={loading || debounceSaving || !valid || !values['agentFeatures.prMonitor']}
        >
          {debounceSaving
            ? m.settings_agentFeatures_prMonitorDebounce_saving()
            : m.settings_agentFeatures_prMonitorDebounce_save()}
        </Button>
      {/if}
    </div>
    {#if !valid}<p class="type-caption text-warning-ink">
        {m.settings_agentFeatures_prMonitorDebounce_invalid()}
      </p>{/if}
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

{#snippet maxAgentsControl()}
  <!-- i18n-ignore (template expression, not user-facing text) -->
  {@const maxAgentsNum = Number(editedMaxAgents)}
  <!-- i18n-ignore (template expression, not user-facing text) -->
  {@const valid = Number.isInteger(maxAgentsNum) && maxAgentsNum >= MIN_MAX_TOP_LEVEL_AGENTS}
  <div class="flex flex-col items-end gap-1">
    <div class="flex items-center gap-2">
      <Input
        type="number"
        min={MIN_MAX_TOP_LEVEL_AGENTS}
        value={editedMaxAgents}
        oninput={(event) =>
          appStore.dispatch(
            settingsFormDraftChanged(identity, MAX_AGENTS_PATH, event.currentTarget.value),
          )}
        disabled={loading || maxAgentsSaving || !peerAgentsEnabled}
        aria-label={m.settings_agentFeatures_maxTopLevelAgents_ariaLabel()}
        class="w-24"
      />
      {#if Number(editedMaxAgents) !== persistedMaxAgents}
        <Button
          variant="secondary"
          size="xs"
          onclick={handleMaxAgentsSave}
          disabled={loading || maxAgentsSaving || !valid || !peerAgentsEnabled}
        >
          {maxAgentsSaving
            ? m.settings_agentFeatures_maxTopLevelAgents_saving()
            : m.settings_agentFeatures_maxTopLevelAgents_save()}
        </Button>
      {/if}
    </div>
    {#if !valid}<p class="type-caption text-warning-ink">
        {m.settings_agentFeatures_maxTopLevelAgents_invalid()}
      </p>{/if}
  </div>
{/snippet}

{#snippet maxDelegationDepthControl()}
  <!-- i18n-ignore (template expression, not user-facing text) -->
  {@const parsedDepth = parseIntegerInput(editedMaxDelegationDepth)}
  <!-- i18n-ignore (template expression, not user-facing text) -->
  {@const valid =
    Number.isInteger(parsedDepth) &&
    parsedDepth >= MIN_MAX_DELEGATION_DEPTH &&
    parsedDepth <= MAX_MAX_DELEGATION_DEPTH}
  <div class="flex flex-col items-end gap-1">
    <div class="flex items-center gap-2">
      <Input
        type="number"
        min={MIN_MAX_DELEGATION_DEPTH}
        max={MAX_MAX_DELEGATION_DEPTH}
        value={editedMaxDelegationDepth}
        oninput={(event) =>
          appStore.dispatch(
            settingsFormDraftChanged(
              identity,
              MAX_DELEGATION_DEPTH_PATH,
              event.currentTarget.value,
            ),
          )}
        disabled={loading || maxDelegationDepthSaving}
        aria-label={m.settings_delegation_maxDepth_ariaLabel()}
        class="w-24"
      />
      {#if parsedDepth !== persistedMaxDelegationDepth}
        <Button
          variant="secondary"
          size="xs"
          onclick={handleMaxDelegationDepthSave}
          disabled={loading || maxDelegationDepthSaving || !valid}
        >
          {maxDelegationDepthSaving
            ? m.settings_delegation_maxDepth_saving()
            : m.settings_delegation_maxDepth_save()}
        </Button>
      {/if}
    </div>
    {#if !valid}<p class="type-caption text-warning-ink">
        {m.settings_delegation_maxDepth_invalid()}
      </p>{/if}
  </div>
{/snippet}

<SettingsForm
  {schema}
  compact={false}
  custom={defineSettingsCustomControls({
    'pr-monitor-debounce': debounceControl,
    'max-top-level-agents': maxAgentsControl,
    'max-delegation-depth': maxDelegationDepthControl,
    'desktop-os-permissions': osPermissionsControl,
  })}
/>
