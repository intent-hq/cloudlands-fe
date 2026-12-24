<script lang="ts">
  import type { IconWeight } from 'phosphor-svelte';
  import { DropdownMenu as MenuPrimitive } from 'bits-ui';
  import type { Snippet } from 'svelte';
  import type { IconDefinition } from '$lib/icons/phosphor-icons';
  import Fa from '$lib/components/shared/icons/FaWrapper.svelte';
  import { cn } from '$lib/utils.js';
  import type { WithoutChildrenOrChild } from '$lib/utils.js';
  import { menuItem } from './menu-recipes';
  import Indicator from './menu-indicator.svelte';
  import { useMenuIconColumn } from './menu-layout-context.svelte';

  let {
    ref = $bindable(null),
    checked = $bindable(false),
    indeterminate = $bindable(false),
    closeOnSelect = false,
    indicator = 'check',
    class: className,
    icon,
    iconWeight,
    leading,
    children,
    ...restProps
  }: WithoutChildrenOrChild<MenuPrimitive.CheckboxItemProps> & {
    children?: Snippet;
    icon?: IconDefinition;
    iconWeight?: IconWeight;
    leading?: Snippet;
    indicator?: 'check' | 'switch' | 'checkbox';
  } = $props();
  const reserveIcon = useMenuIconColumn(() => !!(icon || leading || indicator === 'checkbox'));
</script>

<MenuPrimitive.CheckboxItem
  bind:ref
  bind:checked
  bind:indeterminate
  data-slot="menu-checkbox-item"
  data-menu-item
  data-selection-appearance={indicator === 'checkbox' || (indicator === 'switch' && !indeterminate)
    ? 'indicator'
    : undefined}
  {closeOnSelect}
  class={cn(menuItem(), className)}
  {...restProps}
>
  {#if indicator === 'checkbox'}
    <span data-slot="menu-checkbox-box" class="first-line-icon" aria-hidden="true">
      <span
        data-state={indeterminate ? 'indeterminate' : checked ? 'checked' : 'unchecked'}
        class={cn(
          'menu-checkbox-indicator inline-flex size-3.5 shrink-0 items-center justify-center border-muted-foreground/45 bg-card transition-[border-color,background-color] duration-spring-fast ease-spring-fast group-hover/menu-item:border-foreground/70 group-focus/menu-item:border-foreground/70 motion-reduce:transition-none',
          'data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground data-[state=checked]:group-hover/menu-item:border-primary data-[state=checked]:group-focus/menu-item:border-primary',
          'data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary data-[state=indeterminate]:text-primary-foreground data-[state=indeterminate]:group-hover/menu-item:border-primary data-[state=indeterminate]:group-focus/menu-item:border-primary',
        )}
      >
        <svg class="menu-checkbox-mark size-[75%]" viewBox="0 0 12 12" aria-hidden="true">
          {#if indeterminate}
            <path class="menu-checkbox-line" d="M2.5 6h7" />
          {:else}
            <path class:drawn={checked} d="m2.25 6.25 2.25 2.2 5.25-5" />
          {/if}
        </svg>
      </span>
    </span>
  {:else if icon || leading || reserveIcon()}
    <span
      data-slot="menu-item-leading"
      class="first-line-icon w-(--menu-icon-size)"
      aria-hidden="true"
    >
      {#if leading}
        {@render leading()}
      {:else if icon}
        <Fa {icon} weight={iconWeight} size={16} class="size-4 text-muted-foreground" />
      {/if}
    </span>
  {/if}
  {@render children?.()}
  {#if indicator !== 'checkbox'}
    <Indicator
      state={indicator === 'switch' && !indeterminate
        ? checked
          ? 'on'
          : 'off'
        : indeterminate
          ? 'mixed'
          : checked
            ? 'checked'
            : 'empty'}
    />
  {/if}
</MenuPrimitive.CheckboxItem>

<style>
  .menu-checkbox-indicator {
    border-width: 1.5px;
    border-style: solid;
    border-radius: calc(var(--radius-small) / 2);
  }

  .menu-checkbox-mark path {
    fill: none;
    stroke: hsl(var(--primary-foreground));
    stroke-linecap: round;
    stroke-linejoin: round;
    stroke-width: 1.75;
    stroke-dasharray: 12;
    stroke-dashoffset: 12;
    transition: stroke-dashoffset var(--spring-fast) var(--spring-fast-ease);
  }

  .menu-checkbox-mark path.drawn,
  .menu-checkbox-mark path.menu-checkbox-line {
    stroke-dashoffset: 0;
  }

  @container style(--motion-reduced: 1) {
    .menu-checkbox-mark path {
      transition: none;
    }
  }
</style>
