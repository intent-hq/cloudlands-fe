<!--
  The last row of a Settings → Machines list: adds a host or a runner. Its plus
  icon lines up with the machine icons above it.
-->
<script lang="ts">
  import { Fa } from 'svelte-fa';
  import type { HTMLButtonAttributes } from 'svelte/elements';
  import { Button, type ButtonProps } from '$lib/components/ui/button';
  import { faPlus } from '$lib/icons/phosphor-icons';
  import { cn } from '$lib/utils';

  let {
    label,
    inset = 'none',
    class: className,
    ...rest
  }: Omit<HTMLButtonAttributes, 'class'> & {
    class?: string;
    label: string;
    /** Room for the rows' status dot or drag handle, so the icons line up. */
    inset?: 'none' | 'status' | 'handle';
  } = $props();
</script>

<Button
  variant="plain"
  data-add-machine-row
  wrapContent={false}
  class={cn(
    'flex h-auto min-h-12 w-full cursor-pointer items-center justify-start gap-3 rounded-none rounded-b-xl py-2.5 pr-4 text-left type-caption text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:bg-accent/50 focus-visible:text-foreground focus-visible:outline-none sm:pr-5',
    inset === 'handle' ? 'pl-10 sm:pl-11' : 'pl-4 sm:pl-5',
    className,
  )}
  {...rest as ButtonProps}
>
  <span class="flex items-center gap-3" aria-hidden="true">
    {#if inset === 'status'}<span class="size-2.5"></span>{/if}
    <span class="flex size-5 items-center justify-center"
      ><Fa icon={faPlus} class="size-3.5" /></span
    >
  </span>
  {label}
</Button>
