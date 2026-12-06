<script lang="ts">
  /**
   * Guided in-app Claude Code sign-in dialog (`providers.authFlow.*`,
   * PROTOCOL §5.62). Mounted once in `AppDialogHosts.svelte`; supports
   * `static` mode for sandbox previews.
   */
  import { untrack } from 'svelte';
  import {
    faArrowUpRightFromSquare,
    faCheck,
    faChevronRight,
    faTerminal,
    faTriangleExclamation,
  } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import { m } from '$shared/paraglide/messages.js';
  import { FormDialog } from '$lib/components/patterns/confirm';
  import { FormActions, FormField } from '$lib/components/patterns/form';
  import {
    Button,
    CopyButton,
    Input,
    IntentMarkLoader,
  } from '$lib/components/patterns/settings/custom-controls';
  import { selectIsDaemonLocal } from '$store/renderer/slices/daemon-health/daemon-health-selectors';
  import { store as appStore } from '$store/renderer/store';
  import { stashAuthFlowCode } from '../auth-flow-code-stash';
  import { selectProviderAuthFlow } from '../provider-auth-flow-selectors';
  import {
    claudeAuthFlowClosed,
    claudeAuthFlowOpenBrowserRequested,
    claudeAuthFlowRetryRequested,
    claudeAuthFlowSubmitCodeRequested,
    claudeAuthFlowUseTerminalRequested,
  } from '../provider-auth-flow-slice';

  interface Props {
    /** Render in place instead of as a modal overlay (component previews). */
    static?: boolean;
    /** Pre-expand the manual code fallback section (component previews). */
    fallbackOpen?: boolean;
  }

  let { static: staticPosition = false, fallbackOpen = false }: Props = $props();

  const authFlow$ = selectProviderAuthFlow();
  const isDaemonLocal$ = selectIsDaemonLocal();
  const flowState = $derived($authFlow$);
  const isDaemonLocal = $derived($isDaemonLocal$);
  const flow = $derived(flowState.flow);
  const phase = $derived(flow?.phase ?? (flowState.startError ? 'failed' : 'preparing'));
  const isSetupToken = $derived((flow?.mode ?? flowState.lastStartParams?.mode) === 'setupToken');
  const preferManual = $derived(
    !isDaemonLocal && (flowState.relayUnavailable || !flow?.callbackPort),
  );

  let codeInput = $state('');
  let manualOpen = $state(untrack(() => fallbackOpen));
  let trackedFlowId = $state<string | null>(null);

  // Reset the local code field when a new flow starts or the dialog closes.
  $effect(() => {
    const currentId = flow?.flowId ?? null;
    const isOpen = flowState.open;
    untrack(() => {
      if (!isOpen || currentId !== trackedFlowId) {
        codeInput = '';
        manualOpen = fallbackOpen;
        trackedFlowId = currentId;
      }
    });
  });

  // Auto-open the manual code section if the daemon only captured a manual URL
  // or when connected to a remote daemon without local loopback callback forwarding.
  $effect(() => {
    if (
      flow?.phase === 'awaiting_browser' &&
      ((!flow.browserAuthUrl && Boolean(flow.manualAuthUrl)) ||
        (preferManual && Boolean(flow.manualAuthUrl || flow.acceptsCode)))
    ) {
      manualOpen = true;
    }
  });

  const primaryAuthUrl = $derived(
    preferManual
      ? (flow?.manualAuthUrl ?? flow?.browserAuthUrl ?? null)
      : (flow?.browserAuthUrl ?? flow?.manualAuthUrl ?? null),
  );
  const distinctManualUrl = $derived(
    flow?.manualAuthUrl && flow.manualAuthUrl !== primaryAuthUrl ? flow.manualAuthUrl : null,
  );
  const canUseTerminal = $derived(
    flowState.origin !== null &&
      flowState.origin.kind !== 'setupToken' &&
      (phase === 'preparing' ||
        phase === 'awaiting_browser' ||
        phase === 'failed' ||
        phase === 'timed_out' ||
        phase === 'cancelled'),
  );

  const title = $derived.by(() => {
    if (isSetupToken) return m.providers_authFlow_setupTokenTitle_label();
    if (flowState.origin?.kind === 'profileFolderLogin' && flowState.origin.profileName) {
      return m.providers_authFlow_signInProfileTitle_label({ name: flowState.origin.profileName });
    }
    return m.providers_authFlow_signInTitle_label();
  });

  const errorMessage = $derived.by(() => {
    if (flowState.startError) return flowState.startError;
    if (phase === 'cancelled') return m.providers_authFlow_cancelled_label();
    const err = flow?.error;
    if (!err) {
      return phase === 'timed_out'
        ? m.providers_authFlow_timedOut_label()
        : m.providers_authFlow_failed_label();
    }
    switch (err.code) {
      case 'cli-unavailable':
        return m.providers_authFlow_cliUnavailable_error();
      case 'subscription-required':
        return m.providers_authFlow_subscriptionRequired_error();
      case 'timed-out':
        return m.providers_authFlow_timedOut_label();
      default:
        return err.message || m.providers_authFlow_failed_label();
    }
  });

  const diagnostic = $derived(flow?.error?.diagnostic ?? null);

  function closeDialog() {
    codeInput = '';
    appStore.dispatch(claudeAuthFlowClosed());
  }

  function handleOpenBrowser() {
    appStore.dispatch(claudeAuthFlowOpenBrowserRequested('primary'));
  }

  function handleOpenManualPage() {
    if (distinctManualUrl) {
      appStore.dispatch(claudeAuthFlowOpenBrowserRequested('manual'));
    }
  }

  function handleSubmitCode() {
    const trimmed = codeInput.trim();
    if (!trimmed || flowState.submittingCode) return;
    stashAuthFlowCode(trimmed);
    appStore.dispatch(claudeAuthFlowSubmitCodeRequested());
  }

  function handleRetry() {
    codeInput = '';
    appStore.dispatch(claudeAuthFlowRetryRequested());
  }

  function handleUseTerminal() {
    codeInput = '';
    appStore.dispatch(claudeAuthFlowUseTerminalRequested());
  }

  function handleFormSubmit() {
    if (phase === 'awaiting_browser' && codeInput.trim()) {
      handleSubmitCode();
    } else if (phase === 'succeeded') {
      closeDialog();
    } else if (phase === 'failed' || phase === 'timed_out' || phase === 'cancelled') {
      handleRetry();
    }
  }
</script>

{#if flowState.open}
  <FormDialog
    open={flowState.open}
    static={staticPosition}
    size="wide"
    {title}
    dismissOnInteractOutside={false}
    onSubmit={handleFormSubmit}
    onCancel={closeDialog}
  >
    <div class="space-y-4" data-testid="claude-auth-flow-dialog" data-phase={phase}>
      {#if phase === 'preparing'}
        <div class="flex items-center gap-3 py-2" role="status">
          <IntentMarkLoader size={16} class="shrink-0 text-muted-foreground" />
          <p class="type-body text-foreground">{m.providers_authFlow_preparing_label()}</p>
        </div>
      {:else if phase === 'awaiting_browser'}
        <p class="type-body text-muted-foreground">
          {isSetupToken
            ? m.providers_authFlow_awaitingBrowserToken_description()
            : m.providers_authFlow_awaitingBrowser_description()}
        </p>

        {#if primaryAuthUrl}
          <div class="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="primary"
              onclick={handleOpenBrowser}
              data-testid="claude-auth-flow-open-browser"
            >
              <Fa icon={faArrowUpRightFromSquare} class="size-3.5" />
              {m.providers_authFlow_openBrowser_label()}
            </Button>
            <CopyButton
              text={primaryAuthUrl}
              size="sm"
              label={m.providers_authFlow_copyLink_label()}
            />
          </div>
        {/if}

        {#if flow?.acceptsCode || distinctManualUrl}
          <details
            class="group rounded-md border border-border"
            bind:open={manualOpen}
            data-testid="claude-auth-flow-fallback"
          >
            <summary
              class="flex cursor-pointer list-none items-center gap-2 px-3 py-2 type-caption text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden"
            >
              <Fa
                icon={faChevronRight}
                class="size-2.5 transition-transform group-open:rotate-90"
              />
              {m.providers_authFlow_fallbackSummary_label()}
            </summary>
            <div class="space-y-2.5 border-t border-border px-3 py-2.5">
              {#if distinctManualUrl}
                <p class="type-caption text-muted-foreground">
                  {m.providers_authFlow_manualLink_description()}
                </p>
                <div class="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onclick={handleOpenManualPage}
                    data-testid="claude-auth-flow-open-manual"
                  >
                    <Fa icon={faArrowUpRightFromSquare} class="size-3" />
                    {m.providers_authFlow_openManualPage_label()}
                  </Button>
                  <CopyButton text={distinctManualUrl} size="sm" />
                </div>
              {/if}

              {#if flow?.acceptsCode}
                <FormField
                  label={m.providers_authFlow_code_label()}
                  error={flowState.codeError ?? undefined}
                >
                  {#snippet control(props)}
                    <div class="flex items-center gap-2">
                      <Input
                        {...props}
                        type="text"
                        bind:value={codeInput}
                        placeholder={m.providers_authFlow_code_placeholder()}
                        autocomplete="off"
                        spellcheck={false}
                        class="font-mono"
                        disabled={flowState.submittingCode}
                        data-testid="claude-auth-flow-code-input"
                      />
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        loading={flowState.submittingCode}
                        disabled={flowState.submittingCode || codeInput.trim() === ''}
                        onclick={handleSubmitCode}
                        data-testid="claude-auth-flow-submit-code"
                      >
                        {m.providers_authFlow_submitCode_label()}
                      </Button>
                    </div>
                  {/snippet}
                </FormField>
              {/if}
            </div>
          </details>
        {/if}
      {:else if phase === 'verifying'}
        <div class="flex items-center gap-3 py-2" role="status">
          <IntentMarkLoader size={16} class="shrink-0 text-muted-foreground" />
          <p class="type-body text-foreground">
            {isSetupToken
              ? m.providers_authFlow_savingToken_label()
              : m.providers_authFlow_verifying_label()}
          </p>
        </div>
      {:else if phase === 'succeeded'}
        <div class="flex items-start gap-3 py-1" role="status">
          <span
            class="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-success/15 text-success"
          >
            <Fa icon={faCheck} class="size-3" />
          </span>
          <div class="min-w-0 space-y-1">
            <p class="type-body font-medium! text-foreground">
              {#if isSetupToken}
                {m.providers_authFlow_tokenSaved_label()}
              {:else if flow?.identity?.email}
                {m.providers_authFlow_succeededAs_label({ email: flow.identity.email })}
              {:else}
                {m.providers_authFlow_succeeded_label()}
              {/if}
            </p>
            {#if flow?.identity?.subscriptionType}
              <p class="type-caption text-muted-foreground">
                {flow.identity.subscriptionType}
              </p>
            {/if}
          </div>
        </div>
      {:else if phase === 'failed' || phase === 'timed_out' || phase === 'cancelled'}
        <div class="space-y-3" role="alert">
          <div class="flex items-start gap-2.5">
            <Fa icon={faTriangleExclamation} class="mt-0.5 size-4 shrink-0 text-danger" />
            <p class="type-body text-foreground">{errorMessage}</p>
          </div>

          {#if diagnostic}
            <details class="group rounded-md border border-border">
              <summary
                class="flex cursor-pointer list-none items-center gap-2 px-3 py-2 type-caption text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden"
              >
                <Fa
                  icon={faChevronRight}
                  class="size-2.5 transition-transform group-open:rotate-90"
                />
                {m.providers_authFlow_details_label()}
              </summary>
              <pre
                class="overflow-x-auto border-t border-border bg-muted/50 px-3 py-2 font-mono type-code text-muted-foreground whitespace-pre-wrap break-words">{diagnostic}</pre>
            </details>
          {/if}
        </div>
      {/if}
    </div>

    {#snippet footer()}
      <FormActions class="w-full">
        {#snippet destructive()}
          {#if canUseTerminal}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onclick={handleUseTerminal}
              data-testid="claude-auth-flow-use-terminal"
            >
              <Fa icon={faTerminal} class="size-3" />
              {m.providers_authFlow_useTerminal_label()}
            </Button>
          {/if}
        {/snippet}
        {#snippet secondary()}
          {#if phase !== 'succeeded'}
            <Button type="button" variant="ghost" onclick={closeDialog}>
              {m.modals_bulkActionConfirm_cancel_label()}
            </Button>
          {/if}
        {/snippet}
        {#snippet primary()}
          {#if phase === 'succeeded'}
            <Button type="button" variant="primary" onclick={closeDialog}>
              {m.settings_providerProfileKinds_done_label()}
            </Button>
          {:else if phase === 'failed' || phase === 'timed_out' || phase === 'cancelled'}
            <Button
              type="button"
              variant="primary"
              onclick={handleRetry}
              data-testid="claude-auth-flow-retry"
            >
              {m.settings_providerProfileKinds_tryAgain_label()}
            </Button>
          {/if}
        {/snippet}
      </FormActions>
    {/snippet}
  </FormDialog>
{/if}
