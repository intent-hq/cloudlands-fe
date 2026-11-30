<script lang="ts">
  /**
   * The Apps launcher's content: a search field and a grid of the apps that
   * can open (icon and name; a dot marks an app with an open window). Typing
   * filters, the arrow keys move the selection, Enter opens the selected
   * (first) match. Focus stays in the search field; the grid follows it with
   * `aria-activedescendant`. Without apps it shows one line and a link to the
   * Apps settings. The app being launched shows a loader over its icon; a
   * running app has a running mark and a Stop button (shown on hover, on the
   * selected tile and on keyboard focus). Clicking a running app focuses it.
   * Presentational: the caller opens apps and settings.
   */
  import StopIcon from 'phosphor-svelte/lib/StopIcon';
  import { onMount, tick } from 'svelte';
  import { Button } from '$lib/components/ui/button';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';
  import { Input } from '$lib/components/ui/input';
  import { menuItem } from '$lib/components/ui/menu';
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
    launchingAppId = null,
    initialQuery = '',
    autofocus = true,
    onOpen,
    onStop,
    onOpenSettings,
  }: {
    apps: readonly IntentApp[];
    /** Loaded icon data URLs by `<appId>@<bundleHash>`. */
    icons: Record<string, string | null>;
    openAppIds: readonly string[];
    /** The app whose window is starting (its tile shows a loader). */
    launchingAppId?: string | null;
    initialQuery?: string;
    autofocus?: boolean;
    onOpen: (appId: string) => void;
    /** Close a running app's window. */
    onStop: (appId: string) => void;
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
    grid?.querySelector('[data-highlighted]')?.scrollIntoView({ block: 'nearest' });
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
        {@const isLaunching = launchingAppId === app.id}
        <div
          class="group/tile relative min-w-0"
          role="presentation"
          data-active={isActive || undefined}
        >
          <!-- Options take the pointer; the keyboard stays in the search field (combobox). -->
          <Button
            id={tileId(app)}
            variant="plain"
            size="sm"
            wrapContent={false}
            role="option"
            tabindex={-1}
            aria-selected={isActive}
            aria-label={isLaunching
              ? m.intentApps_launcher_launchingApp_ariaLabel({ name: app.name })
              : isOpen
                ? m.intentApps_launcher_runningApp_ariaLabel({ name: app.name })
                : app.name}
            aria-busy={isLaunching || undefined}
            title={app.name}
            data-menu-item
            data-highlighted={isActive ? '' : undefined}
            class={menuItem({
              class:
                'h-auto flex-col items-center gap-1 px-1 pt-2 pb-1.5 text-center data-[highlighted]:bg-hover',
            })}
            onpointermove={() => (selected = shown.indexOf(app))}
            onmousedown={(event: MouseEvent) => event.preventDefault()}
            onclick={() => onOpen(app.id)}
            data-intent-app-launcher-app={app.id}
            data-open={isOpen || undefined}
            data-launching={isLaunching || undefined}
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
              {#if isLaunching}
                <span
                  class="absolute inset-0 flex items-center justify-center rounded-(--radius-small) bg-popover/70"
                  aria-hidden="true"
                  data-intent-app-launcher-launching
                >
                  <IntentMarkLoader size={16} />
                </span>
              {:else if isOpen}
                <span
                  class="absolute -right-1 -bottom-1 size-2.5 rounded-full bg-success ring-2 ring-popover"
                  aria-hidden="true"
                  data-intent-app-launcher-running
                ></span>
              {/if}
            </span>
            <span class="type-caption line-clamp-2 w-full text-center break-words">{app.name}</span>
          </Button>
          {#if isOpen && !isLaunching}
            <Button
              variant="solid"
              size="icon-compact"
              iconOnly
              aria-label={m.intentApps_launcher_stop_ariaLabel({ name: app.name })}
              tooltip={m.intentApps_launcher_stop_ariaLabel({ name: app.name })}
              class="absolute top-0.5 right-0.5 opacity-0 transition-opacity duration-spring-fast ease-spring-fast group-hover/tile:opacity-100 group-data-[active]/tile:opacity-100 focus-visible:opacity-100 motion-reduce:transition-none"
              onmousedown={(event: MouseEvent) => event.preventDefault()}
              onclick={() => onStop(app.id)}
              data-intent-app-launcher-stop={app.id}
            >
              <StopIcon size={12} weight="fill" aria-hidden="true" />
            </Button>
          {/if}
        </div>
      {/each}
    </div>
  {:else}
    <div class="type-caption flex flex-col items-start gap-1 px-2 py-2 text-muted-foreground">
      {#if openable.length === 0}
        <p data-intent-app-launcher-empty>{m.intentApps_launcher_empty()}</p>
        <Button variant="link" size="sm" onclick={onOpenSettings} data-intent-app-launcher-settings>
          {m.intentApps_launcher_settings_link()}
        </Button>
      {:else}
        <p data-intent-app-launcher-no-match>{m.intentApps_launcher_noMatch()}</p>
      {/if}
    </div>
  {/if}
</div>
