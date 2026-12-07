<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import { Button } from '$lib/components/ui/button';
  import DockComposerIcon from './DockComposerIcon.svelte';
  import DockCaptureModeMenu, { DOCK_CAPTURE_GLYPHS } from './DockCaptureModeMenu.svelte';
  import { DOCK_CAPTURE_MODES } from '$shared/dock-evidence';
  import type {
    DockComposerCaptureMode,
    DockComposerMediaLabels,
    DockComposerMediaState,
  } from './dock-composer-media-presentation';

  let {
    state: media,
    labels,
    disabled = false,
    surface = 'notch',
    browserLabel,
    onCapture,
    onSelect,
    onBrowser,
    onAlert,
  }: {
    state: Pick<
      DockComposerMediaState,
      | 'captureMode'
      | 'captureModesAvailable'
      | 'captureRevision'
      | 'capturePending'
      | 'captureDisabled'
      | 'captureTooltip'
      | 'alerts'
    >;
    labels: Pick<
      DockComposerMediaLabels,
      'capture' | 'captureModes' | 'captureMode' | 'captureOptions'
    > & {
      captureLimit?: string;
      actionHints?: Pick<NonNullable<DockComposerMediaLabels['actionHints']>, 'capture'>;
    };
    disabled?: boolean;
    surface?: 'notch' | 'chat';
    /** Set while a browser page is on screen: the menu also offers a capture of that page. */
    browserLabel?: string;
    onCapture: () => void;
    onSelect?: (mode: DockComposerCaptureMode) => void;
    onBrowser?: () => void;
    onAlert?: () => void;
  } = $props();

  // A remount with an existing image is not a new successful capture.
  // svelte-ignore state_referenced_locally -- retain the initial acknowledgement revision.
  const initialCaptureRevision = media.captureRevision;
  const mode = $derived(media.captureMode ?? 'fullscreen');
  const blocked = $derived(disabled || !!media.captureDisabled || !!media.capturePending);
  const menuLabels = $derived(labels.captureModes);
  const browserOffered = $derived(!!browserLabel && !!onBrowser);
  const menuAvailable = $derived(!!media.captureModesAvailable || browserOffered);
  const menuModes = $derived(
    media.captureModesAvailable ? DOCK_CAPTURE_MODES : (['fullscreen'] as const),
  );
  const pickable = $derived(menuAvailable && !!menuLabels && !blocked && !media.alerts?.capture);
  // In the chat composer a click opens the mode menu: one stray click must not capture the screen.
  const pressToPick = $derived(surface === 'chat');
  const modeLabel = $derived(
    mode === 'fullscreen' || pressToPick
      ? labels.capture
      : (labels.captureMode?.[mode] ?? labels.capture),
  );
  const tooltip = $derived(
    media.alerts?.capture ??
      media.captureTooltip ??
      (media.captureDisabled
        ? labels.captureLimit
        : (labels.actionHints?.capture.label ?? modeLabel)),
  );
  const tooltipShortcut = $derived(
    !media.alerts?.capture && !media.captureTooltip && !media.captureDisabled
      ? labels.actionHints?.capture.shortcut
      : undefined,
  );

  let open = $state(false);
  let trigger = $state<HTMLButtonElement | null>(null);
  let keyboardOpen = $state(false);
  let returnFocus: HTMLElement | 'trigger' | null = null;
  let stickyOpen = false;
  let suppressClick = false;
  let hoverTimer: ReturnType<typeof setTimeout> | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  function cancelTimers(): void {
    clearTimeout(hoverTimer);
    clearTimeout(closeTimer);
    clearTimeout(holdTimer);
  }
  onDestroy(cancelTimers);
  $effect(() => {
    if (!pickable) {
      cancelTimers();
      open = false;
    }
  });

  // Choice, Escape and outside dismissal restore the activation context.
  let wasOpen = false;
  $effect(() => {
    if (open) {
      wasOpen = true;
      return;
    }
    if (!wasOpen) return;
    wasOpen = false;
    const target = returnFocus === 'trigger' ? trigger : returnFocus;
    returnFocus = null;
    keyboardOpen = false;
    stickyOpen = false;
    if (target?.isConnected) void tick().then(() => target.focus({ preventScroll: true }));
  });

  function show(input: 'hover' | 'keyboard' | 'press'): void {
    cancelTimers();
    if (!pickable) return;
    if (open) {
      if (input === 'keyboard') {
        keyboardOpen = true;
        stickyOpen = true;
        returnFocus = 'trigger';
      }
      return;
    }
    keyboardOpen = input === 'keyboard';
    stickyOpen = input !== 'hover';
    const active = document.activeElement;
    returnFocus = keyboardOpen ? 'trigger' : active instanceof HTMLElement ? active : null;
    open = true;
  }
  function enter(event: PointerEvent): void {
    clearTimeout(closeTimer);
    if (!pickable || pressToPick || event.pointerType !== 'mouse' || open) return;
    hoverTimer = setTimeout(() => show('hover'), 150);
  }
  function leave(): void {
    clearTimeout(hoverTimer);
    clearTimeout(holdTimer);
    clearTimeout(closeTimer);
    if (!stickyOpen)
      closeTimer = setTimeout(() => {
        open = false;
      }, 250);
  }
  function choose(next: DockComposerCaptureMode): void {
    cancelTimers();
    open = false;
    onSelect?.(next);
  }
  function chooseBrowser(): void {
    cancelTimers();
    open = false;
    onBrowser?.();
  }
</script>

<Button
  bind:ref={trigger}
  variant="ghost-light"
  size="icon-sm"
  class={surface === 'notch' ? 'media-button capture-button' : 'relative'}
  disabled={blocked}
  aria-label={modeLabel}
  aria-haspopup={pickable ? 'menu' : undefined}
  aria-expanded={pickable ? open : undefined}
  aria-busy={media.capturePending || undefined}
  data-alert={media.alerts?.capture ? '' : undefined}
  data-capture-mode={mode}
  {tooltip}
  {tooltipShortcut}
  tooltipContentClass={surface === 'notch' ? 'dock-chrome-tooltip' : undefined}
  tooltipDisabled={open}
  onpointerenter={enter}
  onpointerleave={leave}
  onpointerdown={(event) => {
    clearTimeout(hoverTimer);
    suppressClick = false;
    if (event.pointerType === 'mouse') event.preventDefault();
    if (event.pointerType === 'touch' && pickable) {
      holdTimer = setTimeout(() => {
        suppressClick = true;
        show('press');
      }, 450);
    }
  }}
  onpointerup={() => clearTimeout(holdTimer)}
  onpointercancel={() => clearTimeout(holdTimer)}
  oncontextmenu={(event) => {
    if (!pickable) return;
    event.preventDefault();
    if ('pointerType' in event && event.pointerType === 'touch') suppressClick = true;
    show('press');
  }}
  onkeydown={(event) => {
    if (
      !pickable ||
      !(
        ['ArrowUp', 'ArrowDown', 'ContextMenu'].includes(event.key) ||
        (event.shiftKey && event.key === 'F10')
      )
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    show('keyboard');
  }}
  onclick={(event) => {
    cancelTimers();
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    if (pressToPick && pickable) {
      if (open) open = false;
      else show(event.detail === 0 ? 'keyboard' : 'press');
      return;
    }
    open = false;
    if (media.alerts?.capture) onAlert?.();
    else onCapture();
  }}
>
  {#if media.alerts?.capture}<span class="alert-dot" aria-hidden="true"></span>{/if}
  {#key media.captureRevision}
    {#if media.captureRevision > initialCaptureRevision}<span
        class="capture-flash"
        aria-hidden="true"
      ></span>{/if}
  {/key}
  <DockComposerIcon glyph={DOCK_CAPTURE_GLYPHS[mode]} />
</Button>
{#if menuLabels && menuAvailable}
  <DockCaptureModeMenu
    bind:open
    anchor={trigger}
    {mode}
    labels={menuLabels}
    label={labels.captureOptions}
    heading={labels.actionHints?.capture.label}
    shortcut={labels.actionHints?.capture.shortcut}
    focusChecked={keyboardOpen}
    {surface}
    modes={menuModes}
    browserLabel={browserOffered ? browserLabel : undefined}
    onSelect={choose}
    onBrowser={chooseBrowser}
    onpointerenter={() => clearTimeout(closeTimer)}
    onpointerleave={leave}
    onInteractOutside={() => {
      returnFocus = null;
    }}
  />
{/if}

<style>
  .capture-flash {
    position: absolute;
    inset: 0;
    border-radius: inherit;
    pointer-events: none;
    animation: capture-confirm var(--spring-fast) var(--spring-fast-ease) both;
  }
  @keyframes capture-confirm {
    from {
      background: hsl(var(--primary));
    }
    to {
      background: transparent;
    }
  }
  @container style(--motion-reduced: 1) {
    .capture-flash {
      animation: none;
    }
  }
</style>
