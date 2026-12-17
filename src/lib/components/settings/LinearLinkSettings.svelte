<script lang="ts">
  import LinkDefaultActionRow from './LinkDefaultActionRow.svelte';
  import { m } from '$shared/paraglide/messages.js';
  import type { LinearLinkDefaultAction } from '$shared/utils/link-helpers';
  import { selectLinearLinkDefaultAction } from '$store/renderer/slices/user-preferences/user-preferences-selectors';
  import { setLinearLinkDefaultAction } from '$store/renderer/slices/user-preferences/user-preferences-slice';
  import { store as appStore } from '$store/renderer/store';

  const defaultAction = selectLinearLinkDefaultAction();
  const options: { value: LinearLinkDefaultAction; label: string }[] = $derived([
    { value: 'show-choices', label: m.settings_githubLinks_showChoices_option() },
    { value: 'open-in-browser', label: m.settings_githubLinks_openInBrowser_option() },
    { value: 'open-in-app', label: m.settings_githubLinks_openInApp_option() },
    { value: 'copy-link', label: m.settings_githubLinks_copyLink_option() },
    { value: 'start-workspace', label: m.settings_githubLinks_startWorkspace_option() },
  ]);
</script>

<LinkDefaultActionRow
  id="linear-link-default-action"
  label={m.settings_linearLinks_issues_label()}
  description={m.settings_linearLinks_defaultAction_description()}
  value={$defaultAction}
  {options}
  onchange={(value) => appStore.dispatch(setLinearLinkDefaultAction(value))}
/>
