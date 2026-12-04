<!-- @catalog-exempt: decorative animation private to the daemon connection recovery screens -->
<script lang="ts">
  /**
   * Decorative animation for the daemon recovery screens: bricks made of the
   * progress bar's segments drop in one by one to build a small wall, which
   * clears and starts again while the daemon works.
   */
  let { class: className = '' }: { class?: string } = $props();

  // Running bond, laid bottom row first: [column offset in half-bricks, row].
  const BRICKS: ReadonlyArray<readonly [number, number]> = [
    [0, 0],
    [2, 0],
    [4, 0],
    [6, 0],
    [1, 1],
    [3, 1],
    [5, 1],
    [2, 2],
    [4, 2],
  ];
</script>

<div class="recovery-bricks {className}" aria-hidden="true">
  <div class="wall">
    {#each BRICKS as [column, row], index (index)}
      <span class="brick" style:--column={column} style:--row={row} style:--order={index}></span>
    {/each}
  </div>
</div>

<style>
  @property --recovery-bricks-time {
    syntax: '<number>';
    inherits: true;
    initial-value: 0.8;
  }

  .recovery-bricks {
    --brick-width: 18px;
    --brick-height: 9px;
    --mortar: 2px;
    --fill: color-mix(in hsl, hsl(var(--primary)) 65%, hsl(var(--primary-ink)));
    display: flex;
    align-items: flex-end;
    justify-content: center;
    height: 52px;
  }

  .wall {
    position: relative;
    width: calc(4 * var(--brick-width) + 3 * var(--mortar));
    height: calc(3 * var(--brick-height) + 2 * var(--mortar));
    animation: build 4s linear infinite;
  }

  .brick {
    /* Each brick drops in over its own slice of the build cycle. */
    --start: calc(var(--order) * 0.075);
    --progress: clamp(0, (var(--recovery-bricks-time) - var(--start)) / 0.07, 1);
    --eased: calc(var(--progress) * (2 - var(--progress)));
    position: absolute;
    left: calc(var(--column) * (var(--brick-width) + var(--mortar)) / 2);
    bottom: calc(var(--row) * (var(--brick-height) + var(--mortar)));
    width: var(--brick-width);
    height: var(--brick-height);
    border-radius: 2px;
    background: var(--fill);
    opacity: var(--progress);
    transform: translateY(calc((1 - var(--eased)) * -22px));
  }

  @keyframes build {
    0% {
      --recovery-bricks-time: 0;
      opacity: 1;
    }
    86% {
      opacity: 1;
    }
    100% {
      --recovery-bricks-time: 1;
      opacity: 0;
    }
  }
</style>
