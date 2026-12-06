<script lang="ts">
  import LinkDefaultActionRow from './LinkDefaultActionRow.svelte';
  import { m } from '$shared/paraglide/messages.js';
  import type { GithubLinkDefaultAction } from '$shared/utils/link-helpers';
  import { selectGithubLinkDefaultAction } from '$store/renderer/slices/user-preferences/user-preferences-selectors';
  import { setGithubLinkDefaultAction } from '$store/renderer/slices/user-preferences/user-preferences-slice';
  import { store as appStore } from '$store/renderer/store';

  const defaultAction = selectGithubLinkDefaultAction();
  const options: { value: GithubLinkDefaultAction; label: string }[] = $derived([
    { value: 'show-choices', label: m.settings_githubLinks_showChoices_option() },
    { value: 'open-in-browser', label: m.settings_githubLinks_openInBrowser_option() },
    { value: 'open-in-app', label: m.settings_githubLinks_openInApp_option() },
    { value: 'copy-link', label: m.settings_githubLinks_copyLink_option() },
    { value: 'start-workspace', label: m.settings_githubLinks_startWorkspace_option() },
  ]);
</script>

<LinkDefaultActionRow
  id="github-link-default-action"
  label={m.settings_githubLinks_issuesAndPrs_label()}
  description={m.settings_githubLinks_defaultAction_description()}
  value={$defaultAction}
  {options}
  onchange={(value) => appStore.dispatch(setGithubLinkDefaultAction(value))}
/>
