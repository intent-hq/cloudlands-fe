// @vitest-environment node
// @ui-invariant
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkboxMetadata } from '../checkbox/checkbox.meta';
import { switchMetadata } from '../switch/switch.meta';
import { toggleGroupMetadata } from '../toggle-group/toggle-group.meta';
import { toggleCompatibilityModes, toggleMetadata } from './toggle.meta';

const repositoryRoot = process.cwd();
const sourceRoot = join(repositoryRoot, 'src');
const families = ['checkbox', 'switch', 'toggle', 'toggle-group'] as const;
const modes = ['group', 'switch', 'indicator'] as const;
const structuralAggregatorPaths = new Set([
  'src/lib/components/ui/index.ts',
  'src/lib/components/ui/manifest.ts',
]);

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(svelte|ts)$/.test(entry.name) &&
      !/\.(test(?:-harness)?|spec|fixtures|meta)\./.test(entry.name)
      ? [path]
      : [];
  });
}

function repositoryPath(path: string): string {
  return relative(repositoryRoot, path).split(sep).join('/');
}

function resolveImport(caller: string, specifier: string): string | null {
  if (specifier.startsWith('$lib/')) {
    return resolve(repositoryRoot, 'src/lib', specifier.slice('$lib/'.length));
  }
  return specifier.startsWith('.') ? resolve(dirname(caller), specifier) : null;
}

function discoverCallers() {
  const callers = Object.fromEntries(families.map((family) => [family, new Set<string>()]));
  const familyRoots = Object.fromEntries(
    families.map((family) => [family, resolve(sourceRoot, `lib/components/ui/${family}`)]),
  );
  const importPattern =
    /(?:import|export)\s+(?:type\s+)?(?:[^'\"]*?\s+from\s+)?['\"]([^'\"]+)['\"]/g;

  for (const caller of sourceFiles(sourceRoot)) {
    const callerPath = repositoryPath(caller);
    if (structuralAggregatorPaths.has(callerPath)) continue;
    for (const match of readFileSync(caller, 'utf8').matchAll(importPattern)) {
      const target = resolveImport(caller, match[1]);
      if (!target) continue;
      for (const family of families) {
        const root = familyRoots[family];
        if (caller.startsWith(`${root}${sep}`)) continue;
        if (target === root || target.startsWith(`${root}${sep}`)) {
          callers[family].add(callerPath);
        }
      }
    }
  }

  return Object.fromEntries(families.map((family) => [family, [...callers[family]].sort()]));
}

function discoverCompatibilityUsages() {
  const usageCounts = Object.fromEntries(modes.map((mode) => [mode, new Map<string, number>()]));

  for (const caller of sourceFiles(sourceRoot).filter((path) => path.endsWith('.svelte'))) {
    const source = readFileSync(caller, 'utf8');
    for (const tag of source.matchAll(/<Toggle\b[\s\S]*?\/>/g)) {
      const variant = tag[0].match(/\bvariant=['\"](group|switch|indicator)['\"]/);
      if (!variant) continue;
      const mode = variant[1] as (typeof modes)[number];
      const path = repositoryPath(caller);
      usageCounts[mode].set(path, (usageCounts[mode].get(path) ?? 0) + 1);
    }
  }

  return Object.fromEntries(
    modes.map((mode) => [
      mode,
      [...usageCounts[mode]]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([path, count]) => ({ path, count })),
    ]),
  );
}

describe('B2 caller metadata regression', () => {
  it('matches current source-derived callers for every field primitive', () => {
    const expected = {
      checkbox: [
        'src/features/dev-console/PayloadDetails.svelte',
        'src/features/host-membership/HostInvitationDialog.svelte',
        'src/features/remote-machines/TransferMachinesModal.svelte',
        'src/features/settings/StorageSettings.svelte',
        'src/lib/component-catalog/renderers/BasicCatalogPreview.svelte',
        'src/lib/component-catalog/renderers/FieldPreviewCell.svelte',
        'src/lib/component-catalog/renderers/ProposalCatalogPreview.svelte',
        'src/lib/components/chat/ChatChangesPanel.svelte',
        'src/lib/components/chat/input/ContextPickerButton.svelte',
        'src/lib/components/chat/proposals/BulkProposalItems.svelte',
        'src/lib/components/modals/BulkTransferModal.svelte',
        'src/lib/components/modals/InterruptedAgentsModal.svelte',
        'src/lib/components/modals/TransferWorkspaceModal.svelte',
        'src/lib/components/patterns/settings/custom-controls.ts',
        'src/lib/components/tiptap/TaskItemNodeView.svelte',
        'src/lib/components/workspace/initializer/RepoAndBranchPicker.svelte',
      ],
      switch: [
        'src/features/remote-machines/MachineStrategyPicker.svelte',
        'src/features/settings/sections/AnimationsSettingsSection.svelte',
        'src/features/settings/sections/UpdateStatisticsSettingsSection.svelte',
        'src/lib/component-catalog/ChatPolishGeometryControls.svelte',
        'src/lib/component-catalog/renderers/BasicCatalogPreview.svelte',
        'src/lib/component-catalog/renderers/FieldPreviewCell.svelte',
        'src/lib/components/chat/McpElicitationPrompt.svelte',
        'src/lib/components/debug/DebugPanel.svelte',
        'src/lib/components/patterns/settings/SettingsControl.svelte',
        'src/lib/components/patterns/settings/custom-controls.ts',
        'src/lib/components/patterns/settings/types.ts',
        'src/lib/components/workspace/initializer/BranchSelector.svelte',
        'src/lib/components/workspace/initializer/ForgeRepoCreateForm.svelte',
        'src/lib/components/workspace/initializer/InitializeGitToggle.svelte',
        'src/lib/components/workspace/sidebar/FileChangesSection.svelte',
        'src/lib/components/workspace/sidebar/McpServersSection.svelte',
        'src/lib/components/workspace/sidebar/MergePanel.svelte',
      ],
      toggle: [
        'src/features/settings/WorkspaceNavigationSettings.svelte',
        'src/lib/component-catalog/renderers/BasicCatalogPreview.svelte',
        'src/lib/components/workspace/initializer/BranchSelector.svelte',
      ],
      'toggle-group': [
        'src/features/hud/media-editor/recording/DockRecordingSendOptions.svelte',
        'src/features/settings/sections/AppearanceSettingsSection.svelte',
        'src/features/settings/sections/FontSettingsSection.svelte',
        'src/lib/component-catalog/CatalogControls.svelte',
        'src/lib/component-catalog/renderers/BasicCatalogPreview.svelte',
        'src/lib/components/patterns/settings/custom-controls.ts',
        'src/lib/components/workspace/initializer/AddRemoteSetupModal.svelte',
      ],
    };

    const discovered = discoverCallers();
    expect(discovered).toEqual(expected);
    for (const aggregator of structuralAggregatorPaths) {
      expect(Object.values(discovered).flat()).not.toContain(aggregator);
    }
    expect({
      checkbox: checkboxMetadata.callers,
      switch: switchMetadata.callers,
      toggle: toggleMetadata.callers,
      'toggle-group': toggleGroupMetadata.callers,
    }).toEqual(expected);
  });

  it('keeps compatibility usage counts, replacements, and removal gates verifiable', () => {
    const usages = discoverCompatibilityUsages();
    const expectedUsages = {
      group: [],
      switch: [],
      indicator: [],
    };
    const replacements = {
      group: '$lib/components/ui/toggle-group',
      switch: '$lib/components/ui/switch',
      indicator: '$lib/components/ui/switch',
    };

    expect(usages).toEqual(expectedUsages);
    for (const mode of modes) {
      const ledger = toggleCompatibilityModes[mode];
      expect(ledger.callers).toEqual(usages[mode]);
      expect(ledger.staticUsageCount).toBe(
        usages[mode].reduce((total, usage) => total + usage.count, 0),
      );
      expect(ledger.dynamicUsageCount).toBe(0);
      expect(ledger.replacement).toBe(replacements[mode]);
      expect(ledger.removalGate).toBe(
        `Remove only when source-derived static and dynamic variant="${mode}" usage counts both reach zero.`,
      );
    }
  });
});
