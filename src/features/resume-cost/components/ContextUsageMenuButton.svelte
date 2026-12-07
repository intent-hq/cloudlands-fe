<script lang="ts">
  import type { Snippet } from 'svelte';
  import KebabIcon from '$lib/components/icons/KebabIcon.svelte';
  import { Button } from '$lib/components/ui/button';
  import * as Menu from '$lib/components/ui/menu';
  import { m } from '$shared/paraglide/messages.js';

  let { content }: { content: Snippet } = $props();
</script>

<Menu.Root>
  <Menu.Trigger>
    {#snippet child({ props })}
      <Button
        {...props}
        variant="ghost-light"
        size="icon-sm"
        wrapContent={false}
        class="shrink-0"
        aria-label={m.ui_breadcrumb_more_label()}
        data-testid="standalone-context-usage-menu"
      >
        <KebabIcon class="size-4!" />
      </Button>
    {/snippet}
  </Menu.Trigger>
  <Menu.Content align="end">
    {@render content()}
  </Menu.Content>
</Menu.Root>
