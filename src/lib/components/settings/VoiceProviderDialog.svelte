<!--
  Add or edit one voice dictation provider: the API key (kept when left blank
  while editing) and, where the provider has one, the model. Local Whisper
  passes its model picker as `children` and closes with Done.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import { m } from '$shared/paraglide/messages.js';
  import { FormDialog } from '$lib/components/patterns/confirm';
  import { FormField } from '$lib/components/patterns/form';
  import { Input, Select } from '$lib/components/patterns/settings/custom-controls';

  interface Props {
    open?: boolean;
    static?: boolean;
    mode: 'add' | 'edit';
    name: string;
    description: string;
    /** Key placeholder showing the provider's key format. */
    keyPlaceholder?: string;
    /** Providers with a key; false for Local Whisper. */
    usesKey: boolean;
    models?: { value: string; label: string }[];
    model?: string;
    modelAriaLabel?: string;
    /** Local Whisper body (model picker and download controls). */
    children?: Snippet;
    onSave: (change: { key?: string; model?: string }) => void;
  }

  let {
    open = $bindable(false),
    static: staticPosition = false,
    mode,
    name,
    description,
    keyPlaceholder,
    usesKey,
    models,
    model,
    modelAriaLabel,
    children,
    onSave,
  }: Props = $props();

  let key = $state('');
  let modelDraft = $state<string | undefined>(undefined);
  $effect(() => {
    if (!open) return;
    key = '';
    modelDraft = model;
  });

  const selectedModel = $derived(models?.find((option) => option.value === modelDraft));
  const modelChanged = $derived(modelDraft !== undefined && modelDraft !== model);
  const canSubmit = $derived(
    !usesKey || (mode === 'add' ? key.trim().length > 0 : key.trim().length > 0 || modelChanged),
  );

  function submit() {
    if (usesKey) {
      onSave({
        key: key.trim() || undefined,
        model: modelChanged ? modelDraft : undefined,
      });
    }
    open = false;
  }
</script>

<FormDialog
  bind:open
  static={staticPosition}
  title={mode === 'add'
    ? m.settings_voice_providers_addTitle({ name })
    : m.settings_voice_providers_editTitle({ name })}
  {description}
  submitLabel={usesKey ? m.settings_voice_save() : m.settings_voice_providers_done()}
  showCancel={usesKey}
  {canSubmit}
  dismissOnInteractOutside={!usesKey}
  onSubmit={submit}
>
  <div class="space-y-5">
    {#if usesKey}
      <FormField
        label={m.settings_voice_providers_key_label()}
        description={m.settings_voice_apiKeyStorageNote()}
        required={mode === 'add'}
      >
        {#snippet control(props)}
          <Input
            {...props}
            type="password"
            autocomplete="off"
            bind:value={key}
            placeholder={mode === 'edit'
              ? m.settings_voice_providers_keyKeep_placeholder()
              : keyPlaceholder}
          />
        {/snippet}
      </FormField>
      {#if models && models.length > 0}
        <FormField label={m.settings_voice_model_label()}>
          {#snippet control(props)}
            <Select.Root value={modelDraft ?? ''} onchange={(next) => (modelDraft = next)}>
              <Select.Trigger {...props} class="w-full" aria-label={modelAriaLabel}>
                {selectedModel?.label ?? modelDraft}
              </Select.Trigger>
              <Select.Content>
                {#each models as option (option.value)}
                  <Select.Item value={option.value}>
                    <span class="type-body">{option.label}</span>
                  </Select.Item>
                {/each}
              </Select.Content>
            </Select.Root>
          {/snippet}
        </FormField>
      {/if}
    {:else}
      {@render children?.()}
    {/if}
  </div>
</FormDialog>
