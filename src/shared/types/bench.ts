import type { DetectedDeviceKind, DeviceIconChoice } from './connections';

export const BENCH_SIDEBAR_DEFAULT_WIDTH = 240;
export const BENCH_SIDEBAR_MIN_WIDTH = 180;
export const BENCH_SIDEBAR_MAX_WIDTH = 520;

export function clampBenchSidebarWidth(width: number, viewportWidth?: number): number {
  const maxWidth =
    viewportWidth && Number.isFinite(viewportWidth) && viewportWidth > 0
      ? Math.max(
          BENCH_SIDEBAR_MIN_WIDTH,
          Math.min(BENCH_SIDEBAR_MAX_WIDTH, Math.floor(viewportWidth * 0.5)),
        )
      : BENCH_SIDEBAR_MAX_WIDTH;
  return Math.round(Math.max(BENCH_SIDEBAR_MIN_WIDTH, Math.min(maxWidth, width)));
}

export type BenchViewMode = 'assistant' | 'workspace' | 'inbox' | 'usage';

type BenchDisplayStatus =
  | 'failed'
  | 'blocked'
  | 'needs_attention'
  | 'not_started'
  | 'in_progress'
  | 'idle'
  | 'complete'
  | 'pr_queued'
  | 'pr_ready'
  | 'pr_open'
  | 'pr_merged';

type BenchAttention = 'none' | 'unread' | 'review_required';

export interface BenchSummary {
  displayStatus?: BenchDisplayStatus;
  activity?: 'idle' | 'agent_running';
  attention?: BenchAttention;
  waiting?: boolean;
}

export function cleanPreviewText(raw: string, maxLength = 160): string {
  const withoutGroups = raw.replace(/<group:[^>]*>[\s\S]*?<\/group(?::[^>]*)?>/gi, ' ');
  const plain = withoutGroups
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^[#>\-*+]\s+/gm, '')
    .replace(/[*_~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return '';
  return plain.length > maxLength ? `${plain.slice(0, maxLength - 1).trimEnd()}…` : plain;
}

export interface BenchWorkspace {
  preview?: string;
  id: string;
  title: string;
  label?: string | null;
  waiting: boolean;
  sent: number;
  created?: number;
  status: BenchSummary;
  repository: string;
  agents: string[];
}

export interface BenchSidebarRow extends BenchWorkspace {
  /** Backend connection id (`'local'` or remote connection id). */
  connection: string;
  /** Display label of the machine hosting this workspace. */
  host: string;
  /** True when the workspace belongs to the window's currently shown machine. */
  isShownMachine?: boolean;
  /** Device-icon inputs of the hosting machine's connection record. */
  device?: {
    deviceIcon?: DeviceIconChoice;
    detectedDeviceKind?: DetectedDeviceKind | null;
    os?: string | null;
  };
  pinned: boolean;
  directAgents?: { id: string; name: string }[];
}

export interface BenchRendererReport {
  connectionId: string;
  hostLabel: string;
  isLocalHost: boolean;
  principalId: string | null;
  workspaceId: string;
  view: BenchViewMode;
  inboxCount: number;
  remoteUnreadKeys?: string[];
  collaboratorOnly: boolean;
  onboarding: boolean;
  health: 'healthy' | 'degraded' | 'down';
  canZoomToggle: boolean;
  canNewBrowser: boolean;
  canNewTerminal: boolean;
  rows: BenchSidebarRow[];
}

export interface FrameBenchSnapshot {
  shellDigest?: string;
  assistantMachines?: { id: string; label: string }[];
  shown: boolean;
  sidebarWidth: number;
  shownConnectionId: string;
  hostLabel: string;
  isLocalHost: boolean;
  principalId: string | null;
  workspaceId: string;
  view: BenchViewMode;
  inboxCount: number;
  collaboratorOnly: boolean;
  onboarding: boolean;
  health: 'healthy' | 'degraded' | 'down';
  canZoomToggle: boolean;
  canNewBrowser: boolean;
  canNewTerminal: boolean;
  rows: BenchSidebarRow[];
  unavailable: string[];
  multiMachine: boolean;
}

export type FrameBenchAction =
  | { type: 'openAssistant'; connection?: string }
  | { type: 'openWorkspace'; connection: string; workspaceId: string; agentId?: string }
  | { type: 'setView'; view: 'assistant' | 'inbox' | 'usage' }
  | { type: 'setSidebarWidth'; width: number }
  | { type: 'newWorkspace' }
  | { type: 'openSettings' }
  | { type: 'zoomToggle' }
  | { type: 'newBrowser' }
  | { type: 'newTerminal' }
  | { type: 'toggleVoice' }
  | { type: 'reconnectRemote' }
  | { type: 'togglePin'; connection: string; workspaceId: string }
  | { type: 'setWorkspaceLabel'; connection: string; workspaceId: string; label: string | null }
  | {
      type: 'openWorkspaceMenu';
      title?: string;
      connection: string;
      workspaceId: string;
      x: number;
      y: number;
      items: {
        id: string;
        label: string;
        checked?: boolean;
        enabled?: boolean;
        separator?: boolean;
      }[];
    };

export type BenchFrameCommand =
  | { type: 'openWorkspace'; workspaceId: string; agentId?: string }
  | { type: 'setView'; view: 'assistant' | 'inbox' | 'usage' }
  | { type: 'newWorkspace' }
  | { type: 'openSettings' }
  | { type: 'zoomToggle' }
  | { type: 'newBrowser' }
  | { type: 'newTerminal' }
  | { type: 'toggleVoice' }
  | { type: 'togglePin'; workspaceId: string }
  | {
      type: 'workspaceMenuAction';
      title?: string;
      connection: string;
      workspaceId: string;
      action: string;
    };

/** Main → the local machine's view: send `text` to its Assistant. */
export interface LocalAssistantMessage {
  requestId: string;
  text: string;
  /** Epoch ms after which the view must not send. */
  deadline: number;
}

export function benchRepository(workspace: {
  repositoryOwner?: string | null;
  repositoryName?: string | null;
}) {
  return workspace.repositoryName
    ? [workspace.repositoryOwner, workspace.repositoryName].filter(Boolean).join('/')
    : '';
}
