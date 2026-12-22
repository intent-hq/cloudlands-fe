import { createAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';
import type {
  ApplyProposalRequest,
  ProposalApplyResult,
  ProposalLifecycleAction,
  ProposalLifecycleState,
  UndoProposalRequest,
} from './proposal-lifecycle-types';

export const initialState: ProposalLifecycleState = {};

const PROPOSAL_LIFECYCLE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export const applyProposalRequested = createAction<[request: ApplyProposalRequest]>(
  'proposalLifecycle/applyProposalRequested',
);

export const undoProposalRequested = createAction<[request: UndoProposalRequest]>(
  'proposalLifecycle/undoProposalRequested',
);

export const proposalApplyStarted = createAction<
  [payload: { proposalId: string; startedAt: number }]
>('proposalLifecycle/proposalApplyStarted');

export const proposalApplySucceeded = createAction<
  [payload: { proposalId: string; completedAt: number; result?: ProposalApplyResult }]
>('proposalLifecycle/proposalApplySucceeded');

/**
 * A workspace-create card's `workspace.create` succeeded and the daemon
 * reported what it did with the card (`proposalOrigin`, PROTOCOL §5.1). The
 * workspace exists either way, so `result` is kept; the card follows the
 * daemon's outcome: `applied`, `dismissed` (resolved elsewhere first), or
 * `notResolved` — declined, so the card returns to idle and stays pending
 * and re-appliable instead of showing a false terminal state.
 */
export const proposalCreateOutcomeReported = createAction<
  [
    payload: {
      proposalId: string;
      completedAt: number;
      outcome: 'applied' | 'dismissed' | 'notResolved';
      result: ProposalApplyResult;
    },
  ]
>('proposalLifecycle/proposalCreateOutcomeReported');

export const proposalTransferProgress = createAction<
  [payload: { proposalId: string; phase: 'building' | 'relaying' | 'committing' }]
>('proposalLifecycle/proposalTransferProgress');

export const proposalTransferCheckpoint = createAction<
  [payload: { proposalId: string; transfer?: NonNullable<ProposalApplyResult['transfer']> }]
>('proposalLifecycle/proposalTransferCheckpoint');

export const proposalUndoStarted = createAction<
  [payload: { proposalId: string; startedAt: number }]
>('proposalLifecycle/proposalUndoStarted');

export const proposalUndoSucceeded = createAction<
  [payload: { proposalId: string; completedAt: number }]
>('proposalLifecycle/proposalUndoSucceeded');

export const clearProposalLifecycle = createAction<[proposalId: string]>(
  'proposalLifecycle/clearProposalLifecycle',
);

export const hydrateProposalLifecycle = createAction<[entries: ProposalLifecycleState]>(
  'proposalLifecycle/hydrateProposalLifecycle',
);

export const proposalFailed = createAction<
  [
    payload: {
      proposalId: string;
      error: string;
      /** Daemon-provided machine-readable code (`error.data.code`), when present. */
      errorCode?: string;
      completedAt: number;
      lastAction: ProposalLifecycleAction;
    },
  ]
>('proposalLifecycle/proposalFailed');

/**
 * Reconcile a daemon-persisted `agent.resolveProposal` outcome (PROTOCOL
 * §5.5) into local lifecycle state. Dispatched by the resolve-proposal
 * mutation saga on wire success and by metadata-driven reconciliation
 * (resolutions from other clients converging via `agent:updated`). An
 * existing 'applied' entry is never downgraded to 'dismissed' — resolution
 * is idempotent daemon-side and the first outcome wins.
 */
export const proposalResolutionReconciled = createAction<
  [payload: { proposalId: string; outcome: 'applied' | 'dismissed'; completedAt: number }]
>('proposalLifecycle/proposalResolutionReconciled');

export const proposalDismissStarted = createAction<
  [payload: { proposalId: string; startedAt: number }]
>('proposalLifecycle/proposalDismissStarted');

/** The time to undo is over: the dismissal is on its way to the daemon. */
export const proposalDismissUndoEnded = createAction<[proposalId: string]>(
  'proposalLifecycle/proposalDismissUndoEnded',
);

/** Undo, or a dismissal the daemon refused: the proposal waits again. */
export const proposalDismissReverted = createAction<[proposalId: string]>(
  'proposalLifecycle/proposalDismissReverted',
);

/**
 * Agent-scoped lifecycle key for daemon-parity proposal identities
 * (`applyToolCallId ?? preview.title`, PROTOCOL §5.5). Id-less proposals are
 * title-keyed, so a global entry for "Split flaky suite" resolved on agent A
 * would also retire agent B's identically titled, still-pending proposal.
 * Wire reconciliations therefore key under agent + daemon id; transcript-card
 * applies (keyed by `getProposalId`) stay global.
 */
export function agentScopedProposalKey(agentId: string, proposalId: string): string {
  return `${agentId}::${proposalId}`;
}

export function pruneAppliedProposalLifecycleEntries(
  entries: ProposalLifecycleState,
  now: number,
): ProposalLifecycleState {
  const cutoff = now - PROPOSAL_LIFECYCLE_RETENTION_MS;
  return Object.fromEntries(
    Object.entries(entries).filter(([, entry]) => {
      if (entry.status === 'applied' || entry.status === 'dismissed') {
        return (entry.completedAt ?? entry.startedAt ?? 0) >= cutoff;
      }
      // Unresolved checkpoints prevent repeated imports. They are recovery
      // state, not completed history, and must not expire while still needed.
      return !!entry.result?.transfer && (entry.status === 'applying' || entry.status === 'failed');
    }),
  );
}

export const proposalLifecycleReducer = createReducer<ProposalLifecycleState>(initialState);
proposalLifecycleReducer.with(
  proposalApplyStarted,
  (state, { payload: [{ proposalId, startedAt }] }) => {
    const current = state[proposalId];
    if (
      current?.status === 'applying' ||
      current?.status === 'undoing' ||
      current?.status === 'applied'
    ) {
      return state;
    }
    return {
      ...state,
      [proposalId]: {
        ...current,
        status: 'applying',
        error: undefined,
        startedAt,
        lastAction: 'apply',
      },
    };
  },
);
proposalLifecycleReducer.with(
  proposalApplySucceeded,
  (state, { payload: [{ proposalId, completedAt, result }] }) => ({
    ...state,
    [proposalId]: {
      ...state[proposalId],
      status: 'applied',
      error: undefined,
      errorCode: undefined,
      completedAt,
      lastAction: 'apply',
      ...(result !== undefined ? { result } : {}),
    },
  }),
);
proposalLifecycleReducer.with(
  proposalCreateOutcomeReported,
  (state, { payload: [{ proposalId, completedAt, outcome, result }] }) => ({
    ...state,
    [proposalId]: {
      ...state[proposalId],
      status: outcome === 'notResolved' ? 'idle' : outcome,
      error: undefined,
      errorCode: undefined,
      completedAt,
      lastAction: 'apply',
      result,
    },
  }),
);
proposalLifecycleReducer.with(
  proposalUndoStarted,
  (state, { payload: [{ proposalId, startedAt }] }) => {
    const current = state[proposalId];
    if (
      current?.status === 'undoing' ||
      current?.status === 'applying' ||
      current?.status === 'idle'
    ) {
      return state;
    }
    return {
      ...state,
      [proposalId]: {
        ...current,
        status: 'undoing',
        error: undefined,
        errorCode: undefined,
        startedAt,
        lastAction: 'undo',
      },
    };
  },
);
proposalLifecycleReducer.with(
  proposalUndoSucceeded,
  (state, { payload: [{ proposalId, completedAt }] }) => ({
    ...state,
    [proposalId]: {
      ...state[proposalId],
      status: 'idle',
      error: undefined,
      errorCode: undefined,
      completedAt,
      lastAction: 'undo',
    },
  }),
);
proposalLifecycleReducer.with(clearProposalLifecycle, (state, { payload: [proposalId] }) => {
  if (!(proposalId in state)) return state;
  const { [proposalId]: _removed, ...rest } = state;
  return rest;
});
proposalLifecycleReducer.with(
  hydrateProposalLifecycle,
  (_state, { payload: [entries] }) => entries,
);
proposalLifecycleReducer.with(
  proposalFailed,
  (state, { payload: [{ proposalId, error, errorCode, completedAt, lastAction }] }) => ({
    ...state,
    [proposalId]: {
      ...state[proposalId],
      status: 'failed',
      error,
      errorCode,
      completedAt,
      lastAction,
    },
  }),
);
proposalLifecycleReducer.with(
  proposalResolutionReconciled,
  (state, { payload: [{ proposalId, outcome, completedAt }] }) => {
    const current = state[proposalId];
    if (current?.status === outcome) return state;
    // First outcome wins: never downgrade a locally applied proposal to
    // dismissed (or vice versa) — resolution is idempotent daemon-side.
    if (current?.status === 'applied' || current?.status === 'dismissed') return state;
    if (outcome === 'applied') {
      return {
        ...state,
        [proposalId]: {
          ...current,
          status: 'applied',
          error: undefined,
          errorCode: undefined,
          completedAt,
          lastAction: 'apply' as const,
        },
      };
    }
    return {
      ...state,
      [proposalId]: {
        ...current,
        status: 'dismissed',
        error: undefined,
        errorCode: undefined,
        completedAt,
        lastAction: 'dismiss' as const,
      },
    };
  },
);

proposalLifecycleReducer.with(
  proposalDismissStarted,
  (state, { payload: [{ proposalId, startedAt }] }) => {
    const status = state[proposalId]?.status;
    if (status === 'applied' || status === 'dismissed') return state;
    return { ...state, [proposalId]: { status: 'dismissing', startedAt, lastAction: 'dismiss' } };
  },
);
proposalLifecycleReducer.with(proposalDismissUndoEnded, (state, { payload: [proposalId] }) => {
  const entry = state[proposalId];
  if (entry?.status !== 'dismissing') return state;
  return { ...state, [proposalId]: { ...entry, undoEnded: true } };
});
proposalLifecycleReducer.with(proposalDismissReverted, (state, { payload: [proposalId] }) => {
  if (state[proposalId]?.status !== 'dismissing') return state;
  const { [proposalId]: _removed, ...rest } = state;
  return rest;
});

proposalLifecycleReducer.with(
  proposalTransferCheckpoint,
  (state, { payload: [{ proposalId, transfer }] }) => ({
    ...state,
    [proposalId]: {
      ...state[proposalId],
      result: transfer ? { transfer } : undefined,
      transferProgress: undefined,
    },
  }),
);

proposalLifecycleReducer.with(
  proposalTransferProgress,
  (state, { payload: [{ proposalId, phase }] }) => {
    const entry = state[proposalId];
    if (entry?.status !== 'applying' || !entry.result?.transfer) return state;
    return { ...state, [proposalId]: { ...entry, transferProgress: phase } };
  },
);
