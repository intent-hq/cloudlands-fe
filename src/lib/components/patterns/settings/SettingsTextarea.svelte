<script lang="ts">
  import type { ComponentProps } from 'svelte';
  import { Textarea } from '$lib/components/ui/textarea';
  import { cn } from '$lib/utils';

  let {
    ref = $bindable(null),
    value = $bindable(),
    class: className,
    variant,
    ...restProps
  }: ComponentProps<typeof Textarea> = $props();

  export function focus() {
    ref?.focus();
  }

  export function blur() {
    ref?.blur();
  }
</script>

<Textarea
  {...restProps}
  {variant}
  bind:ref
  bind:value
  class={cn(
    className,
    variant !== 'inline' &&
      'bg-card hover:bg-card data-[state=hover]:bg-card focus-visible:!bg-card disabled:bg-card disabled:hover:bg-card',
  )}
/>
