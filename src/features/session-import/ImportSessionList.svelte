<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import { Combobox, type ComboboxOption } from '$lib/components/ui/combobox';
  import { faChevronDown, faHistory } from '$lib/icons/phosphor-icons';
  import { formatCompactRelativeTime, formatFullDateTime } from '$lib/i18n/format';
  import Fa from 'svelte-fa';
  import { m } from '$shared/paraglide/messages.js';
  import { pushEscapeLayer } from '$lib/utils/escapeLayers';
  import { workspacePickerStyles } from '$lib/components/workspace/initializer/workspace-picker-styles';
  import { Select } from '$lib/components/ui/select';
  import AgentProviderIcon, {
    hasProviderIcon,
  } from '$features/agent/components/AgentProviderIcon.svelte';
  import {
    importableSessionKey,
    type ImportableSession,
    type ImportableSessionProvider,
  } from './importable-session';
  import { cwdBasename, sessionSearchText } from './utils/session-import-match';

  /**
   * The searchable session list of the Sessions tab (codebase selector and
   * onboarding). Presentational; the host owns loading and import.
   */
  interface Props {
    /** `loading` and `error` describe the first, unfiltered page. */
    status: 'loading' | 'ready' | 'error';
    sessions: ImportableSession[];
    /** Typed queries; the host also runs them on the daemon. Rows filter locally meanwhile. */
    onquerychange?: (query: string) => void;
    onselect: (session: ImportableSession) => void;
    onretry: () => void;
    onclose?: () => void;
    providerLabel?: (provider: string) => string;
    /** Providers the daemon listed; a filter shows when more than one can list. */
    providers?: ImportableSessionProvider[];
    /** Selected provider id; '' shows every provider. */
    providerFilter?: string;
    onproviderchange?: (provider: string) => void;
    open?: boolean;
    inputRef?: HTMLInputElement | null;
    /** Why a row cannot be picked (no codebase for it), or null when it can. */
    disabledReason?: (session: ImportableSession) => string | null;
    /** Key (`provider:sessionId`) of the picked session, shown as selected. */
    selectedKey?: string;
    /** Clicks inside it (filter, Refresh) do not dismiss the list on an inline host such as onboarding; a host popup is covered by Combobox. Defaults to the list itself. */
    interactionRoot?: HTMLElement | null;
  }

  let {
    status,
    sessions,
    onquerychange,
    onselect,
    onretry,
    onclose,
    providerLabel,
    providers = [],
    providerFilter = '',
    onproviderchange,
    open = true,
    inputRef = $bindable(null),
    disabledReason,
    selectedKey = '',
    interactionRoot = null,
  }: Props = $props();

  let root = $state<HTMLElement | null>(null);
  let providerMenuOpen = $state(false);
  let providerTrigger = $state<HTMLElement | null>(null);

  // A host picker's window-level Escape layer would otherwise close the whole picker.
  $effect(() => {
    if (!providerMenuOpen) return;
    return pushEscapeLayer(() => {
      providerMenuOpen = false;
      providerTrigger?.focus({ preventScroll: true });
    });
  });

  function keepOpenForOwnControls(event: PointerEvent) {
    const area = interactionRoot ?? root;
    if (event.target instanceof Node && area?.contains(event.target)) event.preventDefault();
  }

  const optionValue = (key: string) => `session:${key}`;

  function optionFor(session: ImportableSession): ComboboxOption {
    return {
      value: optionValue(importableSessionKey(session)),
      disabled: !!disabledReason?.(session),
      label: session.title.trim() || m.sessionImport_list_untitled_label(),
      // Every searchable field, so the daemon's matches survive the row filter.
      description: sessionSearchText(session),
      data: session,
    };
  }

  const listedProviders = $derived(providers.filter((provider) => provider.status === 'ok'));
  const providerItems = $derived([
    { value: 'all', label: m.sessionImport_list_allProviders_label() },
    ...listedProviders.map((provider) => ({ value: provider.id, label: provider.label })),
  ]);
  const failedProviders = $derived(providers.filter((provider) => provider.status === 'error'));
  const options = $derived(
    sessions
      .filter((session) => !providerFilter || session.provider === providerFilter)
      .map(optionFor),
  );

  function labelFor(provider: string): string {
    return (
      providers.find((entry) => entry.id === provider)?.label ??
      providerLabel?.(provider) ??
      provider
    );
  }
  let query = $state('');

  /** The session's last write, or null for an undated session (no date shown). */
  function updatedDate(session: ImportableSession): Date | null {
    if (session.updatedAt === null) return null;
    const date = new Date(session.updatedAt);
    return Number.isNaN(date.getTime()) ? null : date;
  }
</script>

<div
  bind:this={root}
  class="flex min-h-0 flex-1 flex-col"
  data-testid="import-session-list"
  data-status={status}
>
  {#if status === 'error'}
    <div class="flex flex-col items-start gap-2 px-4 py-3" role="alert">
      <p class="type-caption text-muted-foreground" data-testid="import-session-error">
        {m.sessionImport_list_loadFailed_error()}
      </p>
      <Button variant="ghost" size="sm" onclick={onretry}
        >{m.sessionImport_list_retry_label()}</Button
      >
    </div>
  {:else}
    <Combobox
      {options}
      value={selectedKey ? optionValue(selectedKey) : ''}
      {open}
      loading={status === 'loading'}
      bind:inputRef
      ariaLabel={m.sessionImport_list_ariaLabel()}
      placeholder={m.sessionImport_list_search_placeholder()}
      searchPlaceholder={m.sessionImport_list_search_placeholder()}
      emptyText={query.trim()
        ? m.sessionImport_list_noResults_message()
        : m.sessionImport_list_empty_message()}
      footer={failedProviders.length > 0 ? providerNotes : undefined}
      inputAction={listedProviders.length > 1 ? providerSelect : undefined}
      staticPosition
      inputVariant="search"
      size="compact"
      class="flex min-h-0 flex-1 flex-col gap-1 px-2 pt-1 pb-2"
      inputClass="shrink-0"
      rowClass="{workspacePickerStyles.row} flex-wrap"
      viewportClass="min-h-0 max-h-none flex-1 p-0"
      contentClass="flex min-h-0 max-h-none flex-1 flex-col border-0 shadow-none"
      onquerychange={(next) => {
        query = next;
        onquerychange?.(next);
      }}
      oncommit={(_, option) => onselect(option.data as ImportableSession)}
      oninteractoutside={keepOpenForOwnControls}
      onopenchange={(next) => {
        if (!next) onclose?.();
      }}
    >
      {#snippet optionIcon(option)}
        {@const provider = (option.data as ImportableSession).provider}
        {#if hasProviderIcon(provider)}
          <AgentProviderIcon providerId={provider} size={16} class="size-4" />
        {:else}
          <Fa icon={faHistory} class={workspacePickerStyles.icon} />
        {/if}
      {/snippet}
      {#snippet optionDescription(option)}
        {@const session = option.data as ImportableSession}
        {@const updated = updatedDate(session)}
        {@const reason = disabledReason?.(session) ?? null}
        <span
          class="type-caption order-last flex min-w-0 basis-full items-center gap-1.5 ps-6 text-muted-foreground"
          data-testid="import-session-meta"
        >
          <span class="shrink-0">{labelFor(session.provider)}</span>
          {#if updated && session.updatedAt}
            <span aria-hidden="true">·</span>
            <time class="shrink-0" datetime={session.updatedAt} title={formatFullDateTime(updated)}
              >{formatCompactRelativeTime(updated)}</time
            >
          {/if}
          <span aria-hidden="true">·</span>
          <span class="min-w-0 truncate" title={session.cwd}>{cwdBasename(session.cwd)}</span>
          {#if reason}
            <span aria-hidden="true">·</span>
            <span class="min-w-0 shrink truncate" data-testid="import-session-disabled-reason"
              >{reason}</span
            >
          {:else if session.gitBranch}
            <span aria-hidden="true">·</span>
            <span class="min-w-0 max-w-1/3 shrink truncate" title={session.gitBranch}
              >{session.gitBranch}</span
            >
          {/if}
        </span>
      {/snippet}
    </Combobox>
  {/if}
</div>

{#snippet providerSelect()}
  <Select.Root
    bind:open={providerMenuOpen}
    value={providerFilter || 'all'}
    items={providerItems}
    onchange={(next) => onproviderchange?.(next === 'all' ? '' : next)}
  >
    <Select.Trigger
      bind:ref={providerTrigger}
      variant="ghost"
      class="h-(--control-height-small) max-w-40 gap-1.5 px-2 font-normal text-muted-foreground"
      aria-label={m.sessionImport_list_providerFilter_ariaLabel()}
      data-testid="import-session-provider-filter"
    >
      {#if providerFilter && hasProviderIcon(providerFilter)}
        <AgentProviderIcon providerId={providerFilter} size={14} class="size-3.5" monochrome />
      {/if}
      <span class="min-w-0 truncate"
        >{providerFilter
          ? labelFor(providerFilter)
          : m.sessionImport_list_allProviders_label()}</span
      >
      <Fa icon={faChevronDown} class="size-3 shrink-0" />
    </Select.Trigger>
    <Select.Content portal class="w-max min-w-40">
      {#each providerItems as item (item.value)}
        <Select.Item value={item.value} label={item.label}>
          <span class="flex min-w-0 items-center gap-2">
            {#if item.value !== 'all' && hasProviderIcon(item.value)}
              <AgentProviderIcon providerId={item.value} size={14} class="size-3.5" monochrome />
            {/if}
            <span class="min-w-0 truncate">{item.label}</span>
          </span>
        </Select.Item>
      {/each}
    </Select.Content>
  </Select.Root>
{/snippet}

{#snippet providerNotes()}
  <div class="flex flex-col gap-0.5" data-testid="import-session-provider-notes">
    {#each failedProviders as provider (provider.id)}
      <p class="type-caption text-muted-foreground">
        {m.sessionImport_list_providerFailed_note({ provider: provider.label })}
      </p>
    {/each}
  </div>
{/snippet}
