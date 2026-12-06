<script lang="ts">
  import LinkDefaultActionRow from './LinkDefaultActionRow.svelte';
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
</script>

<LinkDefaultActionRow
  id="terminal-link-default-action"
  label={m.settings_terminalLinks_defaultAction_label()}
  description={m.settings_terminalLinks_defaultAction_description()}
  value={$defaultAction}
  {options}
  onchange={(value) => appStore.dispatch(setTerminalLinkDefaultAction(value))}
/>
