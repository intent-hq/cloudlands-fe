// @vitest-environment node
// @ui-invariant
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { warmImport } from '../src/test/warm-import';
import { canonicalComponentManifest } from '../src/lib/components/ui/manifest';
import { uiComponentGuardrails } from './ui-component-guardrails';
import { buildUiComponentInventory } from './ui-component-inventory';
import {
  auditUiBarrelStoreImports,
  buildUiInternalImportLedger,
  buildUiMigrationLedger,
  countRawUiControls,
  structuralGuardrailFailures,
  validateMigrationReplacement,
} from './ui-component-manifest';

const root = process.cwd();
const canonicalImports = [
  'accordion',
  'ask-user-questions',
  'badge',
  'breadcrumb',
  'button',
  'button-group',
  'card',
  'checkbox',
  'checkbox-group',
  'combobox',
  'copy-input',
  'dialog',
  'dropdown',
  'file-input',
  'grouped-combobox',
  'indicators',
  'input',
  'input-group',
  'input-message',
  'kbd',
  'label',
  'list',
  'menu',
  'message-composer',
  'proximity-highlight',
  'radio-group',
  'scroll-area',
  'searchable-select',
  'select',
  'separator',
  'settings-field-row',
  'settings-page-shell',
  'settings-section',
  'sheet',
  'sidebar',
  'skeleton',
  'slider',
  'switch',
  'table',
  'tabs',
  'textarea',
  'toast',
  'toggle',
  'toggle-group',
  'tooltip',
] as const;
// Single-file components published under their `.svelte` path rather than a folder barrel.
const canonicalFileImports = ['PrincipalAvatar.svelte'] as const;

// `button-group` is published from the root barrel as the `ButtonGroup` namespace.
function rootNamespaceFor(publicImport: string): string {
  return publicImport.replace(/(?:^|-)([a-z])/g, (_match, letter: string) => letter.toUpperCase());
}

async function loadPublicComponentApis() {
  const rootApi: Record<string, unknown> = await import('../src/lib/components/ui');
  const subpathApis = await Promise.all(
    canonicalImports.map(
      (publicImport) =>
        import(`../src/lib/components/ui/${publicImport}/index.ts`) as Promise<
          Record<string, unknown>
        >,
    ),
  );
  return { rootApi, subpathApis };
}

warmImport(loadPublicComponentApis);

describe('Gate C public component contract', () => {
  it('publishes a discoverability API while preserving canonical subpaths', async () => {
    const { rootApi, subpathApis } = await loadPublicComponentApis();
    canonicalImports.forEach((publicImport, index) => {
      const namespace = rootApi[rootNamespaceFor(publicImport)];
      expect(namespace, publicImport).toBeDefined();
      expect(Object.keys(namespace as object).sort(), publicImport).toEqual(
        Object.keys(subpathApis[index]).sort(),
      );
      expect(existsSync(path.join(root, `src/lib/components/ui/${publicImport}/index.ts`))).toBe(
        true,
      );
    });
    expect(rootApi.canonicalComponentManifest).toBe(canonicalComponentManifest);
  });

  it('keeps catalog fixtures out of runtime component barrels', () => {
    for (const publicImport of canonicalImports) {
      const barrel = readFileSync(
        path.join(root, `src/lib/components/ui/${publicImport}/index.ts`),
        'utf8',
      );
      expect(barrel, publicImport).not.toMatch(/export\s+\{[^}]*Fixtures[^}]*\}\s+from/);
    }
  });

  it('aggregates schema-validated source metadata with fixtures and verification owners', () => {
    expect(canonicalComponentManifest.map(({ publicImport }) => publicImport)).toEqual(
      [...canonicalImports, ...canonicalFileImports]
        .map((component) => `$lib/components/ui/${component}`)
        .sort(),
    );
    for (const component of canonicalComponentManifest) {
      expect(component.fixtures.length, component.publicImport).toBeGreaterThan(0);
      expect(component.characterizationTest, component.publicImport).toBeTruthy();
      expect(component.owner, component.publicImport).toBeTruthy();
      expect(existsSync(path.join(root, component.source)), component.source).toBe(true);
    }
  });
});

describe('Gate C generated migration ledger', () => {
  it('derives every deprecated entry and validates imports or ledger references', () => {
    const inventory = buildUiComponentInventory();
    const ledger = buildUiMigrationLedger(root);
    expect(ledger.map(({ oldImport }) => oldImport)).toEqual(
      inventory.components
        .filter(({ category }) => category === 'deprecated-wrapper')
        .map(({ publicImport }) => publicImport)
        .sort(),
    );
    for (const entry of ledger) {
      expect(
        validateMigrationReplacement(entry.replacement, inventory, root),
        entry.oldImport,
      ).toBe(null);
      expect(entry.characterizationTest, entry.oldImport).toBeTruthy();
      expect(entry.owner, entry.oldImport).toBeTruthy();
      expect(entry.removalGate, entry.oldImport).toMatch(/zero|migrate|callers/i);
    }

    // DiagramBlock's export actions now use canonical Menu through DiagramActionsMenu.
    expect(
      ledger.find(({ oldImport }) => oldImport.endsWith('dropdown-menu.svelte'))?.callers.length,
    ).toBeLessThanOrEqual(11);
    expect(
      ledger.find(({ oldImport }) => oldImport.endsWith('dropdown-menu.svelte'))?.callers,
    ).not.toContain('src/lib/components/notes/primitives/DiagramBlock.svelte');
    expect(ledger.find(({ oldImport }) => oldImport.endsWith('/dropdown'))).toMatchObject({
      replacement: 'ledger:src/lib/components/ui/dropdown/dropdown-caller-ledger.ts',
      callers: [
        'src/lib/component-catalog/renderers/ChoiceCatalogPreview.svelte',
        'src/lib/component-catalog/renderers/PopoversCatalogPreview.svelte',
        'src/lib/components/chat/input/ModelPicker.svelte',
        'src/lib/components/chat/input/ModelPickerGroupHeader.svelte',
        'src/lib/components/chat/input/model-picker-groups.ts',
        'src/lib/components/chat/input/model-picker-utils.ts',
      ],
    });
    expect(buildUiMigrationLedger(root)).toEqual(ledger);
  });

  it('removes reconciled B7/B8 shims while retaining measured B5/B6 adapters', () => {
    const inventory = buildUiComponentInventory();
    const publicImports = inventory.components.map(({ publicImport }) => publicImport);
    const reconciledImports = [
      '$lib/components/ui/FileActionsDropdown.svelte',
      '$lib/components/ui/OpenComboButton.svelte',
      '$lib/components/ui/ProviderIcon.svelte',
      '$lib/components/ui/ViewSettingsDropdown.svelte',
      '$lib/components/ui/WorkspaceActionsMenu.svelte',
      '$lib/components/ui/agent-avatar/AgentAvatar.svelte',
      '$lib/components/ui/agent-avatar/AgentAvatarWithState.svelte',
      '$lib/components/ui/agent-avatar/avatar-state',
      '$lib/components/ui/content-header',
      '$lib/components/ui/diff',
      '$lib/components/ui/tab',
      '$lib/components/ui/searchable-combobox',
    ];
    expect(publicImports).not.toEqual(expect.arrayContaining(reconciledImports));
    expect(existsSync(path.join(root, 'src/lib/components/icons/ProviderIcon.svelte'))).toBe(false);

    const retained = new Map(
      buildUiMigrationLedger(root).map((entry) => [entry.oldImport, entry.callers.length]),
    );
    expect(retained.get('$lib/components/ui/dropdown-menu.svelte')).toBeLessThanOrEqual(11);
    expect(retained.get('$lib/components/ui/dropdown')).toBe(6);
  });
});

describe('Gate C structural ratchets', () => {
  it('rejects repository-relative internal imports with canonical repair guidance', () => {
    const syntheticRoot = mkdtempSync(path.join(os.tmpdir(), 'ui-component-guardrail-'));
    try {
      const buttonRoot = path.join(syntheticRoot, 'src/lib/components/ui/button');
      mkdirSync(buttonRoot, { recursive: true });
      mkdirSync(path.join(syntheticRoot, 'src/features/example'), { recursive: true });
      writeFileSync(
        path.join(buttonRoot, 'index.ts'),
        "export { default as Button } from './button.svelte';\n",
      );
      writeFileSync(path.join(buttonRoot, 'button.svelte'), '<button>Button</button>\n');
      writeFileSync(
        path.join(syntheticRoot, 'src/features/example/Example.svelte'),
        "<script>import Button from 'src/lib/components/ui/button/button.svelte';</script>\n<Button />\n",
      );

      expect(structuralGuardrailFailures(syntheticRoot)).toContain(
        'src/lib/components/ui/button/button.svelte: internal UI import has 1 callers (ceiling=0); use $lib/components/ui/button; catalog=/sandbox/button',
      );
    } finally {
      rmSync(syntheticRoot, { recursive: true, force: true });
    }
  });

  it('keeps every internal-file bypass in an exact, source-derived migration ledger', () => {
    const ledger = buildUiInternalImportLedger(root);
    expect(
      ledger.some(({ oldImport }) => oldImport === '$lib/components/ui/button/button.svelte'),
    ).toBe(true);
    for (const entry of ledger) {
      const ceiling = uiComponentGuardrails.internalImports[entry.oldImport];
      expect(ceiling, `${entry.oldImport} is not registered`).toBeDefined();
      expect(entry.callers.length + entry.dynamicCallers.length, entry.oldImport).toBe(ceiling);
      expect(entry.callers.length + entry.dynamicCallers.length, entry.oldImport).toBeGreaterThan(
        0,
      );
      expect(entry.canonicalImport, entry.oldImport).toMatch(/^\$lib\/components\/ui\//);
      expect(entry.catalogEntry, entry.oldImport).toMatch(/^\/sandbox\//);
    }
    expect(Object.keys(uiComponentGuardrails.internalImports).sort()).toEqual(
      ledger.map(({ oldImport }) => oldImport).sort(),
    );
  });

  it('ratchets raw controls outside approved primitive implementations', () => {
    const policy = JSON.parse(
      readFileSync(path.join(root, 'scripts/ui-component-raw-element-allowlist.json'), 'utf8'),
    ) as { exceptions: unknown[] };
    const counts = countRawUiControls(root);
    const zeroControls = { button: 0, input: 0, select: 0, textarea: 0 };

    expect(policy.exceptions).toEqual([]);
    expect(uiComponentGuardrails.rawControls).toEqual(zeroControls);
    expect(counts).toEqual(zeroControls);
  });
});

describe('Gate C store-free UI barrels', () => {
  function withSyntheticTree(files: Record<string, string>, run: (syntheticRoot: string) => void) {
    const syntheticRoot = mkdtempSync(path.join(os.tmpdir(), 'ui-barrel-store-guardrail-'));
    try {
      for (const [relativePath, content] of Object.entries(files)) {
        const absolute = path.join(syntheticRoot, relativePath);
        mkdirSync(path.dirname(absolute), { recursive: true });
        writeFileSync(absolute, content);
      }
      run(syntheticRoot);
    } finally {
      rmSync(syntheticRoot, { recursive: true, force: true });
    }
  }

  it('keeps canonical UI barrels (including button and tooltip) free of transitive renderer store imports', () => {
    const audit = auditUiBarrelStoreImports(root);
    const expectedCanonicalBarrels = [...canonicalImports, ...canonicalFileImports].map(
      (component) => `$lib/components/ui/${component}`,
    );

    expect(audit.checkedBarrels).toEqual(expect.arrayContaining(expectedCanonicalBarrels));
    expect(Object.keys(uiComponentGuardrails.storeImportingBarrels)).not.toContain(
      '$lib/components/ui/button',
    );
    expect(Object.keys(uiComponentGuardrails.storeImportingBarrels)).not.toContain(
      '$lib/components/ui/tooltip',
    );
    expect(audit.parseFailures).toEqual([]);
    expect(audit.findings).toEqual([]);
    expect(audit.staleAllowlist).toEqual([]);
    expect(audit.failures).toEqual([]);
    expect(audit.allowlisted.map(({ barrel }) => barrel).sort()).toEqual(
      Object.keys(uiComponentGuardrails.storeImportingBarrels).sort(),
    );
  });

  it('fails with the offending barrel and import chain when a guarded barrel transitively imports the store', () => {
    withSyntheticTree(
      {
        'src/lib/components/ui/button/index.ts':
          "export { default as Button } from './button.svelte';\n",
        'src/lib/components/ui/button/button.svelte':
          '<script lang="ts">\nimport { Tooltip } from \'$lib/components/ui/tooltip\';\n</script>\n<Tooltip />\n',
        'src/lib/components/ui/tooltip/index.ts':
          "export { default as Tooltip } from './GitHubLinkCard.svelte';\n",
        'src/lib/components/ui/tooltip/GitHubLinkCard.svelte':
          '<script lang="ts">\nimport LinearIcon from \'$lib/components/icons/LinearIcon.svelte\';\n</script>\n<LinearIcon />\n',
        'src/lib/components/icons/LinearIcon.svelte':
          '<script lang="ts">\nimport { selectIsDarkTheme } from \'$store/renderer/slices/theme/theme-selectors\';\nvoid selectIsDarkTheme;\n</script>\n',
        'src/store/renderer/slices/theme/theme-selectors.ts':
          "import { store } from '../../store';\nexport const selectIsDarkTheme = store;\n",
        'src/store/renderer/store.ts': "export { store } from './configured-store';\n",
        'src/store/renderer/configured-store.ts': 'export const store = {};\n',
      },
      (syntheticRoot) => {
        const audit = auditUiBarrelStoreImports(syntheticRoot, { allowlist: {} });
        expect(audit.findings).toEqual([
          {
            barrel: '$lib/components/ui/button',
            entry: 'src/lib/components/ui/button/index.ts',
            chain: [
              'src/lib/components/ui/button/index.ts',
              'src/lib/components/ui/button/button.svelte',
              'src/lib/components/ui/tooltip/index.ts',
              'src/lib/components/ui/tooltip/GitHubLinkCard.svelte',
              'src/lib/components/icons/LinearIcon.svelte',
              'src/store/renderer/slices/theme/theme-selectors.ts',
              'src/store/renderer/store.ts',
            ],
          },
          {
            barrel: '$lib/components/ui/tooltip',
            entry: 'src/lib/components/ui/tooltip/index.ts',
            chain: [
              'src/lib/components/ui/tooltip/index.ts',
              'src/lib/components/ui/tooltip/GitHubLinkCard.svelte',
              'src/lib/components/icons/LinearIcon.svelte',
              'src/store/renderer/slices/theme/theme-selectors.ts',
              'src/store/renderer/store.ts',
            ],
          },
        ]);
        expect(audit.failures).toHaveLength(2);
        expect(audit.failures[0]).toContain('$lib/components/ui/button:');
        expect(audit.failures[0]).toContain(
          'src/lib/components/ui/button/index.ts -> src/lib/components/ui/button/button.svelte -> src/lib/components/ui/tooltip/index.ts -> src/lib/components/ui/tooltip/GitHubLinkCard.svelte -> src/lib/components/icons/LinearIcon.svelte -> src/store/renderer/slices/theme/theme-selectors.ts -> src/store/renderer/store.ts',
        );
        expect(audit.failures[0]).toMatch(/store-free icon.*pure SVG.*lazy dynamic import\(\)/);
        expect(audit.failures[1]).toContain('$lib/components/ui/tooltip:');
      },
    );
  });

  it('catches direct configured-store, re-export, and mixed value-and-type imports', () => {
    withSyntheticTree(
      {
        'src/lib/components/ui/direct/index.ts':
          "export { store } from '$store/renderer/configured-store';\n",
        'src/lib/components/ui/reexport/index.ts': "export * from './helper';\n",
        'src/lib/components/ui/reexport/helper.ts':
          "import { type ThemeName, selectIsDarkTheme } from '$store/renderer/slices/theme/theme-selectors';\nexport type { ThemeName };\nexport { selectIsDarkTheme };\n",
        'src/store/renderer/slices/theme/theme-selectors.ts':
          "import { store } from '../../store';\nexport type ThemeName = 'dark';\nexport const selectIsDarkTheme = store;\n",
      },
      (syntheticRoot) => {
        const audit = auditUiBarrelStoreImports(syntheticRoot, { allowlist: {} });
        expect(audit.findings).toEqual([
          {
            barrel: '$lib/components/ui/direct',
            entry: 'src/lib/components/ui/direct/index.ts',
            chain: [
              'src/lib/components/ui/direct/index.ts',
              'src/store/renderer/configured-store.ts',
            ],
          },
          {
            barrel: '$lib/components/ui/reexport',
            entry: 'src/lib/components/ui/reexport/index.ts',
            chain: [
              'src/lib/components/ui/reexport/index.ts',
              'src/lib/components/ui/reexport/helper.ts',
              'src/store/renderer/slices/theme/theme-selectors.ts',
              'src/store/renderer/store.ts',
            ],
          },
        ]);
      },
    );
  });

  it('allows type-only store imports, lazy dynamic imports, and non-executable asset imports', () => {
    withSyntheticTree(
      {
        'src/lib/components/ui/tooltip/index.ts': [
          "import type { StoreState } from '$store/renderer/store';",
          "export { type ThemeName } from '$store/renderer/slices/theme/theme-selectors';",
          "export { loadPreview } from './preview';",
          "import './tooltip.css';",
          "import rawStore from '$store/renderer/store.ts?raw';",
          'export type TooltipState = StoreState;',
          'export const rawLength = rawStore.length;',
        ].join('\n'),
        'src/lib/components/ui/tooltip/tooltip.css': '.tooltip { opacity: 1; }\n',
        'src/lib/components/ui/tooltip/preview.ts': [
          "import { type Client } from '$lib/client';",
          'export async function loadPreview(): Promise<Client> {',
          "  return (await import('$lib/client')).appClient;",
          '}',
        ].join('\n'),
        'src/lib/client/index.ts':
          "import { store } from '$store/renderer/store';\nexport type Client = typeof store;\nexport const appClient = store;\n",
        'src/store/renderer/slices/theme/theme-selectors.ts':
          "import { store } from '../../store';\nexport type ThemeName = 'dark';\nexport const selectIsDarkTheme = store;\n",
        'src/store/renderer/store.ts': 'export type StoreState = {};\nexport const store = {};\n',
      },
      (syntheticRoot) => {
        const audit = auditUiBarrelStoreImports(syntheticRoot, { allowlist: {} });
        expect(audit.parseFailures).toEqual([]);
        expect(audit.findings).toEqual([]);
        expect(audit.failures).toEqual([]);
      },
    );
  });

  it('enforces a shrink-only allowlist and fails on stale allowlist entries', () => {
    withSyntheticTree(
      {
        'src/lib/components/ui/toast/index.ts':
          "export { default as Toast } from './Toast.svelte';\n",
        'src/lib/components/ui/toast/Toast.svelte':
          '<script lang="ts">\nimport { store } from \'$store/renderer/store\';\nvoid store;\n</script>\n',
        'src/lib/components/ui/badge/index.ts': 'export const Badge = "badge";\n',
      },
      (syntheticRoot) => {
        const clean = auditUiBarrelStoreImports(syntheticRoot, {
          allowlist: {
            '$lib/components/ui/toast': 'legacy stateful toast',
          },
        });
        expect(clean.failures).toEqual([]);
        expect(clean.allowlisted.map(({ barrel }) => barrel)).toEqual(['$lib/components/ui/toast']);

        const stale = auditUiBarrelStoreImports(syntheticRoot, {
          allowlist: {
            '$lib/components/ui/toast': 'legacy stateful toast',
            '$lib/components/ui/badge': 'no longer stateful',
            '$lib/components/ui/deleted': 'removed barrel',
          },
        });
        expect(stale.staleAllowlist).toEqual([
          '$lib/components/ui/badge',
          '$lib/components/ui/deleted',
        ]);
        expect(stale.failures).toEqual([
          '$lib/components/ui/badge: listed in uiComponentGuardrails.storeImportingBarrels but no longer imports the renderer Redux store; remove this stale allowlist entry',
          '$lib/components/ui/deleted: listed in uiComponentGuardrails.storeImportingBarrels but no longer imports the renderer Redux store; remove this stale allowlist entry',
        ]);
      },
    );
  });

  it('fails closed when a reachable file has a syntax error', () => {
    withSyntheticTree(
      {
        'src/lib/components/ui/tooltip/index.ts':
          "export { default as Broken } from './Broken.svelte';\n",
        'src/lib/components/ui/tooltip/Broken.svelte':
          '<script lang="ts">\nconst broken = ;\n</script>\n',
      },
      (syntheticRoot) => {
        const audit = auditUiBarrelStoreImports(syntheticRoot, { allowlist: {} });
        expect(audit.parseFailures).toEqual([
          expect.stringMatching(
            /^src\/lib\/components\/ui\/tooltip\/Broken\.svelte:2: failed to parse while checking UI barrel store imports:/,
          ),
        ]);
        expect(audit.failures).toEqual(audit.parseFailures);
      },
    );
  });
});
