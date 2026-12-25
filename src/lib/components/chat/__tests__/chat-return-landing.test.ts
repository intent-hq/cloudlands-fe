import { describe, expect, it } from 'vitest';
import {
  activateChatReturnLanding,
  cancelChatReturnLanding,
  consumeReturnLandingBreadcrumb,
  createChatReturnLandingState,
  deactivateChatReturnLanding,
  decideInitialScroll,
  decideNewMessagesScroll,
  evaluateDividerEntryScroll,
  evaluateDividerSessionLatch,
  hasLatchedDividerSessionEnded,
  isHoldingRetainedWorkspaceReturn,
  isReturnLandingActive,
  markDividerEntryScrollApplied,
  recordReturnLandingUserInput,
  resolveRevealedReturnLanding,
  shouldDeferTranscriptRevealForPanel,
  stepReturnLandingReveal,
  syncReturnLandingScrollTop,
  type ChatReturnLandingState,
} from '../chat-return-landing';

const AGENT_A = 'agent-a';
const AGENT_B = 'agent-b';

function mountRetainedWorkspaceRemount(
  overrides: Partial<Parameters<typeof createChatReturnLandingState>[0]> = {},
) {
  return createChatReturnLandingState({
    isActive: true,
    agentId: AGENT_A,
    transcriptHydratedOnce: true,
    hasTranscriptContent: true,
    awaitingSwitchBackSnapshot: false,
    snapshotPresent: false,
    dividerSessionInStore: null,
    cachedScroll: undefined,
    ...overrides,
  });
}

describe('chat return-landing state machine', () => {
  describe('remounts', () => {
    it('retains a Redux transcript on active workspace remount and holds follow until snapshot, settle, and divider latch', () => {
      const init = mountRetainedWorkspaceRemount();
      let state = init.state;

      expect(init.shouldFollowBottom).toBe(false);
      expect(state.retainedTranscriptAgentId).toBe(AGENT_A);
      expect(state.landing).toMatchObject({
        kind: 'workspace',
        path: 'remount',
        retained: true,
        phase: 'awaiting-gate',
      });
      expect(isHoldingRetainedWorkspaceReturn(state)).toBe(true);
      expect(shouldDeferTranscriptRevealForPanel(state, AGENT_A, true)).toBe(false);

      // Premature divider latch before switch-back gate arms or snapshot lands is blocked.
      const prematureLatch = evaluateDividerSessionLatch(state, {
        isActive: true,
        agentId: AGENT_A,
        snapshotPresent: false,
        awaitingSwitchBack: false,
        hydration: 'settled',
        historyPending: false,
        unreadEntryPhase: 'none',
      });
      expect(prematureLatch.shouldLatch).toBe(false);

      // First-message scroll and divider entry scroll stand down while holding.
      expect(
        decideNewMessagesScroll(state, {
          isFirstMessage: true,
          shouldFollowBottom: false,
          initialHistoryPending: false,
          hasPendingCachedScrollRestore: false,
          hasUnreadEntryHold: false,
          newMessagesDividerAnchorId: null,
        }).action,
      ).toBe('suppress');
      expect(
        evaluateDividerEntryScroll(state, {
          initialHistoryComplete: true,
          anchorId: 'm1',
          hasCachedScrollRestore: false,
          shouldFollowBottom: true,
          showSearch: false,
        }).shouldScroll,
      ).toBe(false);

      // initialScrollFrame peeks the bottom of the read transcript when no cached unread anchor exists.
      expect(
        decideInitialScroll(state, {
          isActive: true,
          hasContainer: true,
          hasTranscriptContent: true,
          transcriptSettledEmpty: false,
          hasCachedScrollRestore: false,
          hasUnreadEntryHold: false,
          hasCachedUnreadAnchor: false,
          transcriptDetached: false,
          newMessagesDividerAnchorId: null,
        }),
      ).toBe('peek-read-bottom');
      // When cached unread rows already exist, initialScrollFrame peeks the cached unread anchor
      // instead of sitting at scrollTop = 0 or flashing the newest unread row.
      expect(
        decideInitialScroll(state, {
          isActive: true,
          hasContainer: true,
          hasTranscriptContent: true,
          transcriptSettledEmpty: false,
          hasCachedScrollRestore: false,
          hasUnreadEntryHold: false,
          hasCachedUnreadAnchor: true,
          transcriptDetached: false,
          newMessagesDividerAnchorId: null,
        }),
      ).toBe('peek-unread-anchor');

      // Switch-back gate arms: moves from awaiting-gate -> awaiting-snapshot without showing skeleton.
      const gated = stepReturnLandingReveal(state, {
        isActive: true,
        agentId: AGENT_A,
        hasContainer: true,
        hasTranscriptContent: true,
        switchBackRevealPending: true,
        awaitingSwitchBack: true,
        snapshotPresent: false,
        historyPending: false,
        hydration: 'settled',
        dividerSessionInSelector: null,
        dividerSessionInStore: null,
      });
      expect(gated.revealed).toBe(false);
      state = gated.state;
      expect(state.landing?.phase).toBe('awaiting-snapshot');
      expect(shouldDeferTranscriptRevealForPanel(state, AGENT_A, true)).toBe(false);

      // Snapshot lands while progressive initial history is still streaming -> awaiting-settle.
      const loading = stepReturnLandingReveal(state, {
        isActive: true,
        agentId: AGENT_A,
        hasContainer: true,
        hasTranscriptContent: true,
        switchBackRevealPending: false,
        awaitingSwitchBack: false,
        snapshotPresent: true,
        historyPending: true,
        hydration: 'loading',
        dividerSessionInSelector: null,
        dividerSessionInStore: null,
      });
      expect(loading.revealed).toBe(false);
      state = loading.state;
      expect(state.landing?.phase).toBe('awaiting-settle');
      expect(isHoldingRetainedWorkspaceReturn(state)).toBe(true);

      // Hydration settles -> divider session latches, then reveal completes.
      const latched = evaluateDividerSessionLatch(state, {
        isActive: true,
        agentId: AGENT_A,
        snapshotPresent: true,
        awaitingSwitchBack: false,
        hydration: 'settled',
        historyPending: false,
        unreadEntryPhase: 'none',
      });
      expect(latched.shouldLatch).toBe(true);
      state = latched.state;
      expect(state.latchedDividerSessionAgentId).toBe(AGENT_A);

      const revealed = stepReturnLandingReveal(state, {
        isActive: true,
        agentId: AGENT_A,
        hasContainer: true,
        hasTranscriptContent: true,
        switchBackRevealPending: false,
        awaitingSwitchBack: false,
        snapshotPresent: true,
        historyPending: false,
        hydration: 'settled',
        dividerSessionInSelector: { anchorId: null },
        dividerSessionInStore: { anchorId: null },
      });
      expect(revealed.revealed).toBe(true);
      state = revealed.state;
      expect(state.landing?.phase).toBe('revealed');
      expect(isHoldingRetainedWorkspaceReturn(state)).toBe(false);

      const postTick = resolveRevealedReturnLanding(state, revealed.landing!.id, {
        newMessagesDividerAnchorId: null,
        showSearch: false,
        transcriptDetached: false,
      });
      expect(postTick.action).toBe('apply-landing');
      if (postTick.action === 'apply-landing') {
        expect(postTick.shouldFollowBottom).toBe(true);
      }
    });

    it('keeps a tab remount painted without holding workspace follow and restores cached scroll', () => {
      const init = createChatReturnLandingState({
        isActive: true,
        agentId: AGENT_A,
        transcriptHydratedOnce: true,
        hasTranscriptContent: true,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: false,
        dividerSessionInStore: { anchorId: null },
        cachedScroll: { scrollTop: 420, shouldFollowBottom: false },
      });
      expect(init.shouldFollowBottom).toBe(false);
      expect(init.state.retainedTranscriptAgentId).toBe(AGENT_A);
      expect(init.state.landing).toMatchObject({
        kind: 'tab',
        path: 'remount',
        retained: false,
        phase: 'awaiting-reveal',
      });
      expect(shouldDeferTranscriptRevealForPanel(init.state, AGENT_A, true)).toBe(false);
      expect(
        decideInitialScroll(init.state, {
          isActive: true,
          hasContainer: true,
          hasTranscriptContent: true,
          transcriptSettledEmpty: false,
          hasCachedScrollRestore: true,
          hasUnreadEntryHold: false,
          hasCachedUnreadAnchor: false,
          transcriptDetached: false,
          newMessagesDividerAnchorId: null,
        }),
      ).toBe('restore-cached');
    });

    it('suppresses divider entry scroll on tab remount when the user left following the bottom', () => {
      const init = createChatReturnLandingState({
        isActive: true,
        agentId: AGENT_A,
        transcriptHydratedOnce: true,
        hasTranscriptContent: true,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: false,
        dividerSessionInStore: { anchorId: 'm-old' },
        cachedScroll: { scrollTop: 5000, shouldFollowBottom: true },
      });

      expect(init.shouldFollowBottom).toBe(true);
      expect(init.state.dividerEntryScrollApplied).toBe(true);
      expect(init.state.landing).toMatchObject({
        kind: 'tab',
        path: 'remount',
        retained: false,
        phase: 'awaiting-reveal',
      });

      expect(
        evaluateDividerEntryScroll(init.state, {
          initialHistoryComplete: true,
          anchorId: 'm-old',
          hasCachedScrollRestore: false,
          shouldFollowBottom: init.shouldFollowBottom,
          showSearch: false,
        }).shouldScroll,
      ).toBe(false);

      expect(
        decideNewMessagesScroll(init.state, {
          isFirstMessage: true,
          shouldFollowBottom: init.shouldFollowBottom,
          initialHistoryPending: false,
          hasPendingCachedScrollRestore: false,
          hasUnreadEntryHold: false,
          newMessagesDividerAnchorId: 'm-old',
        }),
      ).toMatchObject({ action: 'follow-bottom', enableFollow: true });

      const revealed = stepReturnLandingReveal(init.state, {
        isActive: true,
        agentId: AGENT_A,
        hasContainer: true,
        hasTranscriptContent: true,
        switchBackRevealPending: false,
        awaitingSwitchBack: false,
        snapshotPresent: true,
        historyPending: false,
        hydration: 'settled',
        dividerSessionInSelector: { anchorId: 'm-old' },
        dividerSessionInStore: { anchorId: 'm-old' },
      });
      expect(revealed.revealed).toBe(true);
      expect(
        resolveRevealedReturnLanding(revealed.state, revealed.landing!.id, {
          newMessagesDividerAnchorId: 'm-old',
          showSearch: false,
          transcriptDetached: false,
        }).action,
      ).toBe('apply-landing');
    });

    it('follows the bottom on a remount left at the bottom while history reloads', () => {
      // The chat subscription reopens on remount, so older history is pending
      // again; the skipped divider entry must not also skip the bottom landing.
      const init = createChatReturnLandingState({
        isActive: true,
        agentId: AGENT_A,
        transcriptHydratedOnce: true,
        hasTranscriptContent: true,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: false,
        dividerSessionInStore: { anchorId: 'm-old' },
        cachedScroll: { scrollTop: 5000, shouldFollowBottom: true },
      });

      expect(
        decideNewMessagesScroll(init.state, {
          isFirstMessage: true,
          shouldFollowBottom: init.shouldFollowBottom,
          initialHistoryPending: true,
          hasPendingCachedScrollRestore: false,
          hasUnreadEntryHold: false,
          newMessagesDividerAnchorId: 'm-old',
        }),
      ).toMatchObject({ action: 'follow-bottom', enableFollow: true });
      expect(
        decideInitialScroll(init.state, {
          isActive: true,
          hasContainer: true,
          hasTranscriptContent: true,
          transcriptSettledEmpty: false,
          hasCachedScrollRestore: false,
          hasUnreadEntryHold: false,
          hasCachedUnreadAnchor: false,
          transcriptDetached: false,
          newMessagesDividerAnchorId: 'm-old',
        }),
      ).toBe('follow-bottom');
    });

    it('keeps holding still while history loads after the user scrolls on a remount', () => {
      const init = createChatReturnLandingState({
        isActive: true,
        agentId: AGENT_A,
        transcriptHydratedOnce: true,
        hasTranscriptContent: true,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: false,
        dividerSessionInStore: { anchorId: 'm-old' },
        cachedScroll: { scrollTop: 5000, shouldFollowBottom: true },
      });
      const scrolled = recordReturnLandingUserInput(init.state, { initialHistoryPending: true });

      expect(
        decideNewMessagesScroll(scrolled, {
          isFirstMessage: false,
          shouldFollowBottom: true,
          initialHistoryPending: true,
          hasPendingCachedScrollRestore: false,
          hasUnreadEntryHold: false,
          newMessagesDividerAnchorId: 'm-old',
        }).action,
      ).toBe('suppress');
    });

    it('still follows the bottom on tab remount when the latched divider session has no anchor', () => {
      const init = createChatReturnLandingState({
        isActive: true,
        agentId: AGENT_A,
        transcriptHydratedOnce: true,
        hasTranscriptContent: true,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: false,
        dividerSessionInStore: { anchorId: null },
        cachedScroll: { scrollTop: 5000, shouldFollowBottom: true },
      });

      expect(init.state.dividerEntryScrollApplied).toBe(false);
      expect(
        decideInitialScroll(init.state, {
          isActive: true,
          hasContainer: true,
          hasTranscriptContent: true,
          transcriptSettledEmpty: false,
          hasCachedScrollRestore: false,
          hasUnreadEntryHold: false,
          hasCachedUnreadAnchor: false,
          transcriptDetached: false,
          newMessagesDividerAnchorId: null,
        }),
      ).toBe('follow-bottom');
    });

    it('keeps divider entry scroll armed when cached scroll exists but the divider session ended (e.g. chief reopen)', () => {
      const init = createChatReturnLandingState({
        isActive: true,
        agentId: AGENT_A,
        transcriptHydratedOnce: true,
        hasTranscriptContent: true,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: false,
        dividerSessionInStore: null,
        cachedScroll: { scrollTop: 5000, shouldFollowBottom: true },
      });

      expect(init.state.dividerEntryScrollApplied).toBe(false);
      expect(
        evaluateDividerEntryScroll(init.state, {
          initialHistoryComplete: true,
          anchorId: 'm-new-unread',
          hasCachedScrollRestore: false,
          shouldFollowBottom: init.shouldFollowBottom,
          showSearch: false,
        }),
      ).toMatchObject({ shouldScroll: true, anchorId: 'm-new-unread' });
    });

    it('preserves suppressed divider entry scroll across an initially inactive tab remount until activation', () => {
      const init = createChatReturnLandingState({
        isActive: false,
        agentId: AGENT_A,
        transcriptHydratedOnce: true,
        hasTranscriptContent: true,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: false,
        dividerSessionInStore: { anchorId: 'm-old' },
        cachedScroll: { scrollTop: 5000, shouldFollowBottom: true },
      });
      expect(init.state.dividerEntryScrollApplied).toBe(true);

      const activated = activateChatReturnLanding(init.state, {
        agentId: AGENT_A,
        hasTranscriptContent: true,
        transcriptHydratedOnce: true,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: true,
        hasMountCachedScroll: true,
        dividerSessionInStore: { anchorId: 'm-old' },
        transcriptDetached: false,
        now: 1000,
      });
      expect(activated.state.landing?.kind).toBe('tab');
      expect(activated.state.dividerEntryScrollApplied).toBe(true);
    });

    it('does not retain transcript when awaitingSwitchBackSnapshot is already armed at mount', () => {
      const init = mountRetainedWorkspaceRemount({ awaitingSwitchBackSnapshot: true });
      expect(init.state.retainedTranscriptAgentId).toBeNull();
      expect(shouldDeferTranscriptRevealForPanel(init.state, AGENT_A, true)).toBe(true);
      expect(init.state.landing).toMatchObject({
        kind: 'workspace',
        path: 'remount',
        retained: false,
        phase: 'awaiting-reveal',
      });
    });

    it('reveals when bounded recovery clears the switch-back gate without delivering a snapshot', () => {
      let { state } = mountRetainedWorkspaceRemount();

      state = stepReturnLandingReveal(state, {
        isActive: true,
        agentId: AGENT_A,
        hasContainer: true,
        hasTranscriptContent: true,
        switchBackRevealPending: true,
        awaitingSwitchBack: true,
        snapshotPresent: false,
        historyPending: false,
        hydration: 'settled',
        dividerSessionInSelector: null,
        dividerSessionInStore: null,
      }).state;
      expect(state.landing?.phase).toBe('awaiting-snapshot');

      // Gate clears by bounded timeout with no snapshot present.
      const latch = evaluateDividerSessionLatch(state, {
        isActive: true,
        agentId: AGENT_A,
        snapshotPresent: false,
        awaitingSwitchBack: false,
        hydration: 'settled',
        historyPending: false,
        unreadEntryPhase: 'none',
      });
      expect(latch.shouldLatch).toBe(true);
      state = latch.state;

      const revealed = stepReturnLandingReveal(state, {
        isActive: true,
        agentId: AGENT_A,
        hasContainer: true,
        hasTranscriptContent: true,
        switchBackRevealPending: false,
        awaitingSwitchBack: false,
        snapshotPresent: false,
        historyPending: false,
        hydration: 'settled',
        dividerSessionInSelector: null,
        dividerSessionInStore: null,
      });
      expect(revealed.revealed).toBe(true);
      expect(revealed.state.landing?.phase).toBe('revealed');
    });
  });

  describe('initially-inactive mounts activating later', () => {
    it('blocks divider latching while inactive and before activation runs, then classifies first activation as a remount', () => {
      const init = createChatReturnLandingState({
        isActive: false,
        agentId: AGENT_A,
        transcriptHydratedOnce: true,
        hasTranscriptContent: true,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: false,
        dividerSessionInStore: null,
        cachedScroll: undefined,
      });
      let state = init.state;

      expect(state.active).toBe(false);
      expect(state.hasActivated).toBe(false);
      expect(state.retainedTranscriptAgentId).toBeNull();
      expect(state.landing).toBeNull();

      // Inactive: startDividerSession must not latch.
      expect(
        evaluateDividerSessionLatch(state, {
          isActive: false,
          agentId: AGENT_A,
          snapshotPresent: false,
          awaitingSwitchBack: false,
          hydration: 'settled',
          historyPending: false,
          unreadEntryPhase: 'none',
        }).shouldLatch,
      ).toBe(false);

      // Even if startDividerSession runs BEFORE the activation effect on false -> true,
      // state.active !== input.isActive prevents premature latching.
      expect(
        evaluateDividerSessionLatch(state, {
          isActive: true,
          agentId: AGENT_A,
          snapshotPresent: false,
          awaitingSwitchBack: false,
          hydration: 'settled',
          historyPending: false,
          unreadEntryPhase: 'none',
        }).shouldLatch,
      ).toBe(false);

      // Activation runs: first activation of an initially-inactive mount is a remount, not a tab return.
      const activated = activateChatReturnLanding(state, {
        agentId: AGENT_A,
        hasTranscriptContent: true,
        transcriptHydratedOnce: true,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: false,
        hasMountCachedScroll: false,
        dividerSessionInStore: null,
        transcriptDetached: false,
        now: 1000,
      });
      state = activated.state;
      expect(activated.shouldFollowBottom).toBe(false);
      expect(state.active).toBe(true);
      expect(state.hasActivated).toBe(true);
      expect(state.retainedTranscriptAgentId).toBe(AGENT_A);
      expect(state.landing).toMatchObject({
        kind: 'workspace',
        path: 'remount',
        retained: true,
        phase: 'awaiting-gate',
      });
      expect(shouldDeferTranscriptRevealForPanel(state, AGENT_A, true)).toBe(false);

      // Still blocked from latching while awaiting-gate with no snapshot.
      expect(
        evaluateDividerSessionLatch(state, {
          isActive: true,
          agentId: AGENT_A,
          snapshotPresent: false,
          awaitingSwitchBack: false,
          hydration: 'settled',
          historyPending: false,
          unreadEntryPhase: 'none',
        }).shouldLatch,
      ).toBe(false);
    });

    it('preserves the skeleton path when an initially-inactive mount activates for a different agent', () => {
      const { state: mounted } = createChatReturnLandingState({
        isActive: false,
        agentId: AGENT_A,
        transcriptHydratedOnce: true,
        hasTranscriptContent: true,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: false,
        dividerSessionInStore: null,
        cachedScroll: undefined,
      });

      const activated = activateChatReturnLanding(mounted, {
        agentId: AGENT_B,
        hasTranscriptContent: true,
        transcriptHydratedOnce: true,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: false,
        hasMountCachedScroll: false,
        dividerSessionInStore: null,
        transcriptDetached: false,
        now: 1000,
      });

      expect(activated.state.retainedTranscriptAgentId).toBeNull();
      expect(shouldDeferTranscriptRevealForPanel(activated.state, AGENT_B, true)).toBe(true);
      expect(activated.state.landing).toMatchObject({
        kind: 'workspace',
        path: 'remount',
        retained: false,
        phase: 'awaiting-reveal',
      });
    });

    it('classifies first activation with mount cachedScroll as a tab remount', () => {
      const { state: mounted } = createChatReturnLandingState({
        isActive: false,
        agentId: AGENT_A,
        transcriptHydratedOnce: true,
        hasTranscriptContent: true,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: false,
        dividerSessionInStore: { anchorId: null },
        cachedScroll: { scrollTop: 300, shouldFollowBottom: false },
      });

      const activated = activateChatReturnLanding(mounted, {
        agentId: AGENT_A,
        hasTranscriptContent: true,
        transcriptHydratedOnce: true,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: false,
        hasMountCachedScroll: true,
        dividerSessionInStore: { anchorId: null },
        transcriptDetached: false,
        now: 1000,
      });

      expect(activated.shouldFollowBottom).toBeUndefined();
      expect(activated.state.retainedTranscriptAgentId).toBe(AGENT_A);
      expect(activated.state.landing).toMatchObject({
        kind: 'tab',
        path: 'remount',
        retained: false,
        phase: 'awaiting-reveal',
      });
    });
  });

  describe('fast local-daemon snapshots arriving before the first animation frame', () => {
    it('lands directly on the divider and stops initialScrollFrame from falling through to follow-bottom', () => {
      let { state } = mountRetainedWorkspaceRemount();

      // Snapshot arrives directly before switchBackRevealPending is observed as true.
      const latched = evaluateDividerSessionLatch(state, {
        isActive: true,
        agentId: AGENT_A,
        snapshotPresent: true,
        awaitingSwitchBack: false,
        hydration: 'settled',
        historyPending: false,
        unreadEntryPhase: 'none',
      });
      expect(latched.shouldLatch).toBe(true);
      state = latched.state;

      const revealed = stepReturnLandingReveal(state, {
        isActive: true,
        agentId: AGENT_A,
        hasContainer: true,
        hasTranscriptContent: true,
        switchBackRevealPending: false,
        awaitingSwitchBack: false,
        snapshotPresent: true,
        historyPending: false,
        hydration: 'settled',
        dividerSessionInSelector: { anchorId: 'm1' },
        dividerSessionInStore: { anchorId: 'm1' },
      });
      expect(revealed.revealed).toBe(true);
      state = revealed.state;

      // Post-tick landing chooses instant divider scroll and marks divider entry scroll applied.
      const landing = resolveRevealedReturnLanding(state, revealed.landing!.id, {
        newMessagesDividerAnchorId: 'm1',
        showSearch: false,
        transcriptDetached: false,
      });
      expect(landing.action).toBe('scroll-to-divider-instant');
      if (landing.action === 'scroll-to-divider-instant') {
        expect(landing.anchorId).toBe('m1');
      }
      state = landing.state;
      expect(state.dividerEntryScrollApplied).toBe(true);

      // Now onMount's initialScrollFrame fires after reveal: must NOT fall through to follow-bottom.
      expect(
        decideInitialScroll(state, {
          isActive: true,
          hasContainer: true,
          hasTranscriptContent: true,
          transcriptSettledEmpty: false,
          hasCachedScrollRestore: false,
          hasUnreadEntryHold: false,
          hasCachedUnreadAnchor: true,
          transcriptDetached: false,
          newMessagesDividerAnchorId: 'm1',
        }),
      ).toBe('none');

      // Even if the landing ended before initialScrollFrame, dividerEntryScrollApplied still protects it.
      const afterCancel = cancelChatReturnLanding(state);
      expect(
        decideInitialScroll(afterCancel, {
          isActive: true,
          hasContainer: true,
          hasTranscriptContent: true,
          transcriptSettledEmpty: false,
          hasCachedScrollRestore: false,
          hasUnreadEntryHold: false,
          hasCachedUnreadAnchor: false,
          transcriptDetached: false,
          newMessagesDividerAnchorId: null,
        }),
      ).toBe('none');
    });

    it('keeps initialScrollFrame yielded even when a fast retained reveal has not run its post-tick yet', () => {
      let { state } = mountRetainedWorkspaceRemount();

      state = stepReturnLandingReveal(state, {
        isActive: true,
        agentId: AGENT_A,
        hasContainer: true,
        hasTranscriptContent: true,
        switchBackRevealPending: true,
        awaitingSwitchBack: true,
        snapshotPresent: false,
        historyPending: false,
        hydration: 'settled',
        dividerSessionInSelector: null,
        dividerSessionInStore: null,
      }).state;

      state = evaluateDividerSessionLatch(state, {
        isActive: true,
        agentId: AGENT_A,
        snapshotPresent: true,
        awaitingSwitchBack: false,
        hydration: 'settled',
        historyPending: false,
        unreadEntryPhase: 'none',
      }).state;

      state = stepReturnLandingReveal(state, {
        isActive: true,
        agentId: AGENT_A,
        hasContainer: true,
        hasTranscriptContent: true,
        switchBackRevealPending: false,
        awaitingSwitchBack: false,
        snapshotPresent: true,
        historyPending: false,
        hydration: 'settled',
        dividerSessionInSelector: { anchorId: 'm1' },
        dividerSessionInStore: { anchorId: 'm1' },
      }).state;
      expect(state.landing?.phase).toBe('revealed');
      expect(state.dividerEntryScrollApplied).toBe(false);

      // initialScrollFrame fires between reveal and post-tick: still yields!
      expect(
        decideInitialScroll(state, {
          isActive: true,
          hasContainer: true,
          hasTranscriptContent: true,
          transcriptSettledEmpty: false,
          hasCachedScrollRestore: false,
          hasUnreadEntryHold: false,
          hasCachedUnreadAnchor: false,
          transcriptDetached: false,
          newMessagesDividerAnchorId: null,
        }),
      ).toBe('none');
    });
  });

  describe('one-frame throttled store propagation after latching the unread divider', () => {
    it('holds in awaiting-divider-propagation while Redux has the session and the Svelte selector still reads null', () => {
      let { state } = mountRetainedWorkspaceRemount();

      // Gate arms and clears with a fresh snapshot; startDividerSession writes to Redux.
      state = stepReturnLandingReveal(state, {
        isActive: true,
        agentId: AGENT_A,
        hasContainer: true,
        hasTranscriptContent: true,
        switchBackRevealPending: true,
        awaitingSwitchBack: true,
        snapshotPresent: false,
        historyPending: false,
        hydration: 'settled',
        dividerSessionInSelector: null,
        dividerSessionInStore: null,
      }).state;

      state = evaluateDividerSessionLatch(state, {
        isActive: true,
        agentId: AGENT_A,
        snapshotPresent: true,
        awaitingSwitchBack: false,
        hydration: 'settled',
        historyPending: false,
        unreadEntryPhase: 'none',
      }).state;

      // Same tick: Redux store already has `{ anchorId: 'm1' }`, throttled selector is still `null`.
      const waitingForSelector = stepReturnLandingReveal(state, {
        isActive: true,
        agentId: AGENT_A,
        hasContainer: true,
        hasTranscriptContent: true,
        switchBackRevealPending: false,
        awaitingSwitchBack: false,
        snapshotPresent: true,
        historyPending: false,
        hydration: 'settled',
        dividerSessionInSelector: null,
        dividerSessionInStore: { anchorId: 'm1' },
      });
      expect(waitingForSelector.revealed).toBe(false);
      state = waitingForSelector.state;
      expect(state.landing?.phase).toBe('awaiting-divider-propagation');
      expect(isHoldingRetainedWorkspaceReturn(state)).toBe(true);

      // Next animation frame: throttled selector emits `{ anchorId: 'm1' }`.
      const revealed = stepReturnLandingReveal(state, {
        isActive: true,
        agentId: AGENT_A,
        hasContainer: true,
        hasTranscriptContent: true,
        switchBackRevealPending: false,
        awaitingSwitchBack: false,
        snapshotPresent: true,
        historyPending: false,
        hydration: 'settled',
        dividerSessionInSelector: { anchorId: 'm1' },
        dividerSessionInStore: { anchorId: 'm1' },
      });
      expect(revealed.revealed).toBe(true);
      state = revealed.state;

      const resolved = resolveRevealedReturnLanding(state, revealed.landing!.id, {
        newMessagesDividerAnchorId: 'm1',
        showSearch: false,
        transcriptDetached: false,
      });
      expect(resolved.action).toBe('scroll-to-divider-instant');
      if (resolved.action === 'scroll-to-divider-instant') {
        expect(resolved.anchorId).toBe('m1');
      }
    });

    it('holds in awaiting-divider-latch if reveal evaluates before startDividerSession runs', () => {
      let { state } = mountRetainedWorkspaceRemount();

      state = stepReturnLandingReveal(state, {
        isActive: true,
        agentId: AGENT_A,
        hasContainer: true,
        hasTranscriptContent: true,
        switchBackRevealPending: true,
        awaitingSwitchBack: true,
        snapshotPresent: false,
        historyPending: false,
        hydration: 'settled',
        dividerSessionInSelector: null,
        dividerSessionInStore: null,
      }).state;

      // Out-of-order: reveal runs BEFORE startDividerSession has latched.
      const beforeLatch = stepReturnLandingReveal(state, {
        isActive: true,
        agentId: AGENT_A,
        hasContainer: true,
        hasTranscriptContent: true,
        switchBackRevealPending: false,
        awaitingSwitchBack: false,
        snapshotPresent: true,
        historyPending: false,
        hydration: 'settled',
        dividerSessionInSelector: null,
        dividerSessionInStore: null,
      });
      expect(beforeLatch.revealed).toBe(false);
      state = beforeLatch.state;
      expect(state.landing?.phase).toBe('awaiting-divider-latch');
      expect(isHoldingRetainedWorkspaceReturn(state)).toBe(true);

      // Now startDividerSession runs and writes `{ anchorId: 'm1' }` to Redux.
      const latch = evaluateDividerSessionLatch(state, {
        isActive: true,
        agentId: AGENT_A,
        snapshotPresent: true,
        awaitingSwitchBack: false,
        hydration: 'settled',
        historyPending: false,
        unreadEntryPhase: 'none',
      });
      expect(latch.shouldLatch).toBe(true);
      state = latch.state;

      // Still waits 1 frame for the throttled selector, then reveals.
      const waitingPropagation = stepReturnLandingReveal(state, {
        isActive: true,
        agentId: AGENT_A,
        hasContainer: true,
        hasTranscriptContent: true,
        switchBackRevealPending: false,
        awaitingSwitchBack: false,
        snapshotPresent: true,
        historyPending: false,
        hydration: 'settled',
        dividerSessionInSelector: null,
        dividerSessionInStore: { anchorId: 'm1' },
      });
      expect(waitingPropagation.revealed).toBe(false);
      state = waitingPropagation.state;
      expect(state.landing?.phase).toBe('awaiting-divider-propagation');

      const revealed = stepReturnLandingReveal(state, {
        isActive: true,
        agentId: AGENT_A,
        hasContainer: true,
        hasTranscriptContent: true,
        switchBackRevealPending: false,
        awaitingSwitchBack: false,
        snapshotPresent: true,
        historyPending: false,
        hydration: 'settled',
        dividerSessionInSelector: { anchorId: 'm1' },
        dividerSessionInStore: { anchorId: 'm1' },
      });
      expect(revealed.revealed).toBe(true);
    });

    it('latches and reveals a retained remount immediately once a complete snapshot lands even while agents.get hydration is still loading', () => {
      let { state } = mountRetainedWorkspaceRemount();

      state = stepReturnLandingReveal(state, {
        isActive: true,
        agentId: AGENT_A,
        hasContainer: true,
        hasTranscriptContent: true,
        switchBackRevealPending: true,
        awaitingSwitchBack: true,
        snapshotPresent: false,
        historyPending: false,
        hydration: 'loading',
        dividerSessionInSelector: null,
        dividerSessionInStore: null,
      }).state;
      expect(state.landing?.phase).toBe('awaiting-snapshot');

      // Fresh complete snapshot lands before chat-read's parallel agents.get RPC settles.
      const latch = evaluateDividerSessionLatch(state, {
        isActive: true,
        agentId: AGENT_A,
        snapshotPresent: true,
        awaitingSwitchBack: false,
        hydration: 'loading',
        historyPending: false,
        unreadEntryPhase: 'none',
      });
      expect(latch.shouldLatch).toBe(true);
      state = latch.state;

      // No-divider session in store does not wait an extra frame for throttled selector propagation.
      const revealed = stepReturnLandingReveal(state, {
        isActive: true,
        agentId: AGENT_A,
        hasContainer: true,
        hasTranscriptContent: true,
        switchBackRevealPending: false,
        awaitingSwitchBack: false,
        snapshotPresent: true,
        historyPending: false,
        hydration: 'loading',
        dividerSessionInSelector: null,
        dividerSessionInStore: { anchorId: null },
      });
      expect(revealed.revealed).toBe(true);
      expect(revealed.state.landing?.phase).toBe('revealed');
    });

    it('keeps follow-bottom engaged immediately on workspace return when a watched streaming tail suppresses the divider', () => {
      // Remount return while watching a streaming turn.
      const remount = mountRetainedWorkspaceRemount({ suppressDividerOnReturn: true });
      expect(remount.shouldFollowBottom).toBe(true);
      expect(isHoldingRetainedWorkspaceReturn(remount.state)).toBe(false);
      expect(
        decideInitialScroll(remount.state, {
          isActive: true,
          hasContainer: true,
          hasTranscriptContent: true,
          transcriptSettledEmpty: false,
          hasCachedScrollRestore: false,
          hasUnreadEntryHold: false,
          hasCachedUnreadAnchor: true,
          transcriptDetached: false,
          newMessagesDividerAnchorId: null,
        }),
      ).toBe('follow-bottom');
      expect(
        decideNewMessagesScroll(remount.state, {
          isFirstMessage: false,
          shouldFollowBottom: true,
          initialHistoryPending: false,
          hasPendingCachedScrollRestore: false,
          hasUnreadEntryHold: false,
          newMessagesDividerAnchorId: null,
        }),
      ).toMatchObject({ action: 'follow-bottom' });

      // Same-instance return while watching a streaming turn.
      const settled = createChatReturnLandingState({
        isActive: true,
        agentId: AGENT_A,
        transcriptHydratedOnce: true,
        hasTranscriptContent: true,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: true,
        dividerSessionInStore: { anchorId: null },
        cachedScroll: undefined,
      }).state;
      const latched = evaluateDividerSessionLatch(settled, {
        isActive: true,
        agentId: AGENT_A,
        snapshotPresent: true,
        awaitingSwitchBack: false,
        hydration: 'settled',
        historyPending: false,
        unreadEntryPhase: 'none',
      }).state;
      const deactivated = deactivateChatReturnLanding(latched, {
        agentId: AGENT_A,
        hasTranscriptContent: true,
        deferTranscriptReveal: false,
        now: 1000,
        cachedScroll: undefined,
      }).state;
      const reactivated = activateChatReturnLanding(deactivated, {
        agentId: AGENT_A,
        hasTranscriptContent: true,
        transcriptHydratedOnce: true,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: false,
        hasMountCachedScroll: false,
        dividerSessionInStore: null,
        transcriptDetached: false,
        suppressDividerOnReturn: true,
        now: 2000,
      });
      expect(reactivated.shouldFollowBottom).toBe(true);
      expect(isHoldingRetainedWorkspaceReturn(reactivated.state)).toBe(false);
    });
  });

  describe('same-instance deactivation and reactivation', () => {
    function mountSettledPanel(): ChatReturnLandingState {
      let { state } = createChatReturnLandingState({
        isActive: true,
        agentId: AGENT_A,
        transcriptHydratedOnce: true,
        hasTranscriptContent: true,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: true,
        dividerSessionInStore: { anchorId: null },
        cachedScroll: undefined,
      });
      state = evaluateDividerSessionLatch(state, {
        isActive: true,
        agentId: AGENT_A,
        snapshotPresent: true,
        awaitingSwitchBack: false,
        hydration: 'settled',
        historyPending: false,
        unreadEntryPhase: 'none',
      }).state;
      state = markDividerEntryScrollApplied(state);
      return state;
    }

    it('re-arms divider latch and holds follow on a same-instance workspace return', () => {
      let state = mountSettledPanel();

      const deactivated = deactivateChatReturnLanding(state, {
        agentId: AGENT_A,
        hasTranscriptContent: true,
        deferTranscriptReveal: false,
        now: 1000,
        cachedScroll: { scrollTop: 250, shouldFollowBottom: false },
      });
      state = deactivated.state;
      expect(state.retainedTranscriptAgentId).toBe(AGENT_A);
      expect(hasLatchedDividerSessionEnded(state, AGENT_A, null)).toBe(true);

      const reactivated = activateChatReturnLanding(state, {
        agentId: AGENT_A,
        hasTranscriptContent: true,
        transcriptHydratedOnce: true,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: false,
        hasMountCachedScroll: false,
        dividerSessionInStore: null,
        transcriptDetached: false,
        now: 2500,
      });
      state = reactivated.state;
      expect(reactivated.shouldFollowBottom).toBe(false);
      expect(state.latchedDividerSessionAgentId).toBeNull();
      expect(state.dividerEntryScrollApplied).toBe(false);
      expect(state.landing).toMatchObject({
        kind: 'workspace',
        path: 'same-instance',
        retained: true,
        phase: 'awaiting-gate',
        awayMs: 1500,
      });
    });

    it('restores cached scroll position on a same-instance tab return', () => {
      let state = mountSettledPanel();

      state = deactivateChatReturnLanding(state, {
        agentId: AGENT_A,
        hasTranscriptContent: true,
        deferTranscriptReveal: false,
        now: 1000,
        cachedScroll: { scrollTop: 640, shouldFollowBottom: false },
      }).state;

      const reactivated = activateChatReturnLanding(state, {
        agentId: AGENT_A,
        hasTranscriptContent: true,
        transcriptHydratedOnce: true,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: false,
        hasMountCachedScroll: false,
        dividerSessionInStore: { anchorId: null },
        transcriptDetached: false,
        now: 1400,
      });
      state = reactivated.state;
      expect(reactivated.shouldFollowBottom).toBe(false);
      expect(state.latchedDividerSessionAgentId).toBe(AGENT_A);
      expect(state.landing).toMatchObject({
        kind: 'tab',
        path: 'same-instance',
        retained: true,
        phase: 'awaiting-gate',
        restoreTop: 640,
        awayMs: 400,
      });
    });

    it('shows the skeleton when reactivating a same-instance panel for a different agent', () => {
      let state = mountSettledPanel();
      state = deactivateChatReturnLanding(state, {
        agentId: AGENT_A,
        hasTranscriptContent: true,
        deferTranscriptReveal: false,
        now: 1000,
        cachedScroll: undefined,
      }).state;

      const reactivated = activateChatReturnLanding(state, {
        agentId: AGENT_B,
        hasTranscriptContent: true,
        transcriptHydratedOnce: true,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: false,
        hasMountCachedScroll: false,
        dividerSessionInStore: null,
        transcriptDetached: false,
        now: 1500,
      });
      expect(shouldDeferTranscriptRevealForPanel(reactivated.state, AGENT_B, true)).toBe(true);
      expect(reactivated.state.landing?.retained).toBe(false);
    });

    it('does not retain transcript if deactivated while the skeleton was visible', () => {
      const state = mountSettledPanel();
      const deactivated = deactivateChatReturnLanding(state, {
        agentId: AGENT_A,
        hasTranscriptContent: true,
        deferTranscriptReveal: true,
        now: 1000,
        cachedScroll: undefined,
      }).state;
      expect(deactivated.retainedTranscriptAgentId).toBeNull();
    });
  });

  describe('user input, breadcrumbs, and scroll ownership helpers', () => {
    it('cancels post-tick landing and stops the safety net when the user scrolls', () => {
      let { state } = mountRetainedWorkspaceRemount();
      state = evaluateDividerSessionLatch(state, {
        isActive: true,
        agentId: AGENT_A,
        snapshotPresent: true,
        awaitingSwitchBack: false,
        hydration: 'settled',
        historyPending: false,
        unreadEntryPhase: 'none',
      }).state;
      const revealed = stepReturnLandingReveal(state, {
        isActive: true,
        agentId: AGENT_A,
        hasContainer: true,
        hasTranscriptContent: true,
        switchBackRevealPending: false,
        awaitingSwitchBack: false,
        snapshotPresent: true,
        historyPending: false,
        hydration: 'settled',
        dividerSessionInSelector: { anchorId: 'm1' },
        dividerSessionInStore: { anchorId: 'm1' },
      });
      state = revealed.state;
      expect(isReturnLandingActive(state, revealed.landing!.id)).toBe(true);

      state = recordReturnLandingUserInput(state, { initialHistoryPending: true });
      expect(state.dividerEntryScrollApplied).toBe(true);
      expect(isReturnLandingActive(state, revealed.landing!.id)).toBe(false);
      expect(
        resolveRevealedReturnLanding(state, revealed.landing!.id, {
          newMessagesDividerAnchorId: 'm1',
          showSearch: false,
          transcriptDetached: false,
        }).action,
      ).toBe('none');
    });

    it('suppresses evaluateDividerEntryScroll after user scrolls during a retained workspace hold', () => {
      let { state } = mountRetainedWorkspaceRemount();
      expect(isHoldingRetainedWorkspaceReturn(state)).toBe(true);

      // User scrolls (e.g., to bottom / presses End) while the switch-back snapshot is still in flight.
      state = recordReturnLandingUserInput(state, { initialHistoryPending: false });
      expect(state.dividerEntryScrollApplied).toBe(true);

      // Snapshot arrives, latches a divider anchor, and reveals.
      state = evaluateDividerSessionLatch(state, {
        isActive: true,
        agentId: AGENT_A,
        snapshotPresent: true,
        awaitingSwitchBack: false,
        hydration: 'settled',
        historyPending: false,
        unreadEntryPhase: 'none',
      }).state;
      const revealed = stepReturnLandingReveal(state, {
        isActive: true,
        agentId: AGENT_A,
        hasContainer: true,
        hasTranscriptContent: true,
        switchBackRevealPending: false,
        awaitingSwitchBack: false,
        snapshotPresent: true,
        historyPending: false,
        hydration: 'settled',
        dividerSessionInSelector: { anchorId: 'm1' },
        dividerSessionInStore: { anchorId: 'm1' },
      });
      expect(revealed.revealed).toBe(true);
      state = revealed.state;

      // Neither post-tick landing nor the one-shot divider entry scroll may yank the user back up.
      expect(
        resolveRevealedReturnLanding(state, revealed.landing!.id, {
          newMessagesDividerAnchorId: 'm1',
          showSearch: false,
          transcriptDetached: false,
        }).action,
      ).toBe('none');
      expect(
        evaluateDividerEntryScroll(state, {
          initialHistoryComplete: true,
          anchorId: 'm1',
          hasCachedScrollRestore: false,
          shouldFollowBottom: true,
          showSearch: false,
        }).shouldScroll,
      ).toBe(false);
    });

    it('caps breadcrumbs at two per landing and handles empty/hydrating initial scroll', () => {
      let { state } = mountRetainedWorkspaceRemount();
      const id = state.landing!.id;
      const b1 = consumeReturnLandingBreadcrumb(state, id);
      const b2 = consumeReturnLandingBreadcrumb(b1.state, id);
      const b3 = consumeReturnLandingBreadcrumb(b2.state, id);
      expect(b1.shouldRecord).toBe(true);
      expect(b2.shouldRecord).toBe(true);
      expect(b3.shouldRecord).toBe(false);

      const fresh = createChatReturnLandingState({
        isActive: true,
        agentId: AGENT_A,
        transcriptHydratedOnce: false,
        hasTranscriptContent: false,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: false,
        dividerSessionInStore: null,
        cachedScroll: undefined,
      }).state;

      expect(
        decideInitialScroll(fresh, {
          isActive: true,
          hasContainer: true,
          hasTranscriptContent: false,
          transcriptSettledEmpty: false,
          hasCachedScrollRestore: false,
          hasUnreadEntryHold: false,
          hasCachedUnreadAnchor: false,
          transcriptDetached: false,
          newMessagesDividerAnchorId: null,
        }),
      ).toBe('none');
      expect(
        decideInitialScroll(fresh, {
          isActive: true,
          hasContainer: true,
          hasTranscriptContent: false,
          transcriptSettledEmpty: true,
          hasCachedScrollRestore: false,
          hasUnreadEntryHold: false,
          hasCachedUnreadAnchor: false,
          transcriptDetached: false,
          newMessagesDividerAnchorId: null,
        }),
      ).toBe('empty-top');
    });

    it('routes first-message arrival to cached restore, divider scroll, or follow-bottom', () => {
      const { state: fresh } = createChatReturnLandingState({
        isActive: true,
        agentId: AGENT_A,
        transcriptHydratedOnce: false,
        hasTranscriptContent: false,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: false,
        dividerSessionInStore: null,
        cachedScroll: undefined,
      });

      expect(
        decideNewMessagesScroll(fresh, {
          isFirstMessage: true,
          shouldFollowBottom: false,
          initialHistoryPending: false,
          hasPendingCachedScrollRestore: true,
          hasUnreadEntryHold: false,
          newMessagesDividerAnchorId: 'm1',
        }).action,
      ).toBe('restore-cached');

      const dividerScroll = decideNewMessagesScroll(fresh, {
        isFirstMessage: true,
        shouldFollowBottom: true,
        initialHistoryPending: false,
        hasPendingCachedScrollRestore: false,
        hasUnreadEntryHold: false,
        newMessagesDividerAnchorId: 'm1',
      });
      expect(dividerScroll.action).toBe('scroll-to-divider');
      expect(dividerScroll.state.dividerEntryScrollApplied).toBe(true);

      const follow = decideNewMessagesScroll(fresh, {
        isFirstMessage: true,
        shouldFollowBottom: false,
        initialHistoryPending: false,
        hasPendingCachedScrollRestore: false,
        hasUnreadEntryHold: false,
        newMessagesDividerAnchorId: null,
      });
      expect(follow).toMatchObject({ action: 'follow-bottom', enableFollow: true });

      expect(
        decideNewMessagesScroll(fresh, {
          isFirstMessage: true,
          shouldFollowBottom: true,
          initialHistoryPending: false,
          hasPendingCachedScrollRestore: false,
          hasUnreadEntryHold: true,
          newMessagesDividerAnchorId: null,
        }).action,
      ).toBe('suppress');
    });

    it('syncs captured tab-return scrollTop when deferred spacer compensation finishes on reactivation', () => {
      const { state: initial } = createChatReturnLandingState({
        isActive: true,
        agentId: AGENT_A,
        transcriptHydratedOnce: false,
        hasTranscriptContent: true,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: true,
        dividerSessionInStore: { anchorId: null },
        cachedScroll: undefined,
      });
      const deactivated = deactivateChatReturnLanding(initial, {
        agentId: AGENT_A,
        hasTranscriptContent: true,
        deferTranscriptReveal: false,
        now: 1000,
        cachedScroll: { scrollTop: 600, shouldFollowBottom: false },
      }).state;

      // Case 1: compensation runs before activateChatReturnLanding.
      const syncedBeforeActivate = syncReturnLandingScrollTop(deactivated, 58_584);
      const activatedAfterSync = activateChatReturnLanding(syncedBeforeActivate, {
        agentId: AGENT_A,
        hasTranscriptContent: true,
        transcriptHydratedOnce: true,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: false,
        hasMountCachedScroll: false,
        dividerSessionInStore: { anchorId: null },
        transcriptDetached: false,
        now: 1200,
      }).state;
      expect(activatedAfterSync.landing?.restoreTop).toBe(58_584);

      // Case 2: compensation runs after activateChatReturnLanding (e.g. deferred until layout).
      const activatedBeforeSync = activateChatReturnLanding(deactivated, {
        agentId: AGENT_A,
        hasTranscriptContent: true,
        transcriptHydratedOnce: true,
        awaitingSwitchBackSnapshot: false,
        snapshotPresent: false,
        hasMountCachedScroll: false,
        dividerSessionInStore: { anchorId: null },
        transcriptDetached: false,
        now: 1200,
      }).state;
      expect(activatedBeforeSync.landing?.restoreTop).toBe(600);
      const syncedAfterActivate = syncReturnLandingScrollTop(activatedBeforeSync, 58_584);
      expect(syncedAfterActivate.landing?.restoreTop).toBe(58_584);

      // Case 3: following-bottom or workspace returns are untouched.
      const followingDeactivated = deactivateChatReturnLanding(initial, {
        agentId: AGENT_A,
        hasTranscriptContent: true,
        deferTranscriptReveal: false,
        now: 1000,
        cachedScroll: { scrollTop: 1622, shouldFollowBottom: true },
      }).state;
      expect(syncReturnLandingScrollTop(followingDeactivated, 59_606)).toBe(followingDeactivated);
    });
  });
});
