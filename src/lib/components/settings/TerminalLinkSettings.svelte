<script lang="ts">
  import { SettingsFieldRow } from '$lib/components/patterns/settings';
  import { Select } from '$lib/components/patterns/settings/custom-controls';
  import { m } from '$shared/paraglide/messages.js';
  import type { TerminalLinkDefaultAction } from '$shared/utils/link-helpers';
  import { selectTerminalLinkDefaultAction } from '$store/renderer/slices/user-preferences/user-preferences-selectors';
  import { setTerminalLinkDefaultAction } from '$store/renderer/slices/user-preferences/user-preferences-slice';
  import { store as appStore } from '$store/renderer/store';

  const defaultAction = selectTerminalLinkDefaultAction();
  const options: { value: TerminalLinkDefaultAction; label: string }[] = $derived([
    { value: 'show-choices', label: m.settings_githubLinks_showChoices_option() },
    { value: 'open-in-browser', label: m.settings_githubLinks_openInBrowser_option() },
    { value: 'open-in-app', label: m.settings_githubLinks_openInApp_option() },
    { value: 'copy-link', label: m.settings_githubLinks_copyLink_option() },
  ]);
  const selectedLabel = $derived(
    options.find((option) => option.value === $defaultAction)?.label ?? $defaultAction,
  );

  function handleChange(value: string) {
    appStore.dispatch(setTerminalLinkDefaultAction(value as TerminalLinkDefaultAction));
  }
</script>

<SettingsFieldRow
  id="terminal-link-default-action"
  label={m.settings_terminalLinks_defaultAction_label()}
  description={m.settings_terminalLinks_defaultAction_description()}
>
  {#snippet control({ labelId, descriptionId })}
    <div class="w-[180px] flex-shrink-0">
      <Select.Root value={$defaultAction} onchange={handleChange}>
        <Select.Trigger aria-labelledby={labelId} aria-describedby={descriptionId}
          ><span class="truncate">{selectedLabel}</span></Select.Trigger
        >
        <Select.Content portal class="w-[180px]">
          {#each options as option (option.value)}
            <Select.Item value={option.value}>{option.label}</Select.Item>
          {/each}
        </Select.Content>
      </Select.Root>
    </div>
  {/snippet}
</SettingsFieldRow>
