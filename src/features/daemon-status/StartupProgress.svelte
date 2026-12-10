<script lang="ts">
  /**
   * Daemon startup progress (docs/protocol/startup-readiness.md): shown in the
   * daemon-loss overlay while the connected daemon is still starting or has
   * failed to start. It renders only what the daemon's latest snapshot says;
   * a failed status read is shown as unavailable rather than as current.
   */
  import type { DaemonStartupState } from '$shared/daemon-startup';
  import { m } from '$shared/paraglide/messages.js';
  import { formatInteger, formatCompactDuration } from '$lib/i18n/format';
  import RecoveryProgress from './RecoveryProgress.svelte';
  import RecoveryBricks from './RecoveryBricks.svelte';

  // The protocol's progress counters reset this long after the last change.
  const UNCHANGED_AFTER_MS = 30_000;
  // A named preparing step has no counters, so its work age is its duration.
  const SLOW_STEP_AFTER_MS = 20_000;

  let { state }: { state: DaemonStartupState } = $props();
  const failed = $derived(state.state === 'failed' || state.snapshot?.phase === 'failed');
  const snapshot = $derived(state.available && !failed ? state.snapshot : null);
  const indexing = $derived(snapshot?.phase === 'indexing');
  const finalizing = $derived(snapshot?.phase === 'finalizing' || snapshot?.phase === 'ready');
  const unchanged = $derived(indexing && (snapshot?.progressAgeMs ?? 0) >= UNCHANGED_AFTER_MS);
  const estimate = $derived(indexing && !unchanged ? snapshot?.estimatedRemainingMs : undefined);
  const step = $derived(snapshot?.phase === 'preparing' ? snapshot.preparingStep : undefined);
  const slowStep = $derived(
    step !== undefined && (snapshot?.progressAgeMs ?? 0) >= SLOW_STEP_AFTER_MS,
  );
  const progress = $derived(indexing ? snapshot?.progress : undefined);
  const fraction = $derived(
    progress && progress.totalNotes > 0 ? progress.completedNotes / progress.totalNotes : null,
  );
</script>

<section
  class={failed ? undefined : 'text-center'}
  aria-live="polite"
  aria-atomic="true"
  data-testid="daemon-startup-progress"
>
  {#if !failed}
    <RecoveryBricks class="mb-3" />
  {/if}
  <h2 id="daemon-startup-title" class="type-title text-foreground">
    {#if failed}
      {m.daemonStartup_failed_label()}
    {:else if !snapshot}
      {m.daemonStartup_unavailable_label()}
    {:else if indexing}
      {m.daemonStartup_indexing_label()}
    {:else if finalizing}
      {m.daemonStartup_finalizing_label()}
    {:else}
      {m.daemonStartup_preparing_label()}
    {/if}
  </h2>
  {#if failed}
    <p id="daemon-startup-description" class="mt-2 text-sm text-muted-foreground">
      {m.daemonStartup_failed_description()}
    </p>
  {:else}
    {#if fraction !== null || step}
      <RecoveryProgress class="mt-4" value={fraction} labelledby="daemon-startup-title" />
    {/if}
    {#if !snapshot || indexing || finalizing || step}
      <div
        id="daemon-startup-description"
        class="{fraction !== null || step
          ? 'mt-3'
          : 'mt-2'} flex flex-col items-center gap-0.5 text-sm text-muted-foreground tabular-nums"
      >
        {#if !snapshot}
          <p>{m.daemonStartup_unavailable_description()}</p>
        {:else if indexing}
          {#if progress}
            <p class="text-foreground" data-testid="daemon-startup-notes">
              {m.daemonStartup_notes_label({
                completed: formatInteger(progress.completedNotes),
                total: formatInteger(progress.totalNotes),
              })}
            </p>
          {/if}
          <p data-testid="daemon-startup-estimate">
            {#if unchanged}
              {m.daemonStartup_unchanged_description()}
            {:else if estimate !== undefined}
              {m.daemonStartup_remaining_label({
                duration: formatCompactDuration(Math.ceil(estimate / 1000) * 1000),
              })}
            {:else}
              {m.daemonStartup_estimating_label()}
            {/if}
          </p>
        {:else if finalizing}
          <p>{m.daemonStartup_finalizing_description()}</p>
        {:else if step}
          <p class="text-foreground" data-testid="daemon-startup-step">
            {step === 'recoveringDatabase'
              ? m.daemonStartup_recoveringDatabase_label()
              : m.daemonStartup_migratingDatabase_label()}
          </p>
          {#if slowStep}
            <p class="text-balance" data-testid="daemon-startup-slow-step">
              {m.daemonStartup_slowStep_description()}
            </p>
          {/if}
        {/if}
      </div>
    {/if}
  {/if}
</section>
