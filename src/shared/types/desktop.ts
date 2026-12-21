/** Desktop-control wire contract. Credentials exist only in Electron main. */
export type DesktopState =
  | { status: 'inactive' }
  | { status: 'pending_permission'; requestId: string; computerName?: string }
  | { status: 'active'; sessionId: string; computerName: string; hint: string };

export interface DesktopPermissionState {
  computerId: string;
  computerName: string;
  allowed: boolean;
}
export type DesktopPermissionDecision = 'allow_once' | 'allow_future' | 'deny';
/** Observed macOS setup for one Allow gesture. Observation only, never a grant.
 * The capture check is `blocked` until both grants are present. `checking` means
 * main is still settling it: ask again with the same request id to follow it. */
export interface DesktopOsChecklist {
  accessibility: boolean;
  screenRecording: boolean;
  screenCapture: 'blocked' | 'checking' | 'ready' | 'unavailable';
}
export interface DesktopPermissionRequest {
  requestId: string;
  workspaceId: string;
  agentId: string;
  agentName: string;
  computerId: string;
  computerName: string;
  claimsPrimary: boolean;
  expiresAt: string;
  options: { id: DesktopPermissionDecision; label: string }[];
}
export interface DesktopError {
  code: string;
  detail: string;
  execution?: 'not_started' | 'partial' | 'unknown';
  /** Present only on `desktop-target-mismatch`. */
  reason?: DesktopTargetMismatchReason;
}
export type DesktopEndReason =
  | 'agent_end'
  | 'user_stop'
  | 'primary_changed'
  | 'owner_changed'
  | 'disconnected'
  | 'screen_locked'
  | 'os_permission_lost'
  | 'lease_expired'
  | 'agent_terminated'
  | 'executor_failed'
  | 'unsupported_environment'
  | 'outcome_unknown';
export interface DesktopSessionChangedEvent {
  workspaceId: string;
  agentId: string;
  sessionId: string;
  computerId: string;
  computerName: string;
  status: 'active' | 'ended';
  reason?: DesktopEndReason;
  reportId?: string;
}
export interface DesktopPermissionResolvedEvent {
  workspaceId: string;
  agentId: string;
  requestId: string;
  outcome: 'granted' | 'denied' | 'expired' | 'withdrawn' | 'invalidated' | 'failed';
  state: DesktopState;
  error?: DesktopError;
}
export interface DesktopPermissionChangedEvent {
  workspaceId: string;
  agentId: string;
  permission: DesktopPermissionState;
}
type DesktopModifier = 'Shift' | 'Control' | 'Alt' | 'Meta';
export interface DesktopExecutorCapabilities {
  executeCommand?: boolean;
  batch?: boolean;
  inlineScreenshot?: boolean;
  uiTree?: boolean;
  semanticActions?: boolean;
  warmCapture?: boolean;
  frameDiff?: boolean;
  frameStream?: boolean;
}
export interface DesktopTelemetry {
  totalMs: number;
  validateMs?: number;
  rpcMs?: number;
  captureMs?: number;
  encodeMs?: number;
  inputMs?: number;
  assetMs?: number;
}
export interface DesktopPoint {
  x: number;
  y: number;
}
export interface DesktopRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface DesktopCoordScaling {
  imageWidth?: number;
  imageHeight?: number;
  cropOffset?: DesktopPoint;
  cropWidth?: number;
  cropHeight?: number;
}
interface DesktopPosition extends DesktopPoint, DesktopCoordScaling {
  displayId?: string;
  layoutId: string;
  windowId?: string;
}
interface DesktopScreenshotOptions {
  displayId?: string;
  layoutId?: string;
  maxEdge?: number;
  format?: 'jpeg' | 'png';
  quality?: number;
  inline?: boolean;
  saveAsset?: boolean;
  cropWindowId?: string;
  region?: DesktopRegion;
  diffFrom?: string;
  diffMode?: 'auto' | 'crop' | 'skip';
  maxAgeMs?: number;
}
export type DesktopBatchStep =
  | ({ kind: 'screenshot' } & DesktopScreenshotOptions)
  | ({ kind: 'move'; displayId?: string; layoutId?: string; windowId?: string } & DesktopPoint &
      DesktopCoordScaling)
  | ({
      kind: 'click';
      displayId?: string;
      layoutId?: string;
      windowId?: string;
      button?: 'left' | 'right';
      clickCount?: 1 | 2;
    } & DesktopPoint &
      DesktopCoordScaling)
  | { kind: 'type'; text: string; windowId?: string }
  | { kind: 'keypress'; key: string; modifiers?: DesktopModifier[]; windowId?: string }
  | ({
      kind: 'scroll';
      displayId?: string;
      layoutId?: string;
      windowId?: string;
      deltaX: number;
      deltaY: number;
    } & DesktopPoint &
      DesktopCoordScaling)
  | ({
      kind: 'drag';
      displayId?: string;
      layoutId?: string;
      from: DesktopPoint;
      to: DesktopPoint;
      windowId?: string;
    } & DesktopCoordScaling)
  | { kind: 'focusWindow'; windowId: string }
  | { kind: 'wait'; ms: number }
  | {
      kind: 'waitForChange';
      timeoutMs?: number;
      settleMs?: number;
      displayId?: string;
      layoutId?: string;
      windowId?: string;
    }
  | { kind: 'clickElement'; elementId: string; windowId?: string }
  | { kind: 'setValue'; elementId: string; value: string; windowId?: string }
  | { kind: 'pressMenu'; path: string[]; windowId?: string };
export type DesktopAction =
  | { kind: 'listDisplay' }
  | ({ kind: 'screenshot' } & DesktopScreenshotOptions)
  | ({ kind: 'move' } & DesktopPosition)
  | ({ kind: 'click'; button?: 'left' | 'right'; clickCount?: 1 | 2 } & DesktopPosition)
  | { kind: 'type'; text: string; windowId?: string }
  | { kind: 'keypress'; key: string; modifiers?: DesktopModifier[]; windowId?: string }
  | ({ kind: 'scroll'; deltaX: number; deltaY: number } & DesktopPosition)
  | ({
      kind: 'drag';
      displayId?: string;
      layoutId: string;
      from: DesktopPoint;
      to: DesktopPoint;
      windowId?: string;
    } & DesktopCoordScaling)
  | { kind: 'focusWindow'; windowId: string }
  | {
      kind: 'batch';
      steps: DesktopBatchStep[];
      layoutId?: string;
      displayId?: string;
      windowId?: string;
      captureAfter?: boolean;
      settleMs?: number;
      captureOptions?: DesktopScreenshotOptions;
    }
  | {
      kind: 'uiTree';
      windowId?: string;
      maxDepth?: number;
      maxNodes?: number;
      interactiveOnly?: boolean;
      query?: string;
    }
  | { kind: 'clickElement'; elementId: string; windowId?: string }
  | { kind: 'setValue'; elementId: string; value: string; windowId?: string }
  | { kind: 'pressMenu'; path: string[]; windowId?: string };
/** Application receiving keyboard input when a screenshot was taken. */
export interface DesktopFrontmostApp {
  appName: string;
  bundleId?: string;
  pid: number;
  windowId?: string;
}
/** One eligible window, framed in the captured display's image pixels. */
export interface DesktopWindowMetadata {
  windowId: string;
  appName: string;
  bundleId?: string;
  pid: number;
  title?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  focused: boolean;
}
export type DesktopTargetMismatchReason =
  'window_unavailable' | 'not_frontmost' | 'outside_window' | 'obscured' | 'not_focused';
export interface DesktopDisplay {
  displayId: string;
  width: number;
  height: number;
  originX: number;
  originY: number;
  scaleFactor: number;
}
export interface DesktopDisplayList {
  layoutId: string;
  displays: DesktopDisplay[];
  telemetry?: DesktopTelemetry;
}
export interface DesktopDisplayCapture extends DesktopDisplay {
  mimeType?: 'image/png' | 'image/jpeg';
  assetId?: string;
  url?: string;
  data?: string;
  imageWidth?: number;
  imageHeight?: number;
  cropOffset?: DesktopPoint;
  cropWidth?: number;
  cropHeight?: number;
  frameId?: string;
  unchanged?: boolean;
  diffOf?: string;
  changedRect?: DesktopRegion;
  changedRatio?: number;
  diffFallback?: 'full' | 'stale_base' | 'area_threshold';
}
export interface DesktopScreenshotResult {
  capturedAt: string;
  layoutId: string;
  displays: DesktopDisplayCapture[];
  frontmost?: DesktopFrontmostApp;
  windows: DesktopWindowMetadata[];
  telemetry?: DesktopTelemetry;
}
export interface DesktopBatchResult {
  ok: true;
  completedSteps: number;
  screenshot?: DesktopScreenshotResult;
  telemetry?: DesktopTelemetry;
}
export interface DesktopUiTreeNode {
  elementId: string;
  role: string;
  title?: string;
  label?: string;
  value?: string;
  enabled: boolean;
  focused?: boolean;
  bounds?: DesktopRegion;
  actions?: string[];
  depth: number;
}
export interface DesktopUiTreeResult {
  windowId: string;
  appName: string;
  title?: string;
  capturedAt: string;
  nodes: DesktopUiTreeNode[];
  truncated: boolean;
  telemetry?: DesktopTelemetry;
}
export interface DesktopClickElementResult {
  ok: true;
  method: 'ax' | 'coordinate';
  telemetry?: DesktopTelemetry;
}
