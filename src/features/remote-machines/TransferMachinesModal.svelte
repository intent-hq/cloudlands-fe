<!--
  TransferMachinesModal — copy runners (exposed machines, invite-only nodes,
  cloud entries, runner order and strategy) and saved hosts to another
  connected host. Source keeps all entries intact.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import { ContentDialog } from '$lib/components/patterns/confirm';
  import { ListRow } from '$lib/components/patterns/collection';
  import { Button } from '$lib/components/ui/button';
  import { Checkbox } from '$lib/components/ui/checkbox';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';
  import { scrollFade } from '$lib/actions/scroll-fade';
  import Fa from 'svelte-fa';
  import {
    faCheck,
    faCircleCheck,
    faCircleXmark,
    faLaptop,
    faMinus,
    faServer,
  } from '@fortawesome/free-solid-svg-icons';
  import { m } from '$shared/paraglide/messages.js';
  import { formatConnectionLabel } from '$lib/components/layout/DaemonStatusIndicator.svelte';
  import { cloudProviderName, type CloudProviderKind } from '$shared/types/cloud-machines';
  import type { ConnectionRecord } from '$shared/types/connections';
  import type {
    MachineTransferFailureCode,
    MachineTransferItemStatus,
  } from '$shared/types/remote-machines';
  import { store } from '$store/renderer/store';
  import { selectMachineTransfer } from './remote-machines-selectors';
  import {
    machineTransferPreviewRequested,
    machineTransferReset,
    machineTransferRunRequested,
  } from './remote-machines-slice';

  interface Props {
    open?: boolean;
    targets: readonly ConnectionRecord[];
    initialTargetId?: string | null;
    sourceLabel: string;
    onClose?: () => void;
  }

  let { open = false, targets, initialTargetId = null, sourceLabel, onClose }: Props = $props();

  type Step = 'setup' | 'transferring' | 'result';

  let selectedTargetId = $state<string | null>(null);
  let includeRunners = $state(true);
  let includeHosts = $state(true);

  const transfer$ = selectMachineTransfer();
  const previewLoading = $derived($transfer$.previewLoading);
  const preview = $derived($transfer$.preview);
  const result = $derived($transfer$.result);
  const step = $derived<Step>(
    $transfer$.running ? 'transferring' : $transfer$.result ? 'result' : 'setup',
  );

  const selectedTarget = $derived(targets.find((target) => target.id === selectedTargetId) ?? null);
  const targetLabel = $derived(selectedTarget ? formatConnectionLabel(selectedTarget) : '');

  let wasOpen = false;

  $effect(() => {
    if (open && !wasOpen) {
      wasOpen = true;
      untrack(() => {
        store.dispatch(machineTransferReset());
        includeRunners = true;
        includeHosts = true;
        selectedTargetId =
          initialTargetId && targets.some((t) => t.id === initialTargetId)
            ? initialTargetId
            : (targets[0]?.id ?? null);
      });
    } else if (!open && wasOpen) {
      wasOpen = false;
    }
  });

  $effect(() => {
    if (!open || step !== 'setup') return;
    if (!selectedTargetId || !targets.some((t) => t.id === selectedTargetId)) {
      selectedTargetId = targets[0]?.id ?? null;
    }
  });

  $effect(() => {
    if (!open || step !== 'setup' || !selectedTargetId) return;
    store.dispatch(
      machineTransferPreviewRequested({
        targetConnectionId: selectedTargetId,
        includeRunners,
        includeHosts,
      }),
    );
  });

  function failureMessage(code: MachineTransferFailureCode, detail?: string): string {
    switch (code) {
      case 'unsupported-source':
        return m.machineTransfer_error_unsupportedSource();
      case 'unsupported-target':
        return m.machineTransfer_error_unsupportedTarget({ target: targetLabel });
      case 'target-not-connected':
        return m.machineTransfer_error_targetNotConnected({ target: targetLabel });
      case 'not-owner':
        return m.machineTransfer_error_notOwner();
      case 'same-machine':
        return m.machineTransfer_error_sameMachine();
      default:
        return detail || m.machineTransfer_error_failed();
    }
  }

  function statusLabel(status: MachineTransferItemStatus): string {
    switch (status) {
      case 'copied':
        return m.machineTransfer_status_copied();
      case 'already-present':
        return m.machineTransfer_status_alreadyPresent();
      case 'skipped-self':
        return m.machineTransfer_status_skippedSelf();
      case 'update-required':
        return m.machineTransfer_status_updateRequired();
      case 'unreachable':
        return m.machineTransfer_status_unreachable();
      case 'revoked':
        return m.machineTransfer_status_revoked();
      default:
        return m.machineTransfer_status_failed();
    }
  }

  function isFailureStatus(status: MachineTransferItemStatus): boolean {
    return (
      status === 'failed' ||
      status === 'unreachable' ||
      status === 'revoked' ||
      status === 'update-required'
    );
  }

  function providerLabel(provider: string): string {
    if (
      provider === 'e2b' ||
      provider === 'northflank' ||
      provider === 'agent37' ||
      provider === 'vercel'
    ) {
      return cloudProviderName(provider as CloudProviderKind);
    }
    return provider;
  }

  const previewRunners = $derived(
    preview?.success ? preview.runners.filter((r) => r.status !== 'skipped-self') : [],
  );
  const previewCloud = $derived(preview?.success ? preview.cloudEntries : []);
  const previewHosts = $derived(preview?.success ? preview.savedHosts : []);
  const hasAnythingToTransfer = $derived(
    preview?.success === true &&
      (previewRunners.length > 0 ||
        previewCloud.length > 0 ||
        previewHosts.length > 0 ||
        (includeRunners && preview.hasOrder)),
  );
  const canStart = $derived(
    step === 'setup' &&
      !previewLoading &&
      selectedTargetId !== null &&
      (includeRunners || includeHosts) &&
      hasAnythingToTransfer,
  );

  function startTransfer() {
    if (!canStart || !selectedTargetId) return;
    store.dispatch(
      machineTransferRunRequested({
        targetConnectionId: selectedTargetId,
        includeRunners,
        includeHosts,
      }),
    );
  }

  const dialogTitle = $derived(
    step === 'transferring'
      ? m.machineTransfer_transferring_title()
      : step === 'result' && result?.success
        ? m.machineTransfer_done_title()
        : m.machineTransfer_title(),
  );
  const optionClass = 'w-full h-auto justify-start !px-0 !py-0 text-left whitespace-normal';
</script>

<ContentDialog
  {open}
  title={dialogTitle}
  closeLabel={m.workspace_transfer_close_ariaLabel()}
  onClose={() => onClose?.()}
  busy={step === 'transferring'}
  dismissOnInteractOutside={false}
>
  <div class="min-w-0 space-y-4">
    {#if step === 'setup'}
      <p class="type-body text-subtle">{m.machineTransfer_description()}</p>

      <div class="space-y-1.5">
        <p class="type-caption font-medium text-muted-foreground">
          {m.machineTransfer_target_label()}
        </p>
        <div
          role="radiogroup"
          aria-label={m.machineTransfer_target_label()}
          class="overflow-hidden rounded-lg border border-border bg-card"
        >
          {#each targets as target, idx (target.id)}
            {@const selected = target.id === selectedTargetId}
            <Button
              variant="ghost"
              role="radio"
              aria-checked={selected}
              class="{optionClass} {idx > 0 ? 'border-t border-border' : ''}"
              data-testid="machine-transfer-target-{target.id}"
              onclick={() => (selectedTargetId = target.id)}
            >
              <ListRow>
                {#snippet leading()}
                  <Fa
                    icon={target.isLocal ? faLaptop : faServer}
                    class="text-muted-foreground"
                    size="sm"
                  />
                {/snippet}
                {#snippet title()}
                  <span class="truncate font-normal text-foreground">
                    {formatConnectionLabel(target)}
                  </span>
                {/snippet}
                {#snippet trailing()}
                  {#if selected}
                    <Fa icon={faCheck} class="text-foreground" size="sm" />
                  {/if}
                {/snippet}
              </ListRow>
            </Button>
          {/each}
        </div>
      </div>

      <div class="space-y-2">
        <label class="flex cursor-pointer items-center gap-2.5 text-sm text-foreground">
          <Checkbox bind:checked={includeRunners} data-testid="machine-transfer-include-runners" />
          <span>{m.machineTransfer_includeRunners_label()}</span>
        </label>
        <label class="flex cursor-pointer items-center gap-2.5 text-sm text-foreground">
          <Checkbox bind:checked={includeHosts} data-testid="machine-transfer-include-hosts" />
          <span>{m.machineTransfer_includeHosts_label()}</span>
        </label>
      </div>

      {#if previewLoading}
        <div class="flex items-center gap-2 py-2 text-sm text-subtle" role="status">
          <IntentMarkLoader size={14} />
          <span>{m.machineTransfer_loadingPreview()}</span>
        </div>
      {:else if preview && !preview.success}
        <p
          class="rounded-md border border-danger/30 bg-danger-background/10 p-3 text-sm text-danger"
          role="alert"
        >
          {failureMessage(preview.code, preview.message)}
        </p>
      {:else if preview?.success}
        {#if !hasAnythingToTransfer}
          <p class="text-sm text-subtle">{m.machineTransfer_emptySelection()}</p>
        {:else}
          <div
            class="max-h-56 space-y-3 overflow-y-auto rounded-lg border border-border bg-muted/20 p-3"
            use:scrollFade
            data-testid="machine-transfer-preview"
          >
            {#if includeRunners && previewRunners.length > 0}
              <div class="space-y-1">
                <p class="type-caption font-medium text-muted-foreground">
                  {m.machineTransfer_runners_heading()}
                </p>
                {#each previewRunners as runner (runner.id)}
                  <div class="flex items-center justify-between gap-2 text-sm">
                    <span class="truncate text-foreground">{runner.name}</span>
                    {#if runner.status === 'revoked'}
                      <span class="type-caption text-danger">{statusLabel('revoked')}</span>
                    {/if}
                  </div>
                {/each}
              </div>
            {/if}

            {#if includeRunners && previewCloud.length > 0}
              <div class="space-y-1">
                <p class="type-caption font-medium text-muted-foreground">
                  {m.machineTransfer_cloud_heading()}
                </p>
                {#each previewCloud as entry (entry.id)}
                  <div class="flex items-center justify-between gap-2 text-sm">
                    <span class="truncate text-foreground">{entry.name}</span>
                    <span class="type-caption text-subtle">{providerLabel(entry.provider)}</span>
                  </div>
                {/each}
              </div>
            {/if}

            {#if includeRunners && preview.hasOrder}
              <p class="type-caption text-subtle">{m.machineTransfer_orderNote()}</p>
            {/if}

            {#if includeHosts && previewHosts.length > 0}
              <div class="space-y-1">
                <p class="type-caption font-medium text-muted-foreground">
                  {m.machineTransfer_hosts_heading()}
                </p>
                {#each previewHosts as host (host.id)}
                  <div class="flex items-center justify-between gap-2 text-sm">
                    <span class="truncate text-foreground">{host.label}</span>
                  </div>
                {/each}
              </div>
            {/if}
          </div>
        {/if}
      {/if}
    {:else if step === 'transferring'}
      <div class="flex items-center gap-3 py-4 text-sm text-foreground" role="status">
        <IntentMarkLoader size={18} />
        <span>{m.machineTransfer_transferring_message({ target: targetLabel })}</span>
      </div>
    {:else if step === 'result' && result}
      {#if !result.success}
        <p
          class="rounded-md border border-danger/30 bg-danger-background/10 p-3 text-sm text-danger"
          role="alert"
        >
          {failureMessage(result.code, result.message)}
        </p>
      {:else}
        <p class="type-body text-subtle">
          {m.machineTransfer_keptOnSource({ source: sourceLabel })}
        </p>
        <div
          class="max-h-64 space-y-3 overflow-y-auto rounded-lg border border-border bg-muted/20 p-3"
          use:scrollFade
          data-testid="machine-transfer-results"
        >
          {#if result.runners.length > 0}
            <div class="space-y-1">
              <p class="type-caption font-medium text-muted-foreground">
                {m.machineTransfer_runners_heading()}
              </p>
              {#each result.runners as item (item.id || item.name)}
                <div class="flex items-start gap-2 text-sm">
                  <span class="mt-0.5 shrink-0">
                    {#if item.status === 'copied'}
                      <Fa icon={faCircleCheck} class="text-success" size="sm" />
                    {:else if isFailureStatus(item.status)}
                      <Fa icon={faCircleXmark} class="text-danger" size="sm" />
                    {:else}
                      <Fa icon={faMinus} class="text-muted-foreground" size="sm" />
                    {/if}
                  </span>
                  <div class="min-w-0 flex-1">
                    <div class="flex items-center justify-between gap-2">
                      <span class="truncate text-foreground">{item.name}</span>
                      <span class="shrink-0 type-caption text-subtle">
                        {statusLabel(item.status)}
                      </span>
                    </div>
                    {#if item.error}
                      <p class="type-caption text-subtle">{item.error}</p>
                    {/if}
                  </div>
                </div>
              {/each}
            </div>
          {/if}

          {#if result.cloudEntries.length > 0}
            <div class="space-y-1">
              <p class="type-caption font-medium text-muted-foreground">
                {m.machineTransfer_cloud_heading()}
              </p>
              {#each result.cloudEntries as item (item.id || item.name)}
                <div class="flex items-start gap-2 text-sm">
                  <span class="mt-0.5 shrink-0">
                    {#if item.status === 'copied'}
                      <Fa icon={faCircleCheck} class="text-success" size="sm" />
                    {:else if isFailureStatus(item.status)}
                      <Fa icon={faCircleXmark} class="text-danger" size="sm" />
                    {:else}
                      <Fa icon={faMinus} class="text-muted-foreground" size="sm" />
                    {/if}
                  </span>
                  <div class="min-w-0 flex-1">
                    <div class="flex items-center justify-between gap-2">
                      <span class="truncate text-foreground">{item.name}</span>
                      <span class="shrink-0 type-caption text-subtle">
                        {statusLabel(item.status)}
                      </span>
                    </div>
                    {#if item.error}
                      <p class="type-caption text-subtle">{item.error}</p>
                    {/if}
                  </div>
                </div>
              {/each}
            </div>
          {/if}

          {#if result.orderApplied || result.strategyApplied}
            <div class="flex items-center gap-2 text-sm text-foreground">
              <Fa icon={faCircleCheck} class="text-success" size="sm" />
              <span>{m.machineTransfer_orderCopied()}</span>
            </div>
          {/if}

          {#if result.savedHosts.length > 0}
            <div class="space-y-1">
              <p class="type-caption font-medium text-muted-foreground">
                {m.machineTransfer_hosts_heading()}
              </p>
              {#each result.savedHosts as item (item.identity || item.label)}
                <div class="flex items-start gap-2 text-sm">
                  <span class="mt-0.5 shrink-0">
                    {#if item.status === 'copied'}
                      <Fa icon={faCircleCheck} class="text-success" size="sm" />
                    {:else if isFailureStatus(item.status)}
                      <Fa icon={faCircleXmark} class="text-danger" size="sm" />
                    {:else}
                      <Fa icon={faMinus} class="text-muted-foreground" size="sm" />
                    {/if}
                  </span>
                  <div class="min-w-0 flex-1">
                    <div class="flex items-center justify-between gap-2">
                      <span class="truncate text-foreground">{item.label}</span>
                      <span class="shrink-0 type-caption text-subtle">
                        {statusLabel(item.status)}
                      </span>
                    </div>
                    {#if item.error}
                      <p class="type-caption text-subtle">{item.error}</p>
                    {/if}
                  </div>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      {/if}
    {/if}
  </div>

  {#snippet footer()}
    {#if step === 'setup'}
      <Button variant="ghost" onclick={() => onClose?.()}>
        {m.machineTransfer_cancel_label()}
      </Button>
      <Button
        disabled={!canStart}
        data-testid="machine-transfer-start"
        onclick={() => void startTransfer()}
      >
        {m.machineTransfer_start_label()}
      </Button>
    {:else if step === 'result'}
      <Button onclick={() => onClose?.()} data-testid="machine-transfer-done">
        {m.machineTransfer_done_label()}
      </Button>
    {/if}
  {/snippet}
</ContentDialog>
