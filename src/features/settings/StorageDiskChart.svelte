<script lang="ts">
  import type { StorageDiskSample } from '$lib/client/app-client';
  import type { StorageRangeHours } from '$store/renderer/slices/storage/storage-slice';
  import { Button } from '$lib/components/ui/button';
  import { formatBytesBinary, formatDateTime, formatShortDate, formatTime } from '$lib/i18n/format';
  import { m } from '$shared/paraglide/messages.js';
  import {
    buildDualAxisChartModel,
    DEFAULT_CHART_DIMENSIONS,
    findNearestPointIndex,
  } from './storage-chart-model';

  interface Props {
    history: readonly StorageDiskSample[];
    rangeHours: StorageRangeHours;
    lowSpaceThresholdBytes: number | null;
    onRangeChange: (hours: StorageRangeHours) => void;
  }

  let { history, rangeHours, lowSpaceThresholdBytes, onRangeChange }: Props = $props();

  let hoverIndex = $state<number | null>(null);
  let svgEl = $state<SVGSVGElement | null>(null);

  const rangeOptions: readonly { hours: StorageRangeHours; get label(): string }[] = [
    {
      hours: 6,
      get label() {
        return m.settings_storage_range_6h();
      },
    },
    {
      hours: 24,
      get label() {
        return m.settings_storage_range_24h();
      },
    },
    {
      hours: 168,
      get label() {
        return m.settings_storage_range_7d();
      },
    },
    {
      hours: 720,
      get label() {
        return m.settings_storage_range_30d();
      },
    },
  ];

  const model = $derived(
    buildDualAxisChartModel(history, {
      thresholdBytes: lowSpaceThresholdBytes,
      dimensions: DEFAULT_CHART_DIMENSIONS,
    }),
  );

  const activePoint = $derived(hoverIndex !== null ? (model.points[hoverIndex] ?? null) : null);

  const visibleXTicks = $derived.by(() => {
    const seen = new Set<string>();
    const ticks: { value: number; pos: number; label: string }[] = [];
    for (const tick of model.xTicks) {
      const label = formatXTick(tick.value);
      if (seen.has(label)) continue;
      seen.add(label);
      ticks.push({ value: tick.value, pos: tick.pos, label });
    }
    return ticks;
  });

  const tooltipStyle = $derived.by(() => {
    if (!activePoint) return '';
    const xPct = (activePoint.x / model.dimensions.width) * 100;
    const yPct = Math.min(82, Math.max(18, (activePoint.spaceY / model.dimensions.height) * 100));
    if (xPct > 55) {
      return `left: calc(${xPct}% - 12px); top: ${yPct}%; transform: translate(-100%, -50%);`;
    }
    return `left: calc(${xPct}% + 12px); top: ${yPct}%; transform: translate(0, -50%);`;
  });

  function formatRatePerHour(bytesPerHour: number): string {
    const abs = Math.abs(bytesPerHour);
    if (abs < 1024 * 1024) {
      return m.settings_storage_rate_zero();
    }
    const formatted = formatBytesBinary(abs);
    if (bytesPerHour > 0) {
      return m.settings_storage_rate_consuming({ size: formatted });
    }
    return m.settings_storage_rate_freeing({ size: formatted });
  }

  function formatXTick(timestampMs: number): string {
    const d = new Date(timestampMs);
    if (rangeHours <= 24) {
      return formatTime(d);
    }
    return formatShortDate(d);
  }

  function handlePointerMove(event: PointerEvent) {
    if (!svgEl || model.points.length === 0) return;
    const rect = svgEl.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((event.clientX - rect.left) / rect.width) * model.dimensions.width;
    hoverIndex = findNearestPointIndex(model.points, svgX);
  }

  function handlePointerLeave() {
    hoverIndex = null;
  }
</script>

<div class="flex flex-col gap-3 rounded-xl bg-card p-5">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <div class="flex flex-col gap-0.5">
      <h3 class="type-body font-medium! text-foreground">
        {m.settings_storage_chart_title()}
      </h3>
      <div class="flex flex-wrap items-center gap-3 type-caption text-muted-foreground">
        <span class="inline-flex items-center gap-1.5">
          <span class="inline-block h-2 w-2 rounded-full bg-primary"></span>
          {m.settings_storage_chart_leftAxis_label()}
        </span>
        <span class="inline-flex items-center gap-1.5">
          <span class="inline-block h-2 w-2 rounded-full bg-warning"></span>
          {m.settings_storage_chart_rightAxis_label()}
        </span>
      </div>
    </div>

    <div
      class="flex items-center gap-1"
      role="group"
      aria-label={m.settings_storage_chart_range_ariaLabel()}
    >
      {#each rangeOptions as option (option.hours)}
        <Button
          variant={rangeHours === option.hours ? 'secondary' : 'ghost'}
          size="compact"
          aria-pressed={rangeHours === option.hours}
          onclick={() => onRangeChange(option.hours)}
        >
          {option.label}
        </Button>
      {/each}
    </div>
  </div>

  {#if model.points.length === 0}
    <div
      class="flex h-44 items-center justify-center rounded-lg border border-dashed border-border type-caption text-muted-foreground"
    >
      {m.settings_storage_chart_empty()}
    </div>
  {:else}
    <div class="relative">
      <svg
        bind:this={svgEl}
        viewBox={`0 0 ${model.dimensions.width} ${model.dimensions.height}`}
        class="h-auto w-full select-none overflow-visible"
        role="img"
        aria-label={m.settings_storage_chart_ariaLabel()}
        onpointermove={handlePointerMove}
        onpointerleave={handlePointerLeave}
      >
        <!-- Horizontal gridlines aligned with left (disk space) ticks -->
        {#each model.leftTicks as tick (tick.value)}
          <line
            x1={model.plotLeft}
            x2={model.plotRight}
            y1={tick.pos}
            y2={tick.pos}
            stroke="hsl(var(--border))"
            stroke-width="1"
            stroke-opacity="0.7"
          />
          <text
            x={model.plotLeft - 8}
            y={tick.pos}
            text-anchor="end"
            dominant-baseline="middle"
            fill="hsl(var(--muted-foreground))"
            font-size="11"
          >
            {formatBytesBinary(Math.max(0, tick.value))}
          </text>
        {/each}

        <!-- Right Y-axis ticks (consumption rate / hour) -->
        {#each model.rightTicks as tick (tick.value)}
          <text
            x={model.plotRight + 8}
            y={tick.pos}
            text-anchor="start"
            dominant-baseline="middle"
            fill="hsl(var(--muted-foreground))"
            font-size="11"
          >
            {formatRatePerHour(tick.value)}
          </text>
        {/each}

        <!-- X-axis time ticks -->
        {#each visibleXTicks as tick (tick.value)}
          <text
            x={tick.pos}
            y={model.plotBottom + 16}
            text-anchor="middle"
            fill="hsl(var(--muted-foreground))"
            font-size="11"
          >
            {tick.label}
          </text>
        {/each}

        <!-- Zero consumption-rate reference line -->
        {#if model.zeroRateY !== null}
          <line
            x1={model.plotLeft}
            x2={model.plotRight}
            y1={model.zeroRateY}
            y2={model.zeroRateY}
            stroke="hsl(var(--muted-foreground))"
            stroke-width="1"
            stroke-dasharray="2 3"
            stroke-opacity="0.4"
          />
        {/if}

        <!-- Low-space trigger threshold line -->
        {#if model.thresholdY !== null && lowSpaceThresholdBytes !== null}
          <line
            x1={model.plotLeft}
            x2={model.plotRight}
            y1={model.thresholdY}
            y2={model.thresholdY}
            stroke="hsl(var(--danger))"
            stroke-width="1.25"
            stroke-dasharray="4 4"
            stroke-opacity="0.8"
          />
          <text
            x={model.plotLeft + 6}
            y={model.thresholdY - 5}
            fill="hsl(var(--danger))"
            font-size="10"
          >
            {m.settings_storage_chart_threshold_label({
              size: formatBytesBinary(lowSpaceThresholdBytes),
            })}
          </text>
        {/if}

        <!-- Available disk space area + line (Left axis) -->
        {#if model.spaceAreaPath}
          <path d={model.spaceAreaPath} fill="hsl(var(--primary))" fill-opacity="0.1" />
        {/if}
        {#if model.spaceLinePath}
          <path
            d={model.spaceLinePath}
            fill="none"
            stroke="hsl(var(--primary))"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        {/if}

        <!-- Consumption rate line (Right axis) -->
        {#if model.rateLinePath}
          <path
            d={model.rateLinePath}
            fill="none"
            stroke="hsl(var(--warning))"
            stroke-width="1.75"
            stroke-dasharray="5 3"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        {/if}

        <!-- Single point fallback marker -->
        {#if model.points.length === 1}
          <circle
            cx={model.points[0].x}
            cy={model.points[0].spaceY}
            r="4"
            fill="hsl(var(--primary))"
          />
        {/if}

        <!-- Hover crosshair & markers -->
        {#if activePoint}
          <line
            x1={activePoint.x}
            x2={activePoint.x}
            y1={model.plotTop}
            y2={model.plotBottom}
            stroke="hsl(var(--foreground))"
            stroke-width="1"
            stroke-opacity="0.3"
          />
          <circle
            cx={activePoint.x}
            cy={activePoint.spaceY}
            r="4"
            fill="hsl(var(--primary))"
            stroke="hsl(var(--card))"
            stroke-width="1.5"
          />
          {#if activePoint.rateY !== null}
            <circle
              cx={activePoint.x}
              cy={activePoint.rateY}
              r="3.5"
              fill="hsl(var(--warning))"
              stroke="hsl(var(--card))"
              stroke-width="1.5"
            />
          {/if}
        {/if}
      </svg>

      {#if activePoint}
        <div
          class="pointer-events-none absolute z-10 flex w-max max-w-60 flex-col gap-0.5 rounded-lg border border-border bg-popover px-2.5 py-1.5 type-caption text-popover-foreground shadow-md"
          style={tooltipStyle}
        >
          <span class="text-muted-foreground">
            {formatDateTime(new Date(activePoint.timestampMs))}
          </span>
          <span class="inline-flex items-center gap-1.5 font-medium! text-foreground">
            <span class="inline-block h-2 w-2 shrink-0 rounded-full bg-primary"></span>
            {m.settings_storage_chart_available_readout({
              size: formatBytesBinary(activePoint.availableBytes),
            })}
          </span>
          {#if activePoint.rateBytesPerHour !== null}
            <span class="inline-flex items-center gap-1.5 text-muted-foreground">
              <span class="inline-block h-2 w-2 shrink-0 rounded-full bg-warning"></span>
              {m.settings_storage_chart_rate_readout({
                rate: formatRatePerHour(activePoint.rateBytesPerHour),
              })}
            </span>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
</div>
