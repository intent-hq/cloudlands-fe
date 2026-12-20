import { randomUUID } from 'node:crypto';
import type {
  DesktopAction,
  DesktopBatchResult,
  DesktopBatchStep,
  DesktopClickElementResult,
  DesktopCoordScaling,
  DesktopDisplay,
  DesktopDisplayCapture,
  DesktopDisplayList,
  DesktopEndReason,
  DesktopExecutorCapabilities,
  DesktopPoint,
  DesktopRegion,
  DesktopScreenshotResult,
  DesktopTelemetry,
  DesktopUiTreeNode,
  DesktopUiTreeResult,
} from '../../../shared/types/desktop';
import { ReverseRpcHandlerError } from '../../backend/main/json-rpc-client';
import {
  desktopFailure,
  parseDesktopRequest,
  targetMismatch,
  type DesktopRequest,
} from './desktop-validation';
import type { DesktopForegroundTracker } from './desktop-foreground';
import {
  DesktopWindowIds,
  describeWindows,
  focusedKey,
  targetReason,
  windowKey,
  type NativeWindowState,
} from './desktop-windows';

export interface DesktopLocalSession {
  backendId: string;
  workspaceId: string;
  agentId: string;
  agentName: string;
  sessionId: string;
  computerName: string;
  computerId: string;
}
export interface DesktopOverlay {
  activate(
    session: DesktopLocalSession,
    stop: () => void,
    invalidate: (reason: DesktopEndReason) => void,
  ): Promise<void>;
  deactivate(sessionId: string): Promise<void>;
  pulse(sessionId: string): void;
  /** Brackets agent input so app switches it causes are not taken for the user's. */
  agentInput(sessionId: string, active: boolean): void;
  /** Hand focus back after native cleanup confirmed no agent input remains queued. */
  restoreFocus(sessionId: string): Promise<void>;
  /** Unhide Intent windows without stealing focus when native cleanup could not be confirmed. */
  unhideWindows?(sessionId: string): void;
  excludedWindows(): string[];
}
/** Throws `desktop-target-mismatch` when a targeted window is not ready; may return the verified target PID. */
export type DesktopTargetCheck = (point?: { x: number; y: number }) => Promise<number | void>;
export interface NativeCaptureOptions {
  format?: 'jpeg' | 'png';
  quality?: number;
  maxEdge?: number;
  region?: DesktopRegion;
  diffFrom?: string;
  diffMode?: 'auto' | 'crop' | 'skip';
  includeWindows?: boolean;
}
export type NativeCaptureResult = DesktopDisplay & {
  data?: string;
  mimeType?: 'image/png' | 'image/jpeg';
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
  frontmost?: NativeWindowState['frontmost'];
  windows?: NativeWindowState['windows'];
  captureMs?: number;
  encodeMs?: number;
};
export interface NativeUiTreeResult {
  handle: string;
  pid: number;
  appName: string;
  title?: string;
  nodes: DesktopUiTreeNode[];
  truncated: boolean;
}
export interface DesktopNative {
  identity(): Promise<{ computerId: string; computerName: string; platform: 'macos' | 'windows' }>;
  acquire(signal: AbortSignal): Promise<void>;
  release(): Promise<void>;
  check(): Promise<void>;
  validateExclusion(excludedWindows: string[]): Promise<void>;
  layout(): Promise<DesktopDisplay[]>;
  capture(
    excludedWindows: string[],
    signal: AbortSignal,
    display: DesktopDisplay,
    layout: DesktopDisplay[],
    options?: NativeCaptureOptions,
  ): Promise<NativeCaptureResult[]>;
  windows(
    excludedWindows: string[],
    display?: DesktopDisplay,
    layout?: DesktopDisplay[],
  ): Promise<NativeWindowState>;
  focusWindow(window: { handle: string; pid: number }, excludedWindows: string[]): Promise<void>;
  /** Lock-free frontmost-app pid, for user app-switch detection. */
  frontmostPid(): Promise<number | undefined>;
  input(
    action: DesktopAction,
    display: DesktopDisplay | undefined,
    check: (executed?: boolean) => void,
    signal: AbortSignal,
    layout?: DesktopDisplay[],
    target?: DesktopTargetCheck,
    targetPid?: number,
  ): Promise<void>;
  waitForChange?(
    excludedWindows: string[],
    signal: AbortSignal,
    display: DesktopDisplay,
    options: { timeoutMs: number; settleMs: number },
  ): Promise<{ changed: boolean; settledMs: number }>;
  uiTree?(
    window: { handle: string; pid: number } | undefined,
    excludedWindows: string[],
    options: { maxDepth?: number; maxNodes?: number; interactiveOnly?: boolean; query?: string },
    display?: DesktopDisplay,
  ): Promise<NativeUiTreeResult>;
  clickElement?(
    params: { elementId: string; targetPid?: number },
    signal: AbortSignal,
  ): Promise<{ ok: true; method: 'ax' | 'coordinate' }>;
  setValue?(
    params: { elementId: string; value: string; targetPid?: number },
    signal: AbortSignal,
  ): Promise<{ ok: true }>;
  pressMenu?(
    params: { path: string[]; targetPid?: number },
    signal: AbortSignal,
  ): Promise<{ ok: true }>;
  startStream?(
    excludedWindows: string[],
    display: DesktopDisplay,
    layout: DesktopDisplay[],
    options: { maxEdge: number; quality: number; fps: number },
  ): Promise<void>;
  stopStream?(): Promise<void>;
  setFrameHandler?(handler: ((frame: NativeCaptureResult) => void) | undefined): void;
}
export interface DesktopCredential {
  backendId: string;
  workspaceId: string;
  agentId: string;
  principalId: string;
  sessionId: string;
  computerId: string;
  connectionEpoch: string;
  stopReportToken: string;
}
export interface DesktopStopReports {
  retain(credential: DesktopCredential): Promise<void>;
  queue(credential: DesktopCredential): Promise<void>;
}
export interface DesktopConnection {
  backendId: string;
  saveAsset(params: {
    workspaceId: string;
    data: string;
    mimeType: 'image/png' | 'image/jpeg';
    originalName: string;
  }): Promise<{ assetId: string; url: string }>;
  revoke(params: { workspaceId: string; sessionId: string; reason: string }): Promise<unknown>;
  pushFrame?(params: {
    workspaceId: string;
    sessionId: string;
    frame: DesktopScreenshotResult & { afterSequence: number };
  }): Promise<unknown>;
}
type Start = Extract<DesktopRequest, { operation: 'startControl' }>;
interface Ticket {
  commandId: string;
  sequence: number;
  deadlineId: string;
  deadline: number;
  action: DesktopAction;
  layout?: DesktopDisplayList;
  display?: DesktopDisplay;
}
interface Session {
  request: Start;
  connection: DesktopConnection;
  abort: AbortController;
  lease: number;
  phase: 'starting' | 'active';
  sequence: number;
  lastCompletedSequence: number;
  commandIds: Set<string>;
  expiredTickets: Map<string, { commandId: string; sequence: number }>;
  ticket?: Ticket;
  executing: boolean;
  layout?: { id: string; displays: DesktopDisplay[] };
  windowIds: DesktopWindowIds;
  streamKey?: string;
  streamDisplay?: DesktopDisplay;
  streamLayoutId?: string;
  streamEpoch: number;
  pushInFlight: boolean;
  pendingFrame?: { frame: NativeCaptureResult; afterSequence: number; epoch: number };
}
const bindingKeys = ['workspaceId', 'agentId', 'principalId', 'connectionEpoch'] as const;

type ExecutionResult =
  | DesktopScreenshotResult
  | DesktopDisplayList
  | DesktopBatchResult
  | DesktopUiTreeResult
  | DesktopClickElementResult
  | { ok: true; telemetry?: DesktopTelemetry };

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function mapPoint(
  pt: DesktopPoint,
  display: DesktopDisplay,
  scaling: DesktopCoordScaling,
  started: boolean,
): DesktopPoint {
  const { imageWidth, imageHeight, cropOffset, cropWidth, cropHeight } = scaling;
  let x = pt.x;
  let y = pt.y;
  if (cropOffset) {
    if (
      cropOffset.x >= display.width ||
      cropOffset.y >= display.height ||
      (cropWidth !== undefined &&
        cropHeight !== undefined &&
        (cropOffset.x + cropWidth > display.width || cropOffset.y + cropHeight > display.height))
    ) {
      throw desktopFailure(
        'invalid-params',
        'Crop bounds exceed the selected display',
        started ? 'partial' : 'not_started',
      );
    }
    if (imageWidth !== undefined && imageHeight !== undefined) {
      if (cropWidth === undefined || cropHeight === undefined) {
        throw desktopFailure(
          'invalid-params',
          'cropWidth and cropHeight are required when scaling cropped coordinates',
          started ? 'partial' : 'not_started',
        );
      }
      x = cropOffset.x + (pt.x * cropWidth) / imageWidth;
      y = cropOffset.y + (pt.y * cropHeight) / imageHeight;
    } else {
      x = cropOffset.x + pt.x;
      y = cropOffset.y + pt.y;
    }
  } else if (imageWidth !== undefined && imageHeight !== undefined) {
    x = (pt.x * display.width) / imageWidth;
    y = (pt.y * display.height) / imageHeight;
  }
  return { x, y };
}

function clampRegion(region: DesktopRegion, display: DesktopDisplay): DesktopRegion {
  const x = Math.max(0, Math.min(display.width - 1, Math.floor(region.x)));
  const y = Math.max(0, Math.min(display.height - 1, Math.floor(region.y)));
  const right = Math.min(display.width, Math.ceil(region.x + region.width));
  const bottom = Math.min(display.height, Math.ceil(region.y + region.height));
  const width = right - x;
  const height = bottom - y;
  if (width <= 0 || height <= 0)
    throw desktopFailure(
      'invalid-params',
      'Capture region does not intersect the selected display',
      'not_started',
    );
  return { x, y, width, height };
}

/** One instance in Electron main for ALL pooled backend connections. Native acquire
 * also takes the OS-wide lock, covering other running Intent installations. */
export class DesktopExecutor {
  private session?: Session;
  private readonly inFlight = new Set<Session>();
  private readonly prepared = new Map<DesktopConnection, Set<string>>();
  private readonly generations = new WeakMap<DesktopConnection, number>();
  private readonly stopped = new Map<
    string,
    { credential: DesktopCredential; connection: DesktopConnection }
  >();
  private cleanup: Promise<void> | undefined;
  private lastClock = -Infinity;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(
    private readonly native: DesktopNative,
    private readonly overlay: DesktopOverlay,
    private readonly reports: DesktopStopReports,
    private readonly now = () => performance.now(),
    private readonly foreground?: DesktopForegroundTracker,
  ) {}

  private capabilities(): DesktopExecutorCapabilities {
    return {
      executeCommand: true,
      batch: true,
      inlineScreenshot: true,
      uiTree: Boolean(this.native.uiTree),
      semanticActions: Boolean(
        this.native.clickElement && this.native.setValue && this.native.pressMenu,
      ),
      warmCapture: Boolean(this.native.waitForChange),
      frameDiff: Boolean(this.native.waitForChange),
      frameStream: Boolean(
        this.native.startStream && this.native.stopStream && this.native.setFrameHandler,
      ),
    };
  }
  private ensureStreamStarted(s: Session, display: DesktopDisplay, layout: DesktopDisplayList) {
    if (
      this.session !== s ||
      s.phase !== 'active' ||
      s.abort.signal.aborted ||
      s.request.frameStream !== true ||
      !this.native.startStream ||
      !this.native.setFrameHandler ||
      !s.connection.pushFrame
    )
      return;
    const excluded = this.overlay.excludedWindows();
    const key = JSON.stringify([layout.layoutId, display.displayId, excluded]);
    if (s.streamKey === key) return;
    s.streamKey = key;
    s.streamDisplay = display;
    s.streamLayoutId = layout.layoutId;
    this.native.setFrameHandler((frame) => this.handleStreamFrame(s, frame));
    void this.native
      .startStream(excluded, display, layout.displays, { maxEdge: 1280, quality: 78, fps: 3 })
      .catch(() => {
        if (s.streamKey === key) s.streamKey = undefined;
      });
  }
  private handleStreamFrame(s: Session, frame: NativeCaptureResult) {
    if (
      this.session !== s ||
      s.phase !== 'active' ||
      s.abort.signal.aborted ||
      s.executing ||
      !s.connection.pushFrame ||
      !s.streamDisplay ||
      !s.streamLayoutId ||
      frame.displayId !== s.streamDisplay.displayId ||
      frame.unchanged === true ||
      !frame.data ||
      frame.data.length > 524_288
    )
      return;
    const queued = { frame, afterSequence: s.lastCompletedSequence, epoch: s.streamEpoch };
    if (s.pushInFlight) {
      s.pendingFrame = queued;
      return;
    }
    void this.flushStreamFrame(s, queued);
  }
  private async flushStreamFrame(
    s: Session,
    initial: { frame: NativeCaptureResult; afterSequence: number; epoch: number },
  ): Promise<void> {
    s.pushInFlight = true;
    let current: { frame: NativeCaptureResult; afterSequence: number; epoch: number } | undefined =
      initial;
    try {
      while (current) {
        const { frame, afterSequence, epoch } = current;
        current = undefined;
        if (
          this.session !== s ||
          s.phase !== 'active' ||
          s.abort.signal.aborted ||
          s.executing ||
          epoch !== s.streamEpoch ||
          !s.connection.pushFrame ||
          !s.streamDisplay ||
          !s.streamLayoutId ||
          frame.displayId !== s.streamDisplay.displayId ||
          !frame.data ||
          frame.data.length > 524_288
        )
          break;
        const windowState: NativeWindowState = {
          windows: frame.windows ?? [],
          ...(frame.frontmost ? { frontmost: frame.frontmost } : {}),
        };
        const {
          data,
          mimeType,
          imageWidth,
          imageHeight,
          cropOffset: _co,
          cropWidth: _cw,
          cropHeight: _ch,
          frameId,
          unchanged: _u,
          diffOf: _do,
          changedRect,
          changedRatio,
          diffFallback: _df,
          frontmost: _fm,
          windows: _ws,
          captureMs: _cm,
          encodeMs: _em,
          ...display
        } = frame;
        const displayCapture: DesktopDisplayCapture = {
          ...display,
          mimeType: mimeType ?? 'image/jpeg',
          data,
          ...(imageWidth !== undefined && imageHeight !== undefined
            ? { imageWidth, imageHeight }
            : {}),
          ...(frameId ? { frameId } : {}),
          ...(changedRect ? { changedRect } : {}),
          ...(changedRatio !== undefined ? { changedRatio } : {}),
        };
        const payload: DesktopScreenshotResult & { afterSequence: number } = {
          afterSequence,
          capturedAt: new Date().toISOString(),
          layoutId: s.streamLayoutId,
          displays: [displayCapture],
          ...describeWindows(windowState, s.windowIds, s.streamDisplay),
        };
        try {
          await s.connection.pushFrame({
            workspaceId: s.request.workspaceId,
            sessionId: s.request.sessionId,
            frame: payload,
          });
        } catch {
          // Best-effort volatile push; next changed frame will refresh.
        }
        if (s.pendingFrame) {
          current = s.pendingFrame;
          s.pendingFrame = undefined;
        }
      }
    } finally {
      s.pushInFlight = false;
    }
  }
  private clock(): number {
    const value = this.now();
    if (!Number.isFinite(value) || value < this.lastClock) {
      void this.invalidate('executor_failed').catch(() => {});
      throw desktopFailure(
        'desktop-deadline-unavailable',
        'The local monotonic clock changed',
        'not_started',
      );
    }
    this.lastClock = value;
    return value;
  }
  private key(p: DesktopRequest): string {
    return JSON.stringify(bindingKeys.map((k) => p[k]));
  }
  private credential(s: Session): DesktopCredential {
    const p = s.request;
    return {
      backendId: s.connection.backendId,
      workspaceId: p.workspaceId,
      agentId: p.agentId,
      principalId: p.principalId,
      sessionId: p.sessionId,
      computerId: p.computerId,
      connectionEpoch: p.connectionEpoch,
      stopReportToken: p.stopReportToken,
    };
  }
  private check(s: Session, ticket?: Ticket, started = false): void {
    const execution = started ? 'partial' : 'not_started';
    if (this.session !== s || s.abort.signal.aborted)
      throw desktopFailure('desktop-not-active', 'Desktop control is no longer active', execution);
    const now = this.clock();
    if (now >= s.lease) {
      void this.invalidate('lease_expired').catch(() => {});
      throw desktopFailure('desktop-not-active', 'The local desktop lease expired', execution);
    }
    if (ticket && now >= ticket.deadline)
      throw desktopFailure('desktop-command-expired', 'The command ticket expired', execution);
  }
  private armLease(s: Session): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(
      () => {
        if (this.session === s) void this.invalidate('lease_expired').catch(() => {});
      },
      Math.max(0, s.lease - this.clock()),
    );
    this.timer.unref?.();
  }
  private async resolveDisplay(
    s: Session,
    ticket: Ticket,
    reqLayoutId: string | undefined,
    reqDisplayId: string | undefined,
    started = false,
  ): Promise<{ layout: DesktopDisplayList; display: DesktopDisplay }> {
    const displays = await this.native.layout();
    this.check(s, ticket, started);
    const previous = s.layout;
    const layout =
      !previous || JSON.stringify(previous.displays) !== JSON.stringify(displays)
        ? { id: randomUUID(), displays }
        : previous;
    if (previous && previous !== layout) {
      if (s.streamKey !== undefined) void this.native.stopStream?.().catch(() => {});
      s.streamKey = undefined;
      s.streamLayoutId = undefined;
      s.streamEpoch += 1;
      s.pendingFrame = undefined;
    }
    s.layout = layout;
    const list: DesktopDisplayList = { layoutId: layout.id, displays: layout.displays };
    if (reqLayoutId !== undefined && reqLayoutId !== list.layoutId)
      throw desktopFailure(
        'desktop-stale-layout',
        'List displays again after a display change',
        started ? 'partial' : 'not_started',
      );
    if (
      !displays.length ||
      (reqDisplayId !== undefined && !displays.some((d) => d.displayId === reqDisplayId))
    )
      throw desktopFailure(
        'desktop-display-unavailable',
        'The selected display is unavailable; call ws.desktop.listDisplay()',
        started ? 'partial' : 'not_started',
      );
    if (reqDisplayId === undefined && displays.length > 1)
      throw desktopFailure(
        'desktop-display-selection-required',
        'Multiple displays are available. Call ws.desktop.listDisplay() and ask the user which screen to use, then retry with displayId.',
        started ? 'partial' : 'not_started',
      );
    const target =
      reqDisplayId === undefined ? displays[0] : displays.find((d) => d.displayId === reqDisplayId);
    if (!target)
      throw desktopFailure(
        'desktop-display-unavailable',
        'The selected display is unavailable',
        started ? 'partial' : 'not_started',
      );
    return { layout: list, display: target };
  }
  private mapAndValidateAction(
    action: DesktopAction,
    display: DesktopDisplay,
    started = false,
  ): DesktopAction {
    if (action.kind === 'move' || action.kind === 'click' || action.kind === 'scroll') {
      const mapped = mapPoint(action, display, action, started);
      if (mapped.x < 0 || mapped.y < 0 || mapped.x >= display.width || mapped.y >= display.height)
        throw desktopFailure(
          'invalid-params',
          'Coordinates are outside the selected display',
          started ? 'partial' : 'not_started',
        );
      return { ...action, x: mapped.x, y: mapped.y };
    }
    if (action.kind === 'drag') {
      const from = mapPoint(action.from, display, action, started);
      const to = mapPoint(action.to, display, action, started);
      if (
        [from, to].some(
          (pt) => pt.x < 0 || pt.y < 0 || pt.x >= display.width || pt.y >= display.height,
        )
      )
        throw desktopFailure(
          'invalid-params',
          'Coordinates are outside the selected display',
          started ? 'partial' : 'not_started',
        );
      return { ...action, from, to };
    }
    return action;
  }
  async handle(connection: DesktopConnection, raw: unknown): Promise<unknown> {
    const p = parseDesktopRequest(raw);
    if (p.operation === 'prepare') {
      const generation = this.generations.get(connection) ?? 0;
      const identity = await this.native.identity();
      if (generation !== (this.generations.get(connection) ?? 0))
        throw desktopFailure(
          'desktop-offline',
          'The execution connection changed during preparation',
        );
      let bindings = this.prepared.get(connection);
      if (!bindings) this.prepared.set(connection, (bindings = new Set()));
      bindings.add(this.key(p));
      return { ...identity, capabilities: this.capabilities() };
    }
    if (p.operation === 'startControl') return this.start(connection, p);
    const s = this.session;
    if (!s) {
      if (p.operation === 'endControl' && this.prepared.get(connection)?.has(this.key(p)))
        return { ended: false, sessionId: p.sessionId };
      throw desktopFailure('desktop-not-active', 'No local desktop session', 'not_started');
    }
    if (
      s.connection !== connection ||
      this.key(p) !== this.key(s.request) ||
      p.computerId !== s.request.computerId ||
      p.sessionId !== s.request.sessionId
    )
      throw desktopFailure(
        'forbidden',
        'The command does not own the local desktop session',
        'not_started',
      );
    this.check(s);
    if (p.operation === 'endControl') {
      await this.invalidate('agent_end', false);
      return { ended: true, sessionId: p.sessionId };
    }
    if (s.phase !== 'active')
      throw desktopFailure('desktop-not-active', 'Local readiness is not complete', 'not_started');
    if (p.operation === 'renew') {
      try {
        await this.native.check();
        this.check(s);
      } catch (error) {
        await this.invalidate('os_permission_lost').catch(() => {});
        throw error;
      }
      s.lease = this.clock() + 15000;
      this.armLease(s);
      return { renewed: true, sessionId: p.sessionId };
    }
    if (p.operation === 'prepareCommand') {
      if (p.sequence <= s.sequence || s.commandIds.has(p.commandId))
        throw desktopFailure(
          'desktop-stale-command',
          'Command sequence was already used',
          'not_started',
        );
      if (s.executing || (s.ticket && this.clock() < s.ticket.deadline))
        throw desktopFailure('desktop-busy', 'A desktop command is already pending', 'not_started');
      s.sequence = p.sequence;
      s.commandIds.add(p.commandId);
      if (s.ticket)
        s.expiredTickets.set(s.ticket.deadlineId, {
          commandId: s.ticket.commandId,
          sequence: s.ticket.sequence,
        });
      s.ticket = {
        commandId: p.commandId,
        sequence: p.sequence,
        deadlineId: randomUUID(),
        deadline: this.clock() + 10000,
        action: p.action,
      };
      const ticket = s.ticket;
      try {
        if (
          p.action.kind === 'screenshot' ||
          p.action.kind === 'move' ||
          p.action.kind === 'click' ||
          p.action.kind === 'scroll' ||
          p.action.kind === 'drag'
        ) {
          const resolved = await this.resolveDisplay(
            s,
            ticket,
            p.action.layoutId,
            p.action.displayId,
          );
          ticket.layout = resolved.layout;
          ticket.display = resolved.display;
          ticket.action = this.mapAndValidateAction(p.action, resolved.display);
        }
      } catch (error) {
        if (s.ticket === ticket) s.ticket = undefined;
        throw error;
      }
      return {
        commandId: p.commandId,
        sequence: p.sequence,
        deadlineId: ticket.deadlineId,
        expiresInMs: 10000,
      };
    }
    if (p.operation === 'executeCommand') {
      if (p.sequence <= s.sequence || s.commandIds.has(p.commandId))
        throw desktopFailure(
          'desktop-stale-command',
          'Command sequence was already used',
          'not_started',
        );
      if (s.executing || (s.ticket && this.clock() < s.ticket.deadline))
        throw desktopFailure('desktop-busy', 'A desktop command is already pending', 'not_started');
      s.sequence = p.sequence;
      s.commandIds.add(p.commandId);
      const ticket: Ticket = {
        commandId: p.commandId,
        sequence: p.sequence,
        deadlineId: randomUUID(),
        deadline: this.clock() + p.ttlMs,
        action: p.action,
      };
      return this.runTicket(s, connection, p, ticket, true);
    }
    const expired = s.expiredTickets.get(p.deadlineId);
    if (expired?.commandId === p.commandId && expired.sequence === p.sequence)
      throw desktopFailure('desktop-command-expired', 'The command ticket expired', 'not_started');
    const ticket = s.ticket;
    if (
      !ticket ||
      ticket.commandId !== p.commandId ||
      ticket.sequence !== p.sequence ||
      ticket.deadlineId !== p.deadlineId
    )
      throw desktopFailure(
        'desktop-stale-command',
        'Unknown or consumed command ticket',
        'not_started',
      );
    if (this.clock() >= ticket.deadline) {
      s.expiredTickets.set(ticket.deadlineId, {
        commandId: ticket.commandId,
        sequence: ticket.sequence,
      });
      s.ticket = undefined;
      throw desktopFailure('desktop-command-expired', 'The command ticket expired', 'not_started');
    }
    s.ticket = undefined;
    return this.runTicket(s, connection, p, ticket, false);
  }
  private async runTicket(
    s: Session,
    connection: DesktopConnection,
    p: Extract<DesktopRequest, { operation: 'execute' | 'executeCommand' }>,
    ticket: Ticket,
    includeTelemetry: boolean,
  ): Promise<{
    commandId: string;
    sequence: number;
    result: ExecutionResult;
    telemetry?: DesktopTelemetry;
  }> {
    this.check(s, ticket);
    s.executing = true;
    s.streamEpoch += 1;
    s.pendingFrame = undefined;
    this.inFlight.add(s);
    let started = false;
    const opStart = this.clock();
    const telemetry: DesktopTelemetry = { totalMs: 0 };
    const guard = () => this.check(s, ticket, started);
    const deadlineTimer = setTimeout(
      () => {
        if (this.session === s) void this.invalidate('executor_failed').catch(() => {});
      },
      Math.max(0, ticket.deadline - this.clock()),
    );
    try {
      await this.native.check();
      guard();
      const result = await this.executeSingleAction(
        s,
        connection,
        p,
        ticket,
        ticket.action,
        () => started,
        (v) => {
          if (v) started = true;
        },
        telemetry,
      );
      telemetry.totalMs = Math.max(0, Math.round(this.clock() - opStart));
      s.lastCompletedSequence = Math.max(s.lastCompletedSequence, p.sequence);
      return {
        commandId: p.commandId,
        sequence: p.sequence,
        result,
        ...(includeTelemetry ? { telemetry } : {}),
      };
    } catch (error) {
      const code =
        error instanceof ReverseRpcHandlerError
          ? (error.data as { code?: string })?.code
          : undefined;
      // A target mismatch is an ordinary, recoverable refusal (the agent focuses
      // and retries); held input was already released, so keep the session.
      if (
        (code !== 'desktop-target-mismatch' &&
          (started || !(error instanceof ReverseRpcHandlerError))) ||
        code === 'desktop-os-permission-required' ||
        code === 'desktop-unsupported-operation' ||
        code === 'desktop-not-active' ||
        code === 'desktop-outcome-unknown'
      )
        await this.invalidate(
          code === 'desktop-os-permission-required' ? 'os_permission_lost' : 'executor_failed',
        ).catch(() => {});
      if (error instanceof ReverseRpcHandlerError) throw error;
      throw desktopFailure(
        'desktop-execution-failed',
        'Native desktop execution failed',
        started ? 'unknown' : 'not_started',
      );
    } finally {
      clearTimeout(deadlineTimer);
      s.executing = false;
      this.inFlight.delete(s);
    }
  }
  private async executeScreenshot(
    s: Session,
    connection: DesktopConnection,
    p: Extract<DesktopRequest, { operation: 'execute' | 'executeCommand' }>,
    ticket: Ticket,
    action: Extract<DesktopAction, { kind: 'screenshot' }>,
    getStarted: () => boolean,
    setStarted: (v: boolean) => void,
    telemetry: DesktopTelemetry,
    preparedDisplay?: DesktopDisplay,
    preparedLayout?: DesktopDisplayList,
  ): Promise<DesktopScreenshotResult> {
    const guard = () => this.check(s, ticket, getStarted());
    let selected = preparedDisplay;
    let layout = preparedLayout;
    if (!selected || !layout) {
      const resolved = await this.resolveDisplay(
        s,
        ticket,
        action.layoutId,
        action.displayId,
        getStarted(),
      );
      selected = resolved.display;
      layout = resolved.layout;
    } else {
      const current = await this.native.layout();
      guard();
      if (JSON.stringify(current) !== JSON.stringify(layout.displays))
        throw desktopFailure(
          'desktop-stale-layout',
          'List displays again after a display change',
          getStarted() ? 'partial' : 'not_started',
        );
    }
    const checkLayout = async () => {
      if (!layout) return;
      const current = await this.native.layout();
      guard();
      if (JSON.stringify(current) !== JSON.stringify(layout.displays))
        throw desktopFailure(
          'desktop-stale-layout',
          'List displays again after a display change',
          getStarted() ? 'partial' : 'not_started',
        );
    };
    let captureRegion: DesktopRegion | undefined = action.region
      ? clampRegion(action.region, selected)
      : undefined;
    if (action.cropWindowId) {
      const key = s.windowIds.keyFor(action.cropWindowId);
      const winSnapshot = await this.native.windows(
        this.overlay.excludedWindows(),
        selected,
        layout.displays,
      );
      guard();
      const targetWin = key ? winSnapshot.windows.find((w) => windowKey(w) === key) : undefined;
      if (!targetWin)
        throw targetMismatch('window_unavailable', getStarted() ? 'partial' : 'not_started');
      captureRegion = clampRegion(
        { x: targetWin.x, y: targetWin.y, width: targetWin.width, height: targetWin.height },
        selected,
      );
    }
    setStarted(true);
    const wantsCombinedWindows = Boolean(this.native.startStream);
    const captureOpts: NativeCaptureOptions | undefined =
      action.format !== undefined ||
      action.quality !== undefined ||
      action.maxEdge !== undefined ||
      captureRegion !== undefined ||
      action.diffFrom !== undefined ||
      action.diffMode !== undefined ||
      wantsCombinedWindows
        ? {
            ...(action.format !== undefined ? { format: action.format } : {}),
            ...(action.quality !== undefined ? { quality: action.quality } : {}),
            ...(action.maxEdge !== undefined ? { maxEdge: action.maxEdge } : {}),
            ...(captureRegion !== undefined ? { region: captureRegion } : {}),
            ...(action.diffFrom !== undefined ? { diffFrom: action.diffFrom } : {}),
            ...(action.diffMode !== undefined ? { diffMode: action.diffMode } : {}),
            ...(wantsCombinedWindows ? { includeWindows: true } : {}),
          }
        : undefined;
    const capStart = this.clock();
    const captures = captureOpts
      ? await this.native.capture(
          this.overlay.excludedWindows(),
          s.abort.signal,
          selected,
          layout.displays,
          captureOpts,
        )
      : await this.native.capture(
          this.overlay.excludedWindows(),
          s.abort.signal,
          selected,
          layout.displays,
        );
    const capElapsed = Math.max(0, Math.round(this.clock() - capStart));
    guard();
    const firstCap = captures[0];
    const windowState: NativeWindowState =
      firstCap?.windows !== undefined
        ? {
            windows: firstCap.windows,
            ...(firstCap.frontmost ? { frontmost: firstCap.frontmost } : {}),
          }
        : await this.native.windows(this.overlay.excludedWindows(), selected, layout.displays);
    guard();
    await checkLayout();
    const stripped = captures.map(
      ({
        data: _d,
        mimeType: _m,
        imageWidth: _iw,
        imageHeight: _ih,
        cropOffset: _co,
        cropWidth: _cw,
        cropHeight: _ch,
        frameId: _fi,
        unchanged: _u,
        diffOf: _do,
        changedRect: _cr,
        changedRatio: _crt,
        diffFallback: _df,
        frontmost: _fm,
        windows: _ws,
        captureMs: _cm,
        encodeMs: _em,
        ...d
      }) => d,
    );
    if (captures.length !== 1 || JSON.stringify(stripped) !== JSON.stringify([selected]))
      throw desktopFailure(
        'desktop-execution-failed',
        'Native capture did not return exactly the selected display',
        'partial',
      );
    const cap = captures[0];
    if (cap.captureMs !== undefined)
      telemetry.captureMs = (telemetry.captureMs ?? 0) + cap.captureMs;
    else telemetry.captureMs = (telemetry.captureMs ?? 0) + capElapsed;
    if (cap.encodeMs !== undefined) telemetry.encodeMs = (telemetry.encodeMs ?? 0) + cap.encodeMs;
    const {
      data,
      mimeType: capMime,
      imageWidth,
      imageHeight,
      cropOffset,
      cropWidth,
      cropHeight,
      frameId,
      unchanged,
      diffOf,
      changedRect,
      changedRatio,
      diffFallback,
      frontmost: _fm,
      windows: _ws,
      captureMs: _cm,
      encodeMs: _em,
      ...display
    } = cap;
    const includeDiffMeta = s.request.frameStream === true || action.diffFrom !== undefined;
    let displayCapture: DesktopDisplayCapture;
    if (includeDiffMeta && unchanged === true) {
      displayCapture = {
        ...display,
        unchanged: true,
        ...(frameId !== undefined ? { frameId } : {}),
        ...(diffOf !== undefined ? { diffOf } : {}),
        changedRatio: changedRatio ?? 0,
      };
    } else {
      if (!data)
        throw desktopFailure(
          'desktop-execution-failed',
          'Native capture omitted image data for a changed frame',
          'partial',
        );
      const mimeType: 'image/png' | 'image/jpeg' =
        capMime ?? (action.format === 'jpeg' ? 'image/jpeg' : 'image/png');
      const inline = action.inline === true;
      const shouldSaveAsset = action.saveAsset ?? !inline;
      let assetId: string | undefined;
      let url: string | undefined;
      if (shouldSaveAsset) {
        const assetStart = this.clock();
        const asset = await connection.saveAsset({
          workspaceId: p.workspaceId,
          data,
          mimeType,
          originalName: mimeType === 'image/jpeg' ? 'desktop.jpg' : 'desktop.png',
        });
        telemetry.assetMs =
          (telemetry.assetMs ?? 0) + Math.max(0, Math.round(this.clock() - assetStart));
        guard();
        await checkLayout();
        if (!asset.assetId || asset.url !== `workspace-asset://${p.workspaceId}/${asset.assetId}`)
          throw desktopFailure(
            'desktop-execution-failed',
            'Asset persistence returned an invalid screenshot reference',
            'partial',
          );
        assetId = asset.assetId;
        url = asset.url;
      }
      const effectiveOffset =
        cropOffset ?? (captureRegion ? { x: captureRegion.x, y: captureRegion.y } : undefined);
      const effectiveCropWidth = cropWidth ?? captureRegion?.width;
      const effectiveCropHeight = cropHeight ?? captureRegion?.height;
      const cropDims =
        effectiveOffset && effectiveCropWidth !== undefined && effectiveCropHeight !== undefined
          ? {
              cropOffset: effectiveOffset,
              cropWidth: effectiveCropWidth,
              cropHeight: effectiveCropHeight,
            }
          : undefined;
      displayCapture = {
        ...display,
        mimeType,
        ...(assetId !== undefined ? { assetId, url } : {}),
        ...(inline ? { data } : {}),
        ...(imageWidth !== undefined && imageHeight !== undefined
          ? { imageWidth, imageHeight }
          : {}),
        ...(cropDims ?? {}),
        ...(includeDiffMeta && frameId !== undefined ? { frameId } : {}),
        ...(includeDiffMeta && diffOf !== undefined ? { diffOf } : {}),
        ...(includeDiffMeta && changedRect !== undefined ? { changedRect } : {}),
        ...(includeDiffMeta && changedRatio !== undefined ? { changedRatio } : {}),
        ...(includeDiffMeta && diffFallback !== undefined ? { diffFallback } : {}),
      };
    }
    const result: DesktopScreenshotResult = {
      capturedAt: new Date().toISOString(),
      layoutId: layout.layoutId,
      displays: [displayCapture],
      ...describeWindows(windowState, s.windowIds, selected),
    };
    guard();
    this.overlay.pulse(p.sessionId);
    this.ensureStreamStarted(s, selected, layout);
    return result;
  }
  private async executeSingleAction(
    s: Session,
    connection: DesktopConnection,
    p: Extract<DesktopRequest, { operation: 'execute' | 'executeCommand' }>,
    ticket: Ticket,
    action: DesktopAction,
    getStarted: () => boolean,
    setStarted: (v: boolean) => void,
    telemetry: DesktopTelemetry,
  ): Promise<ExecutionResult> {
    const guard = () => this.check(s, ticket, getStarted());
    const checkLayout = async (layout?: DesktopDisplayList) => {
      if (!layout) return;
      const current = await this.native.layout();
      guard();
      if (JSON.stringify(current) !== JSON.stringify(layout.displays))
        throw desktopFailure(
          'desktop-stale-layout',
          'List displays again after a display change',
          getStarted() ? 'partial' : 'not_started',
        );
    };
    await checkLayout(ticket.layout);
    if (action.kind === 'listDisplay') {
      const displays = await this.native.layout();
      guard();
      if (!s.layout || JSON.stringify(s.layout.displays) !== JSON.stringify(displays)) {
        if (s.layout) {
          if (s.streamKey !== undefined) void this.native.stopStream?.().catch(() => {});
          s.streamKey = undefined;
          s.streamLayoutId = undefined;
          s.streamEpoch += 1;
          s.pendingFrame = undefined;
        }
        s.layout = { id: randomUUID(), displays };
      }
      return { layoutId: s.layout.id, displays };
    }
    if (action.kind === 'screenshot') {
      return this.executeScreenshot(
        s,
        connection,
        p,
        ticket,
        action,
        getStarted,
        setStarted,
        telemetry,
        ticket.display,
        ticket.layout,
      );
    }
    if (action.kind === 'focusWindow') {
      const key = s.windowIds.keyFor(action.windowId);
      const before = await this.native.windows(this.overlay.excludedWindows());
      guard();
      const target = key ? before.windows.find((w) => windowKey(w) === key) : undefined;
      if (!target)
        throw targetMismatch('window_unavailable', getStarted() ? 'partial' : 'not_started');
      await this.foreground?.beforeAgentAction(p.sessionId);
      guard();
      setStarted(true);
      const inputStart = this.clock();
      this.overlay.agentInput(p.sessionId, true);
      try {
        await this.native.focusWindow(
          { handle: target.handle, pid: target.pid },
          this.overlay.excludedWindows(),
        );
      } finally {
        telemetry.inputMs =
          (telemetry.inputMs ?? 0) + Math.max(0, Math.round(this.clock() - inputStart));
        this.overlay.agentInput(p.sessionId, false);
        await this.foreground?.afterAgentAction(p.sessionId);
      }
      guard();
      const after = await this.native.windows(this.overlay.excludedWindows());
      guard();
      if (after.frontmost?.pid !== target.pid) throw targetMismatch('not_frontmost', 'partial');
      if (focusedKey(after) !== key) throw targetMismatch('not_focused', 'partial');
      return { ok: true };
    }
    if (action.kind === 'uiTree') {
      if (!this.native.uiTree)
        throw desktopFailure(
          'desktop-unsupported-operation',
          'Accessibility tree inspection is unavailable on this client',
          getStarted() ? 'partial' : 'not_started',
        );
      let target: { handle: string; pid: number } | undefined;
      if (action.windowId) {
        const key = s.windowIds.keyFor(action.windowId);
        const before = await this.native.windows(this.overlay.excludedWindows());
        guard();
        const found = key ? before.windows.find((w) => windowKey(w) === key) : undefined;
        if (!found)
          throw targetMismatch('window_unavailable', getStarted() ? 'partial' : 'not_started');
        target = { handle: found.handle, pid: found.pid };
      }
      const capStart = this.clock();
      const tree = await this.native.uiTree(
        target,
        this.overlay.excludedWindows(),
        {
          maxDepth: action.maxDepth,
          maxNodes: action.maxNodes,
          interactiveOnly: action.interactiveOnly,
          query: action.query,
        },
        s.layout?.displays.length === 1 ? s.layout.displays[0] : undefined,
      );
      telemetry.captureMs =
        (telemetry.captureMs ?? 0) + Math.max(0, Math.round(this.clock() - capStart));
      guard();
      const windowId = s.windowIds.idFor({ pid: tree.pid, handle: tree.handle });
      return {
        windowId,
        appName: tree.appName,
        ...(tree.title ? { title: tree.title } : {}),
        capturedAt: new Date().toISOString(),
        nodes: tree.nodes,
        truncated: tree.truncated,
      };
    }
    if (
      action.kind === 'clickElement' ||
      action.kind === 'setValue' ||
      action.kind === 'pressMenu'
    ) {
      const supported =
        action.kind === 'clickElement'
          ? Boolean(this.native.clickElement)
          : action.kind === 'setValue'
            ? Boolean(this.native.setValue)
            : Boolean(this.native.pressMenu);
      if (!supported)
        throw desktopFailure(
          'desktop-unsupported-operation',
          'Semantic accessibility actions are unavailable on this client',
          getStarted() ? 'partial' : 'not_started',
        );
      let targetPid: number | undefined;
      if (action.windowId) {
        const key = s.windowIds.keyFor(action.windowId);
        const state = await this.native.windows(this.overlay.excludedWindows());
        guard();
        const reason = key ? targetReason(state, key) : 'window_unavailable';
        if (reason) throw targetMismatch(reason, getStarted() ? 'partial' : 'not_started');
        targetPid = state.windows.find((w) => windowKey(w) === key)?.pid;
      }
      await this.foreground?.beforeAgentAction(p.sessionId);
      guard();
      setStarted(true);
      const inputStart = this.clock();
      this.overlay.agentInput(p.sessionId, true);
      try {
        if (action.kind === 'clickElement' && this.native.clickElement) {
          return await this.native.clickElement(
            { elementId: action.elementId, ...(targetPid !== undefined ? { targetPid } : {}) },
            s.abort.signal,
          );
        }
        if (action.kind === 'setValue' && this.native.setValue) {
          return await this.native.setValue(
            {
              elementId: action.elementId,
              value: action.value,
              ...(targetPid !== undefined ? { targetPid } : {}),
            },
            s.abort.signal,
          );
        }
        if (action.kind === 'pressMenu' && this.native.pressMenu) {
          return await this.native.pressMenu(
            { path: action.path, ...(targetPid !== undefined ? { targetPid } : {}) },
            s.abort.signal,
          );
        }
        throw desktopFailure(
          'desktop-unsupported-operation',
          'Semantic accessibility actions are unavailable on this client',
          'not_started',
        );
      } finally {
        telemetry.inputMs =
          (telemetry.inputMs ?? 0) + Math.max(0, Math.round(this.clock() - inputStart));
        this.overlay.agentInput(p.sessionId, false);
        await this.foreground?.afterAgentAction(p.sessionId);
      }
    }
    if (action.kind === 'batch') {
      let completedSteps = 0;
      let lastShot: DesktopScreenshotResult | undefined;
      for (const rawStep of action.steps) {
        guard();
        const step = this.hydrateBatchStep(rawStep, action);
        if (step.kind === 'wait') {
          await abortableDelay(step.ms, s.abort.signal);
          guard();
        } else if (step.kind === 'waitForChange') {
          const targetWindowId = step.windowId ?? action.windowId;
          if (targetWindowId) {
            const key = s.windowIds.keyFor(targetWindowId);
            const state = await this.native.windows(this.overlay.excludedWindows());
            guard();
            const reason = key ? targetReason(state, key) : 'window_unavailable';
            if (reason) throw targetMismatch(reason, getStarted() ? 'partial' : 'not_started');
          }
          const timeoutMs = step.timeoutMs ?? 2000;
          const settleMs = step.settleMs ?? 120;
          if (this.native.waitForChange) {
            const resolved = await this.resolveDisplay(
              s,
              ticket,
              step.layoutId ?? action.layoutId,
              step.displayId ?? action.displayId,
              getStarted(),
            );
            await this.native.waitForChange(
              this.overlay.excludedWindows(),
              s.abort.signal,
              resolved.display,
              {
                timeoutMs,
                settleMs,
              },
            );
          } else {
            await abortableDelay(Math.min(settleMs || 120, timeoutMs), s.abort.signal);
          }
          guard();
        } else if (step.kind === 'screenshot') {
          lastShot = await this.executeScreenshot(
            s,
            connection,
            p,
            ticket,
            step,
            getStarted,
            setStarted,
            telemetry,
          );
        } else {
          const stepTicket: Ticket = {
            ...ticket,
            action: step,
            display: undefined,
            layout: undefined,
          };
          await this.executeSingleAction(
            s,
            connection,
            p,
            stepTicket,
            step,
            getStarted,
            setStarted,
            telemetry,
          );
        }
        completedSteps += 1;
      }
      if (action.captureAfter) {
        guard();
        if (action.settleMs && action.settleMs > 0) {
          if (this.native.waitForChange) {
            const resolved = await this.resolveDisplay(
              s,
              ticket,
              action.captureOptions?.layoutId ?? action.layoutId,
              action.captureOptions?.displayId ?? action.displayId,
              getStarted(),
            );
            await this.native.waitForChange(
              this.overlay.excludedWindows(),
              s.abort.signal,
              resolved.display,
              {
                timeoutMs: Math.max(action.settleMs, 600),
                settleMs: action.settleMs,
              },
            );
          } else {
            await abortableDelay(action.settleMs, s.abort.signal);
          }
          guard();
        }
        const shotAction: Extract<DesktopAction, { kind: 'screenshot' }> = {
          kind: 'screenshot',
          ...(action.displayId ? { displayId: action.displayId } : {}),
          ...(action.layoutId ? { layoutId: action.layoutId } : {}),
          ...(action.captureOptions ?? {}),
        };
        lastShot = await this.executeScreenshot(
          s,
          connection,
          p,
          ticket,
          shotAction,
          getStarted,
          setStarted,
          telemetry,
        );
      }
      return {
        ok: true,
        completedSteps,
        ...(lastShot ? { screenshot: lastShot } : {}),
      };
    }
    // Pointer / keyboard input action
    let display = ticket.display;
    let layout = ticket.layout;
    let effectiveAction: DesktopAction = action;
    if (
      action.kind === 'move' ||
      action.kind === 'click' ||
      action.kind === 'scroll' ||
      action.kind === 'drag'
    ) {
      if (!display || !layout) {
        const resolved = await this.resolveDisplay(
          s,
          ticket,
          action.layoutId,
          action.displayId,
          getStarted(),
        );
        display = resolved.display;
        layout = resolved.layout;
        effectiveAction = this.mapAndValidateAction(action, display, getStarted());
      }
    }
    guard();
    const windowId = 'windowId' in effectiveAction ? effectiveAction.windowId : undefined;
    const target: DesktopTargetCheck | undefined =
      windowId === undefined
        ? undefined
        : async (point?: { x: number; y: number }) => {
            const key = s.windowIds.keyFor(windowId);
            const state = key
              ? await this.native.windows(
                  this.overlay.excludedWindows(),
                  point ? display : undefined,
                  point ? layout?.displays : undefined,
                )
              : undefined;
            const reason = key && state ? targetReason(state, key, point) : 'window_unavailable';
            const resolvedPid =
              key && state && !reason
                ? state.windows.find((w) => windowKey(w) === key)?.pid
                : undefined;
            guard();
            if (reason) throw targetMismatch(reason, getStarted() ? 'partial' : 'not_started');
            return resolvedPid;
          };
    await this.foreground?.beforeAgentAction(p.sessionId);
    guard();
    const inputStart = this.clock();
    this.overlay.agentInput(p.sessionId, true);
    try {
      const checkCb = (executed = false) => {
        if (executed) setStarted(true);
        guard();
      };
      await this.native.input(
        effectiveAction,
        display,
        checkCb,
        s.abort.signal,
        layout?.displays,
        target,
      );
    } finally {
      telemetry.inputMs =
        (telemetry.inputMs ?? 0) + Math.max(0, Math.round(this.clock() - inputStart));
      this.overlay.agentInput(p.sessionId, false);
      await this.foreground?.afterAgentAction(p.sessionId);
    }
    guard();
    await checkLayout(layout);
    return { ok: true };
  }
  private hydrateBatchStep(
    step: DesktopBatchStep,
    batch: Extract<DesktopAction, { kind: 'batch' }>,
  ): DesktopAction | Extract<DesktopBatchStep, { kind: 'wait' | 'waitForChange' }> {
    if (step.kind === 'wait' || step.kind === 'waitForChange' || step.kind === 'focusWindow') {
      return step;
    }
    const windowId = 'windowId' in step ? (step.windowId ?? batch.windowId) : batch.windowId;
    if (step.kind === 'screenshot') {
      return {
        ...step,
        ...((step.displayId ?? batch.displayId)
          ? { displayId: step.displayId ?? batch.displayId }
          : {}),
        ...((step.layoutId ?? batch.layoutId) ? { layoutId: step.layoutId ?? batch.layoutId } : {}),
      };
    }
    if (
      step.kind === 'move' ||
      step.kind === 'click' ||
      step.kind === 'scroll' ||
      step.kind === 'drag'
    ) {
      const effectiveLayoutId = step.layoutId ?? batch.layoutId;
      if (!effectiveLayoutId)
        throw desktopFailure(
          'invalid-params',
          'Batch coordinate step missing layoutId',
          'not_started',
        );
      return {
        ...step,
        layoutId: effectiveLayoutId,
        ...((step.displayId ?? batch.displayId)
          ? { displayId: step.displayId ?? batch.displayId }
          : {}),
        ...(windowId ? { windowId } : {}),
      } as DesktopAction;
    }
    return {
      ...step,
      ...(windowId ? { windowId } : {}),
    } as DesktopAction;
  }
  private async start(connection: DesktopConnection, p: Start): Promise<unknown> {
    if (!this.prepared.get(connection)?.has(this.key(p)))
      throw desktopFailure('forbidden', 'Desktop connection was not prepared');
    if (this.session || this.cleanup || this.inFlight.size)
      throw desktopFailure('desktop-busy', 'This desktop is already controlled');
    if (this.stopped.has(p.sessionId))
      throw desktopFailure(
        'desktop-stale-request',
        'A desktop session identifier cannot be reused',
      );
    const s: Session = {
      request: p,
      connection,
      abort: new AbortController(),
      lease: this.clock() + 15000,
      phase: 'starting',
      sequence: 0,
      lastCompletedSequence: 0,
      commandIds: new Set(),
      expiredTickets: new Map(),
      executing: false,
      windowIds: new DesktopWindowIds(),
      streamEpoch: 0,
      pushInFlight: false,
    };
    this.session = s;
    this.inFlight.add(s);
    this.armLease(s);
    let readinessCleanup: Promise<void> | undefined;
    try {
      const identity = await this.native.identity();
      this.check(s);
      if (identity.computerId !== p.computerId)
        throw desktopFailure('forbidden', 'Desktop identity changed');
      await this.native.acquire(s.abort.signal);
      this.check(s);
      await this.native.check();
      this.check(s);
      const credential = this.credential(s);
      await this.reports.retain(credential);
      this.check(s);
      this.stopped.set(p.sessionId, { credential, connection });
      await this.overlay.activate(
        {
          backendId: connection.backendId,
          workspaceId: p.workspaceId,
          agentId: p.agentId,
          agentName: p.agentName,
          sessionId: p.sessionId,
          computerId: p.computerId,
          computerName: identity.computerName,
        },
        () => {
          void this.stop(p.sessionId).catch(() => {});
        },
        (reason) => {
          if (reason === 'executor_failed' && s.phase === 'starting' && this.session === s) {
            // The pending start RPC carries ordinary readiness failure. A
            // competing revoke would consume its outcome before that error.
            // Still report if local cleanup cannot be confirmed.
            readinessCleanup = this.invalidate(reason, 'cleanup_failure', p.sessionId);
            void readinessCleanup.catch(() => {});
          } else {
            void this.invalidate(reason, true, p.sessionId).catch(() => {});
          }
        },
      );
      this.check(s);
      await this.native.validateExclusion(this.overlay.excludedWindows());
      this.check(s);
      s.phase = 'active';
      // Baseline for telling user app switches from the agent's own.
      await this.foreground?.begin(p.sessionId);
      this.check(s);
      return { ready: true, sessionId: p.sessionId, computerId: p.computerId };
    } catch (error) {
      await this.invalidate('executor_failed', false).catch(() => {});
      if (readinessCleanup) await readinessCleanup;
      if (error instanceof ReverseRpcHandlerError) throw error;
      throw desktopFailure('desktop-execution-failed', 'Local desktop readiness failed');
    } finally {
      this.inFlight.delete(s);
    }
  }
  /** Invalidate synchronously, before disk/network/overlay teardown awaits. */
  invalidate(
    reason: DesktopEndReason,
    report: boolean | 'cleanup_failure' = true,
    expectedSessionId?: string,
  ): Promise<void> {
    const s = this.session;
    if (expectedSessionId && s?.request.sessionId !== expectedSessionId) return Promise.resolve();
    if (!s) return this.cleanup ?? Promise.resolve();
    this.session = undefined;
    s.abort.abort();
    s.ticket = undefined;
    s.streamKey = undefined;
    s.streamEpoch += 1;
    s.pendingFrame = undefined;
    this.native.setFrameHandler?.(undefined);
    clearTimeout(this.timer);
    this.cleanup = (async () => {
      const results = await Promise.allSettled([
        this.native.release(),
        this.overlay.deactivate(s.request.sessionId),
      ]);
      const cleanupFailed = results.some((r) => r.status === 'rejected');
      // Only once release has drained queued input: refocusing earlier could
      // redirect an already-written key or text step into Intent.
      if (results[0].status === 'fulfilled')
        await this.overlay.restoreFocus(s.request.sessionId).catch(() => {});
      else this.overlay.unhideWindows?.(s.request.sessionId);
      if (
        (report === true || (report === 'cleanup_failure' && cleanupFailed)) &&
        reason !== 'disconnected'
      )
        void s.connection
          .revoke({ workspaceId: s.request.workspaceId, sessionId: s.request.sessionId, reason })
          .catch(() => {});
      if (cleanupFailed)
        throw desktopFailure(
          'desktop-execution-failed',
          'Local desktop cleanup could not be confirmed',
        );
    })().finally(() => {
      this.cleanup = undefined;
    });
    return this.cleanup;
  }
  async stop(sessionId: string): Promise<void> {
    const record = this.stopped.get(sessionId);
    if (!record) return;
    const cleanup =
      this.session?.request.sessionId === sessionId
        ? this.invalidate('user_stop', false)
        : Promise.resolve();
    const outcomes = await Promise.allSettled([this.reports.queue(record.credential), cleanup]);
    const failure = outcomes.find((r) => r.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
  }
  disconnect(connection: DesktopConnection): void {
    this.generations.set(connection, (this.generations.get(connection) ?? 0) + 1);
    this.prepared.delete(connection);
    if (this.session?.connection === connection)
      void this.invalidate('disconnected', false).catch(() => {});
  }
}
