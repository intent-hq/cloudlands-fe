<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLButtonAttributes } from 'svelte/elements';
  import { Button } from '$lib/components/ui/button';
  import * as Popover from '$lib/components/ui/popover';
  import { truncatedTitle } from '$lib/actions/observe-overflow';
  import { useStaticOverlay } from '$lib/contexts/static-overlay-context.svelte';
  import { cn } from '$lib/utils';
  import { useWatchTray } from './watch-tray-context';

  const staticPosition = useStaticOverlay();
  const tray = useWatchTray();

  type TriggerAttributes = Record<string, unknown>;

  let detailsElement = $state<HTMLElement | null>(null);

  let {
    label,
    ariaLabel,
    description,
    status,
    contentClass,
    watchId,
    open = $bindable(false),
    onOpenChange,
    attention = false,
    muted = false,
    disabled = false,
    closesTray = false,
    onclick,
    leading,
    trailing,
    action,
    children,
  }: {
    label: string;
    ariaLabel?: string;
    description?: string;
    /** Short state shown at the end of a tray row. */
    status?: string;
    contentClass?: string;
    watchId?: string;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    attention?: boolean;
    /** Tray rows only: a row that no longer asks for anything. */
    muted?: boolean;
    disabled?: boolean;
    /** In the tray, clicking the row closes the tray (the row navigates elsewhere). */
    closesTray?: boolean;
    onclick?: HTMLButtonAttributes['onclick'];
    leading?: Snippet;
    trailing?: Snippet;
    /** Tray rows only: a separate button at the row end, inside the row's hover surface. */
    action?: Snippet;
    children?: Snippet;
  } = $props();

  function handleOpenChange(next: boolean) {
    tray?.detailOpenChange(watchId ?? label, next);
    onOpenChange?.(next);
  }

  $effect(() => {
    const id = watchId ?? label;
    return () => {
      if (open) tray?.detailOpenChange(id, false);
    };
  });
</script>

{#snippet trayRow(attributes: TriggerAttributes)}
  <Button
    {...attributes}
    {disabled}
    variant="plain"
    size="sm"
    wrapContent={false}
    class="type-body h-8 min-w-0 justify-start gap-2 rounded-md text-left font-normal transition-colors duration-spring-fast focus-visible:ring-1 focus-visible:ring-inset data-[state=open]:bg-muted motion-reduce:transition-none {muted
      ? 'text-muted-foreground'
      : 'text-foreground'} {action ? 'flex-1' : 'w-full shrink-0 hover:bg-muted'} {leading
      ? 'px-2'
      : 'px-3'}"
    aria-label={ariaLabel}
    data-testid="watch-tray-row"
    data-watch-id={watchId}
    data-attention={attention}
  >
    {#if leading}<span
        class="inline-flex w-5 shrink-0 items-center justify-center {attention
          ? 'text-foreground'
          : 'text-muted-foreground'}"
        aria-hidden="true">{@render leading()}</span
      >{/if}
    <span class="min-w-0 flex-1 truncate" use:truncatedTitle={description ?? label}>{label}</span>
    {#if trailing}<span class="inline-flex shrink-0 items-center text-muted-foreground"
        >{@render trailing()}</span
      >{/if}
    {#if status}<span
        class="shrink-0 whitespace-nowrap {attention ? 'text-foreground' : 'text-muted-foreground'}"
        data-testid="watch-tray-row-status">{status}</span
      >{/if}
  </Button>
{/snippet}

{#snippet trigger(attributes: TriggerAttributes)}
  {#if tray && action}
    <div
      class="flex w-full min-w-0 shrink-0 items-center rounded-md pr-1 transition-colors duration-spring-fast hover:bg-muted motion-reduce:transition-none"
    >
      {@render trayRow(attributes)}
      {@render action()}
    </div>
  {:else if tray}
    {@render trayRow(attributes)}
  {:else}
    <Button
      {...attributes}
      {disabled}
      variant="plain"
      size="sm"
      wrapContent={false}
      class={cn(
        'type-body h-7 max-w-72 shrink-0 justify-start gap-1.5 rounded-full border border-border bg-background px-2.5 py-1 font-normal text-secondary-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:ring-1 focus-visible:ring-inset data-[state=open]:bg-muted/60 data-[state=open]:text-foreground',
        attention && 'text-danger',
      )}
      aria-label={ariaLabel ?? label}
      title={description && description !== label ? description : undefined}
      data-testid="watch-pill"
      data-watch-id={watchId}
    >
      {#if leading}<span class="inline-flex shrink-0 items-center" aria-hidden="true"
          >{@render leading()}</span
        >{/if}
      <span class="min-w-0 truncate" use:truncatedTitle={description ?? label}>{label}</span>
      {#if trailing}<span class="inline-flex shrink-0 items-center">{@render trailing()}</span>{/if}
    </Button>
  {/if}
{/snippet}

{#if children}
  <Popover.Root bind:open onOpenChange={handleOpenChange} staticPosition={staticPosition()}>
    <Popover.Trigger {disabled}>
      {#snippet child({ props })}{@render trigger(props)}{/snippet}
    </Popover.Trigger>
    <Popover.Content
      bind:ref={detailsElement}
      side="top"
      align="start"
      sideOffset={tray ? 8 : 4}
      customAnchor={tray?.anchor() ?? null}
      role="dialog"
      class={cn(
        'max-h-(--bits-popover-content-available-height) w-96 max-w-(--bits-popover-content-available-width) overflow-y-auto rounded-(--panel-shell-radius) [--panel-shell-radius:calc(var(--radius-large)*1.5)] p-0 outline-none focus-visible:border-border focus:outline-none focus-visible:outline-none focus:ring-0 focus-visible:ring-0',
        staticPosition() && 'max-h-none max-w-full',
        contentClass,
      )}
      aria-label={ariaLabel ?? label}
      data-testid="watch-pill-details"
      data-watch-id={watchId}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        detailsElement?.focus({ preventScroll: true });
      }}
    >
      {@render children()}
    </Popover.Content>
  </Popover.Root>
{:else}
  {@render trigger({
    onclick: closesTray
      ? (event: MouseEvent & { currentTarget: EventTarget & HTMLButtonElement }) => {
          tray?.close();
          onclick?.(event);
        }
      : onclick,
  })}
{/if}
