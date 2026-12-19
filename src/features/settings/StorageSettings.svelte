<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import ArrowClockwiseIcon from 'phosphor-svelte/lib/ArrowClockwiseIcon';
  import BroomIcon from 'phosphor-svelte/lib/BroomIcon';
  import FoldersIcon from 'phosphor-svelte/lib/FoldersIcon';
  import GitBranchIcon from 'phosphor-svelte/lib/GitBranchIcon';
  import TrashIcon from 'phosphor-svelte/lib/TrashIcon';
  import { Badge, type BadgeColor } from '$lib/components/ui/badge';
  import { Button } from '$lib/components/ui/button';
  import { Checkbox } from '$lib/components/ui/checkbox';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';
  import { Input } from '$lib/components/ui/input';
  import { confirm } from '$lib/components/patterns/confirm';
  import {
    SettingsDisclosure,
    SettingsForm,
    defineSettings,
  } from '$lib/components/patterns/settings';
  import {
    formatBytesBinary,
    formatCompactDuration,
    formatDateTime,
    formatInteger,
    formatNumber,
  } from '$lib/i18n/format';
  import { m } from '$shared/paraglide/messages.js';
  import { store as appStore } from '$store/renderer/store';
  import {
    settingsFormClosed,
    settingsFormDraftChanged,
    settingsFormLoadRequested,
    settingsFormOpened,
    settingsFormSaveRequested,
  } from '$store/renderer/slices/settings-events/settings-events-slice';
  import {
    selectSettingsForm,
    selectSettingsFormEntries,
    selectSettingsFormError,
  } from '$store/renderer/slices/settings-events/settings-events-selectors';
  import type { StorageStatusResponse } from '$lib/client/app-client';
  import type { SettingsFormValue } from '$store/renderer/slices/settings-events/settings-events-types';
  import {
    storageCategoryChanged,
    storageDeleteRequested,
    storagePageClosed,
    storagePageOpened,
    storageRangeChanged,
    storageRunCleanupRequested,
    storageScanRequested,
    type StorageRangeHours,
  } from '$store/renderer/slices/storage/storage-slice';
  import {
    selectStorageCategory,
    selectStorageDeletingIds,
    selectStorageError,
    selectStorageLoading,
    selectStorageRangeHours,
    selectStorageRunningCleanup,
    selectStorageScanning,
    selectStorageStatus,
  } from '$store/renderer/slices/storage/storage-selectors';
  import StorageDiskChart from './StorageDiskChart.svelte';
  import {
    describeStorageItem,
    formatStorageItemConfirmTarget,
    matchesStorageSearch,
  } from './storage-item-display';

  interface PreviewSelection {
    ids?: string[];
    category?: string;
    search?: string;
  }

  let {
    previewStatus,
    previewSelection,
  }: { previewStatus?: StorageStatusResponse; previewSelection?: PreviewSelection } = $props();

  const GIB = 1024 * 1024 * 1024;

  const identity = { formId: crypto.randomUUID(), sessionId: crypto.randomUUID() };
  const form$ = selectSettingsForm(identity);
  const entries$ = selectSettingsFormEntries(identity);
  const settingsError$ = selectSettingsFormError(identity);

  const status$ = selectStorageStatus();
  const rangeHours$ = selectStorageRangeHours();
  const category$ = selectStorageCategory();
  const loading$ = selectStorageLoading();
  const scanning$ = selectStorageScanning();
  const runningCleanup$ = selectStorageRunningCleanup();
  const deletingIds$ = selectStorageDeletingIds();
  const error$ = selectStorageError();

  const initialSelection = untrack(() => previewSelection);
  let previewCategory = $state<string>(initialSelection?.category ?? 'all');
  const selectedCategory = $derived(previewStatus ? previewCategory : $category$);
  let searchQuery = $state(initialSelection?.search ?? '');
  let selectedIds = $state<Set<string>>(new Set(initialSelection?.ids));
  let historyOpen = $state(false);

  onMount(() => {
    if (previewStatus) return;
    appStore.dispatch(settingsFormOpened(identity, 'storage'));
    appStore.dispatch(
      settingsFormLoadRequested({ ...identity, requestId: crypto.randomUUID(), resource: 'load' }),
    );
    appStore.dispatch(storagePageOpened());
    return () => {
      appStore.dispatch(storagePageClosed());
      appStore.dispatch(settingsFormClosed(identity));
    };
  });

  function draftOrEntry(path: string): unknown {
    const drafts = $form$?.drafts ?? {};
    return path in drafts ? drafts[path] : $entries$[path]?.value;
  }

  const autoCleanupEnabled = $derived(draftOrEntry('storage.autoCleanupEnabled') === true);
  const lowSpaceThresholdGb = $derived(
    typeof draftOrEntry('storage.lowSpaceThresholdGb') === 'number'
      ? (draftOrEntry('storage.lowSpaceThresholdGb') as number)
      : 10,
  );
  const targetFreeSpaceGb = $derived(
    typeof draftOrEntry('storage.targetFreeSpaceGb') === 'number'
      ? (draftOrEntry('storage.targetFreeSpaceGb') as number)
      : 20,
  );
  const predictHorizonHours = $derived(
    typeof draftOrEntry('storage.predictHorizonHours') === 'number'
      ? (draftOrEntry('storage.predictHorizonHours') as number)
      : 4,
  );
  const idleArtifactAgeHours = $derived(
    typeof draftOrEntry('storage.idleArtifactAgeHours') === 'number'
      ? (draftOrEntry('storage.idleArtifactAgeHours') as number)
      : 24,
  );
  const includeArchivedWorkspaces = $derived(
    draftOrEntry('storage.autoCleanupIncludeArchivedWorkspaces') === true,
  );

  function saveSetting(path: string, value: SettingsFormValue) {
    appStore.dispatch(settingsFormDraftChanged(identity, path, value));
    appStore.dispatch(
      settingsFormSaveRequested({ ...identity, requestId: crypto.randomUUID(), resource: path }, [
        { path, value },
      ]),
    );
  }

  const policySettings = $derived(
    defineSettings({
      sections: [
        {
          id: 'storage-auto-cleanup',
          title: m.settings_storage_policy_title(),
          description: m.settings_storage_policy_description(),
          entries: [
            {
              kind: 'switch',
              id: 'storage-auto-cleanup-enabled',
              label: m.settings_storage_autoCleanup_label(),
              description: m.settings_storage_autoCleanup_description(),
              info: m.settings_storage_autoCleanup_info(),
              get: () => autoCleanupEnabled,
              set: (value: boolean) => saveSetting('storage.autoCleanupEnabled', value),
            },
            {
              kind: 'number',
              id: 'storage-low-space-threshold',
              label: m.settings_storage_lowSpaceThreshold_label(),
              description: m.settings_storage_lowSpaceThreshold_description(),
              min: 1,
              max: 500,
              step: 1,
              get: () => lowSpaceThresholdGb,
              set: (value: number) => {
                if (Number.isFinite(value) && value >= 1 && value <= 500) {
                  saveSetting('storage.lowSpaceThresholdGb', Math.round(value));
                }
              },
            },
            {
              kind: 'number',
              id: 'storage-target-free-space',
              label: m.settings_storage_targetFreeSpace_label(),
              description: m.settings_storage_targetFreeSpace_description(),
              min: 2,
              max: 1000,
              step: 1,
              get: () => targetFreeSpaceGb,
              set: (value: number) => {
                if (Number.isFinite(value) && value >= 2 && value <= 1000) {
                  saveSetting('storage.targetFreeSpaceGb', Math.round(value));
                }
              },
            },
            {
              kind: 'number',
              id: 'storage-predict-horizon',
              label: m.settings_storage_predictHorizon_label(),
              description: m.settings_storage_predictHorizon_description(),
              min: 1,
              max: 168,
              step: 1,
              get: () => predictHorizonHours,
              set: (value: number) => {
                if (Number.isFinite(value) && value >= 1 && value <= 168) {
                  saveSetting('storage.predictHorizonHours', Math.round(value));
                }
              },
            },
            {
              kind: 'number',
              id: 'storage-idle-artifact-age',
              label: m.settings_storage_idleArtifactAge_label(),
              description: m.settings_storage_idleArtifactAge_description(),
              min: 1,
              max: 720,
              step: 1,
              get: () => idleArtifactAgeHours,
              set: (value: number) => {
                if (Number.isFinite(value) && value >= 1 && value <= 720) {
                  saveSetting('storage.idleArtifactAgeHours', Math.round(value));
                }
              },
            },
            {
              kind: 'switch',
              id: 'storage-include-archived-workspaces',
              label: m.settings_storage_includeArchived_label(),
              description: m.settings_storage_includeArchived_description(),
              info: m.settings_storage_includeArchived_info(),
              get: () => includeArchivedWorkspaces,
              set: (value: boolean) =>
                saveSetting('storage.autoCleanupIncludeArchivedWorkspaces', value),
            },
          ],
        },
      ],
    }),
  );

  const activeStatus = $derived(previewStatus ?? $status$);
  const volume = $derived(activeStatus?.volume ?? null);
  const rate = $derived(activeStatus?.rate ?? null);
  const inventory = $derived(activeStatus?.inventory ?? null);
  const recentCleanups = $derived(activeStatus?.recentCleanups ?? []);
  const deletingSet = $derived(new Set($deletingIds$));

  const usedPercent = $derived.by(() => {
    if (!volume || volume.totalBytes <= 0) return 0;
    return Math.min(100, Math.max(0, Math.round((volume.usedBytes / volume.totalBytes) * 100)));
  });

  const totalItemCount = $derived.by(() => {
    const byCat = inventory?.byCategory ?? [];
    if (byCat.length > 0) {
      return byCat.reduce((sum, cat) => sum + cat.count, 0);
    }
    return inventory?.items.length ?? 0;
  });

  const totalCategoryItemCount = $derived.by(() => {
    if (!inventory) return 0;
    if (selectedCategory === 'all') return totalItemCount;
    return inventory.byCategory.find((cat) => cat.category === selectedCategory)?.count ?? 0;
  });

  const loadedCategoryItemCount = $derived.by(() => {
    const items = inventory?.items ?? [];
    if (selectedCategory === 'all') return items.length;
    return items.filter((item) => item.category === selectedCategory).length;
  });

  const filteredItems = $derived.by(() => {
    const items = inventory?.items ?? [];
    return items.filter((item) => {
      if (selectedCategory !== 'all' && item.category !== selectedCategory) return false;
      return matchesStorageSearch(item, searchQuery, categoryLabel(item.category));
    });
  });

  // Only rows the filter and search show count as selected, so the button matches what is deleted.
  const selectableItems = $derived(filteredItems.filter((item) => !deletingSet.has(item.id)));
  const shownSelectedItems = $derived(selectableItems.filter((item) => selectedIds.has(item.id)));
  const selectedBytes = $derived(shownSelectedItems.reduce((total, item) => total + item.bytes, 0));
  const allShownSelected = $derived(
    selectableItems.length > 0 && shownSelectedItems.length === selectableItems.length,
  );

  function categoryLabel(category: string): string {
    switch (category) {
      case 'orphaned_trash':
        return m.settings_storage_cat_orphanedTrash();
      case 'agent_tmp':
        return m.settings_storage_cat_agentTmp();
      case 'os_temp':
        return m.settings_storage_cat_osTemp();
      case 'repo_cache':
        return m.settings_storage_cat_repoCache();
      case 'tool_outputs':
        return m.settings_storage_cat_toolOutputs();
      case 'daemon_script_output':
        return m.settings_storage_cat_scriptOutput();
      case 'daemon_agent_logs':
        return m.settings_storage_cat_agentLogs();
      case 'daemon_old_logs':
        return m.settings_storage_cat_daemonLogs();
      case 'build_artifact':
        return m.settings_storage_cat_buildArtifact();
      case 'archived_workspace':
        return m.settings_storage_cat_archivedWorkspace();
      case 'orphaned_workspace':
        return m.settings_storage_cat_orphanedWorkspace();
      default:
        return category;
    }
  }

  function tierBadgeColor(tier: number): BadgeColor {
    if (tier <= 1) return 'red';
    if (tier === 2) return 'orange';
    if (tier === 3) return 'amber';
    if (tier === 4) return 'blue';
    return 'gray';
  }

  function formatIdleAge(idleDays: number): string {
    if (idleDays < 1) {
      const hours = Math.max(1, Math.round(idleDays * 24));
      return m.settings_storage_idle_hours({ hours: formatInteger(hours) });
    }
    return m.settings_storage_idle_days({
      days: formatNumber(idleDays, { maximumFractionDigits: 1 }),
    });
  }

  function formatRateSummary(bytesPerSec: number): string {
    const perHour = bytesPerSec * 3600;
    const abs = Math.abs(perHour);
    if (abs < 1024 * 1024) return m.settings_storage_rate_stable();
    const formatted = formatBytesBinary(abs);
    return perHour > 0
      ? m.settings_storage_rate_consuming({ size: formatted })
      : m.settings_storage_rate_freeing({ size: formatted });
  }

  function toggleSelected(id: string) {
    const next = new Set(selectedIds);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    selectedIds = next;
  }

  function toggleAllShown() {
    const next = new Set(selectedIds);
    for (const item of selectableItems) {
      if (allShownSelected) {
        next.delete(item.id);
      } else {
        next.add(item.id);
      }
    }
    selectedIds = next;
  }

  function handleRangeChange(hours: StorageRangeHours) {
    appStore.dispatch(storageRangeChanged(hours));
  }

  function handleCategoryChange(category: string) {
    if (previewStatus) {
      previewCategory = category;
      return;
    }
    if (category === $category$) return;
    appStore.dispatch(storageCategoryChanged(category));
  }

  function handleScan() {
    appStore.dispatch(storageScanRequested(true));
  }

  async function handleDeleteOne(id: string, label: string, bytes: number) {
    const ok = await confirm({
      title: m.settings_storage_confirmDelete_title(),
      description: m.settings_storage_confirmDelete_one({
        label,
        size: formatBytesBinary(bytes),
      }),
      confirmLabel: m.settings_storage_delete_button(),
      destructive: true,
    });
    if (!ok) return;
    selectedIds = new Set([...selectedIds].filter((existing) => existing !== id));
    appStore.dispatch(storageDeleteRequested([id]));
  }

  async function handleDeleteSelected() {
    const ids = shownSelectedItems.map((item) => item.id);
    if (ids.length === 0) return;
    const ok = await confirm({
      title: m.settings_storage_confirmDelete_title(),
      description: m.settings_storage_confirmDelete_many({
        count: formatInteger(ids.length),
        size: formatBytesBinary(selectedBytes),
      }),
      confirmLabel: m.settings_storage_deleteSelected_button({
        count: formatInteger(ids.length),
      }),
      destructive: true,
    });
    if (!ok) return;
    const deleted = new Set(ids);
    selectedIds = new Set([...selectedIds].filter((existing) => !deleted.has(existing)));
    appStore.dispatch(storageDeleteRequested(ids));
  }

  async function handleRunCleanup() {
    const ok = await confirm({
      title: m.settings_storage_confirmCleanup_title(),
      description: m.settings_storage_confirmCleanup_description({
        size: formatBytesBinary(inventory?.totalReclaimableBytes ?? 0),
      }),
      confirmLabel: m.settings_storage_runCleanup_button(),
      destructive: true,
    });
    if (!ok) return;
    appStore.dispatch(storageRunCleanupRequested({ includeArchivedWorkspaces }));
  }
</script>

<div class="flex flex-col gap-5">
  <!-- Summary & toolbar -->
  <div class="flex flex-col gap-4 rounded-xl bg-card p-5">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="flex flex-col gap-1">
        <h3 class="type-body font-medium! text-foreground">
          {m.settings_storage_overview_title()}
        </h3>
        <p class="type-caption text-muted-foreground">
          {m.settings_storage_overview_description()}
        </p>
      </div>

      <div class="flex items-center gap-2">
        <Button variant="secondary" size="compact" disabled={$scanning$} onclick={handleScan}>
          {#if $scanning$}
            <IntentMarkLoader class="size-3.5" />
          {:else}
            <ArrowClockwiseIcon class="size-3.5" />
          {/if}
          {m.settings_storage_scan_button()}
        </Button>

        <Button
          variant="destructive"
          size="compact"
          disabled={$runningCleanup$ || totalItemCount === 0}
          onclick={handleRunCleanup}
        >
          <BroomIcon class="size-3.5" />
          {m.settings_storage_runCleanup_button()}
        </Button>
      </div>
    </div>

    {#if $error$ || $settingsError$}
      <div class="rounded-lg bg-danger-background px-3 py-2 type-caption text-danger">
        {$error$ ?? $settingsError$}
      </div>
    {/if}

    <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <!-- Available volume space -->
      <div class="flex flex-col gap-1.5 rounded-lg border border-border bg-background/60 p-3.5">
        <span class="type-caption text-muted-foreground">
          {m.settings_storage_card_available_label()}
        </span>
        {#if volume}
          <span class="type-title text-foreground">
            {formatBytesBinary(volume.availableBytes)}
          </span>
          <div class="h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div class="h-full rounded-full bg-primary" style={`width: ${usedPercent}%`}></div>
          </div>
          <span class="type-caption text-muted-foreground">
            {m.settings_storage_card_volumeTotal({
              total: formatBytesBinary(volume.totalBytes),
              percent: formatInteger(usedPercent),
            })}
          </span>
        {:else if $loading$}
          <IntentMarkLoader class="size-4 text-muted-foreground" />
        {:else}
          <span class="type-body text-muted-foreground">{m.settings_storage_unavailable()}</span>
        {/if}
      </div>

      <!-- Consumption rate & prediction -->
      <div class="flex flex-col gap-1.5 rounded-lg border border-border bg-background/60 p-3.5">
        <span class="type-caption text-muted-foreground">
          {m.settings_storage_card_rate_label()}
        </span>
        {#if rate}
          <span class="type-title text-foreground">
            {formatRateSummary(rate.consumptionBytesPerSec)}
          </span>
          <span class="type-caption text-muted-foreground">
            {#if rate.predictedTimeToFullSecs !== null}
              {m.settings_storage_card_predictedFull({
                duration: formatCompactDuration(rate.predictedTimeToFullSecs * 1000),
              })}
            {:else}
              {m.settings_storage_card_notFilling()}
            {/if}
          </span>
        {:else}
          <span class="type-body text-muted-foreground">{m.settings_storage_unavailable()}</span>
        {/if}
      </div>

      <!-- Temporary work reclaimable -->
      <div class="flex flex-col gap-1.5 rounded-lg border border-border bg-background/60 p-3.5">
        <span class="type-caption text-muted-foreground">
          {m.settings_storage_card_reclaimable_label()}
        </span>
        {#if inventory}
          <span class="type-title text-foreground">
            {formatBytesBinary(inventory.totalReclaimableBytes)}
          </span>
          <span class="type-caption text-muted-foreground">
            {m.settings_storage_card_itemCount({
              count: formatInteger(totalItemCount),
              activeSize: formatBytesBinary(inventory.activeWorkspacesBytes),
            })}
          </span>
        {:else}
          <span class="type-body text-muted-foreground">{m.settings_storage_unavailable()}</span>
        {/if}
      </div>
    </div>
  </div>

  <!-- Dual-axis disk space & rate chart -->
  <StorageDiskChart
    history={activeStatus?.history ?? []}
    rangeHours={$rangeHours$}
    lowSpaceThresholdBytes={lowSpaceThresholdGb * GIB}
    onRangeChange={handleRangeChange}
  />

  <!-- Proactive cleanup settings -->
  <SettingsForm schema={policySettings} />

  <!-- Prioritized deletable directories -->
  <div class="flex flex-col gap-3 rounded-xl bg-card p-5">
    <div class="flex flex-col gap-0.5">
      <h3 class="type-body font-medium! text-foreground">
        {m.settings_storage_list_title()}
      </h3>
      <p class="type-caption text-muted-foreground">
        {m.settings_storage_list_description()}
      </p>
    </div>

    <!-- Category filter pills -->
    <div class="flex flex-wrap items-center gap-1.5">
      <Button
        variant={selectedCategory === 'all' ? 'secondary' : 'ghost'}
        size="compact"
        onclick={() => handleCategoryChange('all')}
      >
        {m.settings_storage_filter_all()}
      </Button>
      {#each inventory?.byCategory ?? [] as cat (cat.category)}
        <Button
          variant={selectedCategory === cat.category ? 'secondary' : 'ghost'}
          size="compact"
          onclick={() => handleCategoryChange(cat.category)}
        >
          {m.settings_storage_filter_category({
            label: categoryLabel(cat.category),
            size: formatBytesBinary(cat.bytes),
          })}
        </Button>
      {/each}
    </div>

    <!-- Prioritized rows -->
    <div class="flex flex-col divide-y divide-border rounded-lg border border-border">
      <div class="flex h-10 items-center gap-1 pr-1.5 pl-3.5">
        <Checkbox
          checked={allShownSelected}
          indeterminate={shownSelectedItems.length > 0 && !allShownSelected}
          disabled={selectableItems.length === 0}
          aria-label={m.settings_storage_selectShown_ariaLabel()}
          onCheckedChange={toggleAllShown}
        />
        <Input
          variant="search"
          class="flex-1"
          bind:value={searchQuery}
          placeholder={m.settings_storage_search_placeholder()}
          aria-label={m.settings_storage_search_placeholder()}
        />
        {#if shownSelectedItems.length > 0}
          <Button
            class="shrink-0"
            variant="destructive"
            size="compact"
            onclick={handleDeleteSelected}
          >
            <TrashIcon class="size-3.5" />
            {m.settings_storage_deleteSelected_withSize({
              count: formatInteger(shownSelectedItems.length),
              size: formatBytesBinary(selectedBytes),
            })}
          </Button>
        {/if}
      </div>
      {#if $scanning$ && (inventory?.items.length ?? 0) === 0}
        <div class="flex items-center justify-center gap-2 py-8 type-caption text-muted-foreground">
          <IntentMarkLoader class="size-4" />
          {m.settings_storage_scanning_label()}
        </div>
      {:else if filteredItems.length === 0}
        <div class="py-8 text-center type-caption text-muted-foreground">
          {m.settings_storage_list_empty()}
        </div>
      {:else}
        {#each filteredItems as item (item.id)}
          {@const isDeleting = deletingSet.has(item.id)}
          {@const display = describeStorageItem(item)}
          {@const confirmTarget = formatStorageItemConfirmTarget(item)}
          <div class="flex items-start gap-3 px-3.5 py-2.5 sm:items-center">
            <Checkbox
              class="mt-0.5 sm:mt-0"
              checked={selectedIds.has(item.id)}
              disabled={isDeleting}
              aria-label={m.settings_storage_selectItem_ariaLabel({ label: confirmTarget })}
              onCheckedChange={() => toggleSelected(item.id)}
            />

            <Badge
              variant="solid"
              color={tierBadgeColor(item.tier)}
              size="compact"
              class="shrink-0"
            >
              {m.settings_storage_tier_badge({ tier: formatInteger(item.tier) })}
            </Badge>

            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span
                  class="inline-flex min-w-0 max-w-full items-center gap-1.5 type-caption font-medium! text-foreground"
                >
                  {#if display.primaryIsRepository}
                    <GitBranchIcon
                      class="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                  {/if}
                  <span class="truncate" title={display.primaryTitle}>{display.primaryTitle}</span>
                </span>
                {#if display.artifactName}
                  <Badge variant="solid" color="gray" size="compact" class="font-mono">
                    {display.artifactName}
                  </Badge>
                {/if}
                <Badge variant="dot" color="gray" size="compact">
                  {categoryLabel(item.category)}
                </Badge>
              </div>
              {#if display.secondaryWorkspace || display.secondaryRepository}
                <div
                  class="flex flex-wrap items-center gap-x-3 gap-y-0.5 type-caption text-muted-foreground"
                >
                  {#if display.secondaryWorkspace}
                    <span
                      class="inline-flex min-w-0 max-w-full items-center gap-1"
                      title={display.secondaryWorkspace}
                    >
                      <FoldersIcon class="size-3 shrink-0" aria-hidden="true" />
                      <span class="truncate">{display.secondaryWorkspace}</span>
                    </span>
                  {/if}
                  {#if display.secondaryRepository}
                    <span
                      class="inline-flex min-w-0 max-w-full items-center gap-1"
                      title={display.secondaryRepository}
                    >
                      <GitBranchIcon class="size-3 shrink-0" aria-hidden="true" />
                      <span class="truncate">{display.secondaryRepository}</span>
                    </span>
                  {/if}
                </div>
              {/if}
              <span class="truncate type-code text-muted-foreground" title={item.path}>
                {item.path}
              </span>
            </div>

            <div class="hidden shrink-0 flex-col items-end sm:flex">
              <span class="type-caption font-medium! text-foreground">
                {formatBytesBinary(item.bytes)}
              </span>
              <span class="type-caption text-muted-foreground">
                {formatIdleAge(item.idleDays)}
              </span>
            </div>

            <Button
              variant="ghost"
              size="compact"
              disabled={isDeleting}
              aria-label={m.settings_storage_deleteItem_ariaLabel({ label: confirmTarget })}
              onclick={() => handleDeleteOne(item.id, confirmTarget, item.bytes)}
            >
              {#if isDeleting}
                <IntentMarkLoader class="size-3.5" />
              {:else}
                <TrashIcon class="size-3.5" />
              {/if}
            </Button>
          </div>
        {/each}
      {/if}
    </div>

    {#if inventory}
      <div class="flex flex-col gap-0.5 type-caption text-muted-foreground">
        {#if totalCategoryItemCount > loadedCategoryItemCount && loadedCategoryItemCount > 0}
          <p>
            {m.settings_storage_showing_capped({
              shown: formatInteger(loadedCategoryItemCount),
              total: formatInteger(totalCategoryItemCount),
            })}
          </p>
        {/if}
        <p>
          {m.settings_storage_protection_summary({
            dirtyCount: formatInteger(inventory.protectedDirtyCount),
            trackedCount: formatInteger(inventory.protectedTrackedCount),
          })}
        </p>
      </div>
    {/if}
  </div>

  <!-- Recent cleanup audit trail -->
  {#if recentCleanups.length > 0}
    <div class="rounded-xl bg-card px-5 py-2">
      <SettingsDisclosure
        label={m.settings_storage_history_title({ count: formatInteger(recentCleanups.length) })}
        flush
        bind:open={historyOpen}
      >
        <div class="flex flex-col divide-y divide-border pt-2">
          {#each recentCleanups as entry (entry.id)}
            <div class="flex items-center justify-between gap-3 py-2">
              <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                <span class="truncate type-code text-foreground" title={entry.path}>
                  {entry.path}
                </span>
                <span class="type-caption text-muted-foreground">
                  {m.settings_storage_history_meta({
                    date: formatDateTime(new Date(entry.deletedAt)),
                    category: categoryLabel(entry.category),
                  })}
                </span>
              </div>
              <span class="shrink-0 type-caption font-medium! text-foreground">
                {formatBytesBinary(entry.bytesFreed)}
              </span>
            </div>
          {/each}
        </div>
      </SettingsDisclosure>
    </div>
  {/if}
</div>
