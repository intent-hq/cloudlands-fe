<script lang="ts">
  /** @internal Test host that mounts a Slider inside a Portal. */
  import Portal from '../Portal.svelte';
  import Slider from './slider.svelte';
  import type { SliderProps } from './slider.types';

  let { open = true, ...sliderProps }: SliderProps & { open?: boolean } = $props();
</script>

{#if open}
  <Portal>
    <Slider {...sliderProps} />
  </Portal>
{/if}
