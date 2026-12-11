// @vitest-environment node
import path from 'node:path';
import { RuleTester, ESLint } from 'eslint';
import svelteParser from 'svelte-eslint-parser';
import typescriptParser from '@typescript-eslint/parser';
import { expect, it } from 'vitest';
import rule from './no-global-dialog-layer-override.js';
import cssParser from './css-parser.js';

const projectFile = (file) => path.resolve(file);

const svelteTester = new RuleTester({
  languageOptions: {
    parser: svelteParser,
    parserOptions: { parser: typescriptParser, ecmaVersion: 2022, sourceType: 'module' },
  },
});

const cssTester = new RuleTester({
  languageOptions: { parser: cssParser },
});

svelteTester.run('no-global-dialog-layer-override Svelte', rule, {
  valid: [
    // Shared dialog primitives may style dialog-overlay and dialog-content z-index.
    {
      filename: projectFile('src/lib/components/ui/dialog/dialog-content.svelte'),
      code: `<style>:global([data-slot='dialog-content']) { z-index: var(--layer-modal); }</style>`,
    },
    {
      filename: projectFile('src/lib/components/ui/dialog/dialog-overlay.svelte'),
      code: `<style>:global([data-slot='dialog-overlay']) { z-index: var(--layer-modal); }</style>`,
    },
    // Non-z-index layout overrides on a modal's own dialog-content are allowed.
    {
      filename: projectFile('src/lib/components/modals/NewSpaceModal.svelte'),
      code: `<style>:global([data-slot='dialog-content'][data-new-space-modal]) { max-width: 60rem; }</style>`,
    },
    // Descendants inside a dialog may use local stacking contexts.
    {
      filename: projectFile('src/lib/components/modals/ExampleModal.svelte'),
      code: `<style>:global([data-slot='dialog-content'] .sticky-toolbar) { z-index: 1; }</style>`,
    },
    // Selectors referencing dialog-content inside :has() or :not() on another element are allowed.
    {
      filename: projectFile('src/lib/components/modals/ExampleModal.svelte'),
      code: `<style>:global(.wrapper:has([data-slot='dialog-content'])) { z-index: 1; }</style>`,
    },
    // Nested CSS child inside a dialog-content rule is allowed.
    {
      filename: projectFile('src/lib/components/modals/ExampleModal.svelte'),
      code: `<style>:global([data-slot='dialog-content']) { & .child { z-index: 1; } }</style>`,
    },
  ],
  invalid: [
    {
      filename: projectFile('src/lib/components/modals/NewSpaceModal.svelte'),
      code: `<style>:global(body[data-new-space-modal-open] [data-slot='dialog-overlay']) { z-index: calc(var(--layer-tooltip) - 1); }</style>`,
      errors: [{ messageId: 'dialogZIndexOverride' }],
    },
    {
      filename: projectFile('src/lib/components/modals/NewSpaceModal.svelte'),
      code: `<style>:global(body[data-new-space-modal-open] [data-slot='dialog-content']:not([data-new-space-modal])) { z-index: calc(var(--layer-tooltip) + 2); }</style>`,
      errors: [{ messageId: 'dialogZIndexOverride' }],
    },
    {
      filename: projectFile('src/lib/components/modals/NewSpaceModal.svelte'),
      code: `<style>:global(body[data-new-space-modal-open] [data-slot='dialog-overlay']:has(+ [data-slot='dialog-content'])) { z-index: calc(var(--layer-tooltip) + 1); }</style>`,
      errors: [{ messageId: 'dialogZIndexOverride' }],
    },
    {
      filename: projectFile('src/lib/components/modals/PullConflictDialog.svelte'),
      code: `<style>:global(body[data-pull-conflict-dialog-open] [data-slot="dialog-content"]) { z-index: 10001 !important; }</style>`,
      errors: [{ messageId: 'dialogZIndexOverride' }],
    },
    {
      filename: projectFile('src/lib/components/modals/ExampleModal.svelte'),
      code: `<style>:global { [data-slot='dialog-overlay'] { z-index: 70; } }</style>`,
      errors: [{ messageId: 'dialogZIndexOverride' }],
    },
    {
      filename: projectFile('src/lib/components/modals/ExampleModal.svelte'),
      code: `<style>:global([data-dialog-content]) { z-index: 99; }</style>`,
      errors: [{ messageId: 'dialogZIndexOverride' }],
    },
    {
      filename: projectFile('src/lib/components/modals/ExampleModal.svelte'),
      code: `<style>:global(.dialog-editorial-content) { z-index: 99; }</style>`,
      errors: [{ messageId: 'dialogZIndexOverride' }],
    },
    {
      filename: projectFile('src/lib/components/modals/ExampleModal.svelte'),
      code: `<style>:global(body :is([data-slot='dialog-overlay'], [data-slot='dialog-content'])) { z-index: 99; }</style>`,
      errors: [{ messageId: 'dialogZIndexOverride' }],
    },
    {
      filename: projectFile('src/lib/components/modals/ExampleModal.svelte'),
      code: `<style>:global([data-slot='dialog-content']) { & { z-index: 99; } }</style>`,
      errors: [{ messageId: 'dialogZIndexOverride' }],
    },
    {
      filename: projectFile('src/lib/components/modals/NewSpaceModal.svelte'),
      code: `<style>:global(body[data-new-space-modal-open] [data-portal-layer='lightbox']) { --layer-modal: calc(var(--layer-tooltip) + 2); }</style>`,
      errors: [{ messageId: 'modalLayerRebind' }],
    },
  ],
});

cssTester.run('no-global-dialog-layer-override CSS', rule, {
  valid: [
    {
      filename: projectFile('src/lib/styles/tokens.css'),
      code: ':root { --layer-modal: 50; }',
    },
    {
      filename: projectFile('src/app.css'),
      code: "[data-slot='dialog-content'] .sticky { z-index: 2; }",
    },
  ],
  invalid: [
    {
      filename: projectFile('src/app.css'),
      code: "[data-slot='dialog-overlay'] { z-index: 9999; }",
      errors: [{ messageId: 'dialogZIndexOverride' }],
    },
    {
      filename: projectFile('src/app.css'),
      code: "[data-portal-layer='lightbox'] { --layer-modal: 80; }",
      errors: [{ messageId: 'modalLayerRebind' }],
    },
  ],
});

it('enables the rule for source CSS and Svelte through the repository config', async () => {
  const eslint = new ESLint();
  const [cssResult] = await eslint.lintText("[data-slot='dialog-overlay'] { z-index: 9999; }", {
    filePath: projectFile('src/dialog-layer-fixture.css'),
  });
  expect(cssResult.messages.map((message) => message.ruleId)).toEqual([
    'intent/no-global-dialog-layer-override',
  ]);

  const [svelteResult] = await eslint.lintText(
    "<style>:global([data-slot='dialog-content']) { z-index: 99; }</style>",
    {
      filePath: projectFile('src/lib/components/modals/DialogLayerFixture.svelte'),
    },
  );
  expect(svelteResult.messages.map((message) => message.ruleId)).toEqual([
    'intent/no-global-dialog-layer-override',
  ]);
});
