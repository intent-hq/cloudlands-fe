import type { Collection } from '@themislib/themis/utils/collections/collection-utils';

export type LiveFileEditAction = 'create' | 'modify' | 'delete' | 'rename';

export type LiveFileEditSource = 'agent' | 'watcher' | 'tracked' | 'user';

export interface LiveFileEditEntry {
  id: string;
  /** Monotonic workspace-scoped arrival sequence for animations and refresh keys. */
  sequence: number;
  /** Bumped whenever an existing recent entry is enriched or re-touched in place. */
  pulseSequence: number;
  filePath: string;
  action: LiveFileEditAction;
  timestampMs: number;
  source: LiveFileEditSource;
  agentId?: string;
  agentName?: string;
  additions?: number;
  deletions?: number;
  /** Present when the OS watcher collapsed a directory storm into one summary event. */
  burstCount?: number;
  /** Live find-target snippet extracted from an agent edit tool call (old_string / Target). */
  oldSnippet?: string;
  /** Live replacement text extracted from an agent edit tool call (new_string / Replacement). */
  newSnippet?: string;
  /** Tool call identifier when originated from `agent:tool:call`. */
  toolCallId?: string;
  /** Zero-based operation index within a multi-chunk tool call (e.g. MultiEdit). */
  operationIndex?: number;
  /** Execution status for tool-originated edits; pending until tool completes or disk confirms. */
  toolStatus?: 'pending' | 'applied';
  /** Optional inline diff payload when supplied directly by an event or preview fixture. */
  oldContent?: string;
  newContent?: string;
  diff?: string;
}

export interface LiveFileEditsWorkspaceState {
  /** Newest-first bounded live edit stream for this workspace. */
  entries: Collection<LiveFileEditEntry, 'id'>;
  /** Cumulative live edit count per workspace-relative file path since last clear. */
  editCountsByPath: Record<string, number>;
  /** Monotonic sequence counter for arriving edits and in-place pulses. */
  nextSequence: number;
  /** Event IDs seen recently to prevent duplicate insertion on replay. */
  seenEventIds: string[];
}

export interface LiveFileEditsState {
  byWorkspaceId: Record<string, LiveFileEditsWorkspaceState>;
}
