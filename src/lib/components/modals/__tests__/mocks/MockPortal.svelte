<script lang="ts">
  import type { PortalProps } from '$lib/components/ui/portal-layers';

  let { children }: PortalProps = $props();
</script>

{@render children()}
