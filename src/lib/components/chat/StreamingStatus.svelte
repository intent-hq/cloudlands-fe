<!--
  StreamingStatus.svelte

  Streaming status indicator:
  - Normal: Intent mark with "Thinking"
  - Slot/memory wait: "Thinking" plus a red row explaining the admission wait
  - Error/Timeout: failure card with the cause, Retry, and Details
-->
<script lang="ts">
  import { onDestroy, type Snippet } from 'svelte';
  import { crispOut, fade } from '$lib/motion';
  import Fa from 'svelte-fa';
  import {
    faCircleExclamation,
    faRotateRight,
    faExclamationTriangle,
    faStop,
  } from '@fortawesome/free-solid-svg-icons';
  import { Button } from '$lib/components/ui/button';
  import { faTerminal } from '$lib/icons/phosphor-icons';
  import { cn } from '$lib/utils/cn';
  import { navigateToSettings } from '$lib/utils/workspace-navigation';
  import type { FeOwnedSessionState } from '$store/renderer/slices/agent-session/agent-session-types';
  import CopyButton from '$lib/components/ui/CopyButton.svelte';
  import RelativeTime from '$lib/components/ui/RelativeTime.svelte';
  import {
    deriveErrorDisplay,
    formatElapsed,
    getActiveStalledEvent,
    getLatestThinkingStatusEvent,
    getStatusMarkVariant,
  } from './streaming-status-utils';
  import { m } from '$shared/paraglide/messages.js';
  import FailureDetails from './FailureDetails.svelte';
  import StreamingTypingIndicator from './StreamingTypingIndicator.svelte';

  interface Props {
    /** Whether streaming is active */
    isStreaming?: boolean;
    /** Whether processing (waiting for response) */
    isProcessing?: boolean;
    /** Hide the normal loading row when the shared Working indicator is already visible. */
    showThinking?: boolean;
    /** When the last streaming chunk was received (timestamp in ms) */
    lastChunkTime?: number | null;
    /** Whether we've received the first real chunk (distinct from lastChunkTime which is set on 'start') */
    receivedFirstChunk?: boolean;
    /** Current streaming content length (to know if we've received anything) */
    streamingContentLength?: number;
    /** Error message if connection failed */
    error?: string | null;
    recoveryState?: 'attempting' | 'queued' | 'action-needed' | 'inactive';
    /**
     * Daemon-derived corrupted-session flag (monorepo#940) — when true, the
     * error surface shows recreate-aware copy instead of the raw error.
     */
    sessionCorrupted?: boolean;
    /** ISO timestamp of when the failure occurred - renders a live "failed X ago" */
    failedAt?: string | null;
    /**
     * Provider auth-failure login guidance: when the error matches the
     * provider's auth-error patterns, shows the copyable login command (and
     * the claude-code desktop-app caveat) instead of just the raw error.
     */
    authGuidance?: {
      loginCommandHint: string;
      showClaudeDesktopNote: boolean;
    } | null;
    /** Model unavailable info - when set, shows retry with suggested model */
    modelUnavailable?: {
      failedModel: string;
      nextAvailableModel: string;
    } | null;
    /**
     * Provider usage-limit recovery (#4455): set when the daemon reported
     * `errorCode: "quota-exceeded"` for the failed turn. `providerId` is the
     * provider that ran out (already excluded from `quotaRetryProviders`).
     * The banner leads with the available alternatives but keeps a plain
     * retry on the same provider: usage limits reset, so a later retry there
     * can succeed.
     */
    quotaExceeded?: { providerId: string; displayName?: string } | null;
    /**
     * Alternative providers offerable for a quota retry — enabled, installed
     * and authenticated, minus the exhausted one. Empty means no alternative
     * is usable, so the card offers only Retry.
     */
    quotaRetryProviders?: Array<{ id: string; displayName: string }>;
    /** Transient lifecycle status events from the backend */
    statusEvents?: Array<{
      phase: string;
      message: string;
      level: 'info' | 'warn' | 'error';
      timestamp: number;
    }>;
    /** When streaming/processing started (timestamp ms) - used to calculate reveal delay */
    streamingStartTime?: number | null;
    /** Whether a permission request is pending - if true, hide the thinking indicator */
    hasPendingPermission?: boolean;
    /**
     * Daemon admission hint (PROTOCOL §6.5): while `waiting` is true the turn
     * is parked for a free agent slot or memory headroom, so the row explains
     * the wait instead of leaving a bare "Thinking" that looks stalled.
     */
    processQueueHint?: FeOwnedSessionState['processQueueHint'];
    /** Guarded retry callback; queued input may still need terminal session recovery. */
    onRetry?: () => void;
    /** Sign-in failures: run the login command in Intent's terminal. */
    onRunLogin?: () => void;
    /** Callback to retry with a specific model */
    onRetryWithModel?: (model: string) => void;
    /**
     * Callback to retry the failed turn on a different provider (#4455).
     * Switches the live session to `providerId` and redrives the turn.
     */
    onRetryWithProvider?: (providerId: string) => void;
    /** Callback to stop streaming */
    onStop?: () => void;
    /** Callback to cancel the stalled turn and re-send the last input (monorepo#3402) */
    onStalledRetry?: () => void;
    /**
     * Shown in place of the phase line while the turn works, e.g. the cloud
     * machine start line before the agent's machine is up. A stall row (with
     * Stop and Retry) still shows below it.
     */
    startLine?: Snippet | null;
    /** Additional class names */
    class?: string;
  }

  let {
    isStreaming = false,
    isProcessing = false,
    showThinking = true,
    lastChunkTime = null,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    receivedFirstChunk = false,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    streamingContentLength = 0,
    error = null,
    recoveryState,
    sessionCorrupted = false,
    failedAt = null,
    authGuidance = null,
    modelUnavailable = null,
    quotaExceeded = null,
    quotaRetryProviders = [],
    statusEvents = [],
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    streamingStartTime = null,
    hasPendingPermission = false,
    processQueueHint = undefined,
    onRetry,
    onRunLogin,
    onRetryWithModel,
    onRetryWithProvider,
    onStop,
    onStalledRetry,
    startLine = null,
    class: className = '',
  }: Props = $props();

  // Determine current status
  type Status = 'normal' | 'error' | 'model-unavailable' | 'quota-exceeded';

  const attempting = $derived(
    recoveryState ? recoveryState === 'attempting' : isStreaming || isProcessing,
  );
  let status: Status = $derived.by(() => {
    if (attempting) return 'normal';
    if (modelUnavailable) return 'model-unavailable';
    // The quota card keeps its plain Retry (limits reset) even when no other
    // provider is usable; it only drops the "switch provider" hint then.
    if (quotaExceeded) return 'quota-exceeded';
    if (error) return 'error';
    return 'normal';
  });

  /**
   * Display name of the exhausted provider. It cannot be looked up in
   * `quotaRetryProviders` — that list deliberately EXCLUDES the exhausted
   * provider — so the parent supplies the catalog display name alongside the
   * id. The raw id is the fallback so a provider the renderer has no catalog
   * row for still names itself rather than rendering an empty code span.
   */
  let quotaProviderLabel = $derived(
    quotaExceeded ? (quotaExceeded.displayName ?? quotaExceeded.providerId) : '',
  );

  // Should we show at all?
  // Don't show thinking indicator when waiting for permission - the permission UI takes over.
  let visible = $derived(
    error || modelUnavailable || ((isStreaming || isProcessing) && !hasPendingPermission),
  );
  let turnActive = $derived(
    status === 'normal' && (isStreaming || isProcessing) && !hasPendingPermission,
  );
  // Slot/memory-budget wait: shown alongside "Thinking" (the turn is open, just
  // parked). It also explains any concurrent stall, so it supersedes that row.
  let queueWait = $derived(turnActive && processQueueHint?.waiting ? processQueueHint : null);
  // Daemon-reported mid-turn stall (monorepo#3402): only meaningful while the
  // turn is still active — turn end/failure clears statusEvents or flips
  // status away from 'normal', so the stalled row can never outlive the turn.
  let startLineVisible = $derived(turnActive && !!startLine);
  const rowOffsetClass = 'mt-[var(--space-3)]';
  let stalledEvent = $derived(
    turnActive && !queueWait ? getActiveStalledEvent(statusEvents, lastChunkTime) : null,
  );
  let thinkingVisible = $derived(showThinking && turnActive && !stalledEvent && !startLine);
  let queueWaitMessage = $derived(
    queueWait
      ? queueWait.reason === 'memory-budget'
        ? m.chat_streamingStatus_memoryWait_label({ used: queueWait.used, cap: queueWait.cap })
        : m.chat_streamingStatus_slotWait_label({ used: queueWait.used, cap: queueWait.cap })
      : null,
  );

  function openAgentBackendSettings() {
    void navigateToSettings({ hash: 'agent-backend' });
  }
  // Skips stalled events: an active stall has its own row, and a superseded
  // one must not leak its stale message into the returning thinking indicator.
  let latestStatusEvent = $derived(getLatestThinkingStatusEvent(statusEvents));
  let markVariant = $derived(getStatusMarkVariant(latestStatusEvent?.phase));

  let nowMs = $state(Date.now());
  let elapsedInterval: ReturnType<typeof setInterval> | undefined;
  // The thinking row's elapsed text is only revealed on hover, so it is
  // refreshed on pointerenter and ticks only while hovered; the stalled row's
  // duration is always visible and ticks whenever it is shown.
  let thinkingHovered = $state(false);
  let thinkingElapsedTicking = $derived(thinkingVisible && !!latestStatusEvent && thinkingHovered);

  function clearElapsedInterval() {
    if (elapsedInterval === undefined) return;
    clearInterval(elapsedInterval);
    elapsedInterval = undefined;
  }

  $effect(() => {
    if (!thinkingElapsedTicking && !stalledEvent) {
      clearElapsedInterval();
      return;
    }
    nowMs = Date.now();
    clearElapsedInterval();
    elapsedInterval = setInterval(() => (nowMs = Date.now()), 1_000);
    return clearElapsedInterval;
  });

  onDestroy(clearElapsedInterval);

  let elapsedTime = $derived(
    latestStatusEvent
      ? m.chat_streamingStatus_elapsedAgo_label({
          duration: formatElapsed(nowMs - latestStatusEvent.timestamp),
        })
      : null,
  );

  // Live "No model activity for N" copy. The daemon emits the stalled event
  // only after measuring `silentMs` of silence, so anchor at
  // `timestamp - silentMs` to reflect the actual silence duration rather
  // than starting the counter at the emission time.
  let stalledElapsed = $derived(
    stalledEvent
      ? formatElapsed(nowMs - (stalledEvent.timestamp - (stalledEvent.silentMs ?? 0)))
      : null,
  );

  let hasRecoveryAction = $derived(
    status === 'quota-exceeded'
      ? !!onRetryWithProvider && (quotaRetryProviders.length > 0 || !!onRetry)
      : status === 'model-unavailable'
        ? !!onRetryWithModel
        : status === 'error' && !!onRetry && !attempting,
  );

  // Error surface copy: recreate-aware when the daemon flagged the session
  // corrupted (monorepo#940), otherwise identical to the raw-error rendering.
  let errorDisplay = $derived(deriveErrorDisplay(error, sessionCorrupted));
</script>

{#if startLineVisible && startLine}
  <div class="{rowOffsetClass} {className}" data-stream-start-line>
    {@render startLine()}
  </div>
{/if}

<StreamingTypingIndicator
  visible={thinkingVisible}
  message={m.chat_streamingStatus_thinking_label()}
  showMessage={false}
  lifecycleMessage={latestStatusEvent?.message}
  elapsed={elapsedTime}
  onHoverChange={(hovered) => (thinkingHovered = hovered)}
  variant={markVariant}
  class="{rowOffsetClass} {className}"
/>

{#if queueWait && queueWaitMessage}
  <div
    role="status"
    aria-live="polite"
    data-stream-slot-wait="true"
    data-queue-reason={queueWait.reason}
    class={cn(
      'type-caption mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-danger/20 bg-danger/5 py-2 pl-2 pr-1 text-danger',
      className,
    )}
    in:fade={{ tier: 'moderate' }}
    out:crispOut={{ tier: 'moderate' }}
  >
    <Fa icon={faExclamationTriangle} class="shrink-0 text-danger/70" />
    <span class="min-w-0 flex-1 break-words" data-testid="slot-wait-message"
      >{queueWaitMessage}</span
    >
    <Button
      variant="link"
      size="sm"
      onclick={openAgentBackendSettings}
      class="type-caption h-7 shrink-0 px-2 text-danger underline"
      data-testid="slot-wait-change-limit"
    >
      {m.chat_streamingStatus_changeLimit_label()}
    </Button>
  </div>
{/if}

{#if stalledEvent}
  <div
    data-stream-stalled="true"
    class={cn(
      'type-caption mt-2 flex items-center gap-2 rounded-md border border-warning/20 bg-warning/5 py-2 pl-2 pr-1',
      className,
    )}
    in:fade={{ tier: 'moderate' }}
    out:fade={{ tier: 'moderate' }}
  >
    <!-- Static live announcement: announced once when the stall appears. The
         visible label ticks every second and must stay out of the live region
         so assistive tech doesn't re-announce it for the entire stall. -->
    <span role="status" class="sr-only" data-testid="stalled-announcement"
      >{m.chat_streamingStatus_stalledAnnouncement_label()}</span
    >
    <Fa icon={faExclamationTriangle} class="shrink-0 text-warning-ink" />
    <span class="min-w-0 flex-1 truncate text-warning-ink" data-testid="stalled-message"
      >{m.chat_streamingStatus_stalled_label({ duration: stalledElapsed ?? '' })}</span
    >
    {#if onStalledRetry}
      <Button
        variant="ghost-light"
        size="sm"
        onclick={onStalledRetry}
        class="type-caption h-7 shrink-0 gap-1.5 px-2 text-muted-foreground"
        data-testid="stalled-retry"
      >
        <Fa icon={faRotateRight} class="size-3" />
        {m.chat_streamingStatus_stalledRetry_label()}
      </Button>
    {/if}
    {#if onStop}
      <Button
        variant="ghost-light"
        size="sm"
        onclick={onStop}
        class="type-caption h-7 shrink-0 gap-1.5 px-2 text-muted-foreground"
        data-testid="stalled-cancel"
      >
        <Fa icon={faStop} class="size-3" />
        {m.chat_streamingStatus_stalledCancel_label()}
      </Button>
    {/if}
  </div>
{/if}

{#snippet cardTitle(title: string, tone: 'danger' | 'warning', testId: string)}
  <div class="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2">
    <span
      class="min-w-0 break-words font-medium {tone === 'danger'
        ? 'text-danger'
        : 'text-warning-ink'}"
      data-testid={testId}>{title}</span
    >
    {#if failedAt}
      <span class="shrink-0 whitespace-nowrap text-muted-foreground" data-testid="error-failed-at">
        <RelativeTime date={failedAt} />
      </span>
    {/if}
  </div>
{/snippet}

{#snippet subjectHint(subject: string, hint: string, subjectTestId: string)}
  <span class="break-words text-muted-foreground"
    ><span class="text-foreground" data-testid={subjectTestId}>{subject}</span>
    <span aria-hidden="true">·</span>
    <span>{hint}</span></span
  >
{/snippet}

{#if visible}
  {#if status !== 'normal'}
    {@const tone = status === 'error' ? 'danger' : 'warning'}
    <div
      role="alert"
      aria-live="assertive"
      data-stream-terminal-error="true"
      data-testid="failure-recovery-card"
      class={cn(
        'type-caption flex min-w-0 items-start gap-2 rounded-md border border-border bg-card p-3',
        status === 'error' && 'mt-2',
        className,
      )}
      in:fade={{ tier: 'moderate' }}
      out:fade={{ tier: 'moderate' }}
    >
      <Fa
        icon={tone === 'danger' ? faCircleExclamation : faExclamationTriangle}
        class="mt-0.5 size-3 shrink-0 {tone === 'danger' ? 'text-danger' : 'text-warning-ink'}"
      />
      <div class="flex min-w-0 flex-1 flex-col gap-2">
        <div class="flex min-w-0 flex-col gap-0.5">
          {#if status === 'model-unavailable' && modelUnavailable}
            <div class="contents" data-testid="error-model-unavailable">
              {@render cardTitle(
                m.chat_streamingStatus_modelUnavailable_title(),
                tone,
                'warning-title',
              )}
              {@render subjectHint(
                modelUnavailable.failedModel,
                m.chat_streamingStatus_modelUnavailable_hint(),
                'model-unavailable-label',
              )}
            </div>
          {:else if status === 'quota-exceeded' && quotaExceeded}
            <div class="contents" data-testid="error-quota-exceeded">
              {@render cardTitle(
                m.chat_streamingStatus_quotaExceeded_title(),
                tone,
                'warning-title',
              )}
              {@render subjectHint(
                quotaProviderLabel,
                quotaRetryProviders.length > 0
                  ? m.chat_streamingStatus_quotaExceeded_hint()
                  : m.chat_streamingStatus_quotaExceeded_hintResetOnly(),
                'quota-provider-label',
              )}
            </div>
          {:else if status === 'error' && errorDisplay}
            {#if authGuidance && !errorDisplay.corrupted}
              {@render cardTitle(
                m.chat_streamingStatus_signInRequired_title(),
                tone,
                'error-title',
              )}
              <div
                class="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-muted-foreground"
                data-testid="error-auth-guidance"
              >
                <span>{m.settings_providers_runToLogIn_label()}</span>
                <span class="inline-flex min-w-0 items-center gap-0.5">
                  <code
                    class="type-code min-w-0 break-all rounded bg-muted px-1.5 py-0.5 text-xs text-foreground"
                    data-testid="error-auth-login-command">{authGuidance.loginCommandHint}</code
                  >
                  <CopyButton text={authGuidance.loginCommandHint} size="xs" />
                  {#if onRunLogin}
                    <Button
                      variant="ghost"
                      size="icon-compact"
                      class="[&_svg]:size-3"
                      iconOnly
                      tooltip={m.chat_failureRecovery_runInTerminal_label()}
                      aria-label={m.chat_failureRecovery_runInTerminal_label()}
                      onclick={onRunLogin}
                      data-testid="error-auth-run-in-terminal"
                    >
                      <Fa icon={faTerminal} size="xs" />
                    </Button>
                  {/if}
                </span>
              </div>
              {#if authGuidance.showClaudeDesktopNote}
                <span class="text-muted-foreground" data-testid="error-auth-claude-desktop-note"
                  >{m.settings_providers_claudeDesktopNote_label()}</span
                >
              {/if}
            {:else}
              {@render cardTitle(errorDisplay.title, tone, 'error-title')}
              <span
                class="line-clamp-2 break-words text-muted-foreground"
                data-testid="error-message">{errorDisplay.message}</span
              >
            {/if}
          {/if}
        </div>

        <div class="flex min-w-0 flex-wrap items-center gap-2">
          {#if status === 'quota-exceeded' && onRetryWithProvider}
            {#each quotaRetryProviders as alt (alt.id)}
              <Button
                variant="secondary"
                size="sm"
                onclick={() => onRetryWithProvider(alt.id)}
                data-testid="retry-with-provider"
              >
                <Fa icon={faRotateRight} class="size-3" />
                {m.chat_streamingStatus_retryOnProvider_label({ provider: alt.displayName })}
              </Button>
            {/each}
            {#if onRetry}
              <Button
                variant={quotaRetryProviders.length > 0 ? 'ghost-light' : 'secondary'}
                size="sm"
                onclick={onRetry}
                data-testid="quota-retry-same-provider"
              >
                <Fa icon={faRotateRight} class="size-3" />
                {m.chat_shared_retry_label()}
              </Button>
            {/if}
          {:else if status === 'model-unavailable' && modelUnavailable && onRetryWithModel}
            <Button
              variant="secondary"
              size="sm"
              onclick={() => onRetryWithModel(modelUnavailable.nextAvailableModel)}
            >
              <Fa icon={faRotateRight} class="size-3" />
              {m.chat_streamingStatus_retryWith_label({
                model: modelUnavailable.nextAvailableModel,
              })}
            </Button>
          {:else if status === 'error' && onRetry && !attempting}
            <Button variant="secondary" size="sm" onclick={onRetry}>
              <Fa icon={faRotateRight} class="size-3" />
              {m.chat_shared_retry_label()}
            </Button>
          {/if}
          {#if error}<FailureDetails text={error} leading={!hasRecoveryAction} />{/if}
        </div>
      </div>
    </div>
  {/if}
{/if}
