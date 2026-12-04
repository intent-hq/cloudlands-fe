<!-- @catalog-exempt: progress bar private to the daemon connection recovery screens -->
<script lang="ts">
  /**
   * Copy-dialog progress bar for the daemon recovery screens: a framed track
   * whose known fraction fills whole segments.
   */
  let {
    value,
    labelledby,
    class: className = '',
  }: {
    value: number;
    labelledby: string;
    class?: string;
  } = $props();

  const fraction = $derived(Math.min(1, Math.max(0, value)));
</script>

<div
  class="recovery-progress {className}"
  role="progressbar"
  aria-labelledby={labelledby}
  aria-valuemin={0}
  aria-valuemax={100}
  aria-valuenow={Math.round(fraction * 100)}
>
  <div class="lane">
    <div class="segments fill" style:--fraction={fraction}></div>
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
</style>
