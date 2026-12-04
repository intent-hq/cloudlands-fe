<!-- @catalog-exempt: progress bar private to the daemon connection recovery screens -->
<script lang="ts">
  /**
   * Copy-dialog progress bar for the daemon recovery screens: a framed track
   * whose known fraction fills whole segments. A `null` value is work with no
   * measurable fraction: a short run of segments sweeps the track instead.
   */
  let {
    value,
    labelledby,
    class: className = '',
  }: {
    value: number | null;
    labelledby: string;
    class?: string;
  } = $props();

  const fraction = $derived(value === null ? null : Math.min(1, Math.max(0, value)));
</script>

<div
  class="recovery-progress {className}"
  role="progressbar"
  aria-labelledby={labelledby}
  aria-valuemin={0}
  aria-valuemax={100}
  aria-valuenow={fraction === null ? undefined : Math.round(fraction * 100)}
>
  <div class="lane">
    {#if fraction === null}
      <div class="segments sweep"></div>
    {:else}
      <div class="segments fill" style:--fraction={fraction}></div>
    {/if}
  </div>
</div>

<style>
  .recovery-progress {
    --segment: 7px;
    --gap: 2px;
    --pitch: calc(var(--segment) + var(--gap));
    --fill: color-mix(in hsl, hsl(var(--primary)) 65%, hsl(var(--primary-ink)));
    width: 100%;
    height: 16px;
    padding: 2px;
    border: 1px solid hsl(var(--foreground) / 0.12);
    border-radius: 6px;
  }

  .lane {
    position: relative;
    height: 100%;
    overflow: hidden;
  }

  .segments {
    position: absolute;
    inset-block: 0;
    background: var(--fill);
    mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='10'%3E%3Crect width='7' height='10' rx='2'/%3E%3C/svg%3E");
    mask-size: var(--pitch) 100%;
    mask-repeat: repeat-x;
  }

  .fill {
    left: 0;
    width: max(var(--segment), calc(var(--fraction) * 100%));
    width: max(var(--segment), round(up, calc(var(--fraction) * 100%), var(--pitch)));
    transition: width var(--spring-slow) var(--ease-spring-slow);
  }

  .sweep {
    left: 0;
    width: calc(var(--pitch) * 4 - var(--gap));
    animation: sweep 1.6s ease-in-out infinite alternate;
  }

  @keyframes sweep {
    to {
      left: calc(100% - var(--pitch) * 4 + var(--gap));
    }
  }

  /* Frozen at the edge it would read as a small fill; show a dim full track instead. */
  @container style(--motion-reduced: 1) {
    .sweep {
      animation: none;
      width: 100%;
      opacity: 0.35;
    }
  }
</style>
