<script lang="ts">
  /**
   * The Apps launcher's content: a search field and a grid of the apps that
   * can open (icon and name; a dot marks an app with an open window). Typing
   * filters, the arrow keys move the selection, Enter opens the selected
   * (first) match. Focus stays in the search field; the grid follows it with
   * `aria-activedescendant`. Without apps it shows one line and a link to the
   * Apps settings. Presentational: the caller opens apps and settings.
   */
  import { onMount, tick } from 'svelte';
  import { Input } from '$lib/components/ui/input';
  import { cn } from '$lib/utils';
  import { m } from '$shared/paraglide/messages.js';
  import type { IntentApp } from '$shared/intent-apps/intent-apps-types';
  import {
    isLauncherKey,
    LAUNCHER_COLUMNS,
    launcherApps,
    moveLauncherSelection,
  } from './intent-app-launcher-model';

  let {
    apps,
    icons,
    openAppIds,
    initialQuery = '',
    autofocus = true,
    onOpen,
    onOpenSettings,
  }: {
    apps: readonly IntentApp[];
    /** Loaded icon data URLs by `<appId>@<bundleHash>`. */
    icons: Record<string, string | null>;
    openAppIds: readonly string[];
    initialQuery?: string;
    autofocus?: boolean;
    onOpen: (appId: string) => void;
    onOpenSettings: () => void;
  } = $props();

  const listId = $props.id();
  // svelte-ignore state_referenced_locally
  let query = $state(initialQuery);
  let selected = $state(0);
  let input: HTMLInputElement | null = $state(null);
  let grid: HTMLElement | null = $state(null);

  const openable = $derived(launcherApps(apps, ''));
  const shown = $derived(launcherApps(apps, query));
  const active = $derived(shown[Math.min(selected, shown.length - 1)] ?? null);

  onMount(() => {
    if (autofocus) input?.focus();
  });

  function tileId(app: IntentApp): string {
    return `${listId}-${app.id}`;
  }

  function iconUrl(app: IntentApp): string | null {
    return icons[`${app.id}@${app.bundleHash}`] ?? null;
  }

  function handleInput() {
    selected = 0;
  }

  async function handleKeydown(event: KeyboardEvent) {
    if (event.key === 'Enter') {
      if (!active || event.isComposing) return;
      event.preventDefault();
      onOpen(active.id);
      return;
    }
    // Home/End stay with the text field; arrows move through the grid.
    if (!isLauncherKey(event.key) || event.key === 'Home' || event.key === 'End') return;
    if (shown.length === 0) return;
    event.preventDefault();
    selected = moveLauncherSelection(selected, shown.length, event.key);
    await tick();
    grid?.querySelector('[data-selected]')?.scrollIntoView({ block: 'nearest' });
  }
</script>

<div class="flex w-full flex-col gap-1 p-1" data-intent-app-launcher>
  <Input
    bind:ref={input}
    bind:value={query}
    variant="search"
    role="combobox"
    aria-label={m.intentApps_launcher_search_ariaLabel()}
    placeholder={m.intentApps_launcher_search_placeholder()}
    aria-controls={listId}
    aria-expanded={shown.length > 0}
    aria-activedescendant={active ? tileId(active) : undefined}
    autocomplete="off"
    spellcheck={false}
    oninput={handleInput}
    onkeydown={handleKeydown}
    data-intent-app-launcher-search
  />
  {#if shown.length > 0}
    <div
      bind:this={grid}
      id={listId}
      role="listbox"
      aria-label={m.intentApps_launcher_list_ariaLabel()}
      class="grid max-h-72 gap-0.5 overflow-y-auto overscroll-contain"
      style:grid-template-columns={`repeat(${LAUNCHER_COLUMNS}, minmax(0, 1fr))`}
      data-intent-app-launcher-grid
    >
      {#each shown as app (app.id)}
        {@const isOpen = openAppIds.includes(app.id)}
        {@const isActive = active?.id === app.id}
        <!-- Options take the pointer; the keyboard stays in the search field (combobox). -->
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <div
          id={tileId(app)}
          role="option"
          tabindex="-1"
          aria-selected={isActive}
          aria-label={isOpen
            ? m.intentApps_launcher_openApp_ariaLabel({ name: app.name })
            : app.name}
          title={app.name}
          class={cn(
            'flex min-w-0 cursor-default flex-col items-center gap-1 rounded-(--radius-small) px-1 pt-2 pb-1.5 text-foreground transition-colors duration-spring-fast ease-spring-fast hover:bg-hover motion-reduce:transition-none',
            isActive && 'bg-selected hover:bg-selected',
          )}
          onpointermove={() => (selected = shown.indexOf(app))}
          onmousedown={(event) => event.preventDefault()}
          onclick={() => onOpen(app.id)}
          data-intent-app-launcher-app={app.id}
          data-selected={isActive || undefined}
          data-open={isOpen || undefined}
        >
          <span class="relative">
            <span
              class="flex size-9 items-center justify-center overflow-hidden rounded-(--radius-small) bg-muted/50 text-muted-foreground"
              aria-hidden="true"
            >
              {#if iconUrl(app)}
                <img src={iconUrl(app)} alt="" class="size-9 object-cover" />
              {:else}
                <span class="type-body font-medium">{app.name.slice(0, 1).toUpperCase()}</span>
              {/if}
            </span>
            {#if isOpen}
              <span
                class="absolute -bottom-1 left-1/2 size-1 -translate-x-1/2 rounded-full bg-foreground/70"
                aria-hidden="true"
                data-intent-app-launcher-open-dot
              ></span>
            {/if}
          </span>
          <span class="type-caption line-clamp-2 w-full text-center break-words">{app.name}</span>
        </div>
      {/each}
    </div>
  {:else}
    <div class="type-caption flex flex-col items-start gap-1 px-2 py-2 text-muted-foreground">
      {#if openable.length === 0}
        <p data-intent-app-launcher-empty>{m.intentApps_launcher_empty()}</p>
        <button
          type="button"
          class="text-foreground underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none"
          onclick={onOpenSettings}
          data-intent-app-launcher-settings
        >
          {m.intentApps_launcher_settings_link()}
        </button>
      {:else}
        <p data-intent-app-launcher-no-match>{m.intentApps_launcher_noMatch()}</p>
      {/if}
    </div>
  {/if}
</div>
