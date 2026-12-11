<script lang="ts" generics="T">
  import { ProximityHighlight } from '$lib/components/ui/proximity-highlight';
  import { EmptyState, ErrorState, LoadingState } from '$lib/components/patterns/screen';
  import { createProximityHover, proximityItem, type ProximityHover } from '$lib/interaction';
  import { cn } from '$lib/utils';
  import { slide } from '$lib/motion';
  import { m } from '$shared/paraglide/messages.js';
  import { untrack, type Snippet } from 'svelte';
  import type { Action } from 'svelte/action';
  import type { HTMLAttributes } from 'svelte/elements';
  import { LIST_STATE_GEOMETRY, type StateDensity } from '../state-geometry';
  import type { ListKey, ListRowContext, SelectionMode } from './types';

  interface BaseProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
    items: readonly T[];
    row: Snippet<[ListRowContext<T>]>;
    getKey?: (item: T, index: number) => ListKey;
    getText?: (item: T, index: number) => string;
    status?: 'ready' | 'loading' | 'error';
    empty?: Snippet;
    loading?: Snippet;
    error?: Snippet;
    rowHeight?: number;
    overscan?: number;
    stateDensity?: StateDensity;
    ariaLabel?: string;
    class?: string;
  }

  /**
   * Selection is controlled: `selectedKeys` is the only source of truth for which rows are
   * selected, and ListView never keeps its own copy. A selectable list must therefore be given
   * `selectedKeys`; the highlight only moves once the owner passes new keys back.
   */
  type SelectionProps =
    | { selectable?: false; selectedKeys?: readonly ListKey[] }
    | { selectable: Exclude<SelectionMode, false>; selectedKeys: readonly ListKey[] };

  type InteractionProps =
    | ({
        interaction?: 'interactive';
        /** Use indicator when each row supplies a visible selection control. */
        selectionAppearance?: 'surface' | 'indicator';
        /** The owner applies requested keys synchronously through selectedKeys. */
        onSelectedKeysChange?: (keys: ListKey[]) => void;
        /** Carries the modifiers of the click or key that activated the row. */
        onActivate?: (item: T, index: number, event: MouseEvent | KeyboardEvent) => void;
        virtualize?: boolean | 'auto';
        animateRows?: boolean;
      } & SelectionProps)
    | {
        /** Normal-flow content; nested controls and the outer page own input and scrolling. */
        interaction: 'passive';
        selectable?: false;
        selectedKeys?: never;
        selectionAppearance?: never;
        onSelectedKeysChange?: never;
        onActivate?: never;
        virtualize?: false;
        animateRows?: false;
      };

  type Props = BaseProps & InteractionProps;

  let {
    items,
    row,
    interaction = 'interactive',
    getKey = (_item, index) => index,
    getText = (item, index) => String(getKey(item, index)),
    selectable = false,
    selectedKeys = [],
    selectionAppearance = 'surface',
    onSelectedKeysChange,
    onActivate,
    status = 'ready',
    empty,
    loading,
    error,
    virtualize = 'auto',
    animateRows = false,
    rowHeight = LIST_STATE_GEOMETRY.default.rowHeight,
    overscan = 4,
    stateDensity = 'compact',
    ariaLabel,
    class: className,
    ...restProps
  }: Props = $props();

  let viewport: HTMLDivElement | null = $state(null);
  let content: HTMLDivElement | null = $state(null);
  let hover: ProximityHover | null = $state.raw(null);
  let activeIndex = $state(0);
  let scrollTop = $state(0);
  let viewportHeight = $state(0);
  let typeahead = '';
  let typeaheadAt = 0;

  const hasItems = $derived(items.length > 0);
  const isVirtualized = $derived(
    interaction !== 'passive' &&
      (virtualize === true || (virtualize === 'auto' && items.length > 200)),
  );
  const startIndex = $derived(
    isVirtualized ? Math.max(0, Math.floor(scrollTop / rowHeight) - overscan) : 0,
  );
  const endIndex = $derived(
    isVirtualized
      ? Math.min(items.length, Math.ceil((scrollTop + viewportHeight) / rowHeight) + overscan)
      : items.length,
  );
  const visibleRows = $derived(
    items.slice(startIndex, endIndex).map((item, offset) => ({ item, index: startIndex + offset })),
  );
  function rowTransition(node: Element) {
    return animateRows && !isVirtualized ? slide(node, { tier: 'fast' }) : { duration: 0 };
  }
  const selectedSet = $derived(new Set(selectedKeys));
  const selectedIndexes = $derived(
    items.flatMap((item, index) => (selectedSet.has(getKey(item, index)) ? [index] : [])),
  );
  const filledIndexes = $derived.by(() => {
    const filled = new Set(selectionAppearance === 'surface' ? selectedIndexes : []);
    const hovered = hover?.activeIndex;
    if (hovered != null) filled.add(hovered);
    return filled;
  });
  const loadingDensity = $derived(
    rowHeight === LIST_STATE_GEOMETRY.compact.rowHeight ? 'compact' : 'default',
  );

  $effect(() => {
    if (!viewport || !isVirtualized) return;
    const element = viewport;
    const measure = () => {
      viewportHeight = element.clientHeight;
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  });

  $effect(() => {
    if (interaction === 'passive' || !content || status !== 'ready' || !hasItems) {
      hover = null;
      return;
    }
    const instance = createProximityHover(content);
    hover = instance;
    return () => {
      instance.destroy();
      if (hover === instance) hover = null;
    };
  });

  $effect(() => {
    const length = items.length;
    if (activeIndex >= length) activeIndex = Math.max(0, length - 1);
    untrack(() => {
      if (hover?.activeIndex != null && hover.activeIndex >= length) {
        hover.setActiveIndex(null);
      }
    });
  });

  $effect(() => {
    if (
      !isVirtualized ||
      !viewport ||
      !content ||
      !hover ||
      visibleRows.length === 0 ||
      typeof IntersectionObserver === 'undefined'
    )
      return;
    const instance = hover;
    const observer = new IntersectionObserver(() => instance.measure(), { root: viewport });
    for (const row of content.querySelectorAll('[data-list-index]')) observer.observe(row);
    return () => observer.disconnect();
  });

  const registerRow: Action<HTMLElement, { store: ProximityHover | null; index: number }> = (
    node,
    options,
  ) => {
    let current = options;
    // Registration measures hover state; do not subscribe the action to those reads.
    let registration = untrack(() =>
      options.store
        ? proximityItem(node, { hover: options.store, index: options.index })
        : undefined,
    );
    return {
      update(next) {
        if (next.store === current.store && next.index === current.index) return;
        current = next;
        untrack(() => {
          if (registration && next.store) {
            registration.update?.({ hover: next.store, index: next.index });
          } else {
            registration?.destroy?.();
            registration = next.store
              ? proximityItem(node, { hover: next.store, index: next.index })
              : undefined;
          }
        });
      },
      destroy() {
        untrack(() => registration?.destroy?.());
      },
    };
  };

  function toggleSelection(index: number) {
    if (!selectable) return;
    const key = getKey(items[index], index);
    if (selectable === 'single') {
      onSelectedKeysChange?.(selectedSet.has(key) ? [] : [key]);
      return;
    }
    const next = new Set(selectedKeys);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    onSelectedKeysChange?.([...next]);
  }

  function focusIndex(index: number) {
    if (items.length === 0) return;
    activeIndex = Math.max(0, Math.min(items.length - 1, index));
    hover?.setActiveIndex(activeIndex);
    if (isVirtualized && viewport) viewport.scrollTop = activeIndex * rowHeight;
    requestAnimationFrame(() => {
      content?.querySelector<HTMLElement>(`[data-list-index="${activeIndex}"]`)?.focus();
    });
  }

  function isNestedControl(event: MouseEvent | KeyboardEvent): boolean {
    const target = event.target as Element | null;
    const rowElement = event.currentTarget as HTMLElement;
    const control = target?.closest(
      'button,a,input,select,textarea,[role="button"],[role="menuitem"]',
    );
    return Boolean(control && control !== rowElement);
  }

  function activate(event: MouseEvent, item: T, index: number) {
    if (isNestedControl(event)) return;
    activeIndex = index;
    hover?.setActiveIndex(index);
    toggleSelection(index);
    onActivate?.(item, index, event);
  }

  function handleKeydown(event: KeyboardEvent, item: T, index: number) {
    if (isNestedControl(event)) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      focusIndex(index + (event.key === 'ArrowDown' ? 1 : -1));
      return;
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      focusIndex(event.key === 'Home' ? 0 : items.length - 1);
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      toggleSelection(index);
      onActivate?.(item, index, event);
      return;
    }
    if (event.key.length !== 1 || event.metaKey || event.ctrlKey || event.altKey) return;
    const now = Date.now();
    typeahead = now - typeaheadAt > 500 ? event.key : typeahead + event.key;
    typeaheadAt = now;
    const query = typeahead.toLocaleLowerCase();
    for (let offset = 1; offset <= items.length; offset += 1) {
      const candidate = (index + offset) % items.length;
      if (getText(items[candidate], candidate).toLocaleLowerCase().startsWith(query)) {
        event.preventDefault();
        focusIndex(candidate);
        break;
      }
    }
  }

  function handleScroll() {
    if (!viewport) return;
    scrollTop = viewport.scrollTop;
    hover?.measure();
  }
</script>

{#snippet defaultErrorMessage()}{m.error_page_title()}{/snippet}
{#snippet defaultEmptyMessage()}{m.ui_list_empty_label()}{/snippet}

{#if status === 'loading'}
  {#if loading}
    {@render loading()}
  {:else}
    <LoadingState
      recipe="list"
      count={3}
      label={m.ui_spinner_loading_ariaLabel()}
      density={loadingDensity}
      {rowHeight}
      class={className}
    />
  {/if}
{:else if status === 'error'}
  {#if error}
    {@render error()}
  {:else}
    <ErrorState message={defaultErrorMessage} density={stateDensity} class={className} />
  {/if}
{:else if items.length === 0}
  {#if empty}
    {@render empty()}
  {:else}
    <EmptyState
      description={defaultEmptyMessage}
      density={stateDensity}
      class={className}
      data-state-kind="empty"
    />
  {/if}
{:else if interaction === 'passive'}
  <div
    data-slot="list-view"
    class={cn('min-w-0', className)}
    role="list"
    aria-label={ariaLabel}
    {...restProps}
  >
    {#each items as item, index (getKey(item, index))}
      <div data-slot="list-view-item" class="min-w-0" role="listitem">
        {@render row({ item, index, selected: false, highlighted: false })}
      </div>
    {/each}
  </div>
{:else}
  <div
    bind:this={viewport}
    data-slot="list-view"
    data-virtualized={isVirtualized || undefined}
    class={cn('min-w-0 overflow-auto', className)}
    role={selectable ? 'listbox' : 'list'}
    aria-label={ariaLabel}
    aria-multiselectable={selectable === 'multi' || undefined}
    onscroll={handleScroll}
    {...restProps}
  >
    <div
      bind:this={content}
      class="relative min-w-0"
      style:height={isVirtualized ? `${items.length * rowHeight}px` : undefined}
    >
      {#if hover}<ProximityHighlight
          store={hover}
          selectedIndexes={selectionAppearance === 'surface' ? selectedIndexes : []}
        />{/if}
      <div style:transform={isVirtualized ? `translateY(${startIndex * rowHeight}px)` : undefined}>
        {#each visibleRows as { item, index } (getKey(item, index))}
          {@const key = getKey(item, index)}
          <!-- svelte-ignore a11y_no_noninteractive_tabindex (listbox uses roving option focus; role is selected at runtime) -->
          <div
            transition:rowTransition
            data-slot="list-view-item"
            class:cursor-pointer={!!selectable || !!onActivate}
            data-list-index={index}
            data-highlighted={hover?.activeIndex === index || undefined}
            data-divider-hidden={filledIndexes.has(index) ||
              filledIndexes.has(index + 1) ||
              undefined}
            class="group/collection-row relative z-10 min-w-0 rounded-(--radius-row) focus-visible:-outline-offset-1 has-[>[data-inset=card]]:mx-2 data-divider-hidden:[&>*]:border-b-transparent [&>[data-inset=card]]:mx-0"
            role={selectable ? 'option' : 'listitem'}
            aria-selected={selectable ? selectedSet.has(key) : undefined}
            tabindex={index === activeIndex ? 0 : -1}
            use:registerRow={{ store: hover, index }}
            onclick={(event) => activate(event, item, index)}
            onfocus={() => {
              activeIndex = index;
              hover?.setActiveIndex(index);
            }}
            onfocusout={(event) => {
              if (
                !event.currentTarget.contains(event.relatedTarget as Node | null) &&
                hover?.activeIndex === index
              ) {
                hover.setActiveIndex(null);
              }
            }}
            onkeydown={(event) => handleKeydown(event, item, index)}
          >
            {@render row({
              item,
              index,
              selected: selectedSet.has(key),
              highlighted: hover?.activeIndex === index,
            })}
          </div>
        {/each}
      </div>
    </div>
  </div>
{/if}
