<script lang="ts">
  import { SettingsForm, defineSettings } from '$lib/components/patterns/settings';
  import { m } from '$shared/paraglide/messages.js';
  import { selectForceSendSteers } from '$store/renderer/slices/user-preferences/user-preferences-selectors';
  import { setForceSendSteers } from '$store/renderer/slices/user-preferences/user-preferences-slice';
  import { store as appStore } from '$store/renderer/store';

  const forceSendSteers = selectForceSendSteers();
  const schema = $derived(
    defineSettings({
      sections: [
        {
          id: 'force-send-steers',
          title: m.settings_chat_forceSendSteers_label(),
          entries: [
            {
              kind: 'switch',
              id: 'force-send-steers-switch',
              size: 'sm',
              label: m.settings_chat_forceSendSteers_label(),
              description: m.settings_chat_forceSendSteers_description(),
              info: m.settings_chat_forceSendSteers_info(),
              get: () => $forceSendSteers,
              set: (enabled) => {
                appStore.dispatch(setForceSendSteers(enabled));
              },
            },
          ],
        },
      ],
    }),
  );
</script>

<SettingsForm {schema} embedded compact={false} />
