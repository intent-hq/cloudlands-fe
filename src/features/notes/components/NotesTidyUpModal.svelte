<script lang="ts">
  import { readable } from 'svelte/store';
  import ModelPicker from '$lib/components/chat/input/ModelPicker.svelte';
  import { FormDialog } from '$lib/components/patterns/confirm';
  import * as Accordion from '$lib/components/ui/accordion';
  import { Textarea } from '$lib/components/ui/textarea';
  import { SPEC_NOTE_ID } from '$shared/constants/notes';
  import { m } from '$shared/paraglide/messages.js';
  import { selectEffectiveDefaultProviderId } from '$store/renderer/slices/provider-catalog/provider-catalog-selectors';
  import { selectContextSelectedModel } from '$store/renderer/slices/provider-catalog/workspace-catalog-selectors';
  import { tidyUpNotesRequested } from '$store/renderer/slices/workspace-agents/workspace-agents-slice';
  import { selectNoteById } from '$store/renderer/slices/workspace-notes/workspace-notes-selectors';
  import { store as appStore } from '$store/renderer/store';
  import {
    buildNotesTidyUpPrompt,
    formatNotesTidyUpAgentName,
    noteSize,
  } from '../utils/notes-tidy-up';

  interface Props {
    open?: boolean;
    static?: boolean;
    workspaceId: string;
  }

  let { open = $bindable(false), static: staticPosition = false, workspaceId }: Props = $props();

  // Snapshot at mount: callers mount the modal per open, so the name in the
  // prompt and the name the agent gets are the same.
  // svelte-ignore state_referenced_locally -- intentional snapshot of the props at mount
  const wsId = workspaceId;
  const spec = selectNoteById.select(appStore.state, wsId, SPEC_NOTE_ID);
  const agentName = formatNotesTidyUpAgentName(new Date());
  // Live, so the trigger and the started agent agree if the catalog loads late.
  const wsId$ = readable(wsId);
  const defaultProvider$ = selectEffectiveDefaultProviderId(wsId$);
  const defaultModel$ = selectContextSelectedModel(wsId$);

  let text = $state(
    buildNotesTidyUpPrompt({
      agentName,
      title: spec?.title || 'Spec', // i18n-ignore (agent-facing prompt content)
      size: noteSize(spec),
    }),
  );
  let pick = $state<{ providerId: string; modelId: string } | null>(null);

  const canStart = $derived(text.trim().length > 0);

  function handleModelChange(model: string, next?: { providerId: string; modelId: string }) {
    const modelId = next?.modelId || model;
    pick = modelId ? { providerId: next?.providerId || $defaultProvider$, modelId } : null;
  }

  function close() {
    open = false;
  }

  function start() {
    if (!canStart) return;
    open = false;
    appStore.dispatch(
      tidyUpNotesRequested(wsId, {
        agentName,
        prompt: text,
        model: pick ?? {
          providerId: $defaultProvider$,
          modelId: $defaultModel$ || undefined,
        },
      }),
    );
  }
</script>

<FormDialog
  bind:open
  static={staticPosition}
  title={m.workspace_notesTidyUp_modal_title()}
  description={m.workspace_notesTidyUp_modal_description({ name: agentName })}
  closeLabel={m.workspace_notesTidyUp_modal_close_ariaLabel()}
  submitLabel={m.workspace_notesTidyUp_modal_start_label()}
  cancelLabel={m.workspace_notesTidyUp_modal_cancel_label()}
  canSubmit={canStart}
  enterKey="ignore"
  focusContent
  onSubmit={start}
  onCancel={close}
>
  <div class="flex flex-col gap-3">
    <ModelPicker
      workspaceId={wsId}
      selectedModel={pick?.modelId ?? ($defaultModel$ || undefined)}
      providerId={pick?.providerId ?? $defaultProvider$}
      onModelChange={handleModelChange}
      variant="outline"
      size="sm"
      fullWidth
      rowLabel={m.workspace_notesTidyUp_modal_model_label()}
      showTriggerIcons={false}
      modalAware
    />
    <Accordion.Root type="single">
      <Accordion.Item value="instructions">
        <Accordion.Trigger inset={false}
          >{m.workspace_notesTidyUp_modal_instruction_label()}</Accordion.Trigger
        >
        <Accordion.Content inset={false}>
          <p class="type-caption mb-3 text-muted-foreground">
            {m.workspace_notesTidyUp_modal_editHint()}
          </p>
          <Textarea
            bind:value={text}
            aria-label={m.workspace_notesTidyUp_modal_instruction_label()}
            class="max-h-72 min-h-48 w-full type-body"
          />
        </Accordion.Content>
      </Accordion.Item>
    </Accordion.Root>
  </div>
</FormDialog>
