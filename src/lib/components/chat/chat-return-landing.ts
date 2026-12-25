/**
 * Pure state machine and decisions for landing a chat transcript when the user
 * returns to it (workspace switch or agent-tab switch).
 *
 * Consolidates switch-back transcript retention, unread-divider latch gating,
 * return-landing reveal progression, first-message follow guarding, and
 * initial animation-frame scroll ownership into one typed controller so effect
 * declaration order cannot create races.
 *
 * Dependency-light: no stores, services, DOM or side effects.
 */

import type { UnreadEntryPhase } from './new-messages-divider';

/**
 * `workspace`: a stop-looking boundary ran while away — land at the bottom or
 * the New messages divider. `tab`: an agent-tab switch inside the workspace —
 * restore the cached reading position when one was held.
 */
type ChatReturnKind = 'workspace' | 'tab';

type ChatReturnPath = 'same-instance' | 'remount';

type ChatReturnHydrationStatus = 'loading' | 'settled' | 'error' | undefined;

/** @internal */
export function classifyChatReturn(input: {
  /** The panel instance survived the absence (hidden, not destroyed). */
  sameInstance: boolean;
  /** The divider session this instance latched was ended while away. */
  dividerSessionEnded: boolean;
  /** A scroll cache entry exists (the boundary clears it on workspace switch). */
  hasCachedScroll: boolean;
}): ChatReturnKind {
  if (input.sameInstance) return input.dividerSessionEnded ? 'workspace' : 'tab';
  return input.hasCachedScroll ? 'tab' : 'workspace';
}

type RetainedReturnLandingPhase =
  | 'awaiting-gate'
  | 'awaiting-snapshot'
  | 'awaiting-settle'
  | 'awaiting-divider-latch'
  | 'awaiting-divider-propagation'
  | 'revealed';

type UnretainedReturnLandingPhase = 'awaiting-reveal' | 'revealed';

interface ChatReturnLandingBase {
  readonly id: number;
  readonly kind: ChatReturnKind;
  readonly path: ChatReturnPath;
  readonly restoreTop: number | null;
  readonly awayMs: number | null;
  readonly userScrolled: boolean;
  readonly suppressDividerOnReturn: boolean;
  readonly breadcrumbs: number;
}

type RetainedChatReturnLanding = ChatReturnLandingBase & {
  readonly retained: true;
  readonly phase: RetainedReturnLandingPhase;
};

type UnretainedChatReturnLanding = ChatReturnLandingBase & {
  readonly retained: false;
  readonly phase: UnretainedReturnLandingPhase;
};

type ChatReturnLanding = RetainedChatReturnLanding | UnretainedChatReturnLanding;

type RevealedChatReturnLanding =
  | (ChatReturnLandingBase & { readonly retained: true; readonly phase: 'revealed' })
  | (ChatReturnLandingBase & { readonly retained: false; readonly phase: 'revealed' });

interface ChatReturnScrollSnapshot {
  readonly scrollTop: number;
  readonly shouldFollowBottom: boolean;
}

export interface ChatReturnLandingState {
  readonly active: boolean;
  readonly hasActivated: boolean;
  readonly initialMountedAgentId: string;
  readonly retainedTranscriptAgentId: string | null;
  readonly latchedDividerSessionAgentId: string | null;
  readonly dividerEntryScrollApplied: boolean;
  /**
   * A remount into a latched divider session that was left following the
   * bottom: the divider entry is skipped, and entry follows the bottom even
   * while the reopened subscription reloads older history. Cleared by user
   * scroll input and by a workspace return; otherwise it lingers harmlessly,
   * since it only acts while history is pending and follow is still on.
   */
  readonly remountFollowsBottom: boolean;
  readonly deactivatedAt: number | null;
  readonly deactivatedScroll: ChatReturnScrollSnapshot | undefined;
  readonly landing: ChatReturnLanding | null;
  readonly nextLandingId: number;
}

export interface CreateChatReturnLandingInput {
  isActive: boolean;
  agentId: string;
  transcriptHydratedOnce: boolean;
  hasTranscriptContent: boolean;
  awaitingSwitchBackSnapshot: boolean;
  snapshotPresent: boolean;
  dividerSessionInStore: unknown;
  cachedScroll: ChatReturnScrollSnapshot | undefined;
  /** True when a watched streaming tail matches the seen marker and will suppress the divider. */
  suppressDividerOnReturn?: boolean;
}

function buildLanding(params: {
  id: number;
  kind: ChatReturnKind;
  path: ChatReturnPath;
  retained: boolean;
  restoreTop: number | null;
  awayMs: number | null;
  suppressDividerOnReturn?: boolean;
}): ChatReturnLanding {
  const base: ChatReturnLandingBase = {
    id: params.id,
    kind: params.kind,
    path: params.path,
    restoreTop: params.restoreTop,
    awayMs: params.awayMs,
    userScrolled: false,
    suppressDividerOnReturn: Boolean(params.suppressDividerOnReturn),
    breadcrumbs: 0,
  };
  return params.retained
    ? { ...base, retained: true, phase: 'awaiting-gate' }
    : { ...base, retained: false, phase: 'awaiting-reveal' };
}

function withLanding(
  state: ChatReturnLandingState,
  landing: ChatReturnLanding | null,
): ChatReturnLandingState {
  if (state.landing === landing) return state;
  return { ...state, landing };
}

export function createChatReturnLandingState(input: CreateChatReturnLandingInput): {
  state: ChatReturnLandingState;
  shouldFollowBottom: boolean;
} {
  const retainedTranscriptAgentId =
    input.isActive &&
    input.agentId &&
    input.transcriptHydratedOnce &&
    input.hasTranscriptContent &&
    !input.awaitingSwitchBackSnapshot
      ? input.agentId
      : null;

  let landing: ChatReturnLanding | null = null;
  let nextLandingId = 1;
  let shouldFollowBottom = input.cachedScroll?.shouldFollowBottom ?? true;
  // A remount into a latched divider session already landed on that divider.
  const dividerEntryScrollApplied =
    input.cachedScroll !== undefined &&
    (input.dividerSessionInStore as { anchorId?: string | null } | null)?.anchorId != null;
  const remountFollowsBottom =
    dividerEntryScrollApplied && input.cachedScroll?.shouldFollowBottom === true;

  if (input.isActive && input.transcriptHydratedOnce) {
    const kind = classifyChatReturn({
      sameInstance: false,
      dividerSessionEnded: false,
      hasCachedScroll: input.cachedScroll !== undefined,
    });
    const retained =
      kind === 'workspace' &&
      retainedTranscriptAgentId === input.agentId &&
      !input.snapshotPresent &&
      input.dividerSessionInStore === null;
    const suppressDividerOnReturn =
      kind === 'workspace' && retained && input.suppressDividerOnReturn === true;
    if (kind === 'workspace' && retained) {
      shouldFollowBottom = suppressDividerOnReturn;
    }
    landing = buildLanding({
      id: nextLandingId,
      kind,
      path: 'remount',
      retained,
      restoreTop: null,
      awayMs: null,
      suppressDividerOnReturn,
    });
    nextLandingId += 1;
  }

  return {
    state: {
      active: input.isActive,
      hasActivated: input.isActive,
      initialMountedAgentId: input.agentId,
      retainedTranscriptAgentId,
      latchedDividerSessionAgentId: null,
      dividerEntryScrollApplied,
      remountFollowsBottom,
      deactivatedAt: null,
      deactivatedScroll: undefined,
      landing,
      nextLandingId,
    },
    shouldFollowBottom,
  };
}

export function shouldDeferTranscriptRevealForPanel(
  state: ChatReturnLandingState,
  agentId: string,
  switchBackRevealPending: boolean,
): boolean {
  return switchBackRevealPending && state.retainedTranscriptAgentId !== agentId;
}

export function isHoldingRetainedWorkspaceReturn(state: ChatReturnLandingState): boolean {
  return Boolean(
    state.landing &&
    state.landing.retained &&
    state.landing.kind === 'workspace' &&
    !state.landing.suppressDividerOnReturn &&
    state.landing.phase !== 'revealed',
  );
}

export function hasLatchedDividerSessionEnded(
  state: ChatReturnLandingState,
  agentId: string,
  dividerSessionInStore: unknown,
): boolean {
  return Boolean(
    agentId && state.latchedDividerSessionAgentId === agentId && dividerSessionInStore === null,
  );
}

export function isReturnLandingActive(state: ChatReturnLandingState, landingId: number): boolean {
  return Boolean(state.landing && state.landing.id === landingId && !state.landing.userScrolled);
}

export interface DeactivateChatReturnLandingInput {
  agentId: string;
  hasTranscriptContent: boolean;
  deferTranscriptReveal: boolean;
  now: number;
  cachedScroll: ChatReturnScrollSnapshot | undefined;
}

export function deactivateChatReturnLanding(
  state: ChatReturnLandingState,
  input: DeactivateChatReturnLandingInput,
): { state: ChatReturnLandingState; cancelledPreviousLanding: boolean } {
  if (!state.active) {
    return { state, cancelledPreviousLanding: false };
  }
  return {
    cancelledPreviousLanding: state.landing !== null,
    state: {
      ...state,
      active: false,
      retainedTranscriptAgentId:
        !input.deferTranscriptReveal && input.hasTranscriptContent ? input.agentId || null : null,
      deactivatedAt: input.now,
      deactivatedScroll: input.cachedScroll,
      landing: null,
    },
  };
}

export interface ActivateChatReturnLandingInput {
  agentId: string;
  hasTranscriptContent: boolean;
  transcriptHydratedOnce: boolean;
  awaitingSwitchBackSnapshot: boolean;
  snapshotPresent: boolean;
  hasMountCachedScroll: boolean;
  dividerSessionInStore: unknown;
  transcriptDetached: boolean;
  /** True when a watched streaming tail matches the seen marker and will suppress the divider. */
  suppressDividerOnReturn?: boolean;
  now: number;
}

export function activateChatReturnLanding(
  state: ChatReturnLandingState,
  input: ActivateChatReturnLandingInput,
): {
  state: ChatReturnLandingState;
  shouldFollowBottom: boolean | undefined;
  cancelledPreviousLanding: boolean;
} {
  if (state.active) {
    return { state, shouldFollowBottom: undefined, cancelledPreviousLanding: false };
  }
  const isFirstActivation = !state.hasActivated;
  let retainedTranscriptAgentId = state.retainedTranscriptAgentId;
  if (
    isFirstActivation &&
    input.agentId &&
    input.agentId === state.initialMountedAgentId &&
    input.transcriptHydratedOnce &&
    input.hasTranscriptContent &&
    !input.awaitingSwitchBackSnapshot
  ) {
    retainedTranscriptAgentId = input.agentId;
  }

  if (!input.agentId || !input.hasTranscriptContent) {
    return {
      state: {
        ...state,
        active: true,
        hasActivated: true,
        retainedTranscriptAgentId,
      },
      shouldFollowBottom: undefined,
      cancelledPreviousLanding: false,
    };
  }

  const dividerSessionEnded =
    !isFirstActivation &&
    state.latchedDividerSessionAgentId === input.agentId &&
    input.dividerSessionInStore === null;
  const kind = classifyChatReturn({
    sameInstance: !isFirstActivation,
    dividerSessionEnded,
    hasCachedScroll: isFirstActivation
      ? input.hasMountCachedScroll
      : state.deactivatedScroll !== undefined,
  });

  const retained =
    retainedTranscriptAgentId === input.agentId &&
    input.transcriptHydratedOnce &&
    !input.snapshotPresent &&
    (!isFirstActivation || (kind === 'workspace' && input.dividerSessionInStore === null));

  let latchedDividerSessionAgentId = state.latchedDividerSessionAgentId;
  let dividerEntryScrollApplied = state.dividerEntryScrollApplied;
  let remountFollowsBottom = state.remountFollowsBottom;
  let shouldFollowBottom: boolean | undefined;
  let restoreTop: number | null = null;

  const suppressDividerOnReturn =
    kind === 'workspace' && retained && input.suppressDividerOnReturn === true;

  if (kind === 'workspace') {
    latchedDividerSessionAgentId = null;
    dividerEntryScrollApplied = false;
    remountFollowsBottom = false;
    shouldFollowBottom = (!retained || suppressDividerOnReturn) && !input.transcriptDetached;
  } else if (!isFirstActivation && state.deactivatedScroll) {
    const shouldRestoreFollow =
      !input.transcriptDetached && state.deactivatedScroll.shouldFollowBottom;
    shouldFollowBottom = shouldRestoreFollow;
    restoreTop = shouldRestoreFollow ? null : state.deactivatedScroll.scrollTop;
  }

  const landing = buildLanding({
    id: state.nextLandingId,
    kind,
    path: isFirstActivation ? 'remount' : 'same-instance',
    retained,
    restoreTop,
    awayMs: state.deactivatedAt === null ? null : Math.round(input.now - state.deactivatedAt),
    suppressDividerOnReturn,
  });

  return {
    cancelledPreviousLanding: state.landing !== null,
    shouldFollowBottom,
    state: {
      ...state,
      active: true,
      hasActivated: true,
      retainedTranscriptAgentId,
      latchedDividerSessionAgentId,
      dividerEntryScrollApplied,
      remountFollowsBottom,
      landing,
      nextLandingId: state.nextLandingId + 1,
    },
  };
}

export interface DividerSessionLatchInput {
  isActive: boolean;
  agentId: string;
  snapshotPresent: boolean;
  awaitingSwitchBack: boolean;
  hydration: ChatReturnHydrationStatus;
  historyPending: boolean;
  unreadEntryPhase: UnreadEntryPhase;
}

export function evaluateDividerSessionLatch(
  state: ChatReturnLandingState,
  input: DividerSessionLatchInput,
): { state: ChatReturnLandingState; shouldLatch: boolean } {
  if (
    !input.isActive ||
    !input.agentId ||
    state.latchedDividerSessionAgentId === input.agentId ||
    state.active !== input.isActive
  ) {
    return { state, shouldLatch: false };
  }
  const waitingForRetainedSnapshot =
    state.landing?.phase === 'awaiting-gate' && !input.snapshotPresent;
  const retainedFreshSnapshot =
    Boolean(state.landing?.retained) &&
    input.snapshotPresent &&
    !input.awaitingSwitchBack &&
    !input.historyPending;
  const earlyLatch = input.historyPending && input.unreadEntryPhase === 'marker-loaded';
  if (
    waitingForRetainedSnapshot ||
    input.awaitingSwitchBack ||
    (!earlyLatch &&
      !retainedFreshSnapshot &&
      (input.hydration !== 'settled' || input.historyPending))
  ) {
    return { state, shouldLatch: false };
  }
  return {
    shouldLatch: true,
    state: {
      ...state,
      latchedDividerSessionAgentId: input.agentId,
    },
  };
}

export interface DividerEntryScrollInput {
  initialHistoryComplete: boolean;
  anchorId: string | null;
  hasCachedScrollRestore: boolean;
  shouldFollowBottom: boolean;
  showSearch: boolean;
}

export type DividerEntryScrollDecision =
  | { state: ChatReturnLandingState; shouldScroll: false }
  | { state: ChatReturnLandingState; shouldScroll: true; anchorId: string };

export function evaluateDividerEntryScroll(
  state: ChatReturnLandingState,
  input: DividerEntryScrollInput,
): DividerEntryScrollDecision {
  if (
    !input.initialHistoryComplete ||
    !input.anchorId ||
    state.dividerEntryScrollApplied ||
    input.hasCachedScrollRestore ||
    !input.shouldFollowBottom ||
    input.showSearch ||
    isHoldingRetainedWorkspaceReturn(state)
  ) {
    return { state, shouldScroll: false };
  }
  return {
    shouldScroll: true,
    anchorId: input.anchorId,
    state: markDividerEntryScrollApplied(state),
  };
}

export interface ReturnLandingRevealInput {
  isActive: boolean;
  agentId: string;
  hasContainer: boolean;
  hasTranscriptContent: boolean;
  switchBackRevealPending: boolean;
  awaitingSwitchBack: boolean;
  snapshotPresent: boolean;
  historyPending: boolean;
  hydration: ChatReturnHydrationStatus;
  dividerSessionInSelector: unknown;
  dividerSessionInStore: unknown;
}

export type ReturnLandingRevealStep =
  | { state: ChatReturnLandingState; revealed: false; landing?: undefined }
  | { state: ChatReturnLandingState; revealed: true; landing: RevealedChatReturnLanding };

export function stepReturnLandingReveal(
  state: ChatReturnLandingState,
  input: ReturnLandingRevealInput,
): ReturnLandingRevealStep {
  const landing = state.landing;
  if (!landing || landing.phase === 'revealed') {
    return { state, revealed: false };
  }

  if (input.switchBackRevealPending) {
    if (landing.retained && landing.phase !== 'awaiting-snapshot') {
      return {
        state: withLanding(state, { ...landing, phase: 'awaiting-snapshot' }),
        revealed: false,
      };
    }
    return { state, revealed: false };
  }

  if (
    !input.isActive ||
    state.active !== input.isActive ||
    !input.hasContainer ||
    !input.hasTranscriptContent
  ) {
    return { state, revealed: false };
  }

  if (!landing.retained) {
    const revealedLanding: RevealedChatReturnLanding = { ...landing, phase: 'revealed' };
    return {
      state: withLanding(state, revealedLanding),
      revealed: true,
      landing: revealedLanding,
    };
  }

  if (landing.phase === 'awaiting-gate' && !input.snapshotPresent) {
    return { state, revealed: false };
  }

  if (input.snapshotPresent && input.historyPending) {
    const nextState =
      landing.phase === 'awaiting-settle'
        ? state
        : withLanding(state, { ...landing, phase: 'awaiting-settle' });
    return { state: nextState, revealed: false };
  }

  if (landing.kind === 'workspace') {
    const readyToLatch =
      input.hydration === 'settled' || (landing.retained && input.snapshotPresent);
    if (
      input.agentId &&
      !input.awaitingSwitchBack &&
      readyToLatch &&
      !input.historyPending &&
      state.latchedDividerSessionAgentId !== input.agentId
    ) {
      const nextState =
        landing.phase === 'awaiting-divider-latch'
          ? state
          : withLanding(state, { ...landing, phase: 'awaiting-divider-latch' });
      return { state: nextState, revealed: false };
    }
    const storeAnchorId = (input.dividerSessionInStore as { anchorId?: string | null } | null)
      ?.anchorId;
    if (input.agentId && input.dividerSessionInSelector === null && storeAnchorId != null) {
      const nextState =
        landing.phase === 'awaiting-divider-propagation'
          ? state
          : withLanding(state, { ...landing, phase: 'awaiting-divider-propagation' });
      return { state: nextState, revealed: false };
    }
  }

  const revealedLanding: RevealedChatReturnLanding = { ...landing, phase: 'revealed' };
  return {
    state: withLanding(state, revealedLanding),
    revealed: true,
    landing: revealedLanding,
  };
}

export interface ResolveRevealedReturnLandingInput {
  newMessagesDividerAnchorId: string | null;
  showSearch: boolean;
  transcriptDetached: boolean;
}

export type RevealedReturnLandingAction =
  | { state: ChatReturnLandingState; action: 'none' }
  | { state: ChatReturnLandingState; action: 'scroll-to-divider-instant'; anchorId: string }
  | {
      state: ChatReturnLandingState;
      action: 'apply-landing';
      shouldFollowBottom: boolean | undefined;
    };

export function resolveRevealedReturnLanding(
  state: ChatReturnLandingState,
  landingId: number,
  input: ResolveRevealedReturnLandingInput,
): RevealedReturnLandingAction {
  const landing = state.landing;
  if (
    !landing ||
    landing.id !== landingId ||
    landing.phase !== 'revealed' ||
    landing.userScrolled
  ) {
    return { state, action: 'none' };
  }
  if (landing.retained && landing.kind === 'workspace') {
    if (input.newMessagesDividerAnchorId && !state.dividerEntryScrollApplied && !input.showSearch) {
      return {
        state: markDividerEntryScrollApplied(state),
        action: 'scroll-to-divider-instant',
        anchorId: input.newMessagesDividerAnchorId,
      };
    }
    return {
      state,
      action: 'apply-landing',
      shouldFollowBottom: !input.transcriptDetached,
    };
  }
  return {
    state,
    action: 'apply-landing',
    shouldFollowBottom: undefined,
  };
}

export interface NewMessagesScrollInput {
  isFirstMessage: boolean;
  shouldFollowBottom: boolean;
  initialHistoryPending: boolean;
  hasPendingCachedScrollRestore: boolean;
  hasUnreadEntryHold: boolean;
  newMessagesDividerAnchorId: string | null;
}

export type NewMessagesScrollDecision =
  | { state: ChatReturnLandingState; action: 'restore-cached'; enableFollow: false }
  | {
      state: ChatReturnLandingState;
      action: 'scroll-to-divider';
      anchorId: string;
      enableFollow: false;
    }
  | { state: ChatReturnLandingState; action: 'follow-bottom'; enableFollow: boolean }
  | { state: ChatReturnLandingState; action: 'suppress'; enableFollow: false };

export function decideNewMessagesScroll(
  state: ChatReturnLandingState,
  input: NewMessagesScrollInput,
): NewMessagesScrollDecision {
  if (input.isFirstMessage && input.hasPendingCachedScrollRestore) {
    return { state, action: 'restore-cached', enableFollow: false };
  }
  const shouldScroll =
    (input.isFirstMessage || input.shouldFollowBottom) &&
    !(
      input.initialHistoryPending &&
      state.dividerEntryScrollApplied &&
      !state.remountFollowsBottom
    ) &&
    !isHoldingRetainedWorkspaceReturn(state) &&
    !input.hasUnreadEntryHold;
  if (
    shouldScroll &&
    input.isFirstMessage &&
    !state.dividerEntryScrollApplied &&
    input.newMessagesDividerAnchorId
  ) {
    return {
      state: markDividerEntryScrollApplied(state),
      action: 'scroll-to-divider',
      anchorId: input.newMessagesDividerAnchorId,
      enableFollow: false,
    };
  }
  if (shouldScroll) {
    return {
      state,
      action: 'follow-bottom',
      enableFollow: input.isFirstMessage,
    };
  }
  return { state, action: 'suppress', enableFollow: false };
}

export interface InitialScrollInput {
  isActive: boolean;
  hasContainer: boolean;
  hasTranscriptContent: boolean;
  transcriptSettledEmpty: boolean;
  hasCachedScrollRestore: boolean;
  hasUnreadEntryHold: boolean;
  hasCachedUnreadAnchor: boolean;
  transcriptDetached: boolean;
  newMessagesDividerAnchorId: string | null;
}

export type InitialScrollAction =
  | 'none'
  | 'restore-cached'
  | 'peek-read-bottom'
  | 'peek-unread-anchor'
  | 'follow-bottom'
  | 'empty-top';

export function decideInitialScroll(
  state: ChatReturnLandingState,
  input: InitialScrollInput,
): InitialScrollAction {
  if (!input.isActive || !input.hasContainer) return 'none';
  if (!input.hasTranscriptContent) {
    return input.transcriptSettledEmpty ? 'empty-top' : 'none';
  }
  if (input.hasCachedScrollRestore) return 'restore-cached';
  if (input.hasUnreadEntryHold) return 'none';
  if (state.landing?.retained && state.landing.kind === 'workspace') {
    if (state.landing.phase !== 'revealed') {
      if (input.transcriptDetached) return 'none';
      if (state.landing.suppressDividerOnReturn) return 'follow-bottom';
      return input.hasCachedUnreadAnchor ? 'peek-unread-anchor' : 'peek-read-bottom';
    }
    return 'none';
  }
  if (state.remountFollowsBottom) return 'follow-bottom';
  if (state.dividerEntryScrollApplied || input.newMessagesDividerAnchorId !== null) {
    return 'none';
  }
  return 'follow-bottom';
}

export function markDividerEntryScrollApplied(
  state: ChatReturnLandingState,
): ChatReturnLandingState {
  if (state.dividerEntryScrollApplied) return state;
  return { ...state, dividerEntryScrollApplied: true };
}

export function recordReturnLandingUserInput(
  state: ChatReturnLandingState,
  input?: { initialHistoryPending?: boolean },
): ChatReturnLandingState {
  const nextDividerApplied =
    state.dividerEntryScrollApplied ||
    Boolean(input?.initialHistoryPending) ||
    isHoldingRetainedWorkspaceReturn(state);
  const nextLanding =
    state.landing && !state.landing.userScrolled
      ? { ...state.landing, userScrolled: true }
      : state.landing;
  if (
    nextDividerApplied === state.dividerEntryScrollApplied &&
    nextLanding === state.landing &&
    !state.remountFollowsBottom
  ) {
    return state;
  }
  return {
    ...state,
    dividerEntryScrollApplied: nextDividerApplied,
    remountFollowsBottom: false,
    landing: nextLanding,
  };
}

export function cancelChatReturnLanding(state: ChatReturnLandingState): ChatReturnLandingState {
  return withLanding(state, null);
}

/**
 * Aligns a same-instance tab return's captured scroll target after a spacer
 * compensation that was deferred across deactivation finishes on reactivation.
 */
export function syncReturnLandingScrollTop(
  state: ChatReturnLandingState,
  scrollTop: number,
): ChatReturnLandingState {
  const nextDeactivatedScroll =
    state.deactivatedScroll && !state.deactivatedScroll.shouldFollowBottom
      ? { ...state.deactivatedScroll, scrollTop }
      : state.deactivatedScroll;
  const nextLanding =
    state.landing && state.landing.restoreTop !== null
      ? { ...state.landing, restoreTop: scrollTop }
      : state.landing;
  if (nextDeactivatedScroll === state.deactivatedScroll && nextLanding === state.landing) {
    return state;
  }
  return {
    ...state,
    deactivatedScroll: nextDeactivatedScroll,
    landing: nextLanding,
  };
}

export function consumeReturnLandingBreadcrumb(
  state: ChatReturnLandingState,
  landingId: number,
): { state: ChatReturnLandingState; shouldRecord: boolean } {
  const landing = state.landing;
  if (!landing || landing.id !== landingId || !shouldRecordReturnBreadcrumb(landing.breadcrumbs)) {
    return { state, shouldRecord: false };
  }
  return {
    shouldRecord: true,
    state: withLanding(state, { ...landing, breadcrumbs: landing.breadcrumbs + 1 }),
  };
}

/** Rendered divider position relative to the viewport, or `none`. */
export type ReturnDividerPosition = 'none' | 'above' | 'visible' | 'below';

export interface ReturnViewportProbe {
  kind: ChatReturnKind;
  /** Still inside the entry settle window (rows hydrating after the landing). */
  settling: boolean;
  /** The user scrolled (wheel, touch, scrollbar, keyboard) since the reveal. */
  userScrolled: boolean;
  /** A fetch, seek, search navigation or skeleton legitimately owns the viewport. */
  busy: boolean;
  following: boolean;
  /** A message row (hydrated or placeholder) intersects the viewport. */
  hasVisibleRow: boolean;
  divider: ReturnDividerPosition;
}

export type ReturnCorrection = 'none' | 'divider' | 'bottom';

/**
 * Safety net between the reveal and the first user scroll input. Never moves
 * to the top: the landing target is the divider when one is rendered, else
 * the bottom.
 */
export function decideReturnCorrection(probe: ReturnViewportProbe): ReturnCorrection {
  if (probe.userScrolled || probe.busy) return 'none';
  if (!probe.hasVisibleRow) return probe.divider === 'none' ? 'bottom' : 'divider';
  // Workspace returns only: the entry chose "unseen tail fits, follow the
  // bottom" from placeholder heights, and once the rows hydrated following
  // pushed the divider away. Agent-tab returns keep today's behavior (the
  // divider session survives the switch; a following reader stays put).
  if (probe.kind === 'workspace' && probe.settling && probe.following && probe.divider === 'above')
    return 'divider';
  return 'none';
}

/**
 * Agent-tab return with a cached reading position: apply it only once the
 * revealed transcript can hold it, otherwise retry, and after the budget fall
 * back to the landing rule (never a clamped position in the spacer).
 */
export function resolveTabReturnRestore(input: {
  restoreTop: number;
  scrollHeight: number;
  clientHeight: number;
  attempts: number;
  maxAttempts: number;
}): 'restore' | 'wait' | 'landing' {
  if (input.scrollHeight - input.clientHeight >= input.restoreTop) return 'restore';
  return input.attempts < input.maxAttempts ? 'wait' : 'landing';
}

export const RETURN_SAFETY_NET_TIMING = {
  firstCheckMs: 150,
  intervalMs: 250,
  /** Divider re-landing only applies while the entry settles. */
  settleMs: 1500,
  windowMs: 5000,
} as const;

/**
 * Runs the safety-net checks from the reveal: first soon after it, then on a
 * fixed cadence until the window ends or `check` returns `stop` (user scroll
 * input, cancelled landing). Re-checking matters: a check gated by a fetch,
 * seek or search must be retried once that work ends with the viewport still
 * blank.
 */
export function scheduleReturnSafetyNet(input: {
  now: () => number;
  schedule: (fn: () => void, ms: number) => void;
  check: (settling: boolean) => 'continue' | 'stop';
  onEnd: () => void;
  timing?: typeof RETURN_SAFETY_NET_TIMING;
}): void {
  const timing = input.timing ?? RETURN_SAFETY_NET_TIMING;
  const startedAt = input.now();
  const run = () => {
    const elapsed = input.now() - startedAt;
    if (input.check(elapsed <= timing.settleMs) === 'stop') {
      input.onEnd();
      return;
    }
    if (elapsed + timing.intervalMs <= timing.windowMs) input.schedule(run, timing.intervalMs);
    else input.onEnd();
  };
  input.schedule(run, timing.firstCheckMs);
}

/** Persisted breadcrumbs per return landing; later checks still correct. */
const RETURN_BREADCRUMB_LIMIT = 2;

/** @internal */
export function shouldRecordReturnBreadcrumb(recordedForLanding: number): boolean {
  return recordedForLanding < RETURN_BREADCRUMB_LIMIT;
}
