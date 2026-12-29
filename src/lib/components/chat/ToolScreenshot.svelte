<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import ImageLightbox from '$lib/components/ui/ImageLightbox.svelte';
  import { m } from '$shared/paraglide/messages.js';

  let {
    src,
    alt,
    class: className = '',
    style,
    onerror,
  }: {
    src: string;
    alt: string;
    class?: string;
    style?: string;
    onerror?: () => void;
  } = $props();
  let open = $state(false);
  let opener = $state<HTMLButtonElement | null>(null);
</script>

<Button
  variant="plain"
  wrapContent={false}
  bind:ref={opener}
  type="button"
  class="block h-auto w-full cursor-zoom-in border-0 bg-transparent p-0 text-left"
  aria-label={m.chat_imageBlock_viewFullSize_ariaLabel({ alt })}
  data-lightbox-opener
  onclick={() => (open = true)}
>
  <img {src} {alt} class="h-auto w-full object-contain {className}" {style} {onerror} />
</Button>
<ImageLightbox bind:open imageUrl={src} imageName={alt} openerElement={opener} showActionsMenu />
