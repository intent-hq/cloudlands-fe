<!--
  Added voice dictation providers, one row each, with a Test button, a ⋯ menu
  (Set as default, Edit, Remove) and an Add provider menu for the ones not yet
  added. A test shows its result under its row. Same row, badge and menu shape
  as the agent provider profiles list. Presentational: VoiceSettings.svelte
  supplies the rows and handles the actions.
-->
<script lang="ts" module>
  export type VoiceProviderId = 'elevenlabs' | 'openai' | 'fal' | 'whisper' | 'os';

  export interface VoiceProviderRow {
    id: VoiceProviderId;
    name: string;
    /** Model or other short detail under the name. */
    detail?: string;
    /** Transient state at the trailing edge (saving, download progress). */
    status?: string;
    /** A problem that stops the provider from working. */
    warning?: string;
    isDefault: boolean;
    canSetDefault: boolean;
    canEdit: boolean;
    canRemove: boolean;
    canTest: boolean;
  }

  export type VoiceProviderTestPhase =
    'idle' | 'starting' | 'recording' | 'transcribing' | 'result' | 'empty' | 'error';
</script>

<script lang="ts">
  import { faApple } from '@fortawesome/free-brands-svg-icons';
  import { faHardDrive, faPen, faPlus, faStar, faTrash } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import type { Snippet } from 'svelte';
  import { m } from '$shared/paraglide/messages.js';
  import { Button, Menu } from '$lib/components/patterns/settings/custom-controls';
  import KebabIcon from '$lib/components/icons/KebabIcon.svelte';
  import { ListRow, ListView } from '$lib/components/patterns/collection';
  import ElevenLabsIcon from '$lib/components/icons/ElevenLabsIcon.svelte';
  import OpenAIIcon from '$lib/components/icons/OpenAIIcon.svelte';
  import FalIcon from '$lib/components/icons/FalIcon.svelte';

  interface Props {
    rows: VoiceProviderRow[];
    addable: { id: VoiceProviderId; name: string }[];
    onAdd: (id: VoiceProviderId) => void;
    onSetDefault: (id: VoiceProviderId) => void;
    onEdit: (id: VoiceProviderId) => void;
    onRemove: (id: VoiceProviderId) => void;
    /** The provider being tested and how far its test got; `null` before any test. */
    test?: { id: VoiceProviderId; phase: VoiceProviderTestPhase } | null;
    onTest?: (id: VoiceProviderId) => void;
    onStopTest?: () => void;
    onCancelTest?: () => void;
    /** Result area shown under the tested row. */
    testPanel?: Snippet;
  }

  let {
    rows,
    addable,
    onAdd,
    onSetDefault,
    onEdit,
    onRemove,
    test = null,
    onTest,
    onStopTest,
    onCancelTest,
    testPanel,
  }: Props = $props();

  const testActive = $derived(
    test !== null &&
      (test.phase === 'starting' || test.phase === 'recording' || test.phase === 'transcribing'),
  );
</script>

<div class="space-y-3" data-testid="voice-provider-list">
  {#if rows.length > 0}
    <ListView
      items={rows}
      interaction="passive"
      getKey={(row) => row.id}
      getText={(row) => row.name}
      ariaLabel={m.settings_section_voice()}
      class="divide-y divide-border overflow-visible rounded-lg border border-border"
    >
      {#snippet row({ item })}
        {@const hasMenu = (item.canSetDefault && !item.isDefault) || item.canEdit || item.canRemove}
        <div data-testid="voice-provider-row" data-provider={item.id}>
          <ListRow class="items-center px-3 py-2 [&>[data-slot]]:self-center">
            {#snippet leading()}
              {@render icon(item.id)}
            {/snippet}
            {#snippet title()}
              <span class="flex min-w-0 items-center gap-2">
                <span class="truncate type-body text-foreground">{item.name}</span>
                {#if item.isDefault}
                  <span
                    class="shrink-0 rounded-full bg-muted px-2 py-0.5 type-caption text-subtle"
                    data-testid="voice-provider-default-badge"
                  >
                    {m.settings_voice_default_label()}
                  </span>
                {/if}
              </span>
            {/snippet}
            {#snippet description()}
              {#if item.warning}
                <span class="truncate type-caption text-warning-ink">{item.warning}</span>
              {:else if item.detail}
                <span class="truncate type-caption text-subtle">{item.detail}</span>
              {/if}
            {/snippet}
            {#snippet trailing()}
              <span class="flex min-h-7 shrink-0 items-center gap-2 type-caption">
                {#if item.status}
                  <span role="status" class="text-subtle tabular-nums">{item.status}</span>
                {/if}
                {#if item.canTest && onTest}
                  {@render testActions(item)}
                {/if}
                {#if hasMenu}
                  {@render actions(item)}
                {/if}
              </span>
            {/snippet}
          </ListRow>
          {#if test?.id === item.id && test.phase !== 'idle' && testPanel}
            <div class="px-3 pb-3 pl-10">{@render testPanel()}</div>
          {/if}
        </div>
      {/snippet}
    </ListView>
  {:else}
    <p class="type-body text-subtle">{m.settings_voice_providers_empty()}</p>
  {/if}

  {#if addable.length > 0}
    <Menu.Root>
      <Menu.Trigger>
        {#snippet child({ props })}
          <Button {...props} variant="secondary" size="sm">
            <Fa icon={faPlus} class="size-3" />
            {m.settings_voice_providers_add()}
          </Button>
        {/snippet}
      </Menu.Trigger>
      <Menu.Content align="start" aria-label={m.settings_voice_providers_add()}>
        <div class="w-48">
          {#each addable as option (option.id)}
            <Menu.Item class="cursor-pointer text-foreground" onSelect={() => onAdd(option.id)}>
              {@render icon(option.id)}
              {option.name}
            </Menu.Item>
          {/each}
        </div>
      </Menu.Content>
    </Menu.Root>
  {/if}
</div>

{#snippet icon(id: VoiceProviderId)}
  <span class="flex size-4 shrink-0 items-center justify-center text-ghost" aria-hidden="true">
    {#if id === 'elevenlabs'}
      <ElevenLabsIcon size={14} />
    {:else if id === 'openai'}
      <OpenAIIcon size={14} />
    {:else if id === 'whisper'}
      <Fa icon={faHardDrive} class="size-3.5" />
    {:else if id === 'os'}
      <Fa icon={faApple} class="size-3.5" />
    {:else}
      <FalIcon size={14} />
    {/if}
  </span>
{/snippet}

{#snippet testActions(row: VoiceProviderRow)}
  {#if test?.id === row.id && testActive}
    <Button variant="ghost" size="sm" onclick={onCancelTest}>
      {m.settings_voice_cancel()}
    </Button>
    {#if test.phase === 'recording'}
      <Button variant="ghost" size="sm" class="text-primary-ink" onclick={onStopTest}>
        {m.settings_voice_test_stop()}
      </Button>
    {/if}
  {:else}
    <Button
      variant="ghost"
      size="sm"
      disabled={testActive}
      aria-label={m.settings_voice_providers_test_ariaLabel({ name: row.name })}
      onclick={() => onTest?.(row.id)}
    >
      {test?.id === row.id && test.phase !== 'idle'
        ? m.settings_voice_test_again()
        : m.settings_voice_test_start()}
    </Button>
  {/if}
{/snippet}

{#snippet actions(row: VoiceProviderRow)}
  <Menu.Root>
    <Menu.Trigger>
      {#snippet child({ props })}
        <Button
          {...props}
          variant="ghost-light"
          size="icon-xs"
          aria-label={m.settings_voice_providers_actions_ariaLabel({ name: row.name })}
        >
          <KebabIcon class="size-3.5" />
        </Button>
      {/snippet}
    </Menu.Trigger>
    <Menu.Content
      align="end"
      aria-label={m.settings_voice_providers_actions_ariaLabel({ name: row.name })}
    >
      <div class="w-48">
        {#if row.canSetDefault && !row.isDefault}
          <Menu.Item class="cursor-pointer text-foreground" onSelect={() => onSetDefault(row.id)}>
            <span class="flex size-4 shrink-0 items-center justify-center">
              <Fa icon={faStar} class="size-3.5 text-muted-foreground" />
            </span>
            {m.settings_voice_setDefault()}
          </Menu.Item>
        {/if}
        {#if row.canEdit}
          <Menu.Item class="cursor-pointer text-foreground" onSelect={() => onEdit(row.id)}>
            <span class="flex size-4 shrink-0 items-center justify-center">
              <Fa icon={faPen} class="size-3.5 text-muted-foreground" />
            </span>
            {m.settings_voice_providers_edit()}
          </Menu.Item>
        {/if}
        {#if row.canRemove}
          {#if (row.canSetDefault && !row.isDefault) || row.canEdit}
            <Menu.Separator />
          {/if}
          <Menu.Item class="cursor-pointer text-foreground" onSelect={() => onRemove(row.id)}>
            <span class="flex size-4 shrink-0 items-center justify-center">
              <Fa icon={faTrash} class="size-3.5 text-muted-foreground" />
            </span>
            {m.settings_voice_providers_remove()}
          </Menu.Item>
        {/if}
      </div>
    </Menu.Content>
  </Menu.Root>
{/snippet}
