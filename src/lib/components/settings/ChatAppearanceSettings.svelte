<script lang="ts">
  import ForceSendSteersSettings from './ForceSendSteersSettings.svelte';
  import { SettingsFieldRow } from '$lib/components/patterns/settings';
  import { Switch } from '$lib/components/patterns/settings/custom-controls';
  import { highlightTarget } from '$lib/components/patterns/settings/highlight-target';
  import { m } from '$shared/paraglide/messages.js';
  import {
    selectChatContentWidth,
    selectCondensedConversation,
    selectShowContextUsageInPromptBox,
  } from '$store/renderer/slices/user-preferences/user-preferences-selectors';
  import {
    setChatContentWidth,
    setCondensedConversation,
    setShowContextUsageInPromptBox,
  } from '$store/renderer/slices/user-preferences/user-preferences-slice';
  import { store as appStore } from '$store/renderer/store';

  const chatContentWidth = selectChatContentWidth();
  const showContextUsageInPromptBox = selectShowContextUsageInPromptBox();
  const condensedConversation = selectCondensedConversation();
</script>

<section
  id="condensed-conversation"
  data-highlight-id="condensed-conversation"
  use:highlightTarget
  data-slot="settings-section-body"
  class="px-6 py-4"
>
  <SettingsFieldRow
    id="settings-appearance-condensed-conversation"
    label={m.settings_appearance_condensedConversation_label()}
    description={m.settings_appearance_condensedConversation_description()}
  >
    {#snippet control({ labelId, descriptionId })}
      <Switch
        id="condensed-conversation-switch"
        size="sm"
        checked={$condensedConversation}
        onCheckedChange={(enabled) => appStore.dispatch(setCondensedConversation(enabled))}
        ariaLabelledby={labelId}
        ariaDescribedby={descriptionId}
      />
    {/snippet}
  </SettingsFieldRow>
</section>
<section
  id="chat-content-width"
  data-highlight-id="chat-content-width"
  use:highlightTarget
  data-slot="settings-section-body"
  class="px-6 py-4"
>
  <SettingsFieldRow
    id="settings-appearance-chatContentWidth-label-field"
    label={m.settings_appearance_chatContentWidth_label()}
    description={m.settings_appearance_chatContentWidth_description()}
  >
    <Switch
      id="chat-content-width-switch"
      size="sm"
      class="mb-auto"
      checked={$chatContentWidth === 'full'}
      onCheckedChange={(enabled) =>
        appStore.dispatch(setChatContentWidth(enabled ? 'full' : '800'))}
      ariaLabel={m.settings_appearance_chatContentWidth_label()}
    />
  </SettingsFieldRow>
</section>
<section data-slot="settings-section-body" class="px-6 py-4">
  <SettingsFieldRow
    id="settings-appearance-context-usage-in-prompt-box"
    label={m.settings_appearance_contextUsage_label()}
    description={m.settings_appearance_contextUsage_description()}
  >
    {#snippet control({ labelId, descriptionId })}
      <Switch
        id="context-usage-in-prompt-box-switch"
        size="sm"
        checked={$showContextUsageInPromptBox}
        onCheckedChange={(enabled) => appStore.dispatch(setShowContextUsageInPromptBox(enabled))}
        ariaLabelledby={labelId}
        ariaDescribedby={descriptionId}
      />
    {/snippet}
  </SettingsFieldRow>
</section>
<section
  id="force-send-steers"
  data-highlight-id="force-send-steers"
  use:highlightTarget
  data-slot="settings-section-body"
  class="px-6 py-4"
>
  <ForceSendSteersSettings />
</section>
