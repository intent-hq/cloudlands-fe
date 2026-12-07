<script lang="ts">
  import { SettingsFieldRow } from '$lib/components/patterns/settings';
  import { Switch } from '$lib/components/patterns/settings/custom-controls';
  import { highlightTarget } from '$lib/components/patterns/settings/highlight-target';
  import { m } from '$shared/paraglide/messages.js';
  import {
    selectChatContentWidth,
    selectCollapseToolRuns,
    selectCollapseIntermediateOutput,
    selectCondensedConversation,
    selectShowContextUsageInPromptBox,
  } from '$store/renderer/slices/user-preferences/user-preferences-selectors';
  import {
    setChatContentWidth,
    setCollapseToolRuns,
    setCollapseIntermediateOutput,
    setShowContextUsageInPromptBox,
  } from '$store/renderer/slices/user-preferences/user-preferences-slice';
  import { store as appStore } from '$store/renderer/store';

  const chatContentWidth = selectChatContentWidth();
  const collapseToolRuns = selectCollapseToolRuns();
  const collapseIntermediateOutput = selectCollapseIntermediateOutput();
  const condensedConversation = selectCondensedConversation();
  const showContextUsageInPromptBox = selectShowContextUsageInPromptBox();
</script>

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
  id="collapse-tool-runs"
  data-highlight-id="collapse-tool-runs"
  use:highlightTarget
  data-slot="settings-section-body"
  class="px-6 py-4"
>
  <SettingsFieldRow
    id="settings-appearance-collapseToolRuns-label-field"
    label={m.settings_appearance_collapseToolRuns_label()}
    description={m.settings_appearance_collapseToolRuns_description()}
  >
    <Switch
      id="collapse-tool-runs-switch"
      size="sm"
      class="mb-auto"
      checked={$collapseToolRuns}
      disabled={$condensedConversation}
      onCheckedChange={(enabled) => appStore.dispatch(setCollapseToolRuns(enabled))}
      ariaLabel={m.settings_appearance_collapseToolRuns_label()}
    />
  </SettingsFieldRow>
</section>
<section
  id="collapse-intermediate-output"
  data-highlight-id="collapse-intermediate-output"
  use:highlightTarget
  data-slot="settings-section-body"
  class="px-6 py-4"
>
  <SettingsFieldRow
    id="settings-appearance-collapseIntermediateOutput-label-field"
    label={m.settings_appearance_collapseIntermediateOutput_label()}
    description={m.settings_appearance_collapseIntermediateOutput_description()}
  >
    <Switch
      id="collapse-intermediate-output-switch"
      size="sm"
      class="mb-auto"
      checked={$collapseIntermediateOutput}
      onCheckedChange={(enabled) => appStore.dispatch(setCollapseIntermediateOutput(enabled))}
      ariaLabel={m.settings_appearance_collapseIntermediateOutput_label()}
    />
  </SettingsFieldRow>
</section>
