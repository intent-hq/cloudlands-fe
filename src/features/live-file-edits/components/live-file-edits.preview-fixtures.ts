import type { LiveEditDisplayItem } from '../utils/live-edit-stream';

export const LIVE_EDITS_PREVIEW_BASE_NOW_MS = 1_796_950_000_000;

export const LIVE_EDITS_PREVIEW_ITEMS: LiveEditDisplayItem[] = [
  {
    id: 'preview-edit-1',
    sequence: 14,
    pulseSequence: 14,
    filePath: 'src/features/live-file-edits/utils/live-edit-stream.ts',
    fileName: 'live-edit-stream.ts',
    directoryPath: 'src/features/live-file-edits/utils',
    action: 'modify',
    timestampMs: LIVE_EDITS_PREVIEW_BASE_NOW_MS - 1_200,
    source: 'agent',
    agentId: 'agent-builder',
    agentName: 'Live File Edits Builder',
    additions: 28,
    deletions: 6,
    hasLineStats: true,
    editCount: 3,
    isSeeded: false,
    oldSnippet: `  if (events.length === 0) return 0;\n  return events.length;`,
    newSnippet: `  if (events.length === 0 || windowMs <= 0) return 0;\n  const recent = events.filter((delta) => delta <= windowMs);\n  return Math.round((recent.length * 60_000) / windowMs);`,
    oldContent: `// Compute rolling edit velocity for the live activity header.
export interface TempoSample {
  timestampMs: number;
  weight: number;
}

export function computeTempo(events: number[]): number {
  if (events.length === 0) return 0;
  return events.length;
}

export function isBursting(rate: number): boolean {
  return rate >= 8;
}
`,
    newContent: `// Compute rolling edit velocity for the live activity header.
export interface TempoSample {
  timestampMs: number;
  weight: number;
}

export function computeTempo(events: number[], windowMs = 60_000): number {
  if (events.length === 0 || windowMs <= 0) return 0;
  const recent = events.filter((delta) => delta <= windowMs);
  return Math.round((recent.length * 60_000) / windowMs);
}

export function isBursting(rate: number): boolean {
  return rate >= 8;
}
`,
  },
  {
    id: 'preview-edit-2',
    sequence: 13,
    pulseSequence: 13,
    filePath: 'src/features/live-file-edits/components/LiveFileEditsView.svelte',
    fileName: 'LiveFileEditsView.svelte',
    directoryPath: 'src/features/live-file-edits/components',
    action: 'create',
    timestampMs: LIVE_EDITS_PREVIEW_BASE_NOW_MS - 4_800,
    source: 'agent',
    agentId: 'agent-builder',
    agentName: 'Live File Edits Builder',
    additions: 142,
    deletions: 0,
    hasLineStats: true,
    editCount: 2,
    isSeeded: false,
    oldContent: '',
    newContent: `<script lang="ts">
  import WaveformIcon from 'phosphor-svelte/lib/WaveformIcon';
  let { streaming = true }: { streaming?: boolean } = $props();
</script>

<div class="live-stage" data-streaming={streaming}>
  <WaveformIcon size={16} />
</div>
`,
  },
  {
    id: 'preview-edit-3',
    sequence: 12,
    pulseSequence: 12,
    filePath: 'src/store/renderer/slices/live-file-edits/live-file-edits-slice.ts',
    fileName: 'live-file-edits-slice.ts',
    directoryPath: 'src/store/renderer/slices/live-file-edits',
    action: 'modify',
    timestampMs: LIVE_EDITS_PREVIEW_BASE_NOW_MS - 11_000,
    source: 'agent',
    agentId: 'agent-reviewer',
    agentName: 'State Architect',
    additions: 19,
    deletions: 4,
    hasLineStats: true,
    editCount: 1,
    isSeeded: false,
    oldSnippet: `const COALESCE_WINDOW_MS = 1_000;`,
    newSnippet: `const COALESCE_WINDOW_MS = 2_500;\nexport const MAX_LIVE_FILE_EDITS = 200;`,
    oldContent: `const MAX_SEEN_EVENT_IDS = 400;\nconst COALESCE_WINDOW_MS = 1_000;\n`,
    newContent: `const MAX_SEEN_EVENT_IDS = 400;\nconst COALESCE_WINDOW_MS = 2_500;\nexport const MAX_LIVE_FILE_EDITS = 200;\n`,
  },
  {
    id: 'preview-edit-4',
    sequence: 11,
    pulseSequence: 11,
    filePath: 'src/lib/components/workspace/MultiSelectTabbedSidebar.svelte',
    fileName: 'MultiSelectTabbedSidebar.svelte',
    directoryPath: 'src/lib/components/workspace',
    action: 'modify',
    timestampMs: LIVE_EDITS_PREVIEW_BASE_NOW_MS - 24_000,
    source: 'watcher',
    additions: 14,
    deletions: 1,
    hasLineStats: true,
    editCount: 1,
    isSeeded: false,
    oldContent: `{:else if tabId === 'changes'}\n  {@render changesRefreshAction?.()}\n`,
    newContent: `{:else if tabId === 'changes'}\n  <SidebarHeaderAction icon="live-edits" label="Live file edits" />\n  {@render changesRefreshAction?.()}\n`,
  },
  {
    id: 'preview-edit-5',
    sequence: 10,
    pulseSequence: 10,
    filePath: 'src/features/live-file-edits/legacy-stream.ts',
    fileName: 'legacy-stream.ts',
    directoryPath: 'src/features/live-file-edits',
    action: 'delete',
    timestampMs: LIVE_EDITS_PREVIEW_BASE_NOW_MS - 41_000,
    source: 'agent',
    agentId: 'agent-reviewer',
    agentName: 'State Architect',
    additions: 0,
    deletions: 34,
    hasLineStats: true,
    editCount: 1,
    isSeeded: false,
    oldContent: `export const legacyPollIntervalMs = 5000;\n`,
    newContent: '',
  },
];
