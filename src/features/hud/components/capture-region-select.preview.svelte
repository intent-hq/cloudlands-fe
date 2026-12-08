<script lang="ts" module>
  import { definePreview } from '$lib/component-catalog/preview-definition';
  import type { CaptureRegionRect } from '$shared/capture-region';

  interface PreviewProps {
    selection: CaptureRegionRect | null;
  }

  export const preview = definePreview<PreviewProps>({
    id: 'capture-region-select',
    title: 'Region screenshot selection (Windows, Linux)',
    defaultState: 'dragging',
    states: {
      idle: { props: { selection: null } },
      dragging: { props: { selection: { x: 136, y: 76, width: 288, height: 168 } } },
      'bottom-right-corner': { props: { selection: { x: 330, y: 250, width: 310, height: 134 } } },
      tiny: { props: { selection: { x: 240, y: 160, width: 6, height: 6 } } },
    },
  });

  /** A fake desktop at 1.5x scale: an app window over a wallpaper with a taskbar. */
  function drawDesktop(): { dataUrl: string; width: number; height: number } {
    const canvas = document.createElement('canvas');
    canvas.width = 1200;
    canvas.height = 720;
    const g = canvas.getContext('2d')!;
    const wall = g.createLinearGradient(0, 0, 1200, 720);
    wall.addColorStop(0, '#3b5b8c');
    wall.addColorStop(1, '#8aa6c9');
    g.fillStyle = wall;
    g.fillRect(0, 0, 1200, 720);
    g.fillStyle = '#ffffff';
    g.fillRect(180, 90, 840, 520);
    g.fillStyle = '#f1f3f6';
    g.fillRect(180, 90, 840, 48);
    g.fillStyle = '#1f2937';
    g.font = '600 22px system-ui, sans-serif';
    // i18n-ignore (synthetic pixels)
    g.fillText('Quarterly report', 212, 122);
    g.fillStyle = '#e5e7eb';
    for (let row = 0; row < 6; row += 1) g.fillRect(212, 170 + row * 56, 520 - row * 40, 20);
    g.fillStyle = '#2563eb';
    g.fillRect(780, 170, 200, 260);
    g.fillStyle = '#1f2937';
    g.fillRect(0, 672, 1200, 48);
    return { dataUrl: canvas.toDataURL('image/png'), width: 1200, height: 720 };
  }
</script>

<script lang="ts">
  import CaptureRegionSelect from './CaptureRegionSelect.svelte';

  let { selection }: PreviewProps = $props();
  const frame = typeof document === 'undefined' ? null : drawDesktop();
  let result = $state('');
</script>

<div class="relative h-[384px] w-[640px] overflow-hidden rounded-lg" data-result={result}>
  <CaptureRegionSelect
    {frame}
    {selection}
    onDone={(value) => (result = value ? JSON.stringify(value) : 'cancelled')}
  />
</div>
