<script lang="ts">
  import SettingsFieldRow from './SettingsFieldRow.svelte';
  import SettingsSection from './SettingsSection.svelte';
  import SettingsControl from './SettingsControl.svelte';
  import { matchesSettingsSearch, resolveSetting } from './schema';
  import { getSettingsSearchQuery } from './settings-search-context';
  import type {
    SettingsCustomControls,
    SettingsDescriptionSnippets,
    SettingsSchema,
  } from './types';

  let {
    schema,
    searchQuery = '',
    custom = {},
    descriptions = {},
    embedded = false,
    compact = true,
  }: {
    schema: SettingsSchema;
    searchQuery?: string;
    custom?: SettingsCustomControls;
    descriptions?: SettingsDescriptionSnippets;
    embedded?: boolean;
    compact?: boolean;
  } = $props();
  const scopeQuery = getSettingsSearchQuery();
  const visibleSections = (query: string) =>
    schema.sections
      .filter((section) => section.when?.() ?? true)
      .map((section) => ({
        ...section,
        entries: section.entries.filter(
          (entry) => (entry.when?.() ?? true) && matchesSettingsSearch(entry, query),
        ),
      }))
      .filter((section) => section.entries.length > 0);
  // A page search that matched this form elsewhere (a title or status text) shows every row.
  const sections = $derived.by(() => {
    if (searchQuery) return visibleSections(searchQuery);
    const scoped = visibleSections(scopeQuery());
    return scoped.length > 0 ? scoped : visibleSections('');
  });
  const hasLabelTarget = (kind: string) =>
    ['select', 'input', 'number', 'path', 'keybinding'].includes(kind);
</script>

{#snippet rows(entries: SettingsSchema['sections'][number]['entries'])}
  {#each entries as entry (entry.id)}
    {@const controlId = `setting-${entry.id}`}
    {@const disabled = resolveSetting(entry.disabled, false)}
    {@const busy = resolveSetting(entry.busy, false)}
    {@const error = resolveSetting(entry.error, undefined)}
    {@const status = resolveSetting(entry.status, undefined)}
    <SettingsFieldRow
      {compact}
      id={entry.id}
      label={entry.label}
      description={entry.description}
      info={entry.info}
      descriptionContent={descriptions[entry.id]}
      controlOnly={entry.kind === 'custom' && entry.layout === 'full-width'}
      htmlFor={hasLabelTarget(entry.kind) ? controlId : undefined}
      activateLabel={entry.kind === 'select'}
      {disabled}
      {busy}
      {error}
      {status}
      statusTone={entry.statusTone}
      danger={entry.danger}
      experimental={entry.experimental}
      plainLabel={entry.plainLabel}
      featureCode={entry.featureCode}
      searchText={[entry.label, entry.description, entry.featureCode].filter(Boolean).join(' ')}
      class={entry.class}
    >
      {#snippet control({ labelId, descriptionId, errorId })}
        {@const context = {
          entry,
          controlId,
          labelId,
          descriptionId,
          errorId,
          disabled,
          busy,
        }}
        {#if entry.kind === 'custom'}
          {#if custom[entry.id]}{@render custom[entry.id](context)}{/if}
        {:else}
          <SettingsControl {entry} {context} {compact} />
        {/if}
      {/snippet}
    </SettingsFieldRow>
  {/each}
{/snippet}

{#if embedded}
  <div data-slot="settings-form" class="@container/settings-form min-w-0 divide-y divide-border">
    {#each sections as section (section.id)}
      {@render rows(section.entries)}
    {/each}
  </div>
{:else}
  <div data-slot="settings-form" class="@container/settings-form min-w-0 space-y-10">
    {#each sections as section (section.id)}
      <SettingsSection
        id={section.id}
        title={section.title}
        description={section.description}
        well={section.well}
      >
        {@render rows(section.entries)}
      </SettingsSection>
    {/each}
  </div>
{/if}
