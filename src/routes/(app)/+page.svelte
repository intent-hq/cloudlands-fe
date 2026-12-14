<script lang="ts">
  import { useDesktopView } from '$features/desktop-views/context';
  import { rendererView } from '$features/desktop-views/renderer-views';
  import { m } from '$shared/paraglide/messages.js';
  const readView = useDesktopView();
  const view = $derived(rendererView(readView().id));
  const Home = $derived(view.Home);
</script>

<svelte:head><title>{m.home_page_title()}</title></svelte:head>
<Home />
