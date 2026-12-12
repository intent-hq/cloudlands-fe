<script lang="ts">
  import { crispOut, springIn } from '$lib/motion';
  import { faArrowsRotate, faExclamationTriangle } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';

  import { faSettings } from '$lib/icons/phosphor-icons';
  import type { ProviderLoadError } from './model-picker-provider-errors';
  import { m } from '$shared/paraglide/messages.js';
  import { Button } from '$lib/components/ui/button';

  interface Props {
    isLoadingModels: boolean;
    hideRetry?: boolean;
    blockingLoadError: ProviderLoadError | null;
    hasNoAvailableProvider?: boolean;
    hostManaged?: boolean;
    onOpenProviderSettings: () => void;
    onLogin?: () => void;
    onRetry: () => void;
  }

  let {
    isLoadingModels,
    hideRetry = false,
    blockingLoadError,
    hasNoAvailableProvider = false,
    hostManaged = false,
    onOpenProviderSettings,
    onLogin,
    onRetry,
  }: Props = $props();
</script>

<!-- Dropdown supplies OPTION_LIST_CONTAINER_CLASS; branches match its menu item horizontal padding. -->
<div
  class="py-1 text-left"
  in:springIn={{ tier: 'fast', y: 0, scale: 1 }}
  out:crispOut={{ tier: 'fast' }}
>
  {#if hasNoAvailableProvider}
    <div class="flex items-start gap-2.5 px-(--model-picker-row-gutter) py-3" role="status">
      <div class="min-w-0">
        <div class="type-body font-medium text-foreground">
          {m.chat_modelPicker_noProviderAvailable_title()}
        </div>
        <div class="type-caption mt-0.5 leading-snug text-subtle">
          {hostManaged
            ? m.hostExecution_providerSetup_description()
            : m.chat_modelPicker_noProviderAvailable_description()}
        </div>
        {#if !hostManaged}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            class="mt-2"
            onclick={onOpenProviderSettings}
          >
            <Fa icon={faSettings} class="h-3 w-3" />
            {m.chat_modelPicker_noProviderAvailable_openSettings_label()}
          </Button>
        {/if}
      </div>
      <Fa icon={faExclamationTriangle} class="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning-ink" />
    </div>
  {:else if isLoadingModels}
    {#each [4, 3] as itemCount, i}
      <div>
        <div class="px-(--model-picker-row-gutter) pt-3 pb-1 flex items-start gap-2">
          <div class="h-3 w-16 bg-muted/60 rounded animate-pulse"></div>
          <div class="size-3.5 rounded bg-muted/60 animate-pulse"></div>
        </div>
        {#each Array.from(Array(itemCount), (_, i) => i) as j}
          <div class="px-(--model-picker-row-gutter) py-2 flex items-start gap-2">
            <div class="flex-1 min-w-0">
              <div
                class="h-3.5 rounded bg-muted/40 animate-pulse"
                style="width: {60 + ((j * 17 + i * 23) % 30)}%; animation-delay: {(i * itemCount +
                  j) *
                  75}ms"
              ></div>
            </div>
          </div>
        {/each}
      </div>
    {/each}
  {:else if blockingLoadError}
    <div class="flex flex-col items-start gap-2.5 py-4 px-(--model-picker-row-gutter) text-left">
      <div class="flex items-start gap-1.5 text-danger">
        <span class="type-body font-medium">{m.chat_modelPicker_loadFailed_label()}</span>
        <Fa icon={faExclamationTriangle} class="h-3.5 w-3.5" />
      </div>
      <div
        class="type-caption max-w-[280px] whitespace-normal [overflow-wrap:anywhere] text-left leading-tight text-muted-foreground"
      >
        <div>{blockingLoadError.displayText}</div>
        {#if blockingLoadError.hint}
          <div class="mt-1 text-subtle">{blockingLoadError.hint}</div>
        {/if}
      </div>
      {#if onLogin || !hideRetry}
        <div class="flex items-center gap-2">
          {#if onLogin}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="model-picker-login-button"
              onclick={onLogin}
            >
              {m.settings_providers_logIn()}
            </Button>
          {/if}
          {#if !hideRetry}
            <Button type="button" variant="secondary" size="sm" onclick={onRetry}>
              <Fa icon={faArrowsRotate} class="h-3 w-3" />
              {m.chat_modelPicker_retry_label()}
            </Button>
          {/if}
        </div>
      {/if}
    </div>
  {:else}
    <div
      class="flex flex-col items-start gap-2.5 py-4 px-(--model-picker-row-gutter) text-left text-muted-foreground"
    >
      <span class="type-body">{m.chat_modelPicker_noModels_label()}</span>
      {#if !hideRetry}
        <Button type="button" variant="secondary" size="sm" onclick={onRetry}>
          <Fa icon={faArrowsRotate} class="h-3 w-3" />
          {m.chat_modelPicker_retry_label()}
        </Button>
      {/if}
    </div>
  {/if}
</div>
