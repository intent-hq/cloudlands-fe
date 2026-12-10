<script lang="ts">
  import Portal from '$lib/components/ui/Portal.svelte';
  import type { PortalLayer } from '$lib/components/ui/portal-layers';

  interface Props {
    target?: string | HTMLElement;
    layer?: PortalLayer;
    label?: string;
  }

  let { target, layer, label = 'Portal content' }: Props = $props();
</script>

<Portal {target} {layer}>
  <div data-testid="portal-child">{label}</div>
</Portal>
