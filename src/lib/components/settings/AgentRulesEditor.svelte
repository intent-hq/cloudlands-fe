<script lang="ts">
  import {
    selectCanAdministerHost,
    selectPrincipalActionContext,
  } from '$store/renderer/slices/principal/principal-selectors';
  import { onMount } from 'svelte';
  import Fa from 'svelte-fa';
  import {
    faRotateLeft,
    faCheck,
    faCircleExclamation,
    faTriangleExclamation,
  } from '@fortawesome/free-solid-svg-icons';
  import {
    Button,
    IntentMarkLoader,
    Textarea,
  } from '$lib/components/patterns/settings/custom-controls';
  import { store as appStore } from '$store/renderer/store';
  import {
    agentRulesEditorOpened,
    agentRulesEditorClosed,
    agentRulesContentChanged,
    saveAgentRules,
    undoAgentRulesChanges,
  } from '$store/renderer/slices/user-preferences/user-preferences-slice';
  import {
    selectAgentRulesEditor,
    selectAgentRulesHaveChanges,
  } from '$store/renderer/slices/user-preferences/user-preferences-selectors';
  import { m } from '$shared/paraglide/messages.js';
  import { formatInteger, formatNumber } from '$lib/i18n/format';

  interface Props {
    class?: string;
  }

  let { class: className = '' }: Props = $props();

  // Character limit constants - similar to WorkspaceRulesEditor
  const MAX_RULES_LENGTH = 50000; // 50k characters
  const WARNING_THRESHOLD = 40000; // 80% of max

  const admission$ = selectPrincipalActionContext();
  const canEdit$ = selectCanAdministerHost();
  const editor$ = selectAgentRulesEditor();
  const hasChanges$ = selectAgentRulesHaveChanges();
  let rulesContent = $derived($editor$.content);
  let loading = $derived($editor$.loading);
  let errorMessage = $derived($editor$.errorMessage);
  let hasChanges = $derived($hasChanges$);
  let saveStatus = $derived($editor$.saveStatus);

  // Derived character limit state
  let charCount = $derived(rulesContent.length);
  let isOverLimit = $derived(charCount > MAX_RULES_LENGTH);
  let isApproachingLimit = $derived(charCount > WARNING_THRESHOLD && !isOverLimit);
  let charCountPercentage = $derived(
    Math.min(100, Math.round((charCount / MAX_RULES_LENGTH) * 100)),
  );
  let excessChars = $derived(isOverLimit ? charCount - MAX_RULES_LENGTH : 0);

  onMount(() => {
    appStore.dispatch(agentRulesEditorOpened());
    return () => appStore.dispatch(agentRulesEditorClosed());
  });

  function handleKeyDown(e: KeyboardEvent) {
    // Save immediately on Cmd/Ctrl + S
    if ((e.metaKey || e.ctrlKey) && e.key === 's') {
      e.preventDefault();
      if ($canEdit$) appStore.dispatch(saveAgentRules());
    }
  }
</script>

<svelte:window onkeydown={handleKeyDown} />

<div class="h-full flex flex-col gap-4 {className}">
  <div
    class="flex min-h-(--control-height-compact) min-w-0 shrink-0 items-center justify-between gap-3"
  >
    <p class="type-body text-muted-foreground">
      {m.settings_agentRules_description()}
    </p>
    <div class="flex shrink-0 items-center gap-2">
      <div
        data-testid="agent-rules-saved-indicator"
        class="transition-opacity duration-spring-moderate ease-spring-moderate motion-reduce:transition-none {saveStatus ===
        'saved'
          ? 'opacity-100'
          : 'opacity-0'}"
      >
        <Fa icon={faCheck} class="w-3.5 h-3.5 text-emerald-500" />
      </div>
      {#if $canEdit$ && hasChanges}
        <div data-testid="agent-rules-header">
          <Button
            variant="ghost-light"
            size="xs"
            onclick={() => appStore.dispatch(undoAgentRulesChanges())}
          >
            <Fa icon={faRotateLeft} class="w-3 h-3" />
            {m.settings_agentRules_undoChanges()}
          </Button>
        </div>
      {/if}
    </div>
  </div>

  {#if !$canEdit$}
    <p class="type-body text-muted-foreground">
      {m.settings_agentSettings_ownerOnly_description()}
    </p>
  {/if}

  {#if errorMessage}
    <div
      class="bg-danger-background/10 border border-danger/20 text-danger px-4 py-2 rounded-md type-body shrink-0"
    >
      {errorMessage}
    </div>
  {/if}

  <!-- Character limit warning/error callout -->
  {#if isOverLimit}
    <div
      class="flex items-center gap-2 p-3 bg-danger-background/10 border border-danger/30 rounded-md text-danger shrink-0"
    >
      <Fa icon={faCircleExclamation} class="w-4 h-4 flex-shrink-0" />
      <span class="type-body">
        {m.settings_agentRules_overLimitCallout({
          max: formatInteger(MAX_RULES_LENGTH),
          excess: formatInteger(excessChars),
        })}
      </span>
    </div>
  {:else if isApproachingLimit}
    <div
      class="flex items-center gap-2 p-3 bg-warning/10 border border-warning/30 rounded-md text-warning-ink shrink-0"
    >
      <Fa icon={faTriangleExclamation} class="w-4 h-4 flex-shrink-0" />
      <span class="type-body">
        {m.settings_agentRules_approachingLimit({
          percent: formatNumber(charCountPercentage / 100, {
            style: 'percent',
            maximumFractionDigits: 0,
          }),
        })}
      </span>
    </div>
  {/if}

  {#if loading}
    <div class="flex items-center type-body text-subtle">
      <IntentMarkLoader size={16} class="mr-2" />
      {m.settings_agentRules_loading()}
    </div>
  {:else}
    <div class="agent-rules-document grow flex flex-col min-h-0 max-w-4xl">
      {#key $admission$}
        <Textarea
          value={rulesContent}
          readonly={!$canEdit$}
          oninput={(event) => {
            if ($canEdit$) appStore.dispatch(agentRulesContentChanged(event.currentTarget.value));
          }}
          variant="inline"
          spellcheck="true"
          aria-label={m.settings_section_globalInstructions()}
          aria-invalid={isOverLimit || undefined}
          placeholder={m.settings_agentRules_placeholder()}
          class="type-body text-foreground leading-relaxed grow rounded-(--radius-large) bg-card px-6 py-6 hover:bg-card focus-visible:bg-card md:px-12 md:py-10 placeholder:text-muted-foreground/50!"
        />
      {/key}
    </div>

    <!-- Character count indicator - only show when approaching or over limit -->
    {#if isApproachingLimit || isOverLimit}
      <div
        class="flex items-center justify-end shrink-0 {isOverLimit
          ? 'text-danger'
          : 'text-warning-ink'}"
      >
        <span>
          {m.settings_autoSave_limitUsed({
            percent: formatNumber(charCountPercentage / 100, {
              style: 'percent',
              maximumFractionDigits: 0,
            }),
          })}
        </span>
      </div>
    {/if}
  {/if}
</div>

<style>
  .agent-rules-document :global(textarea) {
    field-sizing: content;
    min-height: 50vh;
    resize: none;
  }

  .bg-warning\/10 {
    background-color: hsla(38, 92%, 50%, 0.1);
  }

  .border-warning\/30 {
    border-color: hsla(38, 92%, 50%, 0.3);
  }
</style>
