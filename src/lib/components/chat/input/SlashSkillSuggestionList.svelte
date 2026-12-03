<script lang="ts">
  import { tick } from 'svelte';
  import { Button } from '$lib/components/ui/button';
  import type { SkillInfo } from '$store/renderer/slices/skills/skills-types';
  import { m } from '$shared/paraglide/messages.js';
  import { cn } from '$lib/utils';
  import { menuItem } from '$lib/components/ui/menu';
  import type { SlashBuiltinCommand } from './slash-skill-command';

  interface Props {
    /** Built-in commands, listed first and selectable while skills load. */
    commands?: readonly SlashBuiltinCommand[];
    items?: readonly SkillInfo[];
    loading?: boolean;
    error?: string | null;
    listboxId?: string;
    /** Replaces "No matching skills" (a remote agent's machine). */
    emptyLabel?: string;
    /** A muted row under the list. */
    notice?: string;
    onSelect: (skill: SkillInfo) => void;
    onSelectCommand?: (command: SlashBuiltinCommand) => void;
    onDismiss?: () => void;
    onRetry?: () => void;
    onActiveOptionChange?: (optionId: string | undefined) => void;
  }

  const componentId = $props.id();
  let {
    commands = [],
    items = [],
    loading = false,
    error = null,
    listboxId = `${componentId}-listbox`,
    emptyLabel,
    notice,
    onSelect,
    onSelectCommand,
    onDismiss,
    onRetry,
    onActiveOptionChange,
  }: Props = $props();

  let selectedIndex = $state(0);
  let listElement = $state<HTMLDivElement>();

  type Entry =
    { kind: 'command'; command: SlashBuiltinCommand } | { kind: 'skill'; skill: SkillInfo };
  const skillsReady = $derived(!loading && !error);
  const entries = $derived<Entry[]>([
    ...commands.map((command) => ({ kind: 'command' as const, command })),
    ...(skillsReady ? items.map((skill) => ({ kind: 'skill' as const, skill })) : []),
  ]);
  const selectedOptionId = $derived(
    entries[selectedIndex] ? entryOptionId(entries[selectedIndex]) : undefined,
  );
  function optionId(item: SkillInfo) {
    return `${componentId}-option-${encodeURIComponent(`${item.name}:${item.location}`)}`;
  }
  function commandOptionId(command: SlashBuiltinCommand) {
    return `${componentId}-command-${encodeURIComponent(command.name)}`;
  }
  function entryOptionId(entry: Entry) {
    return entry.kind === 'command' ? commandOptionId(entry.command) : optionId(entry.skill);
  }

  $effect(() => {
    commands;
    items;
    loading;
    error;
    selectedIndex = 0;
  });

  $effect(() => {
    onActiveOptionChange?.(selectedOptionId);
  });

  async function scrollToSelected() {
    await tick();
    listElement
      ?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')
      ?.scrollIntoView?.({ block: 'nearest' });
  }

  function moveSelection(delta: number) {
    if (entries.length === 0) return;
    selectedIndex = (selectedIndex + delta + entries.length) % entries.length;
    void scrollToSelected();
  }

  function selectItem(index: number) {
    const entry = entries[index];
    if (!entry) return;
    if (entry.kind === 'command') onSelectCommand?.(entry.command);
    else onSelect(entry.skill);
  }

  function handleKeyDown(event: KeyboardEvent): boolean {
    if (entries.length === 0 && event.key !== 'Escape') return false;
    switch (event.key) {
      case 'ArrowUp':
        if (entries.length === 0) return false;
        event.preventDefault();
        event.stopPropagation();
        moveSelection(-1);
        return true;
      case 'ArrowDown':
        if (entries.length === 0) return false;
        event.preventDefault();
        event.stopPropagation();
        moveSelection(1);
        return true;
      case 'Enter':
        if (entries.length === 0) return false;
        event.preventDefault();
        event.stopPropagation();
        selectItem(selectedIndex);
        return true;
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        onDismiss?.();
        return true;
      default:
        return false;
    }
  }

  function onKeyDown({ event }: { event: KeyboardEvent }): boolean {
    return handleKeyDown(event);
  }

  export { onKeyDown };
</script>

<div
  class="slash-skill-suggestion-list w-full overflow-hidden rounded-(--radius-medium) border border-border bg-popover text-popover-foreground shadow-(--elevation-overlay)"
>
  {#if entries.length > 0}
    <div
      id={listboxId}
      class="slash-skill-options"
      role="listbox"
      aria-label={m.chat_slashSkillSuggestionList_ariaLabel()}
      aria-activedescendant={selectedOptionId}
      tabindex="-1"
      bind:this={listElement}
      onkeydown={handleKeyDown}
    >
      {#each entries as entry, index (entryOptionId(entry))}
        {@const name = entry.kind === 'command' ? entry.command.name : entry.skill.name}
        {@const description =
          entry.kind === 'command' ? entry.command.description : entry.skill.description}
        <Button
          type="button"
          id={entryOptionId(entry)}
          variant="plain"
          wrapContent={false}
          class={cn(menuItem(), 'slash-skill-option', selectedIndex === index && 'selected')}
          role="option"
          tabindex={-1}
          aria-label={name}
          aria-selected={selectedIndex === index}
          data-slash-command={entry.kind === 'command' ? name : undefined}
          onpointerenter={() => (selectedIndex = index)}
          onpointerdown={(event) => event.preventDefault()}
          onclick={() => selectItem(index)}
        >
          <span class="slash-skill-content">
            <span class="slash-skill-name">{name}</span>
            {#if description}
              <span class="slash-skill-description">{description}</span>
            {/if}
          </span>
        </Button>
      {/each}
    </div>
  {/if}
  {#if loading}
    <div class="slash-skill-state" role="status" aria-live="polite">
      {m.chat_slashSkillSuggestionList_loading_label()}
    </div>
  {:else if error}
    <div class="slash-skill-state" role="alert">
      {m.chat_slashSkillSuggestionList_loadFailed_label()}
      {#if onRetry}
        <Button
          variant="ghost"
          size="sm"
          onpointerdown={(event) => event.preventDefault()}
          onclick={onRetry}>{m.ui_errorToast_retry_label()}</Button
        >
      {/if}
    </div>
  {:else if entries.length === 0}
    <div class="slash-skill-state" role="status">
      {emptyLabel ?? m.chat_slashSkillSuggestionList_noResults_label()}
    </div>
  {:else if notice && items.length > 0}
    <div class="slash-skill-notice" role="note">{notice}</div>
  {/if}
</div>

<style>
  .slash-skill-options {
    max-height: 300px;
    overflow-x: hidden;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: var(--space-1);
    scrollbar-width: thin;
    scrollbar-color: hsl(var(--muted)) transparent;
  }

  .slash-skill-options :global(.slash-skill-option) {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    width: 100%;
    min-width: 0;
    height: auto;
    min-height: var(--control-height-medium);
    padding: 6px var(--space-2);
    border: none;
    border-radius: var(--radius-small);
    background: transparent;
    color: hsl(var(--foreground));
    text-align: left;
    cursor: pointer;
    transition: none;
  }

  .slash-skill-options :global(.slash-skill-option:hover) {
    background: hsl(var(--hover));
  }

  .slash-skill-options :global(.slash-skill-option.selected),
  .slash-skill-options :global(.slash-skill-option.selected:hover) {
    background: hsl(var(--selected));
  }

  .slash-skill-options :global(.slash-skill-option:focus-visible) {
    outline: 1px solid hsl(var(--primary-ink));
    outline-offset: -1px;
  }

  .slash-skill-content {
    display: flex;
    flex-direction: column;
    gap: 2px;
    flex: 1;
    min-width: 0;
  }

  .slash-skill-name,
  .slash-skill-description {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .slash-skill-name {
    font-size: 12px;
    font-weight: 500;
  }

  .slash-skill-description {
    font-size: 11px;
    color: hsl(var(--muted-foreground));
  }

  .slash-skill-notice {
    padding: 6px var(--space-3) var(--space-2);
    color: hsl(var(--muted-foreground));
    font-size: 12px;
  }

  .slash-skill-state {
    padding: var(--space-3);
    color: hsl(var(--muted-foreground));
    font-size: 12px;
  }
</style>
