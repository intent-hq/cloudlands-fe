// @vitest-environment node
import { RuleTester } from 'eslint';
import svelteParser from 'svelte-eslint-parser';
import typescriptParser from '@typescript-eslint/parser';
import rule from './no-raw-portal-zindex.js';

const portalImport = `<script lang="ts">
  import Portal from '$lib/components/ui/Portal.svelte';
</script>`;

const relativePortalImport = `<script lang="ts">
  import CustomPortal from './Portal.svelte';
</script>`;

new RuleTester({
  languageOptions: {
    parser: svelteParser,
    parserOptions: { parser: typescriptParser, ecmaVersion: 2022, sourceType: 'module' },
  },
}).run('no-raw-portal-zindex', rule, {
  valid: [
    `${portalImport}<Portal><div>Ok</div></Portal>`,
    `${portalImport}<Portal target="body" layer="popover"><div>Ok</div></Portal>`,
    `${portalImport}<Portal target="body" layer="popover-submenu"><div>Ok</div></Portal>`,
    `${portalImport}<Portal target="body" layer="modal"><div>Ok</div></Portal>`,
    `${portalImport}<Portal target="body" layer="lightbox"><div>Ok</div></Portal>`,
    `${portalImport}<Portal target="body" layer="tooltip"><div>Ok</div></Portal>`,
    `${portalImport}<Portal target="body" layer="drag-overlay"><div>Ok</div></Portal>`,
    `${portalImport}<Portal target="body" layer="connection-overlay"><div>Ok</div></Portal>`,
    `${portalImport}<Portal target="body" layer={'modal'}><div>Ok</div></Portal>`,
    `<script lang="ts">
  import Portal, { type PortalLayer } from '$lib/components/ui/Portal.svelte';
  let layer: PortalLayer = 'popover';
</script><Portal {layer}><div>Ok</div></Portal>`,
    // Unrelated component named Portal from another module is ignored.
    `<script lang="ts">
  import Portal from './SomeOtherPortal.svelte';
</script><Portal zIndex={100}><div>Ok</div></Portal>`,
  ],
  invalid: [
    {
      code: `${portalImport}<Portal target="body" zIndex={100}><div>Bad</div></Portal>`,
      errors: [{ messageId: 'rawZIndex' }],
    },
    {
      code: `${portalImport}<Portal zIndex="100"><div>Bad</div></Portal>`,
      errors: [{ messageId: 'rawZIndex' }],
    },
    {
      code: `${portalImport}<Portal zIndex="var(--layer-popover)"><div>Bad</div></Portal>`,
      errors: [{ messageId: 'rawZIndex' }],
    },
    {
      code: `<script lang="ts">
  import Portal from '$lib/components/ui/Portal.svelte';
  const zIndex = 60;
</script><Portal {zIndex}><div>Bad</div></Portal>`,
      errors: [{ messageId: 'rawZIndex' }],
    },
    {
      code: `${relativePortalImport}<CustomPortal zIndex={10000}><div>Bad</div></CustomPortal>`,
      filename: 'src/lib/components/ui/Example.svelte',
      errors: [{ messageId: 'rawZIndex' }],
    },
    {
      code: `${portalImport}<Portal layer={100}><div>Bad</div></Portal>`,
      errors: [{ messageId: 'invalidLayer' }],
    },
    {
      code: `${portalImport}<Portal layer={-1}><div>Bad</div></Portal>`,
      errors: [{ messageId: 'invalidLayer' }],
    },
    {
      code: `${portalImport}<Portal layer="100"><div>Bad</div></Portal>`,
      errors: [{ messageId: 'invalidLayer' }],
    },
    {
      code: `${portalImport}<Portal layer="var(--layer-modal)"><div>Bad</div></Portal>`,
      errors: [{ messageId: 'invalidLayer' }],
    },
  ],
});
