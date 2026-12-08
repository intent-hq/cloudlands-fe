<!--
  Added voice dictation providers, one row each, with a ⋯ menu (Set as default,
  Edit, Remove) and an Add provider menu for the ones not yet added. Same row,
  badge and menu shape as the agent provider profiles list. Presentational:
  VoiceSettings.svelte supplies the rows and handles the actions.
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
  }
</script>

<script lang="ts">
  import { faApple } from '@fortawesome/free-brands-svg-icons';
  import { faHardDrive, faPen, faPlus, faStar, faTrash } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import { m } from '$shared/paraglide/messages.js';
  import { Button, Menu } from '$lib/components/patterns/settings/custom-controls';
  import KebabIcon from '$lib/components/icons/KebabIcon.svelte';
  import ElevenLabsIcon from '$lib/components/icons/ElevenLabsIcon.svelte';
  import OpenAIIcon from '$lib/components/icons/OpenAIIcon.svelte';

  interface Props {
    rows: VoiceProviderRow[];
    addable: { id: VoiceProviderId; name: string }[];
    onAdd: (id: VoiceProviderId) => void;
    onSetDefault: (id: VoiceProviderId) => void;
    onEdit: (id: VoiceProviderId) => void;
    onRemove: (id: VoiceProviderId) => void;
  }

  let { rows, addable, onAdd, onSetDefault, onEdit, onRemove }: Props = $props();
</script>

<div class="space-y-3" data-testid="voice-provider-list">
  {#if rows.length > 0}
    <ul class="divide-y divide-border rounded-lg border border-border">
      {#each rows as row (row.id)}
        {@const hasMenu = (row.canSetDefault && !row.isDefault) || row.canEdit || row.canRemove}
        <li class="px-3 py-2" data-testid="voice-provider-row" data-provider={row.id}>
          <div class="flex items-center justify-between gap-3">
            <div class="flex min-w-0 items-center gap-2.5">
              {@render icon(row.id)}
              <div class="min-w-0">
                <div class="flex min-w-0 items-center gap-2">
                  <span class="truncate type-body text-foreground">{row.name}</span>
                  {#if row.isDefault}
                    <span
                      class="shrink-0 rounded-full bg-muted px-2 py-0.5 type-caption text-subtle"
                      data-testid="voice-provider-default-badge"
                    >
                      {m.settings_voice_default_label()}
                    </span>
                  {/if}
                </div>
                {#if row.warning}
                  <p class="truncate type-caption text-warning-ink">{row.warning}</p>
                {:else if row.detail}
                  <p class="truncate type-caption text-subtle">{row.detail}</p>
                {/if}
              </div>
            </div>
            <div class="flex min-h-7 shrink-0 items-center gap-2 type-caption">
              {#if row.status}
                <span role="status" class="text-subtle tabular-nums">{row.status}</span>
              {/if}
              {#if hasMenu}
                <Menu.Root>
                  <Menu.Trigger>
                    {#snippet child({ props })}
                      <Button
                        {...props}
                        variant="ghost-light"
                        size="icon-xs"
                        aria-label={m.settings_voice_providers_actions_ariaLabel({
                          name: row.name,
                        })}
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
                        <Menu.Item
                          class="cursor-pointer text-foreground"
                          onSelect={() => onSetDefault(row.id)}
                        >
                          <span class="flex size-4 shrink-0 items-center justify-center">
                            <Fa icon={faStar} class="size-3.5 text-muted-foreground" />
                          </span>
                          {m.settings_voice_setDefault()}
                        </Menu.Item>
                      {/if}
                      {#if row.canEdit}
                        <Menu.Item
                          class="cursor-pointer text-foreground"
                          onSelect={() => onEdit(row.id)}
                        >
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
                        <Menu.Item
                          class="cursor-pointer text-foreground"
                          onSelect={() => onRemove(row.id)}
                        >
                          <span class="flex size-4 shrink-0 items-center justify-center">
                            <Fa icon={faTrash} class="size-3.5 text-muted-foreground" />
                          </span>
                          {m.settings_voice_providers_remove()}
                        </Menu.Item>
                      {/if}
                    </div>
                  </Menu.Content>
                </Menu.Root>
              {:else}
                <span class="size-6" aria-hidden="true"></span>
              {/if}
            </div>
          </div>
        </li>
      {/each}
    </ul>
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
      <!-- i18n-ignore (brand monogram) -->
      <span class="type-caption font-medium leading-none">fal</span>
    {/if}
  </span>
{/snippet}
