<script lang="ts">
  import { SettingsForm, defineSettings } from '$lib/components/patterns/settings';
  import { m } from '$shared/paraglide/messages.js';
  import { selectForceSendSteers } from '$store/renderer/slices/user-preferences/user-preferences-selectors';
  import { setForceSendSteers } from '$store/renderer/slices/user-preferences/user-preferences-slice';
  import { store as appStore } from '$store/renderer/store';
  import { effectiveShortcutReadable } from '$lib/utils/effective-shortcuts';
  import { formatShortcut } from '$lib/utils/shortcuts';

  const forceSendSteers = selectForceSendSteers();
  // Name the user's actual force-send chord (Ctrl+Enter off macOS, or a rebinding).
  const forceSendShortcut = effectiveShortcutReadable('chat.force-send');
  const label = $derived(
    m.settings_chat_forceSendSteers_label({ shortcut: formatShortcut($forceSendShortcut) }),
  );
  const schema = $derived(
    defineSettings({
      sections: [
        {
          id: 'force-send-steers',
          title: label,
          entries: [
            {
              kind: 'switch',
              id: 'force-send-steers-switch',
              size: 'sm',
              label: label,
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
