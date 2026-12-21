<script lang="ts">
  /**
   * Daemon-wide tool approval default (`agents.permissionPolicy`, PROTOCOL
   * §5.12). Applies on each agent's next turn; a chat's own override wins.
   * Hidden when settings.list has no entry for it (older daemon).
   */
  import { onMount } from 'svelte';
  import { SettingsForm, defineSettings } from '$lib/components/patterns/settings';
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

  const canEdit$ = selectCanAdministerHost();
  const identity = { formId: crypto.randomUUID(), sessionId: crypto.randomUUID() };
  const form$ = selectSettingsForm(identity);
  const entries$ = selectSettingsFormEntries(identity);
  const operation$ = selectSettingsFormOperation(identity, PERMISSION_POLICY_PATH);
  const loading = $derived(!$canEdit$ || !$form$?.loaded);
  // Shown (disabled) until settings.list answers so the section does not pop in after load.
  const supported = $derived(!$form$?.loaded || $entries$[PERMISSION_POLICY_PATH] !== undefined);
  const policy = $derived.by((): PermissionPolicy => {
    const value =
      $form$?.drafts[PERMISSION_POLICY_PATH] ?? $entries$[PERMISSION_POLICY_PATH]?.value;
    return isPermissionPolicy(value) ? value : DEFAULT_PERMISSION_POLICY;
  });
  const saving = $derived($operation$?.status === 'pending');

  onMount(() => {
    appStore.dispatch(settingsFormOpened(identity, 'agent-features'));
    appStore.dispatch(
      settingsFormLoadRequested({ ...identity, requestId: crypto.randomUUID(), resource: 'load' }),
    );
    return () => appStore.dispatch(settingsFormClosed(identity));
  });

  function handleChange(value: string) {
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

  const schema = $derived(
    defineSettings({
      sections: [
        {
          id: 'tool-approvals',
          title: m.settings_section_toolApprovals(),
          description: m.settings_toolApprovals_description(),
          when: () => supported,
          entries: [
            {
              kind: 'select',
              id: PERMISSION_POLICY_PATH,
              label: m.settings_toolApprovals_default_label(),
              disabled: loading || saving,
              busy: saving,
              options: PERMISSION_POLICIES.map((value) => ({
                value,
                label: PERMISSION_POLICY_LABELS[value](),
              })),
              get: () => policy,
              set: handleChange,
            },
          ],
        },
      ],
    }),
  );
</script>

<SettingsForm {schema} compact={false} />
