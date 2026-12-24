/**
 * Live terminals domain backed by the intentd daemon (PROTOCOL §5.13).
 *
 * Wires the renderer's terminal panel through the daemon's interactive PTY
 * surface: `terminal.create/write/resize/kill/getBuffer/list/readOutput`.
 * Terminal payloads cross the JSON-RPC text channel as base64 (PROTOCOL §5.13
 * "Base64 framing"), so this client base64-encodes outgoing `write` payloads
 * and decodes incoming `getBuffer` scrollback and streamed `terminal:data`
 * chunks. The lighter `output(...)` wraps the ported plaintext
 * `terminal.readOutput` for MCP-style callers.
 *
 * Per-terminal events (`terminal:data/exit/cwd/title`) reach subscribers via
 * `subscribeEvents` — the client filters the daemon notification stream by
 * `event.data.terminalId` and routes payloads to the supplied handlers.
 */
import type { TerminalTab } from '$store/renderer/slices/terminals/terminals-slice';
import type {
  MutationResult,
  SubscriptionHandler,
  TerminalCreateParams,
  TerminalEventHandlers,
  TerminalListResult,
  TerminalOutputCursor,
  TerminalsClient,
  TerminalSubscribeOptions,
  TerminalTarget,
  Unsubscribe,
} from '../app-client';
import {
  backendRequest,
  backendSubscribe,
  backendUnsubscribe,
  onBackendNotification,
  onBackendReconnected,
} from './backend-transport';
import { runMutation } from './live-support';

/** UTF-8 → base64 (renderer-safe; handles arbitrary bytes via TextEncoder). */
function encodeBase64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

/** Base64 → raw bytes; empty/invalid input folds to an empty array. */
function decodeBase64Bytes(value: unknown): Uint8Array {
  if (typeof value !== 'string' || value.length === 0) return new Uint8Array(0);
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return new Uint8Array(0);
  }
}

/** Base64 → UTF-8 string; empty/invalid input folds to `""`. */
function decodeBase64(value: unknown): string {
  return new TextDecoder().decode(decodeBase64Bytes(value));
}

/** One positioned range of raw PTY output (PROTOCOL §5.13 output cursors). */
interface OutputRange {
  bootId: string;
  start: bigint;
  end: bigint;
  bytes: Uint8Array;
}

const OFFSET_PATTERN = /^\d+$/;

/**
 * Read the §5.13 cursor fields from a `terminal:data` payload or a
 * `terminal.getBuffer` reply. Returns null when any field is missing or the
 * range does not match the decoded length (older daemon): such output must
 * not be reconciled by position.
 */
function toOutputRange(raw: Record<string, unknown>, bytes: Uint8Array): OutputRange | null {
  const { daemonBootId, startOffset, endOffset } = raw;
  if (typeof daemonBootId !== 'string' || daemonBootId.length === 0) return null;
  if (typeof startOffset !== 'string' || !OFFSET_PATTERN.test(startOffset)) return null;
  if (typeof endOffset !== 'string' || !OFFSET_PATTERN.test(endOffset)) return null;
  const start = BigInt(startOffset);
  const end = BigInt(endOffset);
  if (end - start !== BigInt(bytes.length)) return null;
  return { bootId: daemonBootId, start, end, bytes };
}

// i18n-ignore (terminal stream content, written into the PTY view)
const TRUNCATION_MARKER = '\r\n\x1b[2m[… output truncated …]\x1b[0m\r\n';

/**
 * Coerce a raw `terminal.list` entry into a `TerminalTab` for the renderer
 * slice. The daemon shape is `{ id, name, cwd, isExecutingCommand }` (PROTOCOL
 * §5.9) — `name` is the display name given at spawn (e.g. "Setup Script") and
 * flows straight into `TerminalTab.name`; display fallbacks live in the
 * selectors (`customName || name || 'Terminal'`), never a raw id-derived label.
 */
const TARGET_KINDS = new Set(['home', 'agent', 'machine']);

/** A well-formed `terminal.targets` row or `terminal.list` `target`. */
function isTerminalTarget(raw: unknown): raw is TerminalTarget {
  if (!raw || typeof raw !== 'object') return false;
  const entry = raw as Record<string, unknown>;
  return (
    typeof entry.kind === 'string' &&
    TARGET_KINDS.has(entry.kind) &&
    typeof entry.label === 'string' &&
    typeof entry.available === 'boolean'
  );
}

function toTerminalTab(raw: unknown, fallbackWorkspaceId?: string): TerminalTab | null {
  if (!raw || typeof raw !== 'object') return null;
  const entry = raw as Record<string, unknown>;
  const id = String(entry.terminalId ?? entry.id ?? '');
  if (!id) return null;
  const workspaceId =
    typeof entry.workspaceId === 'string' ? entry.workspaceId : fallbackWorkspaceId;
  const target = isTerminalTarget(entry.target) ? entry.target : undefined;
  return {
    id,
    name: typeof entry.name === 'string' ? entry.name : '',
    ...(target ? { target } : {}),
    workspaceId,
    createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : undefined,
    isConnected: true,
    ...(typeof entry.isExecutingCommand === 'boolean'
      ? { isExecuting: entry.isExecutingCommand }
      : {}),
  };
}

interface EventEnvelope {
  type?: string;
  data?: { terminalId?: string; chunk?: string; exitCode?: number; cwd?: string; title?: string };
}

/** Extract the `event` block from an `events.event` notification's params. */
function extractEvent(params: unknown): EventEnvelope | null {
  if (!params || typeof params !== 'object') return null;
  const outer = params as { event?: unknown; type?: unknown; data?: unknown };
  if (outer.event && typeof outer.event === 'object') return outer.event as EventEnvelope;
  if (typeof outer.type === 'string') return outer as EventEnvelope;
  return null;
}

/** Read the wire-level `params.subscriptionId` tag attached by the daemon's fan-out. */
function extractSubscriptionId(params: unknown): string | undefined {
  if (!params || typeof params !== 'object') return undefined;
  const id = (params as { subscriptionId?: unknown }).subscriptionId;
  return typeof id === 'string' ? id : undefined;
}

export class LiveTerminalsClient implements TerminalsClient {
  async list(workspaceId: string): Promise<TerminalListResult> {
    const result = await backendRequest<
      { terminals?: unknown[]; daemonBootId?: unknown } | unknown[]
    >('terminal.list', { workspaceId });
    // Envelope shape (PROTOCOL §5.13): { terminals, daemonBootId }. A legacy
    // pre-envelope daemon returns a bare array — tolerated by shape detection
    // and treated as carrying no boot metadata (daemonBootId omitted), which
    // the store maps to the preserve-tabs behavior.
    const isLegacyArray = Array.isArray(result);
    const raw = isLegacyArray
      ? result
      : Array.isArray((result as { terminals?: unknown[] })?.terminals)
        ? (result as { terminals: unknown[] }).terminals
        : [];
    const bootId =
      !isLegacyArray && typeof (result as { daemonBootId?: unknown })?.daemonBootId === 'string'
        ? (result as { daemonBootId: string }).daemonBootId
        : undefined;
    const tabs: TerminalTab[] = [];
    for (const entry of raw) {
      const tab = toTerminalTab(entry, workspaceId);
      if (tab) tabs.push(tab);
    }
    return { terminals: tabs, ...(bootId !== undefined ? { daemonBootId: bootId } : {}) };
  }

  async create(params: TerminalCreateParams): Promise<MutationResult> {
    try {
      const result = await backendRequest<{ terminalId?: unknown }>('terminal.create', {
        workspaceId: params.workspaceId,
        cols: params.cols,
        rows: params.rows,
        ...(params.cwd !== undefined ? { cwd: params.cwd } : {}),
        ...(params.command !== undefined ? { command: params.command } : {}),
        ...(params.env !== undefined ? { env: params.env } : {}),
        ...(params.target !== undefined ? { target: params.target } : {}),
      });
      const id = typeof result?.terminalId === 'string' ? result.terminalId : undefined;
      return id ? { success: true, id } : { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async targets(workspaceId: string): Promise<TerminalTarget[]> {
    const result = await backendRequest<{ targets?: unknown }>('terminal.targets', { workspaceId });
    return Array.isArray(result?.targets) ? result.targets.filter(isTerminalTarget) : [];
  }

  async write(terminalId: string, data: string, workspaceId?: string): Promise<MutationResult> {
    return runMutation('terminal.write', {
      terminalId,
      data: encodeBase64(data),
      ...(workspaceId !== undefined ? { workspaceId } : {}),
    });
  }

  async resize(
    terminalId: string,
    cols: number,
    rows: number,
    workspaceId?: string,
  ): Promise<MutationResult> {
    return runMutation('terminal.resize', {
      terminalId,
      cols,
      rows,
      ...(workspaceId !== undefined ? { workspaceId } : {}),
    });
  }

  async kill(terminalId: string, workspaceId?: string): Promise<MutationResult> {
    return runMutation('terminal.kill', {
      terminalId,
      ...(workspaceId !== undefined ? { workspaceId } : {}),
    });
  }

  async getBuffer(terminalId: string, maxBytes?: number, workspaceId?: string): Promise<string> {
    try {
      const result = await backendRequest<{ data?: unknown }>('terminal.getBuffer', {
        terminalId,
        ...(workspaceId !== undefined ? { workspaceId } : {}),
        ...(maxBytes !== undefined ? { maxBytes } : {}),
      });
      return decodeBase64(result?.data);
    } catch {
      return '';
    }
  }

  async output(workspaceId: string, terminalId: string): Promise<string> {
    try {
      const result = await backendRequest<{ output?: unknown } | string>('terminal.readOutput', {
        workspaceId,
        terminalId,
      });
      if (typeof result === 'string') return result;
      const output = (result as { output?: unknown })?.output;
      return typeof output === 'string' ? output : '';
    } catch {
      return '';
    }
  }

  subscribeEvents(
    terminalId: string,
    handlers: TerminalEventHandlers,
    workspaceId?: string,
    options?: TerminalSubscribeOptions,
  ): Unsubscribe {
    let disposed = false;
    let generation = 0;
    let subscriptionId: string | undefined;

    // PROTOCOL §5.13 output cursors: `next` is the first byte not yet handed
    // to onData. Events can be missed while the socket reconnects, while no
    // subscription is open, or when the daemon's live fan-out lags; a
    // positional gap is filled from an uncapped `terminal.getBuffer`, and live
    // output is held until that write lands. A caller-owned cursor carries the
    // position across subscriptions, so each new one replays only unseen bytes.
    const cursor: TerminalOutputCursor = options?.cursor ?? {};
    if (cursor.terminalId !== terminalId) {
      cursor.terminalId = terminalId;
      cursor.bootId = undefined;
      cursor.next = undefined;
      cursor.decoder = undefined;
      cursor.restored = false;
    }
    // Lives on the cursor: `next` already counts a character's leading bytes,
    // so its decoder must carry them into the next subscription.
    const decoder = (cursor.decoder ??= new TextDecoder());
    const replayOnSubscribe = options?.cursor !== undefined && handlers.onData !== undefined;
    let recovering = false;
    let recoverAgain = false;
    // Unpositioned chunks (older daemon) are held as raw bytes.
    let held: Array<OutputRange | Uint8Array> = [];
    let heldExit: (() => void) | undefined;

    const emitBytes = (bytes: Uint8Array) => {
      const chunk = decoder.decode(bytes, { stream: true });
      if (chunk) handlers.onData?.({ terminalId, chunk });
    };

    const markTruncated = () => {
      const tail = decoder.decode();
      handlers.onData?.({ terminalId, chunk: tail + TRUNCATION_MARKER });
    };

    /** Write the unseen part of `range`; false when it starts past `next`. */
    const applyRange = (range: OutputRange): boolean => {
      if (cursor.next === undefined) {
        cursor.bootId = range.bootId;
        cursor.next = range.start;
      } else if (cursor.bootId !== range.bootId) {
        return false;
      }
      if (range.end <= cursor.next) return true;
      if (range.start > cursor.next) return false;
      emitBytes(range.bytes.subarray(Number(cursor.next - range.start)));
      cursor.next = range.end;
      return true;
    };

    /** `range` when the reply carries cursor fields, else only its raw `bytes`. */
    const fetchSnapshot = async (
      maxBytes?: number,
    ): Promise<{ range: OutputRange | null; bytes: Uint8Array } | null> => {
      try {
        const result = await backendRequest<Record<string, unknown>>('terminal.getBuffer', {
          terminalId,
          ...(workspaceId !== undefined ? { workspaceId } : {}),
          ...(maxBytes !== undefined ? { maxBytes } : {}),
        });
        if (!result || typeof result !== 'object') return null;
        const bytes = decodeBase64Bytes(result.data);
        return { range: toOutputRange(result, bytes), bytes };
      } catch {
        return null;
      }
    };

    /**
     * Reconcile from a snapshot. `probe` first asks for an empty window at the
     * current end (`maxBytes: 0`), so a resumed cursor that missed nothing
     * skips the full read; a capped reply never proves eviction (§5.13).
     */
    const recover = async (probe = false): Promise<void> => {
      if (recovering) {
        recoverAgain = true;
        return;
      }
      recovering = true;
      let snapshot: OutputRange | null = null;
      let failed = false;
      do {
        recoverAgain = false;
        let fetched: Awaited<ReturnType<typeof fetchSnapshot>> = null;
        if (probe && cursor.next !== undefined) {
          const probed = await fetchSnapshot(0);
          if (disposed) return;
          const range = probed?.range;
          if (range && range.bootId === cursor.bootId && range.start <= cursor.next) {
            fetched = probed;
          }
        }
        probe = false;
        fetched ??= await fetchSnapshot();
        if (disposed) return;
        failed = fetched === null;
        if (!fetched) break;
        snapshot = fetched.range;
        if (!snapshot && cursor.next === undefined && !cursor.restored) {
          // An older daemon sends no cursor: restore its history once, as
          // before, without positional reconciliation.
          emitBytes(fetched.bytes);
        }
        cursor.restored = true;
        if (snapshot && cursor.next !== undefined) {
          if (cursor.bootId !== snapshot.bootId) {
            // The daemon restarted: terminal ids repeat across boots, so this
            // is a new stream. Mark the break and start over from it.
            markTruncated();
            cursor.next = undefined;
          } else if (snapshot.start > cursor.next) {
            markTruncated();
            cursor.next = snapshot.start;
          }
        }
        if (snapshot) applyRange(snapshot);
      } while (recoverAgain);
      if (failed && !heldExit) {
        // Transport failure, not eviction: keep the gap open for the
        // recovery that runs after the socket reconnects.
        recovering = false;
        return;
      }
      const queued = held;
      held = [];
      recovering = false;
      for (let i = 0; i < queued.length; i++) {
        const range = queued[i];
        if (range instanceof Uint8Array) {
          emitBytes(range);
          continue;
        }
        if (cursor.next !== undefined && range.bootId !== cursor.bootId) continue;
        if (applyRange(range)) continue;
        if (snapshot) {
          held = queued.slice(i + 1);
          held.unshift(range);
          void recover();
          return;
        }
        markTruncated();
        cursor.next = range.start;
        applyRange(range);
      }
      const exit = heldExit;
      heldExit = undefined;
      exit?.();
    };

    const handleData = (data: Record<string, unknown>) => {
      if (!handlers.onData) return;
      const bytes = decodeBase64Bytes(data.chunk);
      const range = toOutputRange(data, bytes);
      if (!range) {
        if (recovering) held.push(bytes);
        else handlers.onData?.({ terminalId, chunk: decoder.decode(bytes, { stream: true }) });
        return;
      }
      if (recovering) {
        held.push(range);
        return;
      }
      if (applyRange(range)) return;
      held.push(range);
      void recover();
    };

    // Daemon fan-out is one `events.event` per matching subscription on the
    // socket, each tagged with `params.subscriptionId` (PROTOCOL §5.13 /
    // intent-transport build_event_notification). When two terminals share the
    // renderer socket, the same `terminal:data` is delivered once per
    // subscription — without the subscriptionId gate below xterm would write
    // each chunk N times (e.g. 'a' rendering as 'aa'). Pre-resolve events are
    // dropped: the daemon resolves `events.subscribe` before any interactive
    // input flows, so the only events crossing the wire before resolution
    // belong to other subscriptions and were never ours to process.
    const off = onBackendNotification((n) => {
      if (n.method !== 'events.event') return;
      const tag = extractSubscriptionId(n.params);
      if (subscriptionId === undefined || tag !== subscriptionId) return;
      const event = extractEvent(n.params);
      if (!event || typeof event.type !== 'string') return;
      if (!event.type.startsWith('terminal:')) return;
      const data = event.data ?? {};
      if (data.terminalId !== terminalId) return;
      switch (event.type) {
        case 'terminal:data':
          handleData(data);
          break;
        case 'terminal:exit': {
          const exitCode = typeof data.exitCode === 'number' ? data.exitCode : 0;
          const exit = () => handlers.onExit?.({ terminalId, exitCode });
          // Exit must not overtake output still being recovered.
          if (recovering) heldExit = exit;
          else exit();
          break;
        }
        case 'terminal:cwd':
          if (typeof data.cwd === 'string') handlers.onCwd?.({ terminalId, cwd: data.cwd });
          break;
        case 'terminal:title':
          if (typeof data.title === 'string') handlers.onTitle?.({ terminalId, title: data.title });
          break;
      }
    });

    const doSubscribe = () => {
      const attempt = ++generation;
      return backendSubscribe<{ subscriptionId?: string }>({
        eventTypes: ['terminal:data', 'terminal:exit', 'terminal:cwd', 'terminal:title'],
        ...(workspaceId !== undefined ? { workspaceId } : {}),
      })
        .then((result) => {
          const id = result?.subscriptionId;
          if (disposed || attempt !== generation) {
            if (id) void backendUnsubscribe(id, workspaceId);
            return;
          }
          subscriptionId = id;
        })
        .catch(() => {
          // If the daemon subscribe fails we leave `subscriptionId` unset; the
          // gate above then drops every notification (we have no id to match on),
          // which matches reality: without a live subscription the daemon won't
          // route terminal events to this connection in the first place.
        });
    };

    // Subscribe before the snapshot (§5.13): once the subscription is live,
    // a snapshot covers everything it could have missed.
    void doSubscribe().then(() => {
      if (!disposed && replayOnSubscribe) void recover(true);
    });

    // On reconnect the daemon dropped its subscription registry; re-subscribe
    // on the same handler so this terminal's events keep flowing. The scope
    // gate above rekeys on the fresh id (RESUB-1). Output emitted while the
    // socket was down never reaches this subscription, so reconcile again.
    const offReconnect = onBackendReconnected(() => {
      subscriptionId = undefined;
      void doSubscribe().then(() => {
        if (!disposed && (replayOnSubscribe || cursor.next !== undefined)) void recover(true);
      });
    });

    return () => {
      disposed = true;
      off();
      offReconnect();
      if (subscriptionId) void backendUnsubscribe(subscriptionId, workspaceId);
    };
  }

  subscribe(handler: SubscriptionHandler<TerminalTab[]>): Unsubscribe {
    // The renderer slice consumes per-workspace snapshots via `list(workspaceId)`;
    // this slice-wide subscription is not used by the integrated terminal panel.
    handler([]);
    return () => {};
  }
}
