<script lang="ts">
  import WorkspaceActionItems from './WorkspaceActionItems.svelte';
  import {
    resolveEditorIcon,
    resolveEditorFallbackIcon,
  } from '$lib/components/shared/icons/editor-icon';
  import type { IconWeight } from 'phosphor-svelte';
  import Fa from '$lib/components/shared/icons/FaWrapper.svelte';
  import { faChevronDown, faChevronLeft } from '@fortawesome/free-solid-svg-icons';
  import { Button } from '$lib/components/ui/button';
  import { ShortcutChip } from '$lib/components/ui/kbd';
  import { truncatedTitle } from '$lib/actions/observe-overflow';
  import * as Menu from '$lib/components/ui/menu';
  import { formatShortcut } from '$lib/utils/shortcuts';
  import type { MenuAction } from './WorkspaceActionsMenu.svelte';

  let {
    actions,
    menu,
    iconWeight,
    onClose,
    selection,
  }: {
    actions: MenuAction[];
    menu: boolean;
    iconWeight?: IconWeight;
    onClose?: () => void;
    selection?: 'single';
  } = $props();
  let expandedId: string | null = $state(null);
  const uid = $props.id();
  function activate(action: MenuAction) {
    if (action.disabled || action.disabledReason !== undefined) return;
    action.onClick();
    if (action.closeOnSelect !== false) onClose?.();
  }
</script>

{#snippet actionIcon(action: MenuAction)}
  {#if action.editor}
    {@const EditorIcon = resolveEditorIcon(action.editor)}
    {#if action.editor.iconBase64}<img
        src="data:image/png;base64,{action.editor.iconBase64}"
        alt=""
        class="size-4"
      />
    {:else if EditorIcon}<EditorIcon size={16} />
    {:else}<Fa icon={resolveEditorFallbackIcon(action.editor.category)} size={16} />{/if}
  {:else if action.iconSnippet}{@render action.iconSnippet()}
  {:else if action.icon}<Fa
      icon={action.icon}
      weight={iconWeight}
      size={16}
      class={action.variant === 'destructive' ? 'text-current' : 'text-muted-foreground'}
    />{/if}
{/snippet}

{#snippet label(action: MenuAction)}
  {#if action.disabledReason}
    <span class="min-w-0 flex-1 text-left">
      <span class="block truncate" use:truncatedTitle={action.label}>{action.label}</span>
      <span class="block text-muted-foreground" aria-hidden="true" data-menu-action-reason
        >{action.disabledReason}</span
      >
    </span>
  {:else}
    <span
      class="min-w-0 truncate text-left {action.detail ? 'flex-[1_0_auto]' : 'flex-1'}"
      use:truncatedTitle={action.label}>{action.label}</span
    >
  {/if}
  {#if action.detail}<span
      class="ml-4 min-w-0 truncate {action.detailTone === 'danger'
        ? 'text-danger'
        : Menu.menuDescription}"
      data-menu-action-detail
      use:truncatedTitle={action.detail}>{action.detail}</span
    >{/if}
  {#if action.shortcut}<span
      class={menu ? 'ml-4 flex h-lh shrink-0 items-center' : 'ml-4'}
      aria-hidden="true"><ShortcutChip>{formatShortcut(action.shortcut)}</ShortcutChip></span
    >{/if}
{/snippet}

{#each actions as action (action.id)}
  {@const hasIcon = !!(action.editor || action.iconSnippet || action.icon)}
  {@const unavailable = action.disabled || action.disabledReason !== undefined}
  {@const reasonId = action.disabledReason ? `${uid}-${action.id}-reason` : undefined}
  {#snippet leading()}{@render actionIcon(action)}{/snippet}
  {#if action.dividerBefore}
    {#if menu}<Menu.Separator />{:else}<div class="my-1 h-px bg-border" role="separator"></div>{/if}
  {/if}
  {#if menu}
    {#if action.submenu}
      <Menu.Sub>
        <Menu.SubTrigger
          leading={hasIcon ? leading : undefined}
          disabled={unavailable}
          aria-describedby={reasonId}
          data-action-id={action.id}
        >
          {@render label(action)}
        </Menu.SubTrigger>
        <Menu.SubContent
          class="w-60"
          aria-describedby={action.note ? `${uid}-${action.id}-note` : undefined}
        >
          {#if action.selection === 'single'}
            <Menu.RadioGroup
              value={action.submenu.find((item) => item.checked)?.id ?? ''}
              aria-label={action.label}
            >
              <WorkspaceActionItems
                actions={action.submenu.filter((item) => item.checked !== undefined)}
                selection="single"
                {menu}
                {iconWeight}
                {onClose}
              />
            </Menu.RadioGroup>
            <WorkspaceActionItems
              actions={action.submenu.filter((item) => item.checked === undefined)}
              {menu}
              {iconWeight}
              {onClose}
            />
          {:else}
            <WorkspaceActionItems actions={action.submenu} {menu} {iconWeight} {onClose} />
          {/if}
          {#if action.note}
            <Menu.Separator />
            <p
              id={`${uid}-${action.id}-note`}
              class="type-caption px-2 py-1 {Menu.menuDescription}"
              data-menu-action-note
            >
              {action.note}
            </p>
          {/if}
        </Menu.SubContent>
      </Menu.Sub>
    {:else if selection === 'single' && action.checked !== undefined}
      <Menu.RadioItem
        leading={hasIcon ? leading : undefined}
        value={action.id}
        disabled={unavailable}
        aria-describedby={reasonId}
        closeOnSelect={action.closeOnSelect ?? true}
        onSelect={() => activate(action)}
        data-action-id={action.id}
      >
        {@render label(action)}
      </Menu.RadioItem>
    {:else if action.checked !== undefined}
      <Menu.CheckboxItem
        leading={hasIcon ? leading : undefined}
        checked={action.checked}
        indicator={action.indicator}
        disabled={unavailable}
        aria-describedby={reasonId}
        closeOnSelect={action.closeOnSelect ?? true}
        onSelect={() => activate(action)}
        data-action-id={action.id}
      >
        {@render label(action)}
      </Menu.CheckboxItem>
    {:else}
      <Menu.Item
        leading={hasIcon ? leading : undefined}
        destructive={action.variant === 'destructive'}
        disabled={unavailable}
        aria-describedby={reasonId}
        onSelect={() => activate(action)}
        data-action-id={action.id}
      >
        {@render label(action)}
      </Menu.Item>
    {/if}
  {:else if action.id === 'open-in' && action.submenu}
    <WorkspaceActionItems actions={action.submenu} {menu} {iconWeight} {onClose} />
  {:else}
    <Button
      variant="ghost"
      size="sm"
      class="w-full justify-start gap-2 {action.variant === 'destructive'
        ? 'text-danger hover:text-danger'
        : ''}"
      disabled={unavailable}
      aria-describedby={reasonId}
      aria-expanded={action.submenu ? expandedId === action.id : undefined}
      onclick={() =>
        action.submenu
          ? (expandedId = expandedId === action.id ? null : action.id)
          : activate(action)}
    >
      <span class="flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
        {@render actionIcon(action)}
      </span>
      {@render label(action)}
      {#if action.submenu}<Fa
          icon={expandedId === action.id ? faChevronDown : faChevronLeft}
          size={12}
        />
      {:else if action.checked !== undefined}<Menu.Indicator
          state={action.checked ? 'checked' : 'empty'}
        />{/if}
    </Button>
    {#if action.submenu && expandedId === action.id}
      <div class="pl-4">
        <WorkspaceActionItems actions={action.submenu} {menu} {iconWeight} {onClose} />
        {#if action.note}
          <p class="type-caption px-2 py-1 {Menu.menuDescription}" data-menu-action-note>
            {action.note}
          </p>
        {/if}
      </div>
    {/if}
  {/if}
  {#if action.disabledReason}
    <span id={reasonId} class="sr-only">{action.disabledReason}</span>
  {/if}
{/each}
