/**
 * Fleet HUD Slice
 *
 * State for the standalone Fleet HUD window: the live global event feed
 * (ring buffer, live-only — no backfill), per-workspace attention/displayStatus
 * overrides pushed by daemon events, the 24h usage rollup from `stats.getUsage`
 * (PROTOCOL §5.36). The subscription lifecycle and the event→feed mapping live
 * in the root-owned HUD saga / `$features/hud/hud-feed-mapper`; this slice only
 * folds the already-narrowed payloads. Daemon online/version/uptime come from
 * the daemon-health slice (10s poll), not from here — see `selectHudSystem`.
 *
 * Feed `text` values are composed from wire-provided identifiers (agent names,
 * statuses, task titles) — agent-generated/wire content, exempt from i18n.
 * The UI localizes row labels off `kind`.
 */

import { createAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';
import type {
  DockEditorCompactIntent,
  DockPlacementCommand,
  DockPlacementFailure,
  DockPlacementSnapshot,
} from '$shared/dock-placement';
import type { Workspace, WorkspaceDisplayStatus } from '$shared/types';
import {
  replaceWorkspaceList,
  setWorkspaceEntities,
  setWorkspaceEntity,
} from '../workspace/workspace-slice';
import {
  EMPTY_HUD_GRID_FILTER,
  isHudTrackedAttentionValue,
  type HudCardStateKey,
  type HudGridFilter,
} from './hud-types';

/** Mock-faithful color-class token for a feed row. */
export type HudFeedColorClass = 'ok' | 'info' | 'warn' | 'err' | 'accent' | 'idle';

export interface HudFeedEntry {
  /** Daemon event id (dedupe key across overlapping deliveries). */
  id: string;
  /** Event timestamp — wire ISO string, verbatim. */
  ts: string;
  /** Color-class token for the row (mock's state palette). */
  colorClass: HudFeedColorClass;
  /** Source workspace id; the UI resolves the display title. */
  source: string;
  /** Wire event type that produced this entry (drives the localized label). */
  kind: string;
  /**
   * Wire-derived detail text WITHOUT agent identity (error/status values;
   * i18n-exempt). Never a raw agent UUID — the selector joins the display
   * name from `agentName` / `agentSummary`.
   */
  text: string;
  /** Wire agent id for name resolution against agentSummary; never rendered. */
  agentId?: string;
  /** Wire agent display name when the event carried one (i18n-exempt). */
  agentName?: string;
  /**
   * Wire agent status for `agent:status-changed` rows (§6.5) — drives the
   * per-state chip label (AGENT RUNNING / IDLE / FAILED …); never rendered
   * raw.
   */
  agentStatus?: string;
  /**
   * Wire displayStatus for `workspace:displayStatus-changed` rows (§6.5) —
   * drives the localized card-state detail label and the card color token
   * on the row dot; never rendered raw.
   */
  displayStatus?: string;
}

/**
 * The consumption counters (PROTOCOL §5.36 `UsageTotals`) — five disjoint
 * buckets since intentd 0.8.20; `thoughtTokens` is omitted when zero (§5.23).
 */
export interface HudUsageTotals {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  thoughtTokens?: number;
}

export function sumHudUsageTotals(totals: HudUsageTotals): number {
  return (
    totals.inputTokens +
    totals.outputTokens +
    totals.cacheReadTokens +
    totals.cacheCreationTokens +
    (totals.thoughtTokens ?? 0)
  );
}

/** One TOK/MIN chart sample — a trailing 24h hourly bucket. */
export interface HudRateSample {
  /** Local-time hour label (0–23) from `byHourOfDay`. */
  hour: number;
  /** Five-counter token sum in the bucket. */
  tokens: number;
}

export interface HudUsageState {
  totals: HudUsageTotals;
  /** Completed prompt turns in the period. */
  runs: number;
  /** 24 trailing hourly buckets, chronological (oldest first). */
  rateSamples: HudRateSample[];
  /** Epoch-ms when the service fetched the rollup (computed at the boundary). */
  fetchedAtMs: number;
}

/** One TOK/MIN chart sample (PROTOCOL §5.39 `RateSample`, counters summed). */
export interface HudRateHistorySample {
  /** UTC minute floor — wire ISO string, verbatim (`"2026-07-30T14:07:00Z"`). */
  bucketUtc: string;
  /** Five-counter token sum in the minute bucket. */
  tokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  thoughtTokens?: number;
}

export interface HudRateHistoryState {
  /** Trailing minute samples, chronological (oldest first), gap-free. */
  samples: HudRateHistorySample[];
  /** Epoch-ms when the service fetched the history (computed at the boundary). */
  fetchedAtMs: number;
}

/** Live attention flag for one workspace (`workspace:attention-changed`). */
interface HudAttentionFlag {
  /**
   * Wire attention value — tracked values only (`isHudTrackedAttentionValue`):
   * the HUD attention allowlist plus the non-urgent `unread`; never "none".
   */
  attention: string;
  /** Event timestamp the flag was raised at — wire ISO string, verbatim. */
  raisedAtTs: string;
}

/**
 * Latest clarifying question an agent asked — captured from the
 * `agent:stream:end` `trailingBlocks` question resource (PROTOCOL §7.1,
 * `application/vnd.intent.question+json`). One per agent; a newer question
 * replaces the older one.
 */
export interface HudCapturedQuestion {
  workspaceId: string;
  agentId: string;
  /**
   * Assistant message id the §7.1 question blocks trailed (`agent:stream:end`
   * `messageId`; PROTOCOL §6.5). Keys the dismissal check: a question whose
   * id equals `metadata.dismissedQuestionsMessageId` is no longer pending.
   * Undefined when the event carried no messageId (question still pends).
   */
  messageId?: string;
  /** Question header (agent content; i18n-exempt). */
  header: string;
  /** Question text (agent content; i18n-exempt). */
  question: string;
  /** Event timestamp — wire ISO string, verbatim. */
  ts: string;
}

export interface HudState {
  /** Whether the HUD subscription is running (feed only accumulates then). */
  active: boolean;
  /** Live feed, newest first: up to HUD_FEED_LIMIT visible plus HUD_FEED_LIMIT hidden entries. */
  feed: HudFeedEntry[];
  /** Live attention flags from `workspace:attention-changed`; "none" clears. */
  attentionByWorkspaceId: Record<string, HudAttentionFlag>;
  /** Live overrides from `workspace:displayStatus-changed`. */
  displayStatusByWorkspaceId: Record<string, WorkspaceDisplayStatus>;
  displayStatusOverridesContradicted: Record<string, true>;
  usage: HudUsageState | null;
  usageError: string | null;
  /** Per-minute TOK/MIN history from `stats.getRateHistory` (PROTOCOL §5.39). */
  rateHistory: HudRateHistoryState | null;
  rateHistoryError: string | null;
  burnRatePerMin: number;
  burnTrend: 'up' | 'down' | 'none';
  /** Latest captured clarifying question per agent (§7.1 trailingBlocks). */
  questionsByAgentId: Record<string, HudCapturedQuestion>;
  /** Header FLEET OPS repo + status grid filter (shared with the center grid). */
  gridFilter: HudGridFilter;
  /**
   * Workspace a grid-card click asked the takeover overlay to open; null when
   * none is pending. `HudTakeoverOverlay` consumes the request (front-of-queue
   * manual open) and dispatches `hudTakeoverRequestCleared`.
   */
  takeoverRequestWorkspaceId: string | null;
  dockConversationAtByWorkspaceId: Record<string, number>;
  dockRecencyNow: number;
  dockPlacement: DockPlacementSnapshot | null;
  dockPlacementError: DockPlacementFailure | null;
  dockDragStartResult: { id: number; token: string | null } | null;
  dockResizeStartResult: { id: number; token: string | null } | null;
  dockFocusRequest: number;
  /** Counts "close as Escape would" requests (the open shortcut pressed again). */
  dockCloseRequest: number;
  dockEditorCompactRequest:
    | (DockEditorCompactIntent & {
        conversationGeneration: number;
        workspaceId: string;
        agentId: string;
        authority: string;
        backendId: string | null;
      })
    | null;
  dockMachineSwitching: string | null;
  dockMachineSwitchError: boolean;
}

export const HUD_FEED_LIMIT = 50;

export const initialState: HudState = {
  active: false,
  feed: [],
  attentionByWorkspaceId: {},
  displayStatusByWorkspaceId: {},
  displayStatusOverridesContradicted: {},
  usage: null,
  usageError: null,
  rateHistory: null,
  rateHistoryError: null,
  burnRatePerMin: 0,
  burnTrend: 'none',
  questionsByAgentId: {},
  gridFilter: EMPTY_HUD_GRID_FILTER,
  takeoverRequestWorkspaceId: null,
  dockConversationAtByWorkspaceId: {},
  dockRecencyNow: 0,
  dockPlacement: null,
  dockPlacementError: null,
  dockDragStartResult: null,
  dockResizeStartResult: null,
  dockFocusRequest: 0,
  dockCloseRequest: 0,
  dockEditorCompactRequest: null,
  dockMachineSwitching: null,
  dockMachineSwitchError: false,
};

export const dockPlacementCommandRequested = createAction<[command: DockPlacementCommand]>(
  'hud/dockPlacementCommandRequested',
);
export const dockPlacementReceived = createAction<[snapshot: DockPlacementSnapshot]>(
  'hud/dockPlacementReceived',
);
export const dockPlacementFailed =
  createAction<[failure: DockPlacementFailure]>('hud/dockPlacementFailed');
export const dockDragStartResolved = createAction<[token: string | null]>(
  'hud/dockDragStartResolved',
);
export const dockResizeStartResolved = createAction<[token: string | null]>(
  'hud/dockResizeStartResolved',
);
export const dockMachineSwitchRequested = createAction<[backendId: string]>(
  'hud/dockMachineSwitchRequested',
);
export const dockMachineSwitchRestored = createAction('hud/dockMachineSwitchRestored');
export const dockMachineSwitchFinished = createAction<[backendId: string, failed: boolean]>(
  'hud/dockMachineSwitchFinished',
);

export const dockFocusRequested = createAction('hud/dockFocusRequested');
export const dockCloseRequested = createAction('hud/dockCloseRequested');
export const dockEditorCompactCancelled = createAction<[openId: string]>(
  'hud/dockEditorCompactCancelled',
);
export const dockEditorCompactRequested = createAction<
  [
    {
      openId: string;
      conversationGeneration: number;
      workspaceId: string;
      agentId: string;
      authority: string;
      backendId: string | null;
    },
  ]
>('hud/dockEditorCompactRequested');

// ── Actions ──

export const hudActivated = createAction('hud/activated');
export const dockActivated = createAction('hud/dockActivated');
export const dockConversationsLoaded = createAction<
  [latestByWorkspaceId: Record<string, number>, now: number]
>('hud/dockConversationsLoaded');
export const hudDeactivated = createAction('hud/deactivated');
/** `hiddenSources`: workspaces the HUD hides now, trimmed separately so they cannot evict visible rows. */
export const hudFeedEntryReceived =
  createAction<[entry: HudFeedEntry, hiddenSources?: readonly string[]]>('hud/feedEntryReceived');
export const hudAttentionChanged =
  createAction<[workspaceId: string, attention: string, raisedAtTs: string]>(
    'hud/attentionChanged',
  );
export const hudDisplayStatusChanged = createAction<
  [workspaceId: string, displayStatus: WorkspaceDisplayStatus]
>('hud/displayStatusChanged');
export const hudUsageLoaded = createAction<[usage: HudUsageState]>('hud/usageLoaded');
export const hudUsageFailed = createAction<[error: string]>('hud/usageFailed');
export const hudRateHistoryLoaded =
  createAction<[rateHistory: HudRateHistoryState]>('hud/rateHistoryLoaded');
export const hudRateHistoryFailed = createAction<[error: string]>('hud/rateHistoryFailed');
/** Grid-card click → ask the takeover overlay (Batch 3) to open a workspace. */
export const hudTakeoverRequested = createAction<[workspaceId: string]>('hud/takeoverRequested');
/** Clear the pending takeover request (overlay consumed or dismissed it). */
export const hudTakeoverRequestCleared = createAction('hud/takeoverRequestCleared');
/** A question block arrived on `agent:stream:end` trailingBlocks (§7.1). */
export const hudQuestionCaptured =
  createAction<[question: HudCapturedQuestion]>('hud/questionCaptured');
/**
 * The workspace's daemon display-status rollup left the attention statuses
 * (`hud-subscription` dispatches this off `workspace:updated` /
 * `agent:status-changed`): a pending question set keeps the rollup in
 * `needs_attention` until it is answered or dismissed (PROTOCOL §7.1), so a
 * non-attention rollup means the captured question is resolved/moot and must
 * stop pending everywhere. Later automatic turns alone do not resolve it —
 * the wizard stays sticky until answered or dismissed.
 */
export const hudQuestionsResolvedForWorkspace = createAction<[workspaceId: string]>(
  'hud/questionsResolvedForWorkspace',
);
/** Header FLEET OPS repo pick (null = all workspaces). */
export const hudGridFilterRepoPicked = createAction<[repo: string | null]>(
  'hud/gridFilterRepoPicked',
);
/** Header status-menu toggle for one card state key. */
export const hudGridFilterStateToggled = createAction<[stateKey: HudCardStateKey]>(
  'hud/gridFilterStateToggled',
);
/** Header status-menu "All statuses" reset. */
export const hudGridFilterStatesCleared = createAction('hud/gridFilterStatesCleared');
/** Header status-menu toggle for workspaces set aside on Home. */
export const hudGridFilterSetAsideToggled = createAction('hud/gridFilterSetAsideToggled');
/**
 * Persisted per-backend grid filter restored on activation (already sanitized
 * by the root-owned HUD saga).
 */
export const hudGridFilterHydrated =
  createAction<[filter: HudGridFilter]>('hud/gridFilterHydrated');

// ── Reducer ──

function reconcileDisplayStatusOverride(
  state: HudState,
  workspaces: readonly Workspace[],
): HudState {
  let overrides = state.displayStatusByWorkspaceId;
  let contradicted = state.displayStatusOverridesContradicted;
  let changed = false;
  for (const workspace of workspaces) {
    const id = String(workspace.id);
    const override = overrides[id];
    if (override === undefined || workspace.displayStatus === undefined) continue;
    const retire = workspace.displayStatus === override || contradicted[id] === true;
    if (!changed) {
      overrides = { ...overrides };
      contradicted = { ...contradicted };
      changed = true;
    }
    if (retire) {
      delete overrides[id];
      delete contradicted[id];
    } else {
      contradicted[id] = true;
    }
  }
  return changed
    ? {
        ...state,
        displayStatusByWorkspaceId: overrides,
        displayStatusOverridesContradicted: contradicted,
      }
    : state;
}

export function computeBurnRatePerMin(samples: readonly HudRateHistorySample[]): number {
  if (samples.length === 0) return 0;
  const window = samples.slice(-5);
  const sum = window.reduce((total, sample) => {
    if (sample.tokens !== undefined) return total + sample.tokens;
    return (
      total +
      sumHudUsageTotals({
        inputTokens: sample.inputTokens ?? 0,
        outputTokens: sample.outputTokens ?? 0,
        cacheReadTokens: sample.cacheReadTokens ?? 0,
        cacheCreationTokens: sample.cacheCreationTokens ?? 0,
        thoughtTokens: sample.thoughtTokens,
      })
    );
  }, 0);
  return Math.round(sum / Math.min(5, window.length));
}

export const hudReducer = createReducer<HudState>(initialState);
hudReducer.with(hudActivated, () => ({ ...initialState, active: true }));
hudReducer.with(hudDeactivated, () => initialState);
hudReducer.with(dockActivated, () => ({ ...initialState, active: true }));
hudReducer.with(dockMachineSwitchRestored, (state) => ({
  ...state,
  dockMachineSwitching: null,
  dockMachineSwitchError: true,
}));
hudReducer.with(dockMachineSwitchRequested, (state, { payload: [backendId] }) =>
  state.dockMachineSwitching
    ? state
    : { ...state, dockMachineSwitching: backendId, dockMachineSwitchError: false },
);
hudReducer.with(dockMachineSwitchFinished, (state, { payload: [backendId, failed] }) =>
  state.dockMachineSwitching !== backendId
    ? state
    : { ...state, dockMachineSwitching: null, dockMachineSwitchError: failed },
);
hudReducer.with(dockConversationsLoaded, (state, { payload: [latestByWorkspaceId, now] }) => ({
  ...state,
  dockConversationAtByWorkspaceId: latestByWorkspaceId,
  dockRecencyNow: now,
}));
hudReducer.with(hudFeedEntryReceived, (state, { payload: [entry, hiddenSources = []] }) => {
  if (!state.active) return state;
  if (state.feed.some((existing) => existing.id === entry.id)) return state;
  const hidden = new Set(hiddenSources);
  let visibleKept = 0;
  let hiddenKept = 0;
  const feed = [entry, ...state.feed].filter((row) =>
    hidden.has(row.source) ? hiddenKept++ < HUD_FEED_LIMIT : visibleKept++ < HUD_FEED_LIMIT,
  );
  return { ...state, feed };
});
hudReducer.with(hudAttentionChanged, (state, { payload: [workspaceId, attention, raisedAtTs] }) => {
  // The wire field is single-valued, so any untracked value ("none" —
  // e.g. from `workspace.markSeen`) means no flag is currently raised:
  // clear. Tracked values are the HUD attention allowlist plus the
  // non-urgent `unread` (renders the blue UNREAD card state, never a
  // call to action — urgent selectors gate on `isHudAttentionValue`).
  if (!isHudTrackedAttentionValue(attention)) {
    if (!(workspaceId in state.attentionByWorkspaceId)) return state;
    const next = { ...state.attentionByWorkspaceId };
    delete next[workspaceId];
    return { ...state, attentionByWorkspaceId: next };
  }
  // Re-raising the same value keeps the original raise time (elapsed timer
  // must not reset on duplicate deliveries).
  const existing = state.attentionByWorkspaceId[workspaceId];
  if (existing && existing.attention === attention) return state;
  return {
    ...state,
    attentionByWorkspaceId: {
      ...state.attentionByWorkspaceId,
      [workspaceId]: { attention, raisedAtTs },
    },
  };
});
hudReducer.with(hudDisplayStatusChanged, (state, { payload: [workspaceId, displayStatus] }) => {
  const contradicted = { ...state.displayStatusOverridesContradicted };
  delete contradicted[workspaceId];
  return {
    ...state,
    displayStatusByWorkspaceId: {
      ...state.displayStatusByWorkspaceId,
      [workspaceId]: displayStatus,
    },
    displayStatusOverridesContradicted: contradicted,
  };
});
hudReducer.with(setWorkspaceEntity, (state, { payload: [workspace] }) =>
  reconcileDisplayStatusOverride(state, [workspace]),
);
hudReducer.with(setWorkspaceEntities, (state, { payload: [workspaces] }) =>
  reconcileDisplayStatusOverride(state, workspaces),
);
hudReducer.with(replaceWorkspaceList, (state, { payload: [workspaces] }) =>
  reconcileDisplayStatusOverride(state, workspaces),
);
hudReducer.with(hudUsageLoaded, (state, { payload: [usage] }) => ({
  ...state,
  usage,
  usageError: null,
}));
hudReducer.with(hudUsageFailed, (state, { payload: [error] }) => ({ ...state, usageError: error }));
hudReducer.with(hudRateHistoryLoaded, (state, { payload: [rateHistory] }) => {
  const incomingNewest = rateHistory.samples.at(-1)?.bucketUtc;
  const storedNewest = state.rateHistory?.samples.at(-1)?.bucketUtc;
  if (incomingNewest !== undefined && storedNewest !== undefined && incomingNewest < storedNewest) {
    return state;
  }
  const burnRatePerMin = computeBurnRatePerMin(rateHistory.samples);
  return {
    ...state,
    rateHistory,
    rateHistoryError: null,
    burnRatePerMin,
    burnTrend:
      state.rateHistory === null
        ? 'none'
        : burnRatePerMin > state.burnRatePerMin
          ? 'up'
          : burnRatePerMin < state.burnRatePerMin
            ? 'down'
            : 'none',
  };
});
hudReducer.with(hudRateHistoryFailed, (state, { payload: [error] }) => ({
  ...state,
  rateHistoryError: error,
}));
hudReducer.with(hudTakeoverRequested, (state, { payload: [workspaceId] }) =>
  state.takeoverRequestWorkspaceId === workspaceId
    ? state
    : { ...state, takeoverRequestWorkspaceId: workspaceId },
);
hudReducer.with(hudTakeoverRequestCleared, (state) =>
  state.takeoverRequestWorkspaceId === null
    ? state
    : { ...state, takeoverRequestWorkspaceId: null },
);
hudReducer.with(hudQuestionCaptured, (state, { payload: [question] }) => {
  if (!state.active) return state;
  return {
    ...state,
    questionsByAgentId: { ...state.questionsByAgentId, [question.agentId]: question },
  };
});
hudReducer.with(hudQuestionsResolvedForWorkspace, (state, { payload: [workspaceId] }) => {
  const entries = Object.entries(state.questionsByAgentId);
  const kept = entries.filter(([, question]) => question.workspaceId !== workspaceId);
  if (kept.length === entries.length) return state;
  return { ...state, questionsByAgentId: Object.fromEntries(kept) };
});
hudReducer.with(hudGridFilterRepoPicked, (state, { payload: [repo] }) =>
  state.gridFilter.repo === repo ? state : { ...state, gridFilter: { ...state.gridFilter, repo } },
);
hudReducer.with(hudGridFilterStateToggled, (state, { payload: [stateKey] }) => ({
  ...state,
  gridFilter: {
    ...state.gridFilter,
    states: state.gridFilter.states.includes(stateKey)
      ? state.gridFilter.states.filter((existing) => existing !== stateKey)
      : [...state.gridFilter.states, stateKey],
  },
}));
hudReducer.with(hudGridFilterStatesCleared, (state) =>
  state.gridFilter.states.length === 0
    ? state
    : { ...state, gridFilter: { ...state.gridFilter, states: [] } },
);
hudReducer.with(hudGridFilterSetAsideToggled, (state) => ({
  ...state,
  gridFilter: { ...state.gridFilter, showSetAside: !state.gridFilter.showSetAside },
}));
hudReducer.with(hudGridFilterHydrated, (state, { payload: [filter] }) => {
  if (!state.active) return state;
  return { ...state, gridFilter: filter };
});

hudReducer.with(dockPlacementReceived, (state, { payload: [snapshot] }) => {
  if (!state.active || (state.dockPlacement && snapshot.revision < state.dockPlacement.revision))
    return state;
  return { ...state, dockPlacement: snapshot, dockPlacementError: null };
});
hudReducer.with(dockPlacementFailed, (state, { payload: [failure] }) => ({
  ...state,
  dockPlacementError: failure,
}));
hudReducer.with(dockFocusRequested, (state) => ({
  ...state,
  dockFocusRequest: state.dockFocusRequest + 1,
}));
hudReducer.with(dockCloseRequested, (state) => ({
  ...state,
  dockCloseRequest: state.dockCloseRequest + 1,
}));

hudReducer.with(dockDragStartResolved, (state, { payload: [token] }) => {
  if (!state.active) return state;
  return {
    ...state,
    dockDragStartResult: { id: (state.dockDragStartResult?.id ?? 0) + 1, token },
  };
});

hudReducer.with(dockResizeStartResolved, (state, { payload: [token] }) => {
  if (!state.active) return state;
  return {
    ...state,
    dockResizeStartResult: { id: (state.dockResizeStartResult?.id ?? 0) + 1, token },
  };
});

hudReducer.with(dockEditorCompactRequested, (state, { payload: [request] }) => ({
  ...state,
  dockEditorCompactRequest: {
    ...request,
    requestId: (state.dockEditorCompactRequest?.requestId ?? 0) + 1,
  },
}));

hudReducer.with(dockEditorCompactCancelled, (state, { payload: [openId] }) =>
  state.dockEditorCompactRequest?.openId === openId
    ? { ...state, dockEditorCompactRequest: null }
    : state,
);
