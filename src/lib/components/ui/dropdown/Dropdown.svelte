<script lang="ts">
  import { onMount, onDestroy, tick, type Snippet } from 'svelte';
  import { cn } from '$lib/utils';
  import Fa from 'svelte-fa';
  import { faCheck, faChevronDown, faChevronRight } from '@fortawesome/free-solid-svg-icons';
  import Portal from '../Portal.svelte';
  import { getOwnedPopupContext } from '$lib/components/ui/owned-popup-context';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import { getPageTargetIndex, Indicator } from '$lib/components/ui/menu';
  import ListHighlight from '../menu/menu-list-highlight.svelte';
  import {
    menuItem,
    menuOverlay,
    menuOverlayTransition,
    menuSubmenuAlignOffset,
  } from '../menu/menu-recipes';
  import { crispOut, slide, springIn } from '$lib/motion';
  import type {
    DropdownOption,
    DropdownGroup,
    DropdownItemProps,
    DropdownGroupProps,
    DropdownTriggerVariant,
    DropdownTriggerSize,
  } from './types';
  import { m } from '$shared/paraglide/messages.js';
  import { formatInteger } from '$lib/i18n/format';

  const uid = $props.id();
  const popupOwner = getOwnedPopupContext();

  function registerOwnedContent(element: HTMLElement) {
    let active = true;
    let unregister: (() => void) | undefined;
    // The custom Portal moves its parent during mount; register after that move.
    void tick().then(() => {
      if (active) unregister = popupOwner?.register(element, handleClose);
    });
    return {
      destroy() {
        active = false;
        unregister?.();
      },
    };
  }

  interface Props {
    /** Current value - string for single, string[] for multiple */
    value?: string | string[];
    /** Flat list of options (use this OR groups, not both) */
    options?: DropdownOption[];
    /** Grouped options */
    groups?: DropdownGroup[];
    /** Placeholder text for search input */
    placeholder?: string;
    /** Whether to use a portal to render content (useful when inside overflow:hidden containers) */
    portal?: boolean;
    /** Positioned portal host, such as a dialog, to retain its stacking and focus scope. */
    portalTarget?: HTMLElement;
    /** Render the open panel in normal flow without portal or positioning observers. */
    staticPosition?: boolean;
    /** Disable panel and row transitions for immediate keyboard/filter flows. */
    animate?: boolean;
    /** Containing selector/element, or "viewport", for collision-aware inline content. */
    collisionBoundary?: string | HTMLElement | null;
    /** Space kept between collision-aware content and its boundary. */
    collisionPadding?: number;
    /**
     * Preferred side for positioned content. `left` aligns the panel's top
     * with the trigger and falls back to vertical placement without room.
     */
    side?: 'bottom' | 'left';
    /** Gap between the trigger and a `left`-side panel. */
    sideOffset?: number;
    /** Whether search is enabled */
    searchable?: boolean;
    /** Current search text */
    searchValue?: string;
    /** Selection mode */
    multiple?: boolean;
    /** Close after a single value pick; composed controls can opt out. */
    closeOnSelect?: boolean;
    /** Whether the dropdown is disabled */
    disabled?: boolean;
    /** Open state */
    open?: boolean;
    /** Trigger variant */
    variant?: DropdownTriggerVariant;
    /** Trigger size */
    size?: DropdownTriggerSize;
    /** Custom class for the root */
    class?: string;
    /** Custom class for the trigger */
    triggerClass?: string;
    /** Custom class for the content/popover */
    contentClass?: string;
    /** Estimated content height used to position portal popovers */
    contentMaxHeight?: number;
    /** Let the options region fill the content height before scrolling */
    fillContentHeight?: boolean;
    /** Custom class for the header */
    headerClass?: string;
    /** Extra classes for every option row; per-option `class` still applies last. */
    rowClass?: string;
    /** Extra classes for the search input. */
    inputClass?: string;
    /** Accessible name for the search field. */
    searchAriaLabel?: string;
    /** Called when value changes */
    onchange?: (value: string | string[], event?: MouseEvent) => void;
    /** Called when open state changes */
    onopenchange?: (open: boolean) => void;
    /** Custom trigger snippet */
    trigger?: Snippet<[{ open: boolean; value: string | string[] | undefined }]>;
    /** Non-interactive option content; supplemental controls belong in header or footer. */
    item?: Snippet<[DropdownItemProps]>;
    /** Custom group header rendering */
    groupHeader?: Snippet<[DropdownGroupProps]>;
    /** Header content (e.g., description text) */
    header?: Snippet;
    /** Compact controls beside the search field, e.g. clear or refresh. */
    searchAction?: Snippet;
    /** Footer content (e.g., "Create new..." action) */
    footer?: Snippet;
    /** Empty state when no results */
    empty?: Snippet;
    /** Fallback value to highlight when the current value doesn't match any option */
    defaultHighlightValue?: string;
  }

  let {
    value = $bindable(),
    options = [],
    groups = [],
    placeholder = m.ui_dropdown_select_placeholder(),
    portal = false,
    portalTarget,
    staticPosition = false,
    animate = true,
    collisionBoundary = null,
    collisionPadding = 8,
    side = 'bottom',
    sideOffset = 4,
    searchable = true,
    searchValue = $bindable(''),
    multiple = false,
    closeOnSelect = true,
    disabled = false,
    open = $bindable(false),
    variant = 'default',
    size = 'md',
    class: className = '',
    triggerClass = '',
    contentClass = '',
    contentMaxHeight,
    fillContentHeight = false,
    headerClass = '',
    rowClass = '',
    inputClass = '',
    searchAriaLabel = m.ui_dropdown_search_ariaLabel(),
    onchange,
    onopenchange,
    trigger,
    item,
    groupHeader,
    header,
    searchAction,
    footer,
    empty,
    defaultHighlightValue,
  }: Props = $props();

  function panelEnter(...args: Parameters<typeof springIn>) {
    return animate ? springIn(...args) : { duration: 0 };
  }
  function panelExit(...args: Parameters<typeof crispOut>) {
    return animate ? crispOut(...args) : { duration: 0 };
  }
  function rowTransition(...args: Parameters<typeof slide>) {
    return animate ? slide(...args) : { duration: 0 };
  }

  // For portal positioning, we need to track trigger position
  let triggerRef = $state.raw<HTMLButtonElement | null>(null);
  let portalContentRef = $state.raw<HTMLDivElement | null>(null);
  let portalStyle = $state('');
  let openedWidth = $state<number | undefined>();
  let inlineContentRef = $state.raw<HTMLDivElement | null>(null);
  let inlineStyle = $state('');
  let inlineSide = $state<'top' | 'bottom' | 'left'>('bottom');
  let containerRef = $state.raw<HTMLDivElement | null>(null);
  let inputRef = $state.raw<HTMLInputElement | null>(null);
  const triggerId = `${uid}-trigger`;
  const listboxId = `${uid}-listbox`;

  // Keyboard navigation state
  let highlightedIndex = $state(-1);

  // Track which submenu is currently open (by option value)
  let openSubmenu = $state<string | null>(null);
  let submenuRef = $state.raw<HTMLDivElement | null>(null);
  let submenuAnchorRef = $state.raw<HTMLElement | null>(null);
  // Track submenu position
  let submenuStyle = $state('');

  // Flatten groups into options if groups are provided
  const allOptions = $derived.by(() => {
    if (groups.length > 0) {
      return groups.flatMap((g) => g.options);
    }
    return options;
  });

  /** Deduplicate options by value, keeping the first occurrence */
  function deduplicateOptions(opts: DropdownOption[]): DropdownOption[] {
    const seen = new Set<string>();
    return opts.filter((opt) => {
      if (seen.has(opt.value)) return false;
      seen.add(opt.value);
      return true;
    });
  }

  // Filter options based on search
  const filteredOptions = $derived.by(() => {
    if (!searchValue) return deduplicateOptions(options);
    const terms = searchValue.toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return deduplicateOptions(options);
    return deduplicateOptions(
      options.filter((opt) => {
        const haystack = `${opt.label} ${opt.description ?? ''}`.toLowerCase();
        return terms.every((term) => haystack.includes(term));
      }),
    );
  });

  // Filter groups based on search
  const filteredGroups = $derived.by(() => {
    if (!searchValue) return groups.map((g) => ({ ...g, options: deduplicateOptions(g.options) }));
    const terms = searchValue.toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0)
      return groups.map((g) => ({ ...g, options: deduplicateOptions(g.options) }));
    return groups
      .map((group) => ({
        ...group,
        options: deduplicateOptions(
          group.options.filter((opt) => {
            const haystack =
              `${group.label ?? ''} ${group.searchLabel ?? ''} ${opt.label} ${opt.description ?? ''}`.toLowerCase();
            return terms.every((term) => haystack.includes(term));
          }),
        ),
      }))
      .filter((group) => group.options.length > 0);
  });

  // ListHighlight includes submenu triggers, but Enter selects only leaf options.
  const hoverOptions = $derived(
    (groups.length > 0 ? filteredGroups.flatMap((g) => g.options) : filteredOptions).filter(
      (option) => option.type !== 'separator' && !option.disabled,
    ),
  );
  const selectableOptions = $derived(hoverOptions.filter((option) => option.type !== 'submenu'));
  const hoverIndex = $derived(
    hoverOptions.findIndex((option) => option === selectableOptions[highlightedIndex]),
  );

  /** Find the index in selectableOptions that matches value or defaultHighlightValue */
  function findHighlightIndex(): number {
    let idx = -1;
    if (typeof value === 'string') {
      idx = selectableOptions.findIndex((o) => o.value === value);
    } else if (Array.isArray(value) && value.length === 1) {
      const first = value[0];
      if (first != null) {
        idx = selectableOptions.findIndex((o) => o.value === first);
      }
    }
    if (idx < 0 && defaultHighlightValue) {
      idx = selectableOptions.findIndex((o) => o.value === defaultHighlightValue);
    }
    return idx >= 0 ? idx : 0;
  }

  // Set highlight when dropdown opens, search changes, or options update
  $effect(() => {
    // Track dependencies
    const currentSearch = searchValue;
    selectableOptions; // track options changes

    if (!open) return;

    if (currentSearch) {
      highlightedIndex = 0;
      scrollHighlightedIntoView();
      return;
    }

    const idx = findHighlightIndex();
    highlightedIndex = idx;

    if (idx > 0) {
      scrollHighlightedIntoView();
    }
  });

  // Get display label for current value
  const displayLabel = $derived.by(() => {
    if (!value) return undefined;
    if (Array.isArray(value)) {
      if (value.length === 0) return undefined;
      if (value.length === 1) {
        const firstValue = value[0];
        return allOptions.find((o) => o.value === firstValue)?.label;
      }
      return `${value.length} selected`;
    }
    return allOptions.find((o) => o.value === value)?.label;
  });

  function handleTriggerClick() {
    if (disabled) return;
    if (open) {
      handleClose();
      return;
    }
    void openAndFocusSearch();
  }

  /** Open without toggling and focus search, including programmatic keyboard entry. */
  export async function openAndFocusSearch() {
    if (disabled || (popupOwner && !popupOwner.active())) return;
    if (!open) {
      // Pre-compute highlight so the first render is correct
      highlightedIndex = findHighlightIndex();
      open = true;
      onopenchange?.(true);
    }

    if ((portal || collisionBoundary) && triggerRef) {
      updateContentPosition();
    }

    await tick();
    if (!open || disabled) return;

    if (portal || collisionBoundary) {
      updateContentPosition();
    }

    scrollHighlightedIntoView();

    if (searchable) {
      inputRef?.focus();
    }
  }

  function pinOpenWidth(node: HTMLDivElement) {
    // Measure the natural layout on each mount, before the entrance transform.
    // Clearing the previous width also lets a reopened panel fit updated options.
    node.style.removeProperty('width');
    openedWidth = Math.max(node.offsetWidth, triggerRef?.offsetWidth ?? 0);
    node.style.width = `${openedWidth}px`;
  }

  function resolveCollisionRect(): Pick<DOMRect, 'top' | 'right' | 'bottom' | 'left'> {
    const boundary =
      collisionBoundary === 'viewport'
        ? null
        : typeof collisionBoundary === 'string'
          ? document.querySelector<HTMLElement>(collisionBoundary)
          : collisionBoundary;
    if (boundary) return boundary.getBoundingClientRect();
    return { top: 0, right: window.innerWidth, bottom: window.innerHeight, left: 0 };
  }

  function updateContentPosition() {
    if (!triggerRef || !open || (!portal && !collisionBoundary)) return;
    const rect = triggerRef.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const boundary = resolveCollisionRect();
    const leftBoundary = Math.max(collisionPadding, boundary.left + collisionPadding);
    const rightBoundary = Math.min(
      viewportWidth - collisionPadding,
      boundary.right - collisionPadding,
    );
    const topBoundary = Math.max(collisionPadding, boundary.top + collisionPadding);
    const bottomBoundary = Math.min(
      viewportHeight - collisionPadding,
      boundary.bottom - collisionPadding,
    );
    const spaceBelow = Math.max(0, bottomBoundary - rect.bottom - 4);
    const spaceAbove = Math.max(0, rect.top - topBoundary - 4);
    const preferredDropdownHeight = contentMaxHeight ?? (portal ? 300 : 360);
    const contentRef = portal ? portalContentRef : inlineContentRef;
    // A dialog is transformed, so its portal uses local absolute coordinates.
    // The Portal wrapper is positioned and may sit after the dialog's body.
    const portalParent = portalContentRef?.offsetParent;
    const portalBounds = portalTarget
      ? (portalParent instanceof HTMLElement ? portalParent : portalTarget).getBoundingClientRect()
      : null;
    const portalPosition = portalTarget ? 'absolute' : 'fixed';
    if (side === 'left') {
      const width = contentRef?.offsetWidth || (portal ? 432 : 332);
      const right = rect.left - sideOffset;
      if (right - width >= leftBoundary) {
        // Align tops, then lift the panel only as far as the boundary needs.
        const maxHeight = Math.min(preferredDropdownHeight, bottomBoundary - topBoundary);
        const height = Math.min(contentRef?.offsetHeight || maxHeight, maxHeight);
        const top = Math.max(topBoundary, Math.min(rect.top, bottomBoundary - height));
        const left = right - width;
        inlineSide = 'left';
        if (portal) {
          portalStyle = `position: ${portalPosition}; top: ${top - (portalBounds?.top ?? 0)}px; left: ${left - (portalBounds?.left ?? 0)}px; max-height: ${maxHeight}px;`;
          return;
        }
        const containerRect = containerRef?.getBoundingClientRect() ?? rect;
        inlineStyle = `position: absolute; top: ${top - containerRect.top}px; bottom: auto; left: ${left - containerRect.left}px; max-height: ${maxHeight}px;`;
        return;
      }
    }
    const opensAbove = spaceBelow < preferredDropdownHeight && spaceAbove > spaceBelow;
    inlineSide = opensAbove ? 'top' : 'bottom';
    const maxHeight = Math.min(preferredDropdownHeight, opensAbove ? spaceAbove : spaceBelow);

    // Clamp horizontal position so dropdown doesn't overflow the viewport
    const availableWidth = Math.max(0, rightBoundary - leftBoundary);
    const dropdownWidth = Math.min(contentRef?.offsetWidth || (portal ? 432 : 332), availableWidth);
    const left = Math.max(leftBoundary, Math.min(rect.left, rightBoundary - dropdownWidth));
    const minWidth = Math.min(rect.width, availableWidth);

    if (portal) {
      if (opensAbove) {
        portalStyle = `position: ${portalPosition}; bottom: ${(portalBounds?.bottom ?? viewportHeight) - rect.top + 4}px; left: ${left - (portalBounds?.left ?? 0)}px; min-width: ${rect.width}px; max-height: ${maxHeight}px;`;
      } else {
        portalStyle = `position: ${portalPosition}; top: ${rect.bottom + 4 - (portalBounds?.top ?? 0)}px; left: ${left - (portalBounds?.left ?? 0)}px; min-width: ${rect.width}px; max-height: ${maxHeight}px;`;
      }
      return;
    }

    const containerRect = containerRef?.getBoundingClientRect() ?? rect;
    const relativeLeft = left - containerRect.left;
    if (opensAbove) {
      const bottom = containerRect.bottom - rect.top + 4;
      inlineStyle = `position: absolute; top: auto; bottom: ${bottom}px; left: ${relativeLeft}px; min-width: ${minWidth}px; max-width: ${availableWidth}px; max-height: ${maxHeight}px;`;
    } else {
      const top = rect.bottom - containerRect.top + 4;
      inlineStyle = `position: absolute; top: ${top}px; bottom: auto; left: ${relativeLeft}px; min-width: ${minWidth}px; max-width: ${availableWidth}px; max-height: ${maxHeight}px;`;
    }
  }

  function handleClose() {
    if (!open) return;
    open = false;
    searchValue = '';
    openSubmenu = null;
    submenuAnchorRef = null;
    highlightedIndex = -1;
    onopenchange?.(false);
  }

  function handleSelect(option: DropdownOption, event?: MouseEvent) {
    if (option.disabled) return;

    // Handle separator - do nothing
    if (option.type === 'separator') return;

    // Handle submenu - toggle submenu visibility
    if (option.type === 'submenu' && option.children?.length) {
      // Submenus are handled by hover, clicking does nothing
      return;
    }

    // Handle custom onclick handler
    if (option.onclick) {
      option.onclick();
      handleClose();
      return;
    }

    // Handle toggle type
    if (option.type === 'toggle') {
      // For toggles, we just call the onclick and let the parent handle state
      onchange?.(option.value, event);
      // Don't close on toggle
      return;
    }

    if (multiple) {
      const currentValues = Array.isArray(value) ? value : value ? [value] : [];
      const isSelected = currentValues.includes(option.value);
      const newValues = isSelected
        ? currentValues.filter((v) => v !== option.value)
        : [...currentValues, option.value];
      value = newValues;
      onchange?.(newValues, event);
    } else {
      value = option.value;
      onchange?.(option.value, event);
      if (closeOnSelect) handleClose();
    }
  }

  function positionSubmenu(anchor: HTMLElement) {
    const rect = anchor.getBoundingClientRect();
    if (!portalTarget) {
      submenuStyle = `position: fixed; top: ${rect.top + menuSubmenuAlignOffset}px; left: ${rect.right + 4}px;`;
      return;
    }
    const parent = submenuRef?.offsetParent;
    const bounds = (parent instanceof HTMLElement ? parent : portalTarget).getBoundingClientRect();
    submenuStyle = `position: absolute; top: ${rect.top + menuSubmenuAlignOffset - bounds.top}px; left: ${rect.right + 4 - bounds.left}px;`;
  }

  $effect(() => {
    if (!openSubmenu || !submenuRef || !submenuAnchorRef || !portalTarget) return;
    positionSubmenu(submenuAnchorRef);
  });

  // Handle submenu hover
  function handleSubmenuEnter(option: DropdownOption, event: Event) {
    if (option.type === 'submenu' && option.children?.length) {
      openSubmenu = option.value;
      // Position submenu to the right of the parent item
      const target = event.currentTarget as HTMLElement;
      submenuAnchorRef = target;
      positionSubmenu(target);
    }
  }

  function handleSubmenuLeave(event: MouseEvent) {
    // Only close if not moving to the submenu itself
    const relatedTarget = event.relatedTarget as HTMLElement;
    if (!relatedTarget?.closest('[data-submenu]')) {
      openSubmenu = null;
      submenuAnchorRef = null;
    }
  }

  function isSelected(optionValue: string): boolean {
    if (Array.isArray(value)) {
      return value.includes(optionValue);
    }
    return value === optionValue;
  }

  // Handle clicks outside
  function handleClickOutside(e: MouseEvent) {
    if (!containerRef || !open) return;
    const target = e.target as Node;
    // Check if click is inside container or inside portal content
    const isInsideContainer = containerRef.contains(target);
    const isInsideContent =
      (portalContentRef?.contains(target) ?? false) ||
      (inlineContentRef?.contains(target) ?? false);
    // Nested controls can portal their popup outside our clipped content.
    // Only treat popups owned by controls in THIS dropdown as inside.
    const content = portalContentRef ?? inlineContentRef;
    const isInsideOwnedPopup = Array.from(content?.querySelectorAll('[aria-controls]') ?? []).some(
      (control) =>
        control
          .getAttribute('aria-controls')
          ?.split(/\s+/)
          .some((id) => {
            const popup = document.getElementById(id);
            // Canonical Select exposes its inner viewport as the listbox.
            // The owning control also owns that popup's border and padding.
            const selectSurface = popup?.closest('[data-slot="select-content"]');
            return popup?.contains(target) || selectSurface?.contains(target);
          }),
    );
    if (!isInsideContainer && !isInsideContent && !isInsideOwnedPopup) {
      handleClose();
    }
  }

  // Scroll highlighted option into view
  function scrollHighlightedIntoView() {
    tick().then(() => {
      const container = portalContentRef ?? inlineContentRef ?? containerRef;
      if (!container || highlightedIndex < 0) return;
      const options = container.querySelectorAll('[role="option"][id]');
      const el = options[highlightedIndex] as HTMLElement | undefined;
      el?.scrollIntoView?.({ block: 'nearest' });
    });
  }

  function moveHighlight(nextIndex: number) {
    const container = portalContentRef ?? inlineContentRef ?? containerRef;
    const activeElement = document.activeElement;
    const shouldMoveFocus =
      activeElement instanceof HTMLElement &&
      activeElement.matches('[role="option"]') &&
      Boolean(container?.contains(activeElement));
    highlightedIndex = nextIndex;
    void tick().then(() => {
      const option = container?.querySelector<HTMLElement>(`#${uid}-option-${nextIndex}`);
      if (shouldMoveFocus) option?.focus({ preventScroll: true });
      option?.scrollIntoView?.({ block: 'nearest' });
    });
  }

  function moveHighlightByPage(direction: -1 | 1) {
    const content = portalContentRef ?? inlineContentRef ?? containerRef;
    const viewport = content?.querySelector<HTMLElement>('[data-scroll-container]');
    if (!viewport) return;
    const options = Array.from(viewport.querySelectorAll<HTMLElement>('[role="option"][id]'));
    const nextIndex = getPageTargetIndex(options, highlightedIndex, viewport, direction);
    if (nextIndex >= 0) moveHighlight(nextIndex);
  }

  function focusIsInDropdown(): boolean {
    const active = document.activeElement;
    if (!active || active === document.body) return true;
    return [containerRef, portalContentRef, inlineContentRef].some((el) => el?.contains(active));
  }

  // Handle keyboard
  function handleKeyDown(e: KeyboardEvent) {
    if (!open) return;
    // Composed controls own selection keys; an unconsumed Escape dismisses this layer.
    if (
      e.target instanceof Element &&
      e.target.closest(
        '[data-dropdown-header], [data-dropdown-footer], [data-dropdown-search-action]',
      ) &&
      (e.key !== 'Escape' || e.defaultPrevented)
    )
      return;

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        e.stopPropagation();
        if (selectableOptions.length > 0) {
          moveHighlight(Math.min(highlightedIndex + 1, selectableOptions.length - 1));
        }
        break;
      case 'ArrowUp':
        e.preventDefault();
        e.stopPropagation();
        if (selectableOptions.length > 0) {
          moveHighlight(Math.max(highlightedIndex - 1, 0));
        }
        break;
      case 'Home':
        e.preventDefault();
        e.stopPropagation();
        if (selectableOptions.length > 0) {
          moveHighlight(0);
        }
        break;
      case 'End':
        e.preventDefault();
        e.stopPropagation();
        if (selectableOptions.length > 0) {
          moveHighlight(selectableOptions.length - 1);
        }
        break;
      case 'PageDown':
      case 'PageUp':
        e.preventDefault();
        e.stopPropagation();
        moveHighlightByPage(e.key === 'PageDown' ? 1 : -1);
        break;
      case 'Enter':
        e.preventDefault();
        e.stopPropagation();
        if (highlightedIndex >= 0 && highlightedIndex < selectableOptions.length) {
          handleSelect(selectableOptions[highlightedIndex]);
          // A closing selection unmounts the panel; return focus to the trigger
          // like Escape does, unless the selection moved focus elsewhere.
          if (!open && focusIsInDropdown()) triggerRef?.focus();
        }
        break;
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        handleClose();
        triggerRef?.focus();
        break;
    }
  }

  onMount(() => {
    if (staticPosition) return;
    document.addEventListener('mousedown', handleClickOutside, true);
    // Listen for scroll (with capture to catch scrolling in any container) and resize
    window.addEventListener('scroll', updateContentPosition, true);
    window.addEventListener('resize', updateContentPosition);
  });

  onDestroy(() => {
    document.removeEventListener('mousedown', handleClickOutside, true);
    window.removeEventListener('scroll', updateContentPosition, true);
    window.removeEventListener('resize', updateContentPosition);
  });

  // Update portal position when dropdown opens
  $effect(() => {
    if (!staticPosition && open && (portal || collisionBoundary)) {
      // Use requestAnimationFrame to ensure DOM is ready
      requestAnimationFrame(() => updateContentPosition());
    }
  });

  // Size classes for trigger
  const sizeClasses: Record<DropdownTriggerSize, string> = {
    xs: 'h-(--control-height-compact) px-3',
    sm: 'h-(--control-height-small) px-3',
    md: 'h-(--control-height-medium) px-4',
    lg: 'h-(--control-height-large) px-4',
  };

  // Variant classes for trigger
  const variantClasses: Record<DropdownTriggerVariant, string> = {
    default: 'border border-border bg-transparent hover:bg-hover',
    ghost: 'border-0 bg-transparent hover:bg-hover active:bg-active',
    outline: 'border border-border bg-transparent hover:bg-hover active:bg-active',
    inline: 'border-0 bg-transparent p-0 h-auto hover:text-foreground',
  };
  const buttonVariant = $derived(
    variant === 'inline' ? 'plain' : variant === 'default' ? 'default' : variant,
  );
  const buttonSize = $derived(size === 'md' ? 'default' : size);

  // Check if we have any results
  const hasResults = $derived(
    groups.length > 0 ? filteredGroups.length > 0 : filteredOptions.length > 0,
  );

  // Preserve scroll position when groups/options update while dropdown is open
  // (e.g., when a provider refreshes its models)
  $effect(() => {
    // Subscribe to reactive data that can change while open
    filteredGroups;
    filteredOptions;

    if (!open) return;

    const container = portalContentRef ?? inlineContentRef ?? containerRef;
    const scrollEl = container?.querySelector('[data-scroll-container]');
    if (!scrollEl) return;

    const scrollTop = scrollEl.scrollTop;
    tick().then(() => {
      if (open && scrollEl) {
        scrollEl.scrollTop = scrollTop;
      }
    });
  });

  export function close() {
    handleClose();
  }

  export function focusTrigger() {
    triggerRef?.focus();
  }

  export function dismissAndFocusTrigger() {
    handleClose();
    queueMicrotask(() => triggerRef?.focus());
  }
</script>

<div
  bind:this={containerRef}
  data-slot="dropdown-root"
  class={cn('relative inline-block', className)}
>
  <!-- Trigger -->
  <Button
    bind:ref={triggerRef}
    id={triggerId}
    type="button"
    onclick={handleTriggerClick}
    onkeydown={handleKeyDown}
    {disabled}
    class={cn(
      'type-caption inline-flex cursor-pointer items-center gap-2 rounded-(--radius-medium) font-medium',
      'disabled:cursor-not-allowed disabled:opacity-50',
      sizeClasses[size],
      variantClasses[variant],
      triggerClass,
    )}
    aria-haspopup="listbox"
    aria-expanded={open}
    aria-controls={open ? listboxId : undefined}
    active={open}
    variant={buttonVariant}
    size={buttonSize}
  >
    {#if trigger}
      {@render trigger({ open, value })}
    {:else}
      <span class="truncate text-left flex-1 {!displayLabel ? 'text-muted-foreground' : ''}">
        {displayLabel ?? placeholder}
      </span>
      <Fa icon={faChevronDown} class="size-4! shrink-0 text-muted-foreground" />
    {/if}
  </Button>

  <!-- Content (inline, no portal) -->
  {#if open && !portal}
    {#if staticPosition}
      <!-- svelte-ignore a11y_no_static_element_interactions (static catalog keyboard boundary) -->
      <div
        bind:this={inlineContentRef}
        use:registerOwnedContent
        class={cn(menuOverlay(), 'relative z-(--layer-popover) min-w-full w-full', contentClass)}
        data-static-position
        data-slot="dropdown-content"
        onkeydown={handleKeyDown}
      >
        {@render dropdownContent(false)}
      </div>
    {:else}
      <!-- svelte-ignore a11y_no_static_element_interactions (keyboard boundary for nested popup controls) -->
      <div
        bind:this={inlineContentRef}
        use:registerOwnedContent
        use:pinOpenWidth
        style:width={openedWidth === undefined ? undefined : `${openedWidth}px`}
        in:panelEnter={menuOverlayTransition.enter}
        out:panelExit={menuOverlayTransition.exit}
        class={cn(
          menuOverlay(),
          'absolute z-(--layer-popover) min-w-full w-max',
          collisionBoundary ? 'flex flex-col' : 'top-full left-0 mt-1',
          contentClass,
        )}
        style={collisionBoundary ? inlineStyle : undefined}
        data-side={collisionBoundary ? inlineSide : undefined}
        data-collision-aware={collisionBoundary ? 'true' : undefined}
        data-slot="dropdown-content"
        onkeydown={handleKeyDown}
      >
        {@render dropdownContent(Boolean(collisionBoundary))}
      </div>
    {/if}
  {/if}
</div>

<!-- Portal content (renders outside overflow:hidden containers) -->
{#if open && portal && !staticPosition}
  <Portal target={portalTarget ?? popupOwner?.target() ?? 'body'} zIndex="var(--layer-popover)">
    <!-- svelte-ignore a11y_no_static_element_interactions (keyboard boundary for nested popup controls) -->
    <div
      bind:this={portalContentRef}
      use:registerOwnedContent
      use:pinOpenWidth
      style:width={openedWidth === undefined ? undefined : `${openedWidth}px`}
      in:panelEnter={menuOverlayTransition.enter}
      out:panelExit={menuOverlayTransition.exit}
      class={cn(menuOverlay(), 'w-max flex flex-col', contentClass)}
      style={portalStyle}
      data-side={inlineSide}
      data-slot="dropdown-content"
      onkeydown={handleKeyDown}
    >
      {@render dropdownContent(true)}
    </div>
  </Portal>
{/if}

{#snippet dropdownContent(isPortal: boolean)}
  <!-- Header -->
  {#if header}
    <div
      data-dropdown-header
      class={cn('border-b border-border', isPortal && 'shrink-0', headerClass)}
    >
      {@render header()}
    </div>
  {/if}

  <!-- Search Input -->
  {#if searchable}
    <div class={cn('flex w-full items-center gap-1 px-2 pt-1 pb-1', isPortal && 'shrink-0')}>
      <Input
        bind:ref={inputRef}
        type="text"
        variant="search"
        class={inputClass}
        {placeholder}
        role="searchbox"
        aria-label={searchAriaLabel}
        aria-controls={listboxId}
        aria-activedescendant={highlightedIndex >= 0
          ? `${uid}-option-${highlightedIndex}`
          : undefined}
        value={searchValue}
        oninput={(e) => (searchValue = e.currentTarget.value)}
        onkeydown={handleKeyDown}
        noFocusStyle
      />
      {#if searchAction}
        <div class="flex shrink-0 items-center gap-1" data-dropdown-search-action>
          {@render searchAction()}
        </div>
      {/if}
    </div>
    <!-- Screen reader announcement for filtered results -->
    {#if searchValue}
      <div class="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {selectableOptions.length === 1
          ? m.ui_dropdown_resultsFound_one()
          : m.ui_dropdown_resultsFound_many({ count: formatInteger(selectableOptions.length) })}
      </div>
    {/if}
  {/if}

  <!-- Options -->
  <div
    id={listboxId}
    data-scroll-container
    role="listbox"
    aria-labelledby={triggerId}
    tabindex="-1"
    onkeydown={handleKeyDown}
    class={cn(
      isPortal || fillContentHeight ? 'flex-1 min-h-0' : 'max-h-[300px]',
      'overflow-y-auto p-1',
      searchable && 'pt-0',
    )}
  >
    <ListHighlight
      activeIndex={hoverIndex >= 0 ? hoverIndex : null}
      onactiveindexchange={(index) => {
        if (index !== null) {
          highlightedIndex = selectableOptions.findIndex(
            (option) => option === hoverOptions[index],
          );
        }
      }}
    />
    {#if groups.length > 0}
      <!-- Grouped options -->
      {#each filteredGroups as group, groupIndex (group.key)}
        <div transition:rowTransition={{ tier: 'fast' }}>
          {#if groupHeader}
            {@render groupHeader({ group, groupIndex })}
          {:else if group.label}
            <div
              class="type-caption px-2 {groupIndex === 0
                ? ''
                : 'pt-3 border-t border-border'} py-1 text-xs font-medium text-muted-foreground sticky top-0 z-10 bg-popover"
            >
              {#if group.icon}
                <Fa icon={group.icon} class="inline-block mr-1.5 h-3 w-3" />
              {/if}
              {group.label}
            </div>
          {/if}

          {#each group.options as option (option.value)}
            <div transition:rowTransition={{ tier: 'fast' }}>
              {@render optionItem(option)}
            </div>
          {/each}
        </div>
      {/each}
    {:else}
      <!-- Flat options -->
      {#each filteredOptions as option (option.value)}
        <div transition:rowTransition={{ tier: 'fast' }}>
          {@render optionItem(option)}
        </div>
      {/each}
    {/if}

    <!-- Empty state -->
    {#if !hasResults}
      {#if searchValue && allOptions.length > 0}
        <!-- Search yielded no results but there are options available -->
        <div
          class="type-caption py-1 px-3 text-left text-muted-foreground"
          data-dropdown-no-results
        >
          <span>{m.ui_dropdown_noResultsFor_label({ query: searchValue })}</span>
        </div>
      {:else if empty}
        {@render empty()}
      {:else}
        <div
          class="type-caption min-h-(--control-height-small) px-2 py-1 text-left text-muted-foreground"
        >
          {m.ui_dropdown_noResults_label()}
        </div>
      {/if}
    {/if}
  </div>

  <!-- Footer -->
  {#if footer}
    <div
      data-dropdown-footer
      class={cn('border-t border-border', isPortal ? 'shrink-0' : 'px-2 py-2.5')}
    >
      {@render footer()}
    </div>
  {/if}
{/snippet}

{#snippet optionItem(option: DropdownOption, popupRole: 'listbox' | 'menu' = 'listbox')}
  {@const optionIndex = selectableOptions.findIndex((o) => o.value === option.value)}
  <!-- i18n-ignore (scanner false positive: `<` comparison inside the const expression) -->
  {@const isHighlighted =
    highlightedIndex >= 0 &&
    highlightedIndex < selectableOptions.length &&
    selectableOptions[highlightedIndex]?.value === option.value}
  {@const submenuOpen =
    option.type === 'submenu' && !!option.children?.length && openSubmenu === option.value}
  {@const submenuId = `${uid}-submenu-${encodeURIComponent(option.value)}`}
  <!-- Separator type -->
  {#if option.type === 'separator'}
    <div class="my-1 h-px bg-border"></div>
  {:else}
    <!-- Regular option or submenu trigger -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="relative"
      onmouseover={(e) => handleSubmenuEnter(option, e)}
      onfocus={(e) => handleSubmenuEnter(option, e)}
      onfocusin={(e) => handleSubmenuEnter(option, e)}
      onmouseleave={handleSubmenuLeave}
    >
      <Button
        variant="plain"
        type="button"
        id={optionIndex >= 0 ? `${uid}-option-${optionIndex}` : undefined}
        onclick={(e) => handleSelect(option, e)}
        disabled={option.disabled}
        data-disabled={option.disabled ? '' : undefined}
        data-highlighted={isHighlighted ? 'true' : undefined}
        data-menu-item
        style="scroll-margin-top: var(--control-height-medium)"
        class={cn(menuItem(), 'h-auto gap-1.5 overflow-hidden', rowClass, option.class)}
        role={popupRole === 'menu' ? 'menuitem' : 'option'}
        aria-selected={popupRole === 'listbox' ? isSelected(option.value) : undefined}
        aria-haspopup={option.type === 'submenu' ? 'menu' : undefined}
        aria-expanded={popupRole === 'menu' && option.type === 'submenu'
          ? openSubmenu === option.value
          : undefined}
        aria-controls={submenuOpen ? submenuId : undefined}
        tabindex={isHighlighted && !option.disabled ? 0 : -1}
      >
        {#if item}
          {@render item({ option, selected: isSelected(option.value), highlighted: isHighlighted })}
        {:else}
          {#if multiple && option.type !== 'toggle'}
            <!-- Checkbox for multiple select -->
            <div
              class={cn(
                'h-5 w-5 shrink-0 mr-1 rounded-md border border-muted-foreground/30',
                'flex items-center justify-center bg-transparent',
              )}
            >
              {#if isSelected(option.value)}
                <Fa icon={faCheck} class="h-3 w-3 text-foreground" />
              {/if}
            </div>
          {/if}

          <!-- Avatar -->
          {#if option.avatar}
            <img src={option.avatar} alt="" class="h-5 w-5 rounded-full shrink-0" />
          {/if}

          <!-- Icon -->
          {#if option.icon}
            <Fa icon={option.icon} class="h-4 w-4 shrink-0 text-ghost" />
          {/if}

          <!-- Label & Description (inline) -->
          <div class="flex-1 min-w-0 truncate">
            <span>{option.label}</span>
            {#if option.description}
              <span class="text-subtle"> · {option.description}</span>
            {/if}
          </div>

          <!-- End label (like "default") -->
          {#if option.endLabel}
            <span class="text-ui text-subtle">{option.endLabel}</span>
          {/if}

          <!-- Shortcut -->
          {#if option.shortcut}
            <span class="text-xs text-subtle">{option.shortcut}</span>
          {/if}

          <!-- Trailing switch, submenu arrow, or single-select check -->
          {#if option.type === 'toggle'}
            <Indicator state={option.checked ? 'on' : 'off'} />
          {:else if option.type === 'submenu'}
            <Fa icon={faChevronRight} class="h-3 w-3 shrink-0 text-ghost" />
          {:else if !multiple && !option.type && isSelected(option.value)}
            <!-- Checkmark for single select -->
            <Fa icon={faCheck} class="h-4 w-4 shrink-0 text-foreground" />
          {/if}
        {/if}
      </Button>

      <!-- Submenu (rendered in portal for proper positioning; owned via the trigger's aria-controls) -->
      {#if option.type === 'submenu' && option.children?.length && openSubmenu === option.value}
        <Portal
          zIndex="calc(var(--layer-popover) + 1)"
          target={portalTarget ?? popupOwner?.target() ?? 'body'}
        >
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div
            bind:this={submenuRef}
            use:registerOwnedContent
            id={submenuId}
            data-submenu
            in:panelEnter={menuOverlayTransition.enter}
            out:panelExit={menuOverlayTransition.exit}
            class={cn(menuOverlay(), 'min-w-45 overflow-hidden py-1')}
            style={submenuStyle}
            onmouseleave={() => {
              openSubmenu = null;
              submenuAnchorRef = null;
            }}
            role="menu"
            data-side="right"
            tabindex="-1"
          >
            <ListHighlight />
            {#each deduplicateOptions(option.children) as child (child.value)}
              {@render optionItem(child, 'menu')}
            {/each}
          </div>
        </Portal>
      {/if}
    </div>
  {/if}
{/snippet}
