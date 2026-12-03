import type { UiComponentMetadata } from '../component-metadata';
import { switchFixtures } from './switch.fixtures';

export const switchMetadata = {
  id: 'switch',
  source: 'src/lib/components/ui/switch/index.ts',
  publicImport: '$lib/components/ui/switch',
  legacyImports: ['$lib/components/ui/switch/switch.svelte'],
  exports: ['Switch'],
  category: 'primitive',
  owner: '007-B2',
  callers: [
    'src/features/settings/sections/AnimationsSettingsSection.svelte',
    'src/features/settings/sections/UpdatesSettingsSection.svelte',
    'src/lib/component-catalog/ChatPolishGeometryControls.svelte',
    'src/lib/component-catalog/renderers/BasicCatalogPreview.svelte',
    'src/lib/component-catalog/renderers/FieldPreviewCell.svelte',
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
  replacement: null,
  characterizationTest: 'src/lib/components/ui/switch/switch.test.ts',
  removalGate: 'Retain while exported; switch semantics and form behavior tests must pass.',
  dynamicImports: [],
  fixtures: switchFixtures,
} satisfies UiComponentMetadata;
