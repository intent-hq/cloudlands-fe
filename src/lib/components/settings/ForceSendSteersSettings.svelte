<script lang="ts">
  import { highlightTarget } from '$lib/components/ui/highlight/highlight-target';
  import { SettingsForm, defineSettings } from '$lib/components/patterns/settings';
  import { m } from '$shared/paraglide/messages.js';
  import {
    selectSteerByDefault,
    selectForceSendSteers,
  } from '$store/renderer/slices/user-preferences/user-preferences-selectors';
  import {
    setSteerByDefault,
    setForceSendSteers,
  } from '$store/renderer/slices/user-preferences/user-preferences-slice';
  import { store as appStore } from '$store/renderer/store';
  import { effectiveShortcutReadable } from '$lib/utils/effective-shortcuts';
  import { formatShortcut } from '$lib/utils/shortcuts';

  const steerFirst = selectSteerByDefault();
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
          title: m.settings_chat_steerFirst_label(),
          entries: [
            {
              kind: 'switch',
              id: 'steer-first',
              size: 'sm',
              label: m.settings_chat_steerFirst_label(),
              description: m.settings_chat_steerFirst_description({
                shortcut: formatShortcut($forceSendShortcut),
              }),
              get: () => $steerFirst,
              set: (enabled) => {
                appStore.dispatch(setSteerByDefault(enabled));
              },
            },
            ...($steerFirst
              ? []
              : [
                  {
                    kind: 'switch' as const,
                    id: 'force-send-steers-switch',
                    size: 'sm' as const,
                    label: label,
                    description: m.settings_chat_forceSendSteers_description(),
                    info: m.settings_chat_forceSendSteers_info(),
                    get: () => $forceSendSteers,
                    set: (enabled: boolean) => {
                      appStore.dispatch(setForceSendSteers(enabled));
                    },
                  },
                ]),
          ],
        },
      ],
    }),
  );
</script>

<section id="chat" data-highlight-id="chat" use:highlightTarget>
  <h2 class="type-title mb-3 text-foreground">{m.ui_shortcuts_chatCategory_title()}</h2>
  <div data-slot="settings-section-body" class="rounded-xl bg-card px-6 py-4">
    <SettingsForm {schema} embedded compact={false} />
  </div>
</section>
