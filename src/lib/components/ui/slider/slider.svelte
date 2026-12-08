<script module lang="ts">
  import type { SliderProps } from './slider.types';
</script>

<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import { crispOut, Spring, springIn } from '$lib/motion';
  import { cn } from '$lib/utils';

  const THUMB_SIZE = 20;
  const THUMB_SIZE_REST = 16;
  const TRACK_HEIGHT = 18;
  const TRACK_INSET = (THUMB_SIZE - TRACK_HEIGHT) / 2;

  let {
    ref = $bindable(null),
    value = $bindable(0),
    min: minProp = 0,
    max: maxProp = 100,
    step: stepProp = 1,
    steps,
    showSteps = false,
    showValue = false,
    valuePosition = 'right',
    appearance = 'default',
    disabled = false,
    onInteractionStart,
    onValueChange,
    oninput,
    onkeydown,
    onfocus,
    onblur,
    formatValue = String,
    class: className,
    'aria-label': ariaLabel,
    'aria-invalid': ariaInvalid,
    'aria-valuetext': ariaValueText,
    'data-slot': dataSlot = 'slider',
    ...restProps
  }: SliderProps = $props();

  let track: HTMLDivElement;
  let editInput = $state<HTMLInputElement>();
  let pressed = $state(false);
  let hovered = $state(false);
  let focused = $state(false);
  let editing = $state(false);
  let editValue = $state('');
  let previewValue = $state<number | null>(null);
  let tooltipReady = $state(false);
  let hoverTimeout: ReturnType<typeof setTimeout> | null = null;
  let destroyed = false;

  const stepValues = $derived.by(() => {
    if (!steps?.length) return null;
    const sorted = [...new Set(steps.filter(Number.isFinite))].sort((a, b) => a - b);
    return sorted.length ? sorted : null;
  });
  const min = $derived(stepValues?.[0] ?? Number(minProp));
  const max = $derived(stepValues?.[stepValues.length - 1] ?? Number(maxProp));
  const step = $derived(Math.max(Number(stepProp) || 1, Number.EPSILON));
  const invalid = $derived(ariaInvalid === true || ariaInvalid === 'true');
  const valueText = $derived(ariaValueText ?? formatValue(value));
  const valueWidth = $derived.by(() => {
    const candidates = stepValues ?? [min, max, snap(min + step), snap(max - step)];
    const decimals = (candidate: number) => {
      const [coefficient, exponent = '0'] = String(candidate).split('e');
      return Math.max(0, (coefficient.split('.')[1]?.length ?? 0) - Number(exponent));
    };
    const precision = Math.min(12, Math.max(decimals(min), decimals(step)));
    return candidates.reduce((width, candidate) => {
      const raw = String(candidate);
      const formatted = formatValue(candidate);
      // Include fractional digits even when the endpoints are whole numbers.
      const numericWidth = stepValues ? raw.length : candidate.toFixed(precision).length;
      return Math.max(
        width,
        formatted.length,
        numericWidth + Math.max(0, formatted.length - raw.length),
      );
    }, 1);
  });
  const currentPercent = $derived(toPercent(value));
  const previewPercent = $derived(previewValue === null ? null : toPercent(previewValue));
  const thumbPosition = new Spring(
    untrack(() => currentPercent),
    'moderate',
  );
  const thumbSize = new Spring(THUMB_SIZE_REST, 'fast');

  function nearestStep(candidate: number): number {
    if (!stepValues) return candidate;
    return stepValues.reduce((nearest, option) =>
      Math.abs(option - candidate) < Math.abs(nearest - candidate) ? option : nearest,
    );
  }

  function snap(candidate: number): number {
    const clamped = Math.max(min, Math.min(max, candidate));
    if (stepValues) return nearestStep(clamped);
    const snapped = min + Math.round((clamped - min) / step) * step;
    return Number(Math.max(min, Math.min(max, snapped)).toFixed(12));
  }

  function toPercent(candidate: number): number {
    return max === min ? 0 : Math.max(0, Math.min(1, (candidate - min) / (max - min)));
  }

  function centerStyle(percent: number): string {
    return `calc(${percent * 100}% + ${THUMB_SIZE / 2 - percent * THUMB_SIZE}px)`;
  }

  function thumbStyle(percent: number): string {
    return `calc(${percent * 100}% - ${percent * THUMB_SIZE}px)`;
  }

  function fillWidthStyle(percent: number): string {
    return `calc(${percent * 100}% + ${THUMB_SIZE / 2 - TRACK_INSET - percent * THUMB_SIZE}px)`;
  }

  function previewLeftStyle(): string {
    if (previewPercent === null) return '0px';
    if (previewValue === min) return `${TRACK_INSET}px`;
    return centerStyle(Math.min(currentPercent, previewPercent));
  }

  function previewWidthStyle(): string {
    if (previewPercent === null) return '0px';
    const currentCenter = centerStyle(currentPercent);
    if (previewValue === min) return `calc(${currentCenter} - ${TRACK_INSET}px)`;
    if (previewValue === max) return `calc(100% - ${currentCenter} - ${TRACK_INSET}px)`;
    const distance = Math.abs(previewPercent - currentPercent);
    return `calc(${distance * 100}% - ${distance * THUMB_SIZE}px)`;
  }

  function valueFromClientX(clientX: number): number {
    const rect = track.getBoundingClientRect();
    const layoutWidth = track.offsetWidth || rect.width;
    if (layoutWidth <= THUMB_SIZE || rect.width <= 0) return min;
    const scale = rect.width / layoutWidth;
    const localX = (clientX - rect.left) / scale;
    const percent = Math.max(
      0,
      Math.min(1, (localX - THUMB_SIZE / 2) / (layoutWidth - THUMB_SIZE)),
    );
    return snap(min + percent * (max - min));
  }

  function commitValue(nextValue: number): boolean {
    const next = snap(nextValue);
    if (next === value) return false;
    value = next;
    onValueChange?.(next);
    return true;
  }

  function dispatchInput(nextValue: number) {
    if (!ref) return;
    const input = ref as HTMLInputElement;
    input.value = String(nextValue);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function handleNativeInput(event: Event & { currentTarget: EventTarget & HTMLInputElement }) {
    const next = snap(event.currentTarget.valueAsNumber);
    event.currentTarget.value = String(next);
    commitValue(next);
    oninput?.(event);
  }

  function handleFocus(event: FocusEvent & { currentTarget: EventTarget & HTMLInputElement }) {
    focused = event.currentTarget.matches(':focus-visible');
    onfocus?.(event);
  }

  function handleBlur(event: FocusEvent & { currentTarget: EventTarget & HTMLInputElement }) {
    // A Portal can detach a focused input after this component is destroyed; Svelte prop
    // getters then return an uninitialized sentinel instead of the callback.
    if (destroyed) return;
    focused = false;
    onblur?.(event);
  }

  function handleKeydown(event: KeyboardEvent & { currentTarget: EventTarget & HTMLInputElement }) {
    onkeydown?.(event);
    if (event.defaultPrevented || disabled) return;
    const stepIndex = stepValues?.indexOf(snap(value)) ?? -1;
    let next: number | undefined;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowUp':
        next = stepValues
          ? stepValues[Math.min(stepValues.length - 1, stepIndex + 1)]
          : value + step;
        break;
      case 'ArrowLeft':
      case 'ArrowDown':
        next = stepValues ? stepValues[Math.max(0, stepIndex - 1)] : value - step;
        break;
      case 'Home':
        next = min;
        break;
      case 'End':
        next = max;
        break;
      case 'PageUp':
        next = stepValues
          ? stepValues[Math.min(stepValues.length - 1, stepIndex + 10)]
          : value + step * 10;
        break;
      case 'PageDown':
        next = stepValues ? stepValues[Math.max(0, stepIndex - 10)] : value - step * 10;
        break;
    }
    if (next === undefined) return;
    event.preventDefault();
    const snapped = snap(next);
    if (snapped === value) return;
    dispatchInput(snapped);
    event.currentTarget.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function handlePointerDown(event: PointerEvent) {
    if (disabled || (event.pointerType === 'mouse' && event.button !== 0)) return;
    onInteractionStart?.();
    event.preventDefault();
    pressed = true;
    const next = valueFromClientX(event.clientX);
    dispatchInput(next);
    void thumbPosition.set(toPercent(next));
    ref?.focus();
    if (event.currentTarget instanceof Element && 'setPointerCapture' in event.currentTarget) {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  }

  function handlePointerMove(event: PointerEvent) {
    const next = valueFromClientX(event.clientX);
    if (!pressed) {
      previewValue = next;
      return;
    }
    dispatchInput(next);
    void thumbPosition.set(toPercent(next), { instant: true });
  }

  function handlePointerEnd() {
    if (!pressed) return;
    pressed = false;
    previewValue = null;
    if (ref) ref.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function handlePointerEnter() {
    if (disabled) return;
    hovered = true;
    if (hoverTimeout) clearTimeout(hoverTimeout);
    hoverTimeout = setTimeout(() => (tooltipReady = true), 100);
  }

  function handlePointerLeave() {
    hovered = false;
    tooltipReady = false;
    previewValue = null;
    if (hoverTimeout) clearTimeout(hoverTimeout);
  }

  async function startEditing() {
    if (disabled || valuePosition === 'tooltip') return;
    editValue = String(value);
    editing = true;
    await tick();
    editInput?.focus();
    editInput?.select();
  }

  function commitEditing() {
    if (!editing || destroyed) return;
    const parsed = Number.parseFloat(editValue);
    editing = false;
    if (!Number.isFinite(parsed)) return;
    const next = snap(parsed);
    dispatchInput(next);
    if (ref) ref.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function cancelEditing() {
    editing = false;
  }

  function handleEditKeydown(event: KeyboardEvent) {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitEditing();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cancelEditing();
    }
  }

  $effect(() => {
    if (!pressed) void thumbPosition.set(currentPercent);
  });

  $effect(() => {
    void thumbSize.set(hovered || pressed ? THUMB_SIZE : THUMB_SIZE_REST);
  });

  onDestroy(() => {
    destroyed = true;
    if (hoverTimeout) clearTimeout(hoverTimeout);
  });
</script>

{#snippet valueDisplay()}
  <span
    data-slot="slider-value"
    class="inline-grid shrink-0 text-[13px] leading-none text-muted-foreground tabular-nums"
    style:font-variation-settings="'wght' 500"
    style:width={`${valueWidth}ch`}
    style:align-self={valuePosition === 'top' || valuePosition === 'bottom' ? 'center' : undefined}
    style:text-align={valuePosition === 'left' || valuePosition === 'right' ? 'right' : 'center'}
  >
    {#if editing}
      <input
        bind:this={editInput}
        bind:value={editValue}
        type="number"
        {min}
        {max}
        step={stepValues ? 'any' : step}
        aria-label={ariaLabel}
        class="slider-value-input w-full min-w-0 rounded-(--shape-input-radius) border-b border-border bg-transparent text-foreground outline-none [text-align:inherit]"
        onblur={commitEditing}
        onkeydown={handleEditKeydown}
      />
    {:else}
      <button
        type="button"
        class="w-full min-w-0 cursor-text select-none rounded-(--shape-input-radius) text-inherit whitespace-nowrap [text-align:inherit]"
        {disabled}
        onclick={startEditing}>{formatValue(value)}</button
      >
    {/if}
  </span>
{/snippet}

<div
  data-slot="slider-root"
  data-disabled={disabled || undefined}
  data-invalid={invalid || undefined}
  data-pressed={pressed || undefined}
  data-appearance={appearance}
  class={cn(
    'flex w-full min-w-24 select-none touch-none overflow-visible',
    valuePosition === 'left' || valuePosition === 'right'
      ? 'flex-row items-center gap-2'
      : 'flex-col gap-1',
    disabled && 'pointer-events-none opacity-50',
    className,
  )}
>
  {#if showValue && (valuePosition === 'left' || valuePosition === 'top')}{@render valueDisplay()}{/if}

  <div class="relative min-w-0 flex-1 overflow-visible">
    <input
      bind:this={ref}
      {...restProps}
      type="range"
      {min}
      {max}
      step={stepValues ? 'any' : step}
      {value}
      {disabled}
      aria-label={ariaLabel}
      aria-invalid={ariaInvalid}
      aria-valuenow={value}
      aria-valuetext={valueText}
      data-slot={dataSlot}
      class={cn(
        'peer pointer-events-none absolute inset-0 z-20 h-9 w-full cursor-ew-resize opacity-0 outline-none',
        'aria-invalid:accent-danger aria-invalid:ring-1 aria-invalid:ring-danger/25',
        className,
      )}
      oninput={handleNativeInput}
      onkeydown={handleKeydown}
      onfocus={handleFocus}
      onblur={handleBlur}
    />

    <div
      bind:this={track}
      data-slot="slider-track"
      role="presentation"
      class="slider-hit-area relative h-9 w-full cursor-ew-resize overflow-visible"
      onpointerenter={handlePointerEnter}
      onpointerleave={handlePointerLeave}
      onpointerdown={handlePointerDown}
      onpointermove={handlePointerMove}
      onpointerup={handlePointerEnd}
      onpointercancel={handlePointerEnd}
    >
      {#if previewValue !== null && tooltipReady}
        <output
          data-slot="slider-tooltip"
          class="pointer-events-none absolute top-[-20px] z-30 -translate-x-1/2 whitespace-nowrap rounded-(--shape-input-radius) surface-inverse px-2 py-1 text-xs tabular-nums"
          style:left={centerStyle(previewPercent ?? 0)}
          style:font-variation-settings="'wght' 500"
          hidden={pressed}
          in:springIn={{ tier: 'fast', y: 4, scale: 0.98 }}
          out:crispOut={{ tier: 'fast', y: 4, scale: 0.98 }}
          aria-hidden="true">{formatValue(previewValue)}</output
        >
      {/if}

      <span
        aria-hidden="true"
        data-slot="slider-track-background"
        class={cn(
          'absolute inset-x-px top-[9px] h-[18px] overflow-hidden rounded-full border bg-transparent',
          appearance === 'overlay' ? 'border-transparent' : 'border-border',
        )}
      ></span>
      <span
        aria-hidden="true"
        data-slot="slider-fill"
        class={cn(
          'absolute top-[9px] left-px h-[18px] rounded-full',
          appearance === 'overlay'
            ? 'bg-transparent'
            : invalid
              ? 'bg-danger/30 dark:bg-danger/35'
              : 'bg-selected/50 dark:bg-accent/40',
        )}
        style:width={fillWidthStyle(thumbPosition.current)}
      ></span>
      <span
        aria-hidden="true"
        data-slot="slider-preview"
        class={cn(
          'pointer-events-none absolute top-[9px] h-[18px] rounded-full transition-opacity duration-spring-fast ease-spring-fast motion-reduce:transition-none',
          appearance === 'overlay' ? 'bg-transparent' : 'bg-accent/40',
        )}
        class:opacity-0={previewValue === null || pressed}
        style:left={previewLeftStyle()}
        style:width={previewWidthStyle()}
      ></span>

      {#if showSteps && stepValues}
        {#each stepValues as pip (pip)}
          <span
            aria-hidden="true"
            data-slot="slider-pip"
            class="pointer-events-none absolute top-1/2 z-10 size-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-muted-foreground/30"
            style:left={centerStyle(toPercent(pip))}
          ></span>
        {/each}
      {/if}

      <span
        aria-hidden="true"
        data-slot="slider-thumb"
        class={cn(
          'pointer-events-none absolute top-1/2 z-20 -translate-y-1/2 rounded-full border border-border bg-background shadow-(--elevation-raised)',
          focused && 'outline outline-1 outline-focus-ring outline-offset-2 shadow-none',
          invalid && 'border-danger',
        )}
        style:left={thumbStyle(thumbPosition.current)}
        style:width={`${thumbSize.current}px`}
        style:height={`${thumbSize.current}px`}
      ></span>
    </div>
  </div>

  {#if showValue && (valuePosition === 'right' || valuePosition === 'bottom')}{@render valueDisplay()}{/if}
</div>

<style>
  .slider-value-input {
    appearance: textfield;
  }

  .slider-value-input::-webkit-inner-spin-button,
  .slider-value-input::-webkit-outer-spin-button {
    margin: 0;
    appearance: none;
  }

  .slider-hit-area::before {
    position: absolute;
    inset: 0 -8px;
    content: '';
    cursor: ew-resize;
  }
</style>
