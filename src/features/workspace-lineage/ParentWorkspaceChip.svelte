<!--
  The New Workspace dialog's parent chip ("New workspace from this"): the workspace the new
  one starts from. Matches the AttachmentPreview chip; x drops the parent only.
-->
<script lang="ts">
  import Fa from 'svelte-fa';
  import { faSitemap, faXmark } from '@fortawesome/free-solid-svg-icons';
  import { crispOut, springIn } from '$lib/motion';
  import { Button } from '$lib/components/ui/button';
  import { m } from '$shared/paraglide/messages.js';

  let { title, onRemove }: { title: string; onRemove: () => void } = $props();
</script>

<div
  class="flex items-center gap-1.5 px-2 py-0.5 rounded text-xs whitespace-nowrap shrink-0 bg-muted/70 text-subtle"
  in:springIn={{ tier: 'moderate', y: 0, scale: 0.9 }}
  out:crispOut={{ tier: 'fast' }}
  title={m.workspace_lineage_parentChip_tooltip({ title })}
  data-testid="new-workspace-parent-chip"
>
  <Fa icon={faSitemap} size="15" class="opacity-30 shrink-0" />
  <span class="font-medium truncate max-w-48">{title}</span>
  <Button
    variant="ghost-light"
    size="icon-compact"
    class="shrink-0 -my-1 -mr-1"
    onclick={onRemove}
    aria-label={m.workspace_lineage_parentChip_remove_ariaLabel({ title })}
    data-testid="new-workspace-parent-chip-remove"
  >
    <Fa icon={faXmark} size="10" />
  </Button>
</div>
