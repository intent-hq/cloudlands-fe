/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { flushSync, tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { resetScaffold } from './mocks/chat-panel-render-scaffold';
import {
  transientUiReducer,
  initialState as initialTransientUi,
  setComposerContextItems,
} from '$store/renderer/slices/transient-ui/transient-ui-slice';
import { selectComposerContextItems } from '$store/renderer/slices/transient-ui/transient-ui-selectors';
import { WorkspaceStatus, type Workspace } from '$shared/types';
import { KeyboardShortcutManager } from '$lib/utils/keyboardShortcuts';
import { registerGlobalSearchShortcuts } from '$lib/utils/global-search-shortcuts';
import { resolveShortcut } from '$lib/utils/shortcut-bindings';
import { initialState as initialChatDrafts } from '$store/renderer/slices/chat-drafts/chat-drafts-slice';
import { initialState as initialQuestionUi } from '$store/renderer/slices/question-ui/question-ui-slice';
import {
  createChatDraftStoreDriver,
  type ChatDraftStoreDriver,
} from './mocks/chat-draft-store-driver';
import {
  animateScrollTo as animateScrollToUtil,
  followToBottom as scrollToBottomUtil,
} from '$lib/utils/smartScroll';

import { createAdmittedLegacyPrincipal } from '../../../../test/fixtures/admitted-legacy-principal';
import {
  workspaceReducer,
  setWorkspaceEntity,
} from '$store/renderer/slices/workspace/workspace-slice';
import { pendingSubmissionsReducer } from '$store/renderer/slices/pending-submissions/pending-submissions-slice';
let draftDriver: ChatDraftStoreDriver | undefined;
const mocks = vi.hoisted(() => {
  let activeReadableSubscriptions = 0;
  const mutableReadable = <T>(initial: T) => {
    let value = initial;
    const subscribers = new Set<(current: T) => void>();
    return {
      subscribe(run: (current: T) => void) {
        subscribers.add(run);
        activeReadableSubscriptions += 1;
        run(value);
        let subscribed = true;
        return () => {
          if (!subscribed) return;
          subscribed = false;
          subscribers.delete(run);
          activeReadableSubscriptions -= 1;
        };
      },
      set(next: T) {
        value = next;
        for (const subscriber of subscribers) subscriber(value);
      },
      get() {
        return value;
      },
    };
  };
  const readable = <T>(value: T) => ({
    subscribe(run: (current: T) => void) {
      activeReadableSubscriptions += 1;
      run(value);
      let subscribed = true;
      return () => {
        if (!subscribed) return;
        subscribed = false;
        activeReadableSubscriptions -= 1;
      };
    },
  });
  const selector = <T>(value: T) => Object.assign(() => readable(value), { select: () => value });
  return {
    specialistChange: null as null | ((id: string | null) => void),
    dispatch: vi.fn(),
    draftGet: vi.fn(),
    draftSet: vi.fn(),
    draftClear: vi.fn(),
    listUserMessages: vi.fn(),
    invoke: vi.fn().mockResolvedValue(null),
    listenSync: vi.fn(),
    ipcListenerCleanups: [] as Array<ReturnType<typeof vi.fn>>,
    chatDrafts: {} as Record<string, string>,
    transientUi: { byWorkspaceId: {} } as unknown,
    deferComposerEmits: false,
    resizeObserve: vi.fn(),
    resizeDisconnect: vi.fn(),
    resizeConstructor: vi.fn(),
    agentMessages: mutableReadable<unknown[]>([]),
    agentHistoryMessages: mutableReadable<unknown[]>([]),
    agentSession: mutableReadable<unknown>(null),
    agentSessionIsStreaming: mutableReadable(false),
    collapseToolRuns: mutableReadable(false),
    collapseIntermediateOutput: mutableReadable(false),
    pendingProposalRecovery: mutableReadable<
      | Record<
          string,
          {
            status: 'loading' | 'found' | 'not-found' | 'error';
            proposals?: Array<{ proposalId: string; proposal: unknown }>;
          }
        >
      | undefined
    >(undefined),
    chatError: mutableReadable<string | null>(null),
    chatQuotaExceeded: mutableReadable<{ providerId: string } | null>(null),
    userMessageIndexUi: mutableReadable<
      | {
          id: string;
          requestId: string;
          agentId: string;
          epoch: number;
          status: 'pending' | 'succeeded' | 'failed' | 'cancelled';
          result?: { ok: true; items: unknown[]; total: number };
        }
      | undefined
    >(undefined),
    questionUiConsumer: mutableReadable<
      | {
          storageKey: string;
          draft: { idx: number; answers: Array<{ sel: number[]; text: string; skipped: boolean }> };
        }
      | undefined
    >(undefined),
    // Store state served by the app-store mock; tests seed real slice state
    // here when a code path reads the store directly through `select`.
    storeState: {} as unknown,
    failureCorrelation: mutableReadable<
      { turnCorrelation?: string; turnIdCorrelation?: string } | undefined
    >(undefined),
    reportStreamLifecycle: vi.fn(),
    animateScrollTo: vi.fn(),
    awaitingSwitchBackSnapshot: mutableReadable(false),
    initialHistory: mutableReadable<
      { target: number; received: number; complete: boolean } | undefined
    >(undefined),
    initialHistoryPending: mutableReadable(false),
    transcriptHydration: mutableReadable('settled'),
    transcriptHydratedOnce: mutableReadable(true),
    transcriptSnapshotMeta: mutableReadable<
      { seq: number; truncated: boolean; totalMessages: number; resumed?: boolean } | undefined
    >(undefined),
    fetchingOlderHistory: mutableReadable(false),
    fetchingHistorySeek: mutableReadable(false),
    pendingBrowserCaptures: mutableReadable<unknown[]>([]),
    focusedActiveTab: { type: 'agent', agentId: 'agent-a' } as
      { type: string; agentId?: string } | undefined,
    animateMessageSend: vi.fn(),
    createMessageSendLaunchBubble: vi.fn(),
    pendingQuestions: null as { messageId: string; questions: unknown[] } | null,
    agentSubscriptionUIEntries: {} as Record<string, unknown>,
    // Latched divider viewing session (Redux, mutated by tests): non-null
    // while the session is live; null after a stop-looking boundary's
    // endDividerSession.
    dividerSessionSubscribers: new Set<(value: { anchorId: string | null } | null) => void>(),
    _dividerSessionValue: { anchorId: null } as { anchorId: string | null } | null,
    get dividerSessionValue() {
      return this._dividerSessionValue;
    },
    set dividerSessionValue(value: { anchorId: string | null } | null) {
      this._dividerSessionValue = value;
      for (const subscriber of this.dividerSessionSubscribers) subscriber(value);
    },
    prefersReducedMotion: false,
    activeReadableSubscriptions: () => activeReadableSubscriptions,
    followBottomOptions: null as {
      enabled?: boolean;
      follow: boolean;
      onFollowChange?: (follow: boolean) => void;
    } | null,
    pinnedPromptOptions: null as {
      enabled: boolean;
      onChange: (prompt: { id: string; message: unknown } | null) => void;
    } | null,
    seekConversationToMessage: vi.fn(),
    selector,
  };
});

vi.mock('$lib/utils/stream-lifecycle-telemetry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/stream-lifecycle-telemetry')>()),
  reportStreamLifecycle: mocks.reportStreamLifecycle,
}));

vi.mock('$store/renderer/store', async () => {
  const [{ createAppStoreMockModule }, { chatPanelSliceState }] = await Promise.all([
    import('$store/renderer/utils/test-helpers/store-mock'),
    import('./mocks/chat-panel-render-scaffold'),
  ]);
  // Shallow-dedup emits like the production selector stream, so a test that
  // toggles store state proves the component anchors on the right selector.
  return createAppStoreMockModule({
    state: () => ({
      ...chatPanelSliceState(),
      git: { byWorkspaceId: {} },
      ...(mocks.storeState as Record<string, unknown>),
      agentSubscriptionUI: { entries: mocks.agentSubscriptionUIEntries },
      chatDrafts: draftDriver?.state ?? initialChatDrafts,
      questionUi: initialQuestionUi,
      transientUi: mocks.transientUi,
    }),
    dispatch: mocks.dispatch,
    dedupeEmits: true,
  });
});
vi.mock('$lib/client', () => ({
  appClient: {
    drafts: { get: mocks.draftGet, set: mocks.draftSet, clear: mocks.draftClear },
    agents: { retry: vi.fn(), listUserMessages: mocks.listUserMessages },
  },
}));
vi.mock('$store/renderer/slices/agent-session/agent-session-selectors', async (importOriginal) => ({
  ...(await (
    await import('./mocks/chat-panel-render-scaffold')
  ).agentSessionSelectors(importOriginal)),
  selectAgentAttentionRequest: mocks.selector(null),
  selectAgentSession: Object.assign(() => mocks.agentSession, { select: () => null }),
  selectAgentSessionsById: mocks.selector({}),
  selectAgentSessionIsStreaming: Object.assign(() => mocks.agentSessionIsStreaming, {
    select: () => false,
  }),
  selectAgentMessages: Object.assign(() => mocks.agentMessages, { select: () => [] }),
  selectAgentHistoryMessages: Object.assign(() => mocks.agentHistoryMessages, {
    select: () => mocks.agentHistoryMessages.get(),
  }),
}));
vi.mock('$store/renderer/slices/agent-queue/agent-queue-selectors', async (importOriginal) =>
  (await import('./mocks/chat-panel-render-scaffold')).agentQueueSelectors(importOriginal),
);
vi.mock(
  '$store/renderer/slices/task-agent-associations/task-agent-associations-selectors',
  async (importOriginal) =>
    (await import('./mocks/chat-panel-render-scaffold')).withRealSelectors(importOriginal, {
      selectTasksForAgent: mocks.selector([]),
    }),
);
vi.mock(
  '$store/renderer/slices/workspace-tasks/workspace-tasks-selectors',
  async (importOriginal) =>
    (await import('./mocks/chat-panel-render-scaffold')).withRealSelectors(importOriginal, {
      selectWorkspaceTasks: mocks.selector([]),
      selectWorkspaceTasksInitialized: mocks.selector(false),
    }),
);
// These lifecycle cases exercise individual transcript rows and ordinal spacers.
// Keep their full-transcript mode explicit as condensed view is now the default.
vi.mock(
  '$store/renderer/slices/user-preferences/user-preferences-selectors',
  async (importOriginal) =>
    (await import('./mocks/chat-panel-render-scaffold')).withRealSelectors(importOriginal, {
      selectCollapseToolRuns: Object.assign(() => mocks.collapseToolRuns, {
        select: () => mocks.collapseToolRuns.get(),
      }),
      selectCondensedConversation: Object.assign(() => mocks.collapseIntermediateOutput, {
        select: () => mocks.collapseIntermediateOutput.get(),
      }),
    }),
);
vi.mock('$store/renderer/slices/chat-state/chat-state-selectors', async (importOriginal) => ({
  ...(await (
    await import('./mocks/chat-panel-render-scaffold')
  ).chatStateSelectors(importOriginal)),
  selectChatAgentState: mocks.selector({
    scrollbackOlderBlocked: false,
    scrollbackGapBlocked: false,
    scrollbackDiscardEpoch: 0,
    get fetchingOlderHistory() {
      return mocks.fetchingOlderHistory.get();
    },
    fetchingGapFill: false,
  }),
  selectAwaitingSwitchBackSnapshot: Object.assign(() => mocks.awaitingSwitchBackSnapshot, {
    select: () => false,
  }),
  selectChatError: Object.assign(() => mocks.chatError, { select: () => null }),
  selectChatFailureCorrelation: Object.assign(() => mocks.failureCorrelation, {
    select: () => undefined,
  }),
  selectChatIsStalled: mocks.selector(false),
  selectChatQuotaExceeded: Object.assign(() => mocks.chatQuotaExceeded, { select: () => null }),
  selectFetchingHistorySeek: Object.assign(() => mocks.fetchingHistorySeek, {
    select: () => false,
  }),
  selectFetchingOlderHistory: Object.assign(() => mocks.fetchingOlderHistory, {
    select: () => false,
  }),
  selectPendingProposalRecovery: () => mocks.pendingProposalRecovery,
  selectTranscriptHydration: Object.assign(() => mocks.transcriptHydration, {
    select: () => 'settled',
  }),
  selectInitialChatHistory: () => mocks.initialHistory,
  selectInitialChatHistoryPending: () => mocks.initialHistoryPending,
  selectTranscriptHydratedOnce: Object.assign(() => mocks.transcriptHydratedOnce, {
    select: () => true,
  }),
  selectTranscriptSnapshotMeta: Object.assign(() => mocks.transcriptSnapshotMeta, {
    select: () => undefined,
  }),
}));
vi.mock('$store/renderer/slices/chat-panel-ui/chat-panel-ui-selectors', async (importOriginal) =>
  (await import('./mocks/chat-panel-render-scaffold')).withRealSelectors(importOriginal, {
    selectUserMessageIndexUi: Object.assign(() => mocks.userMessageIndexUi, {
      select: () => mocks.userMessageIndexUi.get(),
    }),
    selectRetryAgentUi: mocks.selector(undefined),
  }),
);
vi.mock('$store/renderer/slices/question-ui/question-ui-selectors', async (importOriginal) =>
  (await import('./mocks/chat-panel-render-scaffold')).withRealSelectors(importOriginal, {
    selectQuestionUiConsumer: Object.assign(() => mocks.questionUiConsumer, {
      select: () => mocks.questionUiConsumer.get(),
    }),
  }),
);
vi.mock('$store/renderer/slices/permission/permission-selectors', async (importOriginal) =>
  (await import('./mocks/chat-panel-render-scaffold')).withRealSelectors(importOriginal, {
    selectPermissionRequests: mocks.selector([]),
  }),
);
vi.mock(
  '$store/renderer/slices/unread-tracking/unread-tracking-selectors',
  async (importOriginal) => ({
    ...(await (
      await import('./mocks/chat-panel-render-scaffold')
    ).unreadTrackingSelectors(importOriginal)),
    selectDividerSession: Object.assign(
      () => ({
        subscribe(run: (value: unknown) => void) {
          mocks.dividerSessionSubscribers.add(run);
          run(mocks.dividerSessionValue);
          return () => {
            mocks.dividerSessionSubscribers.delete(run);
          };
        },
      }),
      { select: () => mocks.dividerSessionValue },
    ),
  }),
);
vi.mock('$store/renderer/slices/panel-layout/panel-layout-selectors', async (importOriginal) =>
  (await import('./mocks/chat-panel-render-scaffold')).withRealSelectors(importOriginal, {
    selectActiveTab: { select: () => mocks.focusedActiveTab },
    selectAllTabs: mocks.selector([]),
    selectPanels: mocks.selector({}),
    selectHiddenTabs: mocks.selector([]),
  }),
);
vi.mock('$store/renderer/slices/browser/browser-selectors', async (importOriginal) =>
  (await import('./mocks/chat-panel-render-scaffold')).withRealSelectors(importOriginal, {
    selectPendingBrowserElementCaptures: () => mocks.pendingBrowserCaptures,
  }),
);
vi.mock(
  '$store/renderer/slices/multi-panel-context/multi-panel-context-selectors',
  async (importOriginal) =>
    (await import('./mocks/chat-panel-render-scaffold')).withRealSelectors(importOriginal, {
      selectCheckedPanels: mocks.selector([]),
      selectPanels: mocks.selector([]),
      selectCheckedSelections: mocks.selector([]),
    }),
);
vi.mock(
  '$store/renderer/slices/workspace-navigation/workspace-navigation-selectors',
  async (importOriginal) =>
    (await import('./mocks/chat-panel-render-scaffold')).withRealSelectors(importOriginal, {
      selectWorkspaceNavigationMainPanel: mocks.selector({ type: 'empty' }),
    }),
);
vi.mock('$store/renderer/slices/presence/presence-selectors', async (importOriginal) =>
  (await import('./mocks/chat-panel-render-scaffold')).withRealSelectors(importOriginal, {
    selectAgentTypingPeople: mocks.selector([]),
    selectPresenceOwnPrincipalId: mocks.selector(null),
  }),
);
vi.mock('$store/renderer/slices/transient-ui/transient-ui-selectors', async (importOriginal) =>
  (await import('./mocks/chat-panel-render-scaffold')).withRealSelectors(importOriginal, {
    selectChatDraft: {
      select: (_state: unknown, workspaceId: string, agentId: string) =>
        mocks.chatDrafts[`${workspaceId}::${agentId}`] ?? '',
    },
  }),
);
vi.mock('$features/layout/panel-layout-adapter', () => ({
  getPanelLayoutManager: () => ({ getPanelIds: () => [], getPanel: () => null }),
}));
vi.mock('$lib/utils/smartScroll', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/smartScroll')>()),
  animateScrollTo: mocks.animateScrollTo,
  followToBottom: vi.fn(),
  followBottom: (
    node: HTMLElement,
    initial: {
      follow: boolean;
      threshold?: number;
      onFollowChange?: (follow: boolean) => void;
      onScrollStateChange?: (state: {
        distanceFromBottom: number;
        isAtBottom: boolean;
        isFollowing: boolean;
      }) => void;
    },
  ) => {
    let options = initial;
    mocks.followBottomOptions = options;
    const report = () => {
      const distance = Math.max(0, node.scrollHeight - node.clientHeight - node.scrollTop);
      options.onScrollStateChange?.({
        distanceFromBottom: distance,
        isAtBottom: distance <= (options.threshold ?? 100),
        isFollowing: options.follow,
      });
    };
    let listening = false;
    const sync = () => {
      if (options.enabled === false && listening) {
        node.removeEventListener('scroll', report);
        listening = false;
      } else if (options.enabled !== false && !listening) {
        node.addEventListener('scroll', report);
        listening = true;
        report();
      }
    };
    sync();
    return {
      update: (next: typeof initial) => {
        options = next;
        mocks.followBottomOptions = next;
        sync();
        if (listening) report();
      },
      destroy: () => node.removeEventListener('scroll', report),
    };
  },
  scrollToBottom: vi.fn(),
  hasActiveFollowBottomMutation: vi.fn(() => false),
}));
// Pass-through wrapper around the real tracker that additionally captures the
// options so tests can drive `onChange` (set a pinned prompt) directly.
vi.mock('../pinned-prompt', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../pinned-prompt')>();
  return {
    ...actual,
    trackPinnedPrompt: (
      container: HTMLElement,
      options: NonNullable<typeof mocks.pinnedPromptOptions>,
    ) => {
      mocks.pinnedPromptOptions = options;
      const real = actual.trackPinnedPrompt(container, options);
      return {
        update: (next: NonNullable<typeof mocks.pinnedPromptOptions>) => {
          mocks.pinnedPromptOptions = next;
          real.update(next);
        },
        destroy: real.destroy,
      };
    },
  };
});
vi.mock('../message-send-transition', () => ({
  captureMessageSendOrigin: () => ({ left: 0, top: 600, width: 320, borderRadius: '8px' }),
  createMessageSendLaunchBubble: mocks.createMessageSendLaunchBubble,
  animateMessageSend: mocks.animateMessageSend,
  dismissMessageSendLaunchBubble: (bubble: HTMLElement | null) => {
    bubble?.remove();
    return Promise.resolve();
  },
  MESSAGE_SEND_MATCH_TIMEOUT_MS: 3000,
  MESSAGE_SEND_TRANSITION_MAX_SETTLE_MS: 600,
}));
vi.mock('$lib/utils/client-logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/client-logger')>()),
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('$lib/electron-bridge', () => ({
  invoke: mocks.invoke,
  listenSync: mocks.listenSync,
}));
vi.mock('$lib/utils/workspace-navigation', () => ({ navigateToTask: vi.fn() }));
vi.mock('$lib/utils/open-message', () => ({
  seekConversationToMessage: mocks.seekConversationToMessage,
}));
// Capture the callback wired by the mounted panel while retaining the real picker.
vi.mock('../RegularAgentWelcome.svelte', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../RegularAgentWelcome.svelte')>();
  return {
    ...actual,
    default: (...args: Parameters<typeof actual.default>) => {
      mocks.specialistChange = args[1].onSpecialistChange ?? null;
      return actual.default(...args);
    },
  };
});
vi.mock('../input/SimpleRichInput.svelte', async () => ({
  default: (await import('./mocks/MockSimpleRichInput.svelte')).default,
}));
vi.mock('../ChatMessage.svelte', async () => ({
  default: (await import('./mocks/SlotOnly.svelte')).default,
}));
vi.mock('../AgentSubscriptions.svelte', async () => ({
  default: (await import('./mocks/MockAgentSubscriptions.svelte')).default,
}));
vi.mock('../AttentionRequestBanner.svelte', async () => ({
  default: (await import('./mocks/SlotOnly.svelte')).default,
}));
vi.mock('../AuroraBackground.svelte', async () => ({
  default: (await import('./mocks/SlotOnly.svelte')).default,
}));
vi.mock('../BackgroundHooksRow.svelte', async () => ({
  default: (await import('./mocks/SlotOnly.svelte')).default,
}));
vi.mock('../MonitoredPrsRow.svelte', async () => ({
  default: (await import('./mocks/SlotOnly.svelte')).default,
}));
vi.mock('../questions/QuestionWizard.svelte', async () => ({
  default: (await import('./mocks/QuestionWizardCapture.svelte')).default,
}));
vi.mock('../ChatMessage.svelte', async () => ({
  default: (await import('./mocks/MockChatMessage.svelte')).default,
}));
vi.mock('../questions/wizard-gate', () => ({
  deriveMarkedQuestionRecoveryState: () => null,
  deriveWizardPendingQuestions: () => mocks.pendingQuestions,
}));
vi.mock('svelte-fa', async () => ({
  default: (await import('./mocks/SlotOnly.svelte')).default,
}));

import ChatPanel from '../ChatPanel.svelte';
import RetainedChatPanelOwnershipHarness from './RetainedChatPanelOwnershipHarness.svelte';
import { clearDraftCacheForTests, setCachedDraft } from '../chat-draft-cache';
import {
  clearCachedChatScroll,
  clearChatScrollCacheForTests,
  getCachedChatScroll,
  setCachedChatScroll,
} from '../chat-scroll-cache';
import { SCROLL_BUTTON_SHOW_SETTLE_MS } from '../scroll-bottom-button-visibility';
import {
  classifyChatReturn,
  decideReturnCorrection,
  resolveTabReturnRestore,
  scheduleReturnSafetyNet,
  shouldRecordReturnBreadcrumb,
  type ReturnViewportProbe,
} from '../chat-return-landing';
import {
  chatInterestLeaseCount,
  clearAllChatInterestLeases,
} from '$features/agent/utils/chat-interest-leases';
import type { StoreState } from '$store/renderer/types';
import type { ProviderStatus } from '$store/renderer/slices/agent-availability/agent-availability-types';
import { initialState as modelInitialState } from '$store/renderer/slices/model/model-slice';
import { store as appStore } from '$store/renderer/store';
import {
  initialState as providerCatalogInitialState,
  providerCatalogLoaded,
  workspaceCatalogReceived,
  providerCatalogReducer,
} from '$store/renderer/slices/provider-catalog/provider-catalog-slice';
import { MOCK_PROVIDER_CATALOG } from '../../../../test/fixtures/provider-catalog.fixture';
import {
  immediateMountStageScheduler,
  setMountStageScheduler,
} from '$lib/utils/staged-mount.svelte';

type Frame = { id: number; callback: FrameRequestCallback };
let frames: Frame[];
let nextFrameId: number;

class OwnershipResizeObserver {
  static live = new Set<OwnershipResizeObserver>();

  constructor(callback: ResizeObserverCallback) {
    OwnershipResizeObserver.live.add(this);
    mocks.resizeConstructor(callback);
  }

  observe = mocks.resizeObserve;
  unobserve = vi.fn();
  disconnect = vi.fn(() => {
    OwnershipResizeObserver.live.delete(this);
    mocks.resizeDisconnect();
  });
}

class OwnershipIntersectionObserver {
  static live = new Set<OwnershipIntersectionObserver>();
  observed = new Set<Element>();

  constructor(_callback: IntersectionObserverCallback) {
    OwnershipIntersectionObserver.live.add(this);
  }

  observe(element: Element) {
    this.observed.add(element);
  }

  unobserve(element: Element) {
    this.observed.delete(element);
  }

  disconnect() {
    this.observed.clear();
    OwnershipIntersectionObserver.live.delete(this);
  }
}

function trackChatWindowListeners() {
  const eventTypes = new Set([
    'editor:selection-change',
    'navigate-message',
    'agent:scroll-to-turn',
    'agent:scroll-to-activity',
    'agent:scroll-to-subscription',
    'chat:open-message',
    'panel:focus-content',
    'chat:resend-message',
  ]);
  const registrations: Array<{
    type: string;
    listener: EventListenerOrEventListenerObject;
    capture: boolean;
  }> = [];
  const originalAdd = window.addEventListener.bind(window);
  const originalRemove = window.removeEventListener.bind(window);
  const addSpy = vi.spyOn(window, 'addEventListener').mockImplementation(((
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ) => {
    if (eventTypes.has(type)) {
      const capture = typeof options === 'boolean' ? options : (options?.capture ?? false);
      if (
        !registrations.some(
          (entry) =>
            entry.type === type && entry.listener === listener && entry.capture === capture,
        )
      ) {
        registrations.push({ type, listener, capture });
      }
    }
    originalAdd(type, listener, options);
  }) as typeof window.addEventListener);
  const removeSpy = vi.spyOn(window, 'removeEventListener').mockImplementation(((
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ) => {
    if (eventTypes.has(type)) {
      const capture = typeof options === 'boolean' ? options : (options?.capture ?? false);
      const index = registrations.findIndex(
        (entry) => entry.type === type && entry.listener === listener && entry.capture === capture,
      );
      if (index >= 0) registrations.splice(index, 1);
    }
    originalRemove(type, listener, options);
  }) as typeof window.removeEventListener);
  return {
    count: () => registrations.length,
    restore: () => {
      addSpy.mockRestore();
      removeSpy.mockRestore();
    },
  };
}

class MockChatIntersectionObserver {
  static instances: MockChatIntersectionObserver[] = [];
  callback: IntersectionObserverCallback;
  options?: IntersectionObserverInit;
  observed = new Set<Element>();

  constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.callback = callback;
    this.options = options;
    MockChatIntersectionObserver.instances.push(this);
  }

  observe(element: Element) {
    this.observed.add(element);
  }

  unobserve(element: Element) {
    this.observed.delete(element);
  }

  disconnect() {
    this.observed.clear();
  }

  fire(entries: Array<{ target: Element; isIntersecting: boolean }>) {
    this.callback(entries as IntersectionObserverEntry[], this as unknown as IntersectionObserver);
  }
}

function workspace(id: string): Workspace {
  return {
    id: id as Workspace['id'],
    title: id,
    branch: 'main',
    changesets: [],
    timeline: [],
    conversationInfo: [],
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  } as Workspace;
}

function latestSentAppMessageId(): string {
  const action = mocks.dispatch.mock.calls
    .map(([candidate]) => candidate)
    .findLast((candidate) => candidate?.type === 'chatState/sendMessage');
  return action.payload.payload.userAppMessageId as string;
}

function dispatchedTypes(): string[] {
  return mocks.dispatch.mock.calls.map(([action]) => action?.type);
}

function optimisticUserMessage(appMessageId: string, text: string) {
  return {
    id: `optimistic-${appMessageId}`,
    appMessageId,
    role: 'user',
    timestamp: '2026-01-01T00:00:00.000Z',
    contentBlocks: [{ type: 'text', text }],
  };
}

function searchableAssistant(id: string, text: string) {
  return {
    id,
    role: 'assistant',
    contentBlocks: [{ type: 'text', text }],
    timestamp: '2026-01-01T00:00:00.000Z',
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function flushFrame() {
  const pending = frames;
  frames = [];
  for (const frame of pending) frame.callback(performance.now());
}

function installSearchHighlightSpy() {
  const deleteHighlight = vi.fn();
  Object.defineProperty(globalThis.CSS, 'highlights', {
    configurable: true,
    value: { delete: deleteHighlight, get: vi.fn(), set: vi.fn() },
  });
  return () => deleteHighlight.mock.calls.filter(([name]) => name === 'search-results').length;
}

async function openChatSearch(): Promise<HTMLInputElement> {
  window.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'f',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  await tick();
  return screen.getByRole('search').querySelector('input') as HTMLInputElement;
}

async function settleSearchHighlight() {
  await vi.advanceTimersByTimeAsync(150);
  await tick();
  await tick();
  // Bounded row admission may await several frames; drain microtasks between
  // them just as the browser does, without changing the one-highlight assertion.
  for (let frame = 0; frame < 45; frame++) {
    flushFrame();
    await vi.advanceTimersByTimeAsync(0);
  }
}

let restoreMountStageScheduler: () => void = () => {};

beforeEach(() => {
  // Ownership counts assume evicted surfaces leave in the switch itself.
  restoreMountStageScheduler = setMountStageScheduler(immediateMountStageScheduler);
  resetScaffold();
  frames = [];
  nextFrameId = 1;
  vi.useFakeTimers();
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn((callback: FrameRequestCallback) => {
      const id = nextFrameId++;
      frames.push({ id, callback });
      return id;
    }),
  );
  vi.stubGlobal(
    'cancelAnimationFrame',
    vi.fn((id: number) => {
      frames = frames.filter((frame) => frame.id !== id);
    }),
  );
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeObserverCallback) {
        mocks.resizeConstructor(callback);
      }
      observe = mocks.resizeObserve;
      unobserve = vi.fn();
      disconnect = mocks.resizeDisconnect;
    },
  );
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(prefers-reduced-motion: reduce)' && mocks.prefersReducedMotion,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  vi.clearAllMocks();
  mocks.ipcListenerCleanups = [];
  mocks.listenSync.mockImplementation(() => {
    const cleanupListener = vi.fn();
    mocks.ipcListenerCleanups.push(cleanupListener);
    return cleanupListener;
  });
  clearDraftCacheForTests();
  clearChatScrollCacheForTests();
  clearAllChatInterestLeases();
  mocks.draftSet.mockResolvedValue({ ok: true, updatedAt: '2026-01-01T00:00:00.000Z' });
  mocks.listUserMessages.mockResolvedValue({ ok: true, items: [], total: 0 });
  draftDriver?.stop();
  draftDriver = createChatDraftStoreDriver({
    get: (...args) => mocks.draftGet(...args),
    set: (...args) => mocks.draftSet(...args),
    clear: (...args) => mocks.draftClear(...args),
  });
  draftDriver.subscribe(() => (appStore as unknown as { emitState(): void }).emitState());
  for (const key of Object.keys(mocks.chatDrafts)) delete mocks.chatDrafts[key];
  for (const key of Object.keys(mocks.agentSubscriptionUIEntries)) {
    delete mocks.agentSubscriptionUIEntries[key];
  }
  mocks.transientUi = initialTransientUi;
  mocks.deferComposerEmits = false;
  mocks.dispatch.mockImplementation((action) => {
    if (action?.type?.startsWith('chatDrafts/')) return draftDriver?.dispatch(action) ?? action;
    const state = mocks.storeState as import('$store/renderer/types').StoreState;
    if (state.pendingSubmissions) {
      const pending = pendingSubmissionsReducer(state.pendingSubmissions, action);
      const workspace = workspaceReducer(state.workspace, action);
      if (pending !== state.pendingSubmissions || workspace !== state.workspace) {
        mocks.storeState = { ...state, workspace, pendingSubmissions: pending };
        (appStore as unknown as { emitState(): void }).emitState();
      }
    }
    if (action?.type === 'transientUi/setComposerContextItems') {
      mocks.transientUi = transientUiReducer(
        mocks.transientUi as typeof initialTransientUi,
        action,
      );
      if (!mocks.deferComposerEmits) {
        (appStore as unknown as { emitState(): void }).emitState();
      }
    }
    if (action?.type !== 'transientUi/setChatDraft') return action;
    const [workspaceId, agentId, draft] = action.payload as [string, string, string];
    const key = `${workspaceId}::${agentId}`;
    if (draft) mocks.chatDrafts[key] = draft;
    else delete mocks.chatDrafts[key];
    return action;
  });
  mocks.agentMessages.set([]);
  mocks.collapseToolRuns.set(false);
  mocks.collapseIntermediateOutput.set(false);
  mocks.agentHistoryMessages.set([]);
  mocks.agentSession.set(null);
  mocks.agentSessionIsStreaming.set(false);
  mocks.pendingProposalRecovery.set(undefined);
  mocks.chatError.set(null);
  mocks.chatQuotaExceeded.set(null);
  mocks.storeState = {
    ...createAdmittedLegacyPrincipal(),
    pendingSubmissions: { byAgentId: {} },
    workspace: workspaceReducer(
      workspaceReducer(
        undefined,
        setWorkspaceEntity({ ...workspace('workspace-a'), myRole: 'owner' }),
      ),
      setWorkspaceEntity({ ...workspace('workspace-b'), myRole: 'owner' }),
    ),
  };
  mocks.userMessageIndexUi.set(undefined);
  mocks.questionUiConsumer.set(undefined);
  mocks.specialistChange = null;
  mocks.failureCorrelation.set(undefined);
  mocks.awaitingSwitchBackSnapshot.set(false);
  mocks.initialHistory.set(undefined);
  mocks.initialHistoryPending.set(false);
  mocks.transcriptHydration.set('settled');
  mocks.transcriptHydratedOnce.set(true);
  mocks.transcriptSnapshotMeta.set(undefined);
  mocks.fetchingOlderHistory.set(false);
  mocks.fetchingHistorySeek.set(false);
  mocks.pendingBrowserCaptures.set([]);
  mocks.focusedActiveTab = { type: 'agent', agentId: 'agent-a' };
  mocks.dividerSessionValue = { anchorId: null };
  mocks.animateMessageSend.mockImplementation(async ({ launchBubble }) => {
    launchBubble?.remove();
  });
  mocks.createMessageSendLaunchBubble.mockImplementation(() => {
    const bubble = document.createElement('div');
    bubble.dataset.messageSendTransition = 'true';
    document.body.append(bubble);
    return bubble;
  });
  mocks.pendingQuestions = null;
  mocks.prefersReducedMotion = false;
  mocks.followBottomOptions = null;
  mocks.pinnedPromptOptions = null;
});

afterEach(() => {
  cleanup();
  restoreMountStageScheduler();
  draftDriver?.stop();
  draftDriver = undefined;
  clearAllChatInterestLeases();
  Reflect.deleteProperty(globalThis.CSS, 'highlights');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe.each([
  ['macOS', 'MacIntel', { metaKey: true, ctrlKey: false }],
  ['Windows/Linux', 'Win32', { metaKey: false, ctrlKey: true }],
] as const)('ChatPanel find routing on %s', (_label, platform, mod) => {
  let manager: KeyboardShortcutManager;
  const openGlobalSearch = vi.fn();

  function press(init: KeyboardEventInit = {}, target: EventTarget = document.body) {
    const event = new KeyboardEvent('keydown', {
      key: 'f',
      code: 'KeyF',
      ...mod,
      bubbles: true,
      cancelable: true,
      ...init,
    });
    target.dispatchEvent(event);
    return event;
  }

  beforeEach(() => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
    mocks.draftGet.mockResolvedValue(null);
    manager = new KeyboardShortcutManager();
    registerGlobalSearchShortcuts(manager, {
      isMac: platform === 'MacIntel',
      resolveBinding: () => resolveShortcut('global.search', {}),
      openSearch: openGlobalSearch,
    });
    manager.attach();
  });

  afterEach(() => {
    manager.destroy();
    vi.restoreAllMocks();
  });

  it('opens and refocuses local search, preserves its query, and closes with Escape', async () => {
    render(ChatPanel, {
      props: {
        workspace: workspace('workspace-a'),
        agentId: 'agent-a',
        isActive: true,
        isPanelFocused: true,
      },
    });
    await tick();
    expect(press().defaultPrevented).toBe(true);
    await tick();
    await tick();
    const input = screen.getByRole('search').querySelector('input')!;
    expect(document.activeElement).toBe(input);
    await fireEvent.input(input, { target: { value: 'needle' } });
    press();
    await tick();
    await tick();
    expect(input.value).toBe('needle');
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(6);
    expect(openGlobalSearch).not.toHaveBeenCalled();
    await fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('search')).toBeNull();
  });

  it('routes to the newly focused chat and ignores the retained inactive chat', async () => {
    const currentWorkspace = workspace('workspace-a');
    const first = render(ChatPanel, {
      props: { workspace: currentWorkspace, agentId: 'agent-a', isPanelFocused: true },
    });
    const second = render(ChatPanel, {
      props: { workspace: currentWorkspace, agentId: 'agent-b', isPanelFocused: false },
    });
    await tick();
    press();
    await tick();
    expect(first.container.querySelector('[role="search"]')).not.toBeNull();
    expect(second.container.querySelector('[role="search"]')).toBeNull();
    await fireEvent.keyDown(first.container.querySelector('[role="search"] input')!, {
      key: 'Escape',
    });
    await first.rerender({
      workspace: currentWorkspace,
      agentId: 'agent-a',
      isPanelFocused: true,
      isActive: false,
    });
    await second.rerender({
      workspace: currentWorkspace,
      agentId: 'agent-b',
      isPanelFocused: true,
    });
    press();
    await tick();
    expect(first.container.querySelector('[role="search"]')).toBeNull();
    expect(second.container.querySelector('[role="search"]')).not.toBeNull();
    expect(openGlobalSearch).not.toHaveBeenCalled();
  });

  it.each([
    { isActive: true, isPanelFocused: false },
    { isActive: false, isPanelFocused: true },
  ])('falls back when chat cannot own find: %o', async (ownership) => {
    render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a', ...ownership },
    });
    await tick();
    press();
    await tick();
    expect(screen.queryByRole('search')).toBeNull();
    expect(openGlobalSearch).toHaveBeenCalledOnce();
  });

  it('does not steal global, wrong-platform, extra-modifier, or already-owned chords', async () => {
    render(ChatPanel, {
      props: {
        workspace: workspace('workspace-a'),
        agentId: 'agent-a',
        isPanelFocused: true,
      },
    });
    await tick();
    press({ shiftKey: true });
    expect(openGlobalSearch).toHaveBeenCalledOnce();
    for (const init of [
      { altKey: true },
      { metaKey: true, ctrlKey: true },
      { metaKey: !mod.metaKey, ctrlKey: !mod.ctrlKey },
    ]) {
      expect(press(init).defaultPrevented).toBe(false);
    }
    const localFind = (event: KeyboardEvent) => event.preventDefault();
    document.body.addEventListener('keydown', localFind, { once: true });
    press();
    await tick();
    expect(screen.queryByRole('search')).toBeNull();
    expect(openGlobalSearch).toHaveBeenCalledOnce();
  });
});

describe('ChatPanel mounted lifecycle', () => {
  it.each(['following', 'reading', 'scroll-away', 'search'] as const)(
    'settles a prepend before the next frame only while %s owns bottom follow',
    async (owner) => {
      mocks.draftGet.mockResolvedValue(null);
      mocks.agentMessages.set([
        {
          id: 'latest',
          role: 'assistant',
          content: 'latest',
          timestamp: '2026-01-01T00:01:00.000Z',
        },
      ]);
      render(ChatPanel, {
        props: {
          workspace: workspace('workspace-a'),
          agentId: 'agent-a',
          isActive: true,
          isPanelFocused: true,
        },
      });
      await tick();
      await tick();
      flushFrame();
      await tick();
      if (owner === 'reading') mocks.followBottomOptions?.onFollowChange?.(false);
      if (owner === 'search') await openChatSearch();
      await tick();
      vi.mocked(scrollToBottomUtil).mockClear();

      flushSync(() =>
        mocks.agentHistoryMessages.set([
          { id: 'older', role: 'user', content: 'older', timestamp: '2026-01-01T00:00:00.000Z' },
        ]),
      );
      // Input can release follow after the pre-effect captured ownership but
      // before its tick continuation applies the newly rendered page.
      if (owner === 'scroll-away') mocks.followBottomOptions?.onFollowChange?.(false);
      await tick();
      await tick();
      if (owner === 'following') {
        expect(scrollToBottomUtil).toHaveBeenCalledWith(
          screen.getByTestId('chat-transcript-scroll-viewport'),
        );
      } else {
        expect(scrollToBottomUtil).not.toHaveBeenCalled();
      }
    },
  );

  // The condensed view owns this follow-over-anchor rule; the default view keeps main's restore.
  it.each([true])(
    'keeps newly reacquired bottom follow when a reader prepend frame settles (condensed=%s)',
    async (condensed) => {
      mocks.draftGet.mockResolvedValue(null);
      mocks.collapseToolRuns.set(condensed);
      mocks.collapseIntermediateOutput.set(condensed);
      mocks.agentMessages.set([
        {
          id: 'latest',
          role: 'assistant',
          content: 'latest',
          timestamp: '2026-01-01T00:01:00.000Z',
        },
      ]);
      render(ChatPanel, {
        props: {
          workspace: workspace('workspace-a'),
          agentId: 'agent-a',
          isActive: true,
          isPanelFocused: true,
        },
      });
      await tick();
      await tick();
      flushFrame();
      await tick();
      const viewport = screen.getByTestId('chat-transcript-scroll-viewport');
      let prefix = 0;
      Object.defineProperties(viewport, {
        clientHeight: { configurable: true, value: 600 },
        scrollHeight: { configurable: true, get: () => 1200 + prefix },
      });
      viewport.getBoundingClientRect = () =>
        ({ top: 0, bottom: 600, left: 0, right: 100, width: 100, height: 600 }) as DOMRect;
      const measureReply = () => {
        const source = viewport.querySelector<HTMLElement>('[data-message-id="latest"]');
        expect(source).not.toBeNull();
        source!.getBoundingClientRect = () => {
          const top = 20 + prefix - viewport.scrollTop;
          return { top, bottom: top + 40, left: 0, right: 100, width: 100, height: 40 } as DOMRect;
        };
      };
      viewport.scrollTop = 0;
      measureReply();
      mocks.followBottomOptions?.onFollowChange?.(false);
      await tick();

      flushSync(() =>
        mocks.agentHistoryMessages.set([
          { id: 'older', role: 'user', content: 'older', timestamp: '2026-01-01T00:00:00.000Z' },
        ]),
      );
      prefix = 72;
      measureReply();
      await tick();
      await tick();
      // The history pre-effect captured a reader anchor, but user input gives
      // ownership back to the follower before that deferred frame runs.
      viewport.scrollTop = viewport.scrollHeight - viewport.clientHeight;
      mocks.followBottomOptions?.onFollowChange?.(true);
      await tick();
      const bottom = viewport.scrollTop;
      flushFrame();
      await tick();

      expect(viewport.scrollTop).toBe(bottom);
      expect(mocks.followBottomOptions?.follow).toBe(true);
    },
  );

  it('preserves consecutive attachment edits before selector emissions catch up', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.transientUi = transientUiReducer(
      initialTransientUi,
      setComposerContextItems('workspace-a', 'agent-a', [
        {
          id: 'first',
          type: 'file',
          label: 'first.png',
          imageData: 'YQ==',
          imageMimeType: 'image/png',
        },
        {
          id: 'second',
          type: 'file',
          label: 'second.png',
          imageData: 'Yg==',
          imageMimeType: 'image/png',
        },
      ]),
    );
    render(ChatPanel, { props: { workspace: workspace('workspace-a'), agentId: 'agent-a' } });
    await tick();
    // Redux commits synchronously, while the production readable coalesces emissions.
    mocks.deferComposerEmits = true;
    await fireEvent.click(screen.getByTestId('mock-context-first'));
    await fireEvent.click(screen.getByTestId('mock-context-second'));
    expect(selectComposerContextItems.select(appStore.state, 'workspace-a', 'agent-a')).toEqual([]);
  });

  it.each([
    { type: 'event_notification', eventCount: 1, eventTypes: ['file:changed'] },
    { type: 'agent_message', fromAgentId: 'agent-sender', fromAgentName: 'Reviewer' },
    { type: 'hook_wake', hookId: 'hook-1', hookName: 'Build watch', reason: 'dispatched' },
    { type: 'pr_monitor_wake', repo: 'intent-hq/intent', prNumber: 42 },
  ])('makes $type turn sources eligible for the production pinned tracker', async (metadata) => {
    const { createPinnedPromptController } = await import('../pinned-prompt');
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      {
        id: 'trigger',
        role: 'user',
        content: 'A new result arrived',
        metadata,
        timestamp: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'response',
        role: 'assistant',
        content: 'Reviewing the result',
        timestamp: '2026-01-01T00:00:01.000Z',
      },
    ]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    const source = view.container.querySelector<HTMLElement>('[data-pinned-prompt-id="trigger"]')!;
    const turn = source.closest<HTMLElement>('[data-conversation-turn]')!;
    const scroll = source.closest<HTMLElement>('.overflow-y-auto')!;
    source.getBoundingClientRect = () => ({ bottom: -10 }) as DOMRect;
    turn.getBoundingClientRect = () => ({ bottom: 500 }) as DOMRect;
    scroll.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
    expect(createPinnedPromptController().update(scroll, true)?.id).toBe('trigger');
  });

  it('keeps an automated pinned source current and reachable through history, virtualization, and reactivation', async () => {
    MockChatIntersectionObserver.instances = [];
    vi.stubGlobal('IntersectionObserver', MockChatIntersectionObserver);
    mocks.draftGet.mockResolvedValue(null);
    const initialWake = {
      id: 'automated-wake',
      role: 'user',
      contentBlocks: [{ type: 'text', text: 'first wake summary' }],
      metadata: {
        type: 'hook_wake',
        hookId: 'hook-1',
        hookName: 'Build watch',
        reason: 'dispatched',
      },
      timestamp: '2026-01-01T00:04:00.000Z',
    };
    const tail = Array.from({ length: 24 }, (_, index) => [
      {
        id: index === 4 ? initialWake.id : `user-${index}`,
        role: 'user',
        contentBlocks: [
          { type: 'text', text: index === 4 ? 'first wake summary' : `question ${index}` },
        ],
        metadata: index === 4 ? initialWake.metadata : undefined,
        timestamp: `2026-01-01T00:${String(index).padStart(2, '0')}:00.000Z`,
      },
      {
        id: `assistant-${index}`,
        role: 'assistant',
        contentBlocks: [{ type: 'text', text: `answer ${index}` }],
        timestamp: `2026-01-01T00:${String(index).padStart(2, '0')}:30.000Z`,
      },
    ]).flat();
    const initialHistory = [
      {
        id: 'history-user',
        role: 'user',
        contentBlocks: [{ type: 'text', text: 'earlier question' }],
        timestamp: '2025-12-31T23:59:00.000Z',
      },
      {
        id: 'history-assistant',
        role: 'assistant',
        contentBlocks: [{ type: 'text', text: 'earlier answer' }],
        timestamp: '2025-12-31T23:59:30.000Z',
      },
    ];
    mocks.agentHistoryMessages.set(initialHistory);
    mocks.agentMessages.set(tail);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a', isActive: true },
    });
    await tick();
    await tick();

    const scroll = screen.getByTestId('chat-transcript-scroll-viewport');
    const source = view.container.querySelector<HTMLElement>(
      '[data-pinned-prompt-id="automated-wake"]',
    )!;
    const turn = source.closest<HTMLElement>('[data-conversation-turn]')!;
    const lazyShell = source.querySelector<HTMLElement>('[data-lazy-turn-key="automated-wake"]')!;
    expect(lazyShell.getAttribute('data-lazy-visible')).toBe('false');
    flushFrame();
    const sizeObserverCallback = mocks.resizeConstructor.mock.calls.at(-1)?.[0] as
      ResizeObserverCallback | undefined;
    sizeObserverCallback?.(
      [{ target: scroll, contentRect: { height: 600 } }] as unknown as ResizeObserverEntry[],
      {} as ResizeObserver,
    );
    await tick();
    expect(mocks.pinnedPromptOptions?.enabled).toBe(true);

    scroll.getBoundingClientRect = () => ({ top: 100, height: 500 }) as DOMRect;
    source.getBoundingClientRect = () => ({ bottom: 90 }) as DOMRect;
    const sourceTurnRect = vi.fn(() => ({ top: 80, bottom: 500, height: 420 }) as DOMRect);
    turn.getBoundingClientRect = sourceTurnRect;
    scroll.dispatchEvent(new Event('scroll'));
    flushFrame();
    await tick();
    const overlay = screen.getByTestId('pinned-user-prompt');
    expect(
      within(overlay).getByTestId('automated-wake-header').getAttribute('data-wake-state'),
    ).toBe('delivered');

    const replacement = {
      ...initialWake,
      contentBlocks: [{ type: 'text', text: 'updated wake summary' }],
      metadata: { ...initialWake.metadata, hookName: 'Updated build watch', reason: 'evicted' },
    };
    mocks.agentMessages.set(
      tail.map((message) => (message.id === replacement.id ? replacement : message)),
    );
    await tick();
    flushFrame();
    await tick();
    const updatedOverlay = screen.getByTestId('pinned-user-prompt');
    expect(within(updatedOverlay).getByTestId('automated-wake-primary-label').textContent).toBe(
      replacement.metadata.hookName,
    );
    expect(
      within(updatedOverlay).getByTestId('automated-wake-header').getAttribute('data-wake-state'),
    ).toBe('retired');

    mocks.agentHistoryMessages.set([
      {
        id: 'older-user',
        role: 'user',
        contentBlocks: [{ type: 'text', text: 'older question' }],
        timestamp: '2025-12-31T23:58:00.000Z',
      },
      {
        id: 'older-assistant',
        role: 'assistant',
        contentBlocks: [{ type: 'text', text: 'older answer' }],
        timestamp: '2025-12-31T23:58:30.000Z',
      },
      ...initialHistory,
    ]);
    await tick();
    flushFrame();
    await tick();
    expect(view.container.querySelector('[data-pinned-prompt-id="automated-wake"]')).toBe(source);
    expect(source.querySelector('[data-lazy-turn-key="automated-wake"]')).toBe(lazyShell);

    await view.rerender({
      workspace: workspace('workspace-a'),
      agentId: 'agent-a',
      isActive: false,
    });
    await tick();
    expect(screen.queryByTestId('pinned-user-prompt')).toBeNull();

    await view.rerender({
      workspace: workspace('workspace-a'),
      agentId: 'agent-a',
      isActive: true,
    });
    await tick();
    scroll.dispatchEvent(new Event('scroll'));
    flushFrame();
    await tick();
    sourceTurnRect.mockClear();
    mocks.animateScrollTo.mockClear();
    const reactivatedOverlay = screen.getByTestId('pinned-user-prompt');
    await fireEvent.click(within(reactivatedOverlay).getByRole('button'));
    expect(mocks.animateScrollTo).toHaveBeenCalledOnce();
    const [getContainer, measureTarget] = mocks.animateScrollTo.mock.calls[0];
    expect(getContainer()).toBe(scroll);
    expect(measureTarget).toEqual(expect.any(Function));
    expect(sourceTurnRect).not.toHaveBeenCalled();
    const target = measureTarget(scroll);
    expect(sourceTurnRect).toHaveBeenCalledOnce();
    sourceTurnRect.mockReturnValue({ top: 40, bottom: 460, height: 420 } as DOMRect);
    expect(measureTarget(scroll)).toBe(target - 40);
    expect(screen.queryByTestId('pinned-user-prompt')).toBeNull();
    turn.remove();
    expect(getContainer()).toBeNull();
  });

  it('consumes a targeted browser capture and includes its image and context in the next send', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.pendingBrowserCaptures.set([
      {
        id: 'capture-1',
        tabId: 'browser-1',
        ownerAgentId: 'agent-owner',
        targetAgentId: 'agent-a',
        pageUrl: 'https://example.com/account',
        title: 'Account',
        image: { data: 'base64-png', mimeType: 'image/png' },
        viewport: { width: 1440, height: 900 },
        element: {
          selector: 'button#save',
          domPath: 'html > body > main > button#save',
          tagName: 'BUTTON',
          id: 'save',
          className: 'primary',
          textSnippet: 'Save changes',
          rect: { x: 80, y: 120, width: 140, height: 36 },
          pageUrl: 'https://example.com/account',
          sourceRef: 'src/routes/account.svelte:42:3',
        },
      },
    ]);

    render(ChatPanel, {
      props: {
        workspace: workspace('workspace-a'),
        agentId: 'agent-a',
        isActive: true,
        isPanelFocused: true,
      },
    });
    await tick();
    await Promise.resolve();
    await tick();

    expect(screen.getByTestId('mock-context-capture-1-image')).toBeTruthy();
    expect(screen.getByTestId('mock-context-capture-1-context')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByTestId('mock-rich-input-editor'));
    expect(mocks.dispatch).toHaveBeenCalledWith({
      type: 'browser/clearElementCapture',
      payload: ['workspace-a', 'capture-1'],
    });

    await fireEvent.input(screen.getByTestId('mock-rich-input-editor'), {
      target: { value: 'Fix this element' },
    });
    await fireEvent.click(screen.getByTestId('mock-input-submit'));

    const sendAction = mocks.dispatch.mock.calls
      .map(([action]) => action)
      .findLast((action) => action?.type === 'chatState/sendMessage');
    expect(sendAction.payload.payload).toMatchObject({
      wsId: 'workspace-a',
      text: 'Fix this element',
      imageBlocks: [{ type: 'image', data: 'base64-png', mimeType: 'image/png' }],
    });
    expect(sendAction.payload.payload.workspaceContextStr).toContain(
      'DOM path: html > body > main > button#save',
    );
    expect(sendAction.payload.payload.workspaceContextStr).toContain(
      'Source ref: src/routes/account.svelte:42:3',
    );
    expect(sendAction.payload.payload.workspaceContextStr).toContain('Viewport: 1440×900');
  });

  it.each([
    ['image', 'capture-1-image'],
    ['context', 'capture-1-context'],
  ])('excludes a removed browser capture %s pill from the next send', async (kind, itemId) => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.pendingBrowserCaptures.set([
      {
        id: 'capture-1',
        tabId: 'browser-1',
        ownerAgentId: 'agent-a',
        targetAgentId: 'agent-a',
        pageUrl: 'https://example.com/account',
        title: 'Account',
        image: { data: 'base64-png', mimeType: 'image/png' },
        element: {
          selector: 'button#save',
          domPath: 'html > body > main > button#save',
          tagName: 'BUTTON',
          id: 'save',
          className: 'primary',
          textSnippet: 'Save changes',
          rect: { x: 80, y: 120, width: 140, height: 36 },
          pageUrl: 'https://example.com/account',
        },
      },
    ]);
    render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a', isActive: true },
    });
    await tick();
    await Promise.resolve();
    await tick();

    await fireEvent.click(screen.getByTestId(`mock-context-${itemId}`));
    await fireEvent.input(screen.getByTestId('mock-rich-input-editor'), {
      target: { value: 'Fix this element' },
    });
    await fireEvent.click(screen.getByTestId('mock-input-submit'));

    const payload = mocks.dispatch.mock.calls
      .map(([action]) => action)
      .findLast((action) => action?.type === 'chatState/sendMessage').payload.payload;
    if (kind === 'image') {
      expect(payload).not.toHaveProperty('imageBlocks');
      expect(payload.workspaceContextStr).toContain('DOM path: html > body > main > button#save');
    } else {
      expect(payload.imageBlocks).toEqual([
        { type: 'image', data: 'base64-png', mimeType: 'image/png' },
      ]);
      expect(payload.workspaceContextStr).toBe('');
    }
  });

  it('mounts the regular Aurora only while a streaming panel is active', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentSessionIsStreaming.set(true);
    const currentWorkspace = workspace('workspace-a');
    const view = render(ChatPanel, {
      props: { workspace: currentWorkspace, agentId: 'agent-a', isActive: false },
    });
    await tick();

    expect(screen.queryByTestId('composer-aurora-host')).toBeNull();

    await view.rerender({ workspace: currentWorkspace, agentId: 'agent-a', isActive: true });
    await tick();
    expect(screen.getByTestId('composer-aurora-host')).toBeTruthy();

    await view.rerender({ workspace: currentWorkspace, agentId: 'agent-a', isActive: false });
    await tick();
    await vi.runAllTimersAsync();
    expect(screen.queryByTestId('composer-aurora-host')).toBeNull();
  });

  it('mounts the Chief Aurora when its inactive streaming panel becomes active', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentSessionIsStreaming.set(true);
    const chiefWorkspace = workspace('__chief__');
    const view = render(ChatPanel, {
      props: { workspace: chiefWorkspace, agentId: 'chief-agent', isActive: false },
    });
    await tick();

    expect(screen.queryByTestId('composer-aurora-host')).toBeNull();

    await view.rerender({ workspace: chiefWorkspace, agentId: 'chief-agent', isActive: true });
    await tick();
    expect(screen.getByTestId('composer-aurora-host')).toBeTruthy();
  });

  it('bounds production resource ownership across a four-workspace working set and eviction', async () => {
    const workspaceIds = [
      'workspace-a',
      'workspace-b',
      'workspace-c',
      'workspace-d',
      'workspace-e',
    ];
    OwnershipResizeObserver.live.clear();
    OwnershipIntersectionObserver.live.clear();
    vi.stubGlobal('ResizeObserver', OwnershipResizeObserver);
    vi.stubGlobal('IntersectionObserver', OwnershipIntersectionObserver);
    const listenerTracker = trackChatWindowListeners();
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    mocks.agentMessages.set([searchableAssistant('resource-message', 'resource ownership')]);
    mocks.draftGet.mockImplementation((workspaceId: string) =>
      workspaceId === 'workspace-c'
        ? Promise.reject(new Error('expected restore failure'))
        : Promise.resolve(null),
    );

    const view = render(RetainedChatPanelOwnershipHarness, {
      props: {
        activeWorkspaceId: workspaceIds[0],
        openWorkspaceIds: workspaceIds,
        workspaceEntityIds: workspaceIds,
      },
    });
    const settle = async () => {
      await tick();
      for (let pass = 0; pass < 4; pass += 1) {
        await Promise.resolve();
        await tick();
      }
      for (let pass = 0; pass < 8 && frames.length > 0; pass += 1) {
        flushFrame();
        await tick();
      }
      for (let pass = 0; pass < 4; pass += 1) {
        await Promise.resolve();
        await tick();
      }
    };
    const ownership = () => {
      const clearedTimers = new Set(clearTimeoutSpy.mock.calls.map(([handle]) => handle));
      const timerDelays = setTimeoutSpy.mock.calls
        .map(([, delay], index) => ({
          handle: setTimeoutSpy.mock.results[index]?.value,
          delay: Number(delay ?? 0),
        }))
        .filter(({ handle, delay }) => delay > 0 && !clearedTimers.has(handle))
        .map(({ delay }) => delay)
        .sort((a, b) => a - b);
      return {
        resizeObservers: OwnershipResizeObserver.live.size,
        intersectionObservers: OwnershipIntersectionObserver.live.size,
        intersectionTargets: [...OwnershipIntersectionObserver.live].reduce(
          (total, observer) => total + observer.observed.size,
          0,
        ),
        windowListeners: listenerTracker.count(),
        ipcListeners: mocks.ipcListenerCleanups.filter((stop) => stop.mock.calls.length === 0)
          .length,
        readableSubscriptions: mocks.activeReadableSubscriptions(),
        chatSubscriptionLeases: workspaceIds.reduce(
          (total, workspaceId) => total + chatInterestLeaseCount(`agent-${workspaceId}`),
          0,
        ),
        timerDelays,
      };
    };
    const surfaceCount = () =>
      view.container.querySelectorAll('[data-retained-workspace-surface]').length;
    const switchTo = async (
      activeWorkspaceId: string,
      openWorkspaceIds = workspaceIds,
      workspaceEntityIds = workspaceIds,
    ) => {
      await view.rerender({ activeWorkspaceId, openWorkspaceIds, workspaceEntityIds });
      await settle();
    };

    try {
      await settle();
      expect(surfaceCount()).toBe(1);
      const singleSurfaceOwnership = ownership();
      expect(singleSurfaceOwnership).toMatchObject({
        resizeObservers: expect.any(Number),
        intersectionObservers: 1,
        intersectionTargets: 1,
        windowListeners: expect.any(Number),
        ipcListeners: 0,
        chatSubscriptionLeases: 1,
      });
      expect(singleSurfaceOwnership.resizeObservers).toBeGreaterThan(0);
      expect(singleSurfaceOwnership.windowListeners).toBeGreaterThan(0);
      expect(singleSurfaceOwnership.readableSubscriptions).toBeGreaterThan(0);

      await switchTo('workspace-b');
      expect(surfaceCount()).toBe(2);
      const activePlusOneOwnership = ownership();

      await switchTo('workspace-c');
      expect(surfaceCount()).toBe(2);
      expect(chatInterestLeaseCount('agent-workspace-a')).toBe(0);
      await switchTo('workspace-d');
      expect(surfaceCount()).toBe(2);
      const fullWorkingSetOwnership = ownership();
      expect(fullWorkingSetOwnership).toEqual(activePlusOneOwnership);
      // Retained DOM must not keep background transcript subscriptions active.
      expect(fullWorkingSetOwnership.chatSubscriptionLeases).toBe(1);
      // The retained DOM shells stay mounted, but only the visible panel may
      // retain row measurement observers. Otherwise each retained transcript
      // adds per-row ResizeObserver delivery while hidden.
      expect(fullWorkingSetOwnership.resizeObservers).toBe(singleSurfaceOwnership.resizeObservers);

      const activeEditor = view.container.querySelector<HTMLInputElement>(
        '[data-retained-workspace-active="true"] [data-testid="mock-rich-input-editor"]',
      );
      expect(activeEditor).not.toBeNull();
      await fireEvent.input(activeEditor!, { target: { value: 'flush before eviction' } });
      await tick();
      expect(ownership().timerDelays.length).toBeGreaterThan(
        fullWorkingSetOwnership.timerDelays.length,
      );

      await switchTo('workspace-e');
      expect(surfaceCount()).toBe(2);
      expect(ownership()).toEqual(fullWorkingSetOwnership);
      expect(chatInterestLeaseCount('agent-workspace-a')).toBe(0);
      expect(mocks.draftSet).toHaveBeenCalledWith(
        'workspace-d',
        'agent-workspace-d',
        'flush before eviction',
        undefined,
      );

      await switchTo('workspace-e', ['workspace-e']);
      expect(surfaceCount()).toBe(1);
      expect(ownership()).toEqual(singleSurfaceOwnership);

      await switchTo('workspace-a', ['workspace-a', 'workspace-b', 'workspace-e']);
      expect(surfaceCount()).toBe(2);
      expect(ownership()).toEqual(activePlusOneOwnership);

      await switchTo(
        'workspace-a',
        ['workspace-a', 'workspace-b'],
        ['workspace-a', 'workspace-b', 'workspace-c'],
      );
      expect(surfaceCount()).toBe(1);
      expect(ownership()).toEqual(singleSurfaceOwnership);
    } finally {
      listenerTracker.restore();
      view.unmount();
    }
  });

  it('keeps an active response running on Escape and stops it from the visible control', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentSessionIsStreaming.set(true);
    render(ChatPanel, {
      props: {
        workspace: workspace('workspace-a'),
        agentId: 'agent-a',
        isActive: true,
        isPanelFocused: true,
      },
    });
    await tick();
    mocks.dispatch.mockClear();

    const escape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(escape);

    expect(escape.defaultPrevented).toBe(false);
    expect(dispatchedTypes()).not.toContain('agentSessions/stopChatRequested');

    await fireEvent.click(screen.getByTestId('mock-input-stop'));
    expect(dispatchedTypes()).toContain('agentSessions/stopChatRequested');
  });

  it('retains user rows and newer hydrated assistant messages after the frontier passes them', async () => {
    MockChatIntersectionObserver.instances = [];
    vi.stubGlobal('IntersectionObserver', MockChatIntersectionObserver);
    const offsetHeight = vi
      .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
      .mockReturnValue(240);
    const offsetWidth = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(800);
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set(
      Array.from({ length: 24 }, (_, index) => [
        {
          id: `user-${index}`,
          role: 'user',
          content: `question ${index}`,
          timestamp: `2026-01-01T00:${String(index).padStart(2, '0')}:00.000Z`,
        },
        {
          id: `assistant-${index}`,
          role: 'assistant',
          content: `answer ${index}`,
          timestamp: `2026-01-01T00:${String(index).padStart(2, '0')}:30.000Z`,
        },
      ]).flat(),
    );
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    let unmounted = false;

    try {
      await tick();
      await tick();

      expect(view.container.querySelectorAll('[data-message-role="user"]')).toHaveLength(24);
      expect(
        view.container
          .querySelector('[data-lazy-turn-key="assistant-2"]')
          ?.getAttribute('data-lazy-visible'),
      ).toBe('false');
      expect(
        view.container
          .querySelector('[data-lazy-turn-key="assistant-22"]')
          ?.getAttribute('data-lazy-visible'),
      ).toBe('false');
      expect(MockChatIntersectionObserver.instances).toHaveLength(1);

      flushFrame();
      await vi.advanceTimersByTimeAsync(1);
      const observer = MockChatIntersectionObserver.instances[0];
      const older = view.container.querySelector('[data-lazy-turn-key="assistant-5"]')!;
      const frontier = view.container.querySelector('[data-lazy-turn-key="assistant-10"]')!;
      const newer = view.container.querySelector('[data-lazy-turn-key="assistant-18"]')!;

      observer.fire([{ target: older, isIntersecting: true }]);
      flushFrame();
      await tick();
      // The frontier is a retention barrier, never a hydration trigger: only
      // the intersecting row hydrates; unseen newer rows stay placeholders.
      expect(older.getAttribute('data-lazy-visible')).toBe('true');
      expect(newer.getAttribute('data-lazy-visible')).toBe('false');

      observer.fire([{ target: newer, isIntersecting: true }]);
      flushFrame();
      await tick();
      expect(newer.getAttribute('data-lazy-visible')).toBe('true');

      observer.fire([
        { target: frontier, isIntersecting: true },
        { target: older, isIntersecting: false },
        { target: newer, isIntersecting: false },
      ]);
      flushFrame();
      await vi.advanceTimersByTimeAsync(260);
      await tick();

      expect(older.getAttribute('data-lazy-visible')).toBe('false');
      expect(newer.getAttribute('data-lazy-visible')).toBe('true');
      expect(view.container.querySelector('[data-message-id="user-5"]')).not.toBeNull();
      expect(view.container.querySelector('[data-message-id="assistant-18"]')).not.toBeNull();
      view.unmount();
      unmounted = true;
      expect(observer.observed.size).toBe(0);
    } finally {
      if (!unmounted) view.unmount();
      offsetHeight.mockRestore();
      offsetWidth.mockRestore();
    }
  });

  it.each(['blocker-report', 'discussion-request', 'turn-failure', 'interruption'])(
    'hydrates an inline %s notice in a long transcript after opening and reopening',
    async (kind) => {
      MockChatIntersectionObserver.instances = [];
      vi.stubGlobal('IntersectionObserver', MockChatIntersectionObserver);
      mocks.draftGet.mockResolvedValue(null);
      mocks.agentMessages.set([
        ...Array.from({ length: 24 }, (_, index) => [
          {
            id: `user-${index}`,
            role: 'user',
            content: `question ${index}`,
            timestamp: `2026-01-01T00:${String(index).padStart(2, '0')}:00.000Z`,
          },
          {
            id: `assistant-${index}`,
            role: 'assistant',
            content: `answer ${index}`,
            timestamp: `2026-01-01T00:${String(index).padStart(2, '0')}:30.000Z`,
          },
        ]).flat(),
        {
          id: 'inline-notice',
          role: 'system',
          contentBlocks: [{ type: 'text', text: 'Attention needed', meta: { kind } }],
          timestamp: '2026-01-01T00:24:00.000Z',
        },
      ]);
      const props = { workspace: workspace('workspace-a'), agentId: 'agent-a' };
      const view = render(ChatPanel, { props });
      await tick();
      await tick();

      const renderedNotice =
        kind === 'turn-failure' ? '.turn-failure-notice' : '[data-message-key="inline-notice"]';
      const notice = view.container.querySelector('[data-lazy-turn-key="inline-notice"]')!;
      expect(notice).not.toBeNull();
      expect(notice.querySelector(renderedNotice)).toBeNull();
      const observer = MockChatIntersectionObserver.instances.find((candidate) =>
        candidate.observed.has(notice),
      )!;
      observer.fire([{ target: notice, isIntersecting: true }]);
      flushFrame();
      await tick();

      expect(notice.querySelector(renderedNotice)).not.toBeNull();
      expect(notice.querySelector('.lazy-turn-placeholder')).toBeNull();

      await view.rerender({ ...props, isActive: false });
      await view.rerender({ ...props, isActive: true });
      await tick();
      expect(notice.querySelector(renderedNotice)).not.toBeNull();
      view.unmount();
    },
  );

  it('virtualizes assistant-heavy Chief transcripts within one recent turn', async () => {
    MockChatIntersectionObserver.instances = [];
    vi.stubGlobal('IntersectionObserver', MockChatIntersectionObserver);
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      {
        id: 'user-heavy',
        role: 'user',
        content: 'coordinate a long run',
        timestamp: '2026-01-01T00:00:00.000Z',
      },
      ...Array.from({ length: 12 }, (_, index) => ({
        id: `assistant-heavy-${index}`,
        role: 'assistant',
        content: `assistant update ${index}`,
        timestamp: `2026-01-01T00:00:${String(index + 1).padStart(2, '0')}.000Z`,
      })),
    ]);

    const view = render(ChatPanel, {
      props: { workspace: workspace('__chief__'), agentId: 'agent-a' },
    });
    await tick();
    await tick();

    expect(view.container.querySelector('[data-message-id="user-heavy"]')).not.toBeNull();
    expect(
      view.container
        .querySelector('[data-lazy-turn-key="assistant-heavy-0"]')
        ?.getAttribute('data-lazy-visible'),
    ).toBe('false');
    expect(
      view.container
        .querySelector('[data-lazy-turn-key="assistant-heavy-11"]')
        ?.getAttribute('data-lazy-visible'),
    ).toBe('false');
  });

  it('keeps a live system notice ordered without stealing assistant streaming or actions', async () => {
    mocks.draftGet.mockResolvedValue(null);
    const messages = [
      {
        id: 'user',
        role: 'user',
        contentBlocks: [{ type: 'text', text: 'Check the build' }],
        timestamp: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'assistant',
        role: 'assistant',
        contentBlocks: [{ type: 'text', text: 'Checking' }],
        timestamp: '2026-01-01T00:00:01.000Z',
      },
    ];
    mocks.agentMessages.set(messages);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a', isActive: true },
    });
    await tick();
    await tick();

    mocks.agentSessionIsStreaming.set(true);
    mocks.agentMessages.set([
      ...messages,
      {
        id: 'notice',
        role: 'system',
        timestamp: '2026-01-01T00:00:02.000Z',
        contentBlocks: [
          { type: 'text', text: 'Need access to continue', meta: { kind: 'blocker-report' } },
        ],
      },
    ]);
    await tick();
    await tick();

    expect(
      Array.from(view.container.querySelectorAll('[data-message-role]'), (node) =>
        node.getAttribute('data-message-id'),
      ),
    ).toEqual(['user', 'assistant', 'notice']);
    const assistant = view.container.querySelector('[data-message-key="assistant"]')!;
    const notice = view.container.querySelector('[data-message-key="notice"]')!;
    expect(assistant.getAttribute('data-streaming')).toBe('true');
    expect(assistant.getAttribute('data-last-assistant')).toBe('true');
    expect(assistant.getAttribute('data-regeneratable')).toBe('true');
    expect(notice.getAttribute('data-streaming')).toBe('false');
    expect(notice.getAttribute('data-last-assistant')).toBe('false');
    expect(notice.getAttribute('data-regeneratable')).toBe('false');
    expect(
      view.container.querySelector('[data-message-id="notice"] [data-testid="mock-edit-submit"]'),
    ).toBeNull();
    expect(view.container.querySelector('[data-after-assistant-message="notice"]')).toBeNull();

    mocks.agentSessionIsStreaming.set(false);
    await tick();
    expect(assistant.getAttribute('data-streaming')).toBe('false');
    expect(view.container.querySelector('[data-message-key="notice"]')).toBe(notice);
  });

  it('does not attach a new pre-output terminal error to the previous assistant row', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      {
        id: 'assistant-dom-1',
        role: 'assistant',
        content: 'visible answer',
        timestamp: '2026-01-01T00:00:00.000Z',
      },
    ]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });

    expect(mocks.reportStreamLifecycle).not.toHaveBeenCalled();
    await tick();
    await tick();

    const assistantRow = view.container.querySelector(
      '[data-message-role="assistant"][data-message-id="assistant-dom-1"]',
    );
    expect(assistantRow).not.toBeNull();
    expect(mocks.reportStreamLifecycle).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: 'render',
        event: 'assistant-message-committed',
        correlationBasis: 'assistant-message',
        blockCount: assistantRow!.querySelectorAll('[data-message-content-block]').length,
        storeStreamState: 'idle',
        callbackResult: 'delivered',
      }),
    );

    mocks.reportStreamLifecycle.mockClear();
    mocks.failureCorrelation.set({ turnIdCorrelation: '12c09885d6571b4e' });
    mocks.chatError.set('terminal failure');
    await tick();
    await tick();

    expect(view.container.querySelector('[data-stream-terminal-error="true"]')).not.toBeNull();
    const errorDiagnostic = mocks.reportStreamLifecycle.mock.calls
      .map(([diagnostic]) => diagnostic)
      .find((diagnostic) => diagnostic.event === 'terminal-error-committed');
    expect(errorDiagnostic).toEqual(
      expect.objectContaining({
        stage: 'render',
        turnIdCorrelation: '12c09885d6571b4e',
        correlationBasis: 'turn',
        terminalErrorVisible: true,
        storeStreamState: 'error',
        callbackResult: 'delivered',
      }),
    );
    expect(errorDiagnostic).not.toHaveProperty('turnCorrelation');
    expect(mocks.reportStreamLifecycle).not.toHaveBeenCalledWith(
      expect.objectContaining({ event: 'assistant-message-committed' }),
    );
  });

  it('labels a DOM-observed terminal error unjoinable when no safe correlation exists', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      {
        id: 'assistant-old-unjoinable',
        role: 'assistant',
        content: 'old answer',
        timestamp: '2026-01-01T00:00:00.000Z',
      },
    ]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });

    await tick();
    await tick();
    mocks.reportStreamLifecycle.mockClear();
    mocks.chatError.set('terminal failure');
    await tick();
    await tick();

    expect(view.container.querySelector('[data-stream-terminal-error="true"]')).not.toBeNull();
    expect(mocks.reportStreamLifecycle).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'terminal-error-committed',
        correlationBasis: 'unjoinable',
        terminalErrorVisible: true,
      }),
    );
    expect(mocks.reportStreamLifecycle).not.toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'terminal-error-committed',
        turnCorrelation: expect.any(String),
      }),
    );
  });

  describe('quota-exceeded recovery banner (#4455)', () => {
    // The workspace host's effective list (PROTOCOL settings.md "Effective
    // provider enablement") for a saved providers.enabled map.
    function hostEnabledProviderIds(
      providers: readonly { id: string; canBeDisabled?: boolean }[],
      enabledProviders: Record<string, boolean>,
      defaultProviderId: string,
    ): string[] {
      return providers
        .filter(
          ({ id, canBeDisabled }) =>
            canBeDisabled === false || (enabledProviders[id] ?? id === defaultProviderId),
        )
        .map(({ id }) => id);
    }

    // Seeds the real provider slices so the banner's alternatives come from
    // the production `selectQuotaRetryProviderIds` policy, not a stubbed list.
    function seedProviderState(
      enabledProviders: Record<string, boolean>,
      defaultProviderId: string,
      providerStatusMap: Record<string, ProviderStatus>,
      catalog = MOCK_PROVIDER_CATALOG,
    ) {
      mocks.storeState = {
        providerCatalog: providerCatalogReducer(
          providerCatalogReducer(providerCatalogInitialState, providerCatalogLoaded(catalog)),
          workspaceCatalogReceived(
            'workspace-a',
            {
              catalog,
              settings: [
                { path: 'model.defaultProvider', value: defaultProviderId },
                { path: 'providers.enabled', value: enabledProviders },
              ] as never,
              enabledProviderIds: hostEnabledProviderIds(
                catalog.providers,
                enabledProviders,
                defaultProviderId,
              ),
              readiness: providerStatusMap,
              specialists: [],
            },
            0,
          ),
        ),
        model: { ...modelInitialState, defaultProviderId },
        providerSettings: { enabledProviders, nonDisableableProviderIds: [] },
        agentAvailability: {
          providerStatusMap,
          providerLoadingMap: {},
          providerUserInfoLoadingMap: {},
          hasCheckedOnce: true,
          watchedTerminalIds: [],
          npxStatus: null,
        },
      };
    }

    // Toggles one provider's enabled flag in place and re-emits the store the
    // way a settings change would: only slices whose selected value actually
    // changed re-notify (see `dedupeEmits`).
    async function setProviderEnabled(providerId: string, enabled: boolean) {
      const state = mocks.storeState as {
        providerSettings: { enabledProviders: Record<string, boolean> };
      };
      mocks.storeState = {
        ...state,
        providerSettings: {
          ...state.providerSettings,
          enabledProviders: { ...state.providerSettings.enabledProviders, [providerId]: enabled },
        },
      };
      const catalogState = (mocks.storeState as StoreState).providerCatalog;
      const snapshot = catalogState.byWorkspaceId!['workspace-a'];
      const defaultProviderId = (mocks.storeState as StoreState).model.defaultProviderId;
      (mocks.storeState as StoreState).providerCatalog = providerCatalogReducer(
        catalogState,
        workspaceCatalogReceived(
          'workspace-a',
          {
            ...snapshot,
            enabledProviderIds: hostEnabledProviderIds(
              snapshot.catalog.providers,
              { ...state.providerSettings.enabledProviders, [providerId]: enabled },
              defaultProviderId,
            ),
            settings: snapshot.settings.map((setting) =>
              setting.path === 'providers.enabled'
                ? {
                    ...setting,
                    value: { ...(setting.value as Record<string, boolean>), [providerId]: enabled },
                  }
                : setting,
            ),
          },
          catalogState.workspaceEpoch ?? 0,
        ),
      );
      (appStore as unknown as { emitState: () => void }).emitState();
      await tick();
      await tick();
    }

    async function renderQuotaFailure(exhaustedProviderId = 'claude-code') {
      mocks.draftGet.mockResolvedValue(null);
      mocks.agentMessages.set([
        {
          id: 'user-quota-1',
          role: 'user',
          content: 'do the thing',
          timestamp: '2026-01-01T00:00:00.000Z',
        },
      ]);
      const view = render(ChatPanel, {
        props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
      });
      await tick();
      await tick();
      mocks.chatError.set('usage limit reached');
      mocks.chatQuotaExceeded.set({ providerId: exhaustedProviderId });
      await tick();
      await tick();
      return view;
    }

    it('names the exhausted provider, offers only eligible alternatives, and retries on click', async () => {
      seedProviderState({ auggie: true, 'claude-code': true, codex: true }, 'claude-code', {
        auggie: { available: true, authenticated: true },
        'claude-code': { available: true, authenticated: true },
        codex: { available: true, authenticated: false },
      });
      const view = await renderQuotaFailure();

      const banner = view.container.querySelector('[data-testid="error-quota-exceeded"]');
      expect(banner).not.toBeNull();
      expect(banner!.textContent).toContain('Anthropic Claude Code');
      expect(view.container.querySelector('[data-testid="error-title"]')).toBeNull();

      const retryButtons = screen.getAllByTestId('retry-with-provider');
      expect(retryButtons.map((button) => button.textContent?.trim())).toEqual([
        expect.stringContaining('Augment Auggie'),
      ]);

      mocks.dispatch.mockClear();
      await fireEvent.click(retryButtons[0]);
      expect(mocks.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'agentSessions/retryWithProviderRequested',
          payload: ['agent-a', 'workspace-a', 'auggie'],
        }),
      );
    });

    it('still offers a plain retry on the exhausted provider, since its quota may have reset', async () => {
      seedProviderState({ auggie: true, 'claude-code': true }, 'claude-code', {
        auggie: { available: true, authenticated: true },
        'claude-code': { available: true, authenticated: true },
      });
      const view = await renderQuotaFailure();

      const banner = view.container.querySelector('[data-testid="error-quota-exceeded"]');
      expect(banner).not.toBeNull();
      expect(banner!.textContent).toMatch(/retry once it resets, or switch provider/i);
      expect(banner!.textContent).not.toMatch(/will not succeed/i);

      const retry = screen.getByTestId('quota-retry-same-provider');
      expect(retry.textContent?.trim()).toBe('Retry');

      mocks.dispatch.mockClear();
      await fireEvent.click(retry);
      await vi.waitFor(() =>
        expect(mocks.dispatch).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'agentSessions/retryLastMessageRequested',
            payload: ['agent-a', 'workspace-a'],
          }),
        ),
      );
      expect(mocks.dispatch).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: 'agentSessions/retryWithProviderRequested' }),
      );
    });

    it('does not offer a disabled default provider the model picker still admits', async () => {
      seedProviderState({ auggie: true, 'claude-code': true, codex: false }, 'codex', {
        auggie: { available: true, authenticated: true },
        'claude-code': { available: true, authenticated: true },
        codex: { available: true, authenticated: true },
      });
      await renderQuotaFailure();

      const offered = screen
        .getAllByTestId('retry-with-provider')
        .map((button) => button.textContent ?? '');
      expect(offered).toHaveLength(1);
      expect(offered[0]).toContain('Augment Auggie');
      expect(offered[0]).not.toContain('OpenAI Codex');
    });

    it('drops an offered default provider when it is disabled while the banner is mounted', async () => {
      // Codex is the default provider, so the model-picker set keeps admitting
      // it after it is disabled and that anchor never re-emits; the banner must
      // still react to the raw enabled flags.
      seedProviderState({ 'claude-code': true, codex: true }, 'codex', {
        'claude-code': { available: true, authenticated: true },
        codex: { available: true, authenticated: true },
      });
      const view = await renderQuotaFailure();
      expect(
        screen.getAllByTestId('retry-with-provider').map((button) => button.textContent ?? ''),
      ).toEqual([expect.stringContaining('OpenAI Codex')]);

      await setProviderEnabled('codex', false);
      expect(screen.queryAllByTestId('retry-with-provider')).toEqual([]);
      const banner = view.container.querySelector('[data-testid="error-quota-exceeded"]');
      expect(banner).not.toBeNull();
      expect(banner!.textContent).not.toMatch(/switch provider/i);

      await setProviderEnabled('codex', true);
      expect(
        screen.getAllByTestId('retry-with-provider').map((button) => button.textContent ?? ''),
      ).toEqual([expect.stringContaining('OpenAI Codex')]);
    });

    it('keeps the quota card with only a plain Retry when no alternative is eligible', async () => {
      seedProviderState({ 'claude-code': true, codex: false }, 'claude-code', {
        'claude-code': { available: true, authenticated: true },
        codex: { available: true, authenticated: true },
      });
      const view = await renderQuotaFailure();

      const banner = view.container.querySelector('[data-testid="error-quota-exceeded"]');
      expect(banner).not.toBeNull();
      expect(banner!.textContent).toMatch(/retry once it resets\./i);
      expect(banner!.textContent).not.toMatch(/switch provider/i);
      expect(screen.queryAllByTestId('retry-with-provider')).toEqual([]);
      expect(screen.getByTestId('quota-retry-same-provider')).toBeTruthy();
      expect(view.container.querySelector('[data-testid="error-title"]')).toBeNull();
    });

    it("labels the provider's Default apart from the named profile that ran out", async () => {
      seedProviderState(
        { 'claude-code': true },
        'claude-code',
        { 'claude-code': { available: true, authenticated: true } },
        {
          ...MOCK_PROVIDER_CATALOG,
          profiles: [
            {
              id: 'work',
              providerRef: 'claude-code@work',
              baseProviderId: 'claude-code',
              name: 'me@example.com',
            },
          ],
        },
      );
      const view = await renderQuotaFailure('claude-code@work');

      expect(
        view.container.querySelector('[data-testid="quota-provider-label"]')?.textContent,
      ).toBe('Anthropic Claude Code · me@example.com');
      const offers = screen.getAllByTestId('retry-with-provider');
      expect(offers.map((button) => button.textContent?.trim())).toEqual([
        'Retry on Anthropic Claude Code · Default',
      ]);

      mocks.dispatch.mockClear();
      await fireEvent.click(offers[0]);
      expect(mocks.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'agentSessions/retryWithProviderRequested',
          payload: ['agent-a', 'workspace-a', 'claude-code'],
        }),
      );
    });
  });

  it('reveals the first progressive row without latching the unread boundary', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.transcriptHydratedOnce.set(false);
    mocks.transcriptHydration.set('loading');
    mocks.initialHistory.set({ target: 20, received: 1, complete: false });
    mocks.initialHistoryPending.set(true);
    mocks.agentMessages.set([
      {
        id: 'progressive-visible',
        role: 'assistant',
        content: 'First visible row',
        timestamp: '2026-01-01T00:00:00.000Z',
      },
    ]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    await tick();
    expect(view.container.querySelector('[data-message-id="progressive-visible"]')).not.toBeNull();
    expect(
      mocks.dispatch.mock.calls.some(
        ([action]) => action.type === 'unreadTracking/startDividerSession',
      ),
    ).toBe(false);
  });

  it('does not claim an assistant row is committed while first hydration hides it', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.transcriptHydratedOnce.set(false);
    mocks.transcriptHydration.set('loading');
    mocks.agentMessages.set([
      {
        id: 'assistant-hidden-1',
        role: 'assistant',
        content: 'not yet visible',
        timestamp: '2026-01-01T00:00:00.000Z',
      },
    ]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });

    await tick();
    await tick();

    expect(
      view.container.querySelector(
        '[data-message-role="assistant"][data-message-id="assistant-hidden-1"]',
      ),
    ).toBeNull();
    expect(mocks.reportStreamLifecycle).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: 'render',
        event: 'assistant-message-not-committed',
        correlationBasis: 'assistant-message',
        blockCount: 0,
        callbackResult: 'ignored',
      }),
    );
  });

  it('restores active typing synchronously when the whole chat panel is recreated', async () => {
    // Stateful mock daemon: the flush-at-unmount save is issued before the
    // remount's get on the same ordered connection, so the daemon answers
    // the revalidation with the saved draft, not a stale null.
    let daemonDraft: { text: string } | null = null;
    mocks.draftGet.mockImplementation(() => Promise.resolve(daemonDraft));
    mocks.draftSet.mockImplementation((_ws: string, _agent: string, text: string) => {
      daemonDraft = text ? { text } : null;
      return Promise.resolve({ ok: true as const, updatedAt: '2026-01-01T00:00:00.000Z' });
    });
    const firstView = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    await fireEvent.input(screen.getByTestId('mock-rich-input-editor'), {
      target: { value: 'survive a sibling update' },
    });

    expect(mocks.chatDrafts['workspace-a::agent-a']).toBeUndefined();
    fireEvent.focusOut(screen.getByTestId('chat-composer-controls-inner'));
    expect(mocks.chatDrafts['workspace-a::agent-a']).toBe('survive a sibling update');
    firstView.unmount();
    render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();

    expect(screen.getByTestId('mock-rich-input').getAttribute('data-value')).toBe(
      'survive a sibling update',
    );
  });

  it('coalesces a burst of draft changes and commits the latest value', async () => {
    mocks.draftGet.mockResolvedValue(null);
    render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    mocks.dispatch.mockClear();

    const editor = screen.getByTestId('mock-rich-input-editor');
    await fireEvent.input(editor, { target: { value: 'a' } });
    await fireEvent.input(editor, { target: { value: 'ab' } });
    await fireEvent.input(editor, { target: { value: 'abc' } });

    const draftActionsOf = () =>
      mocks.dispatch.mock.calls.filter(([action]) => action?.type === 'transientUi/setChatDraft');
    expect(draftActionsOf()).toHaveLength(0);
    fireEvent.focusOut(screen.getByTestId('chat-composer-controls-inner'));

    const draftActions = draftActionsOf();
    expect(draftActions).toHaveLength(1);
    expect(draftActions[0][0].payload).toEqual(['workspace-a', 'agent-a', 'abc']);
  });

  it('keeps the composer mounted (wizard auto-collapsed) when questions arrive mid-typing', async () => {
    mocks.draftGet.mockResolvedValue(null);
    render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    await Promise.resolve();
    await tick();

    const editorBefore = screen.getByTestId('mock-rich-input-editor');
    await fireEvent.input(editorBefore, {
      target: { value: 'keep this draft' },
    });
    mocks.pendingQuestions = { messageId: 'question-1', questions: [] };
    mocks.agentMessages.set([{ id: 'question-1' }]);
    await tick();
    // Auto-collapse resolves synchronously with the pendingQuestions change:
    // the wizard's first render is already the collapsed banner and the
    // composer's input element is NEVER destroyed — the exact same DOM node
    // survives (a transient expanded render would recreate it, dropping
    // editor focus/selection and in-progress IME composition even though the
    // text rebinds).
    expect(screen.getByTestId('question-wizard-slot')).not.toBeNull();
    expect(screen.getByTestId('mock-rich-input-editor')).toBe(editorBefore);
    expect(screen.getByTestId('mock-rich-input').getAttribute('data-value')).toBe(
      'keep this draft',
    );

    mocks.pendingQuestions = null;
    mocks.agentMessages.set([]);
    await tick();
    await tick();

    expect(screen.getByTestId('mock-rich-input').getAttribute('data-value')).toBe(
      'keep this draft',
    );
    expect(mocks.draftGet).toHaveBeenCalledOnce();
  });

  it('does not pass a replaced question set the preceding set draft', async () => {
    mocks.pendingQuestions = { messageId: 'question-old', questions: [{}] };
    mocks.questionUiConsumer.set({
      storageKey: 'chat.questionWizardDraft/agent-a/question-old',
      draft: { idx: 0, answers: [{ sel: [], text: 'old answer', skipped: false }] },
    });
    mocks.agentMessages.set([{ id: 'question-old' }]);
    render(ChatPanel, { props: { workspace: workspace('workspace-a'), agentId: 'agent-a' } });
    await tick();
    expect(screen.getByTestId('question-wizard-capture').dataset.draftAnswerCount).toBe('1');

    mocks.pendingQuestions = { messageId: 'question-new', questions: [{}, {}] };
    mocks.agentMessages.set([{ id: 'question-new' }]);
    await tick();

    expect(screen.getByTestId('question-wizard-capture').dataset.draftAnswerCount).toBe('0');
  });

  it('keeps a returning question expanded when a newer composer draft was typed after answering', async () => {
    mocks.pendingQuestions = { messageId: 'question-retry', questions: [] };
    mocks.agentMessages.set([{ id: 'question-retry' }]);
    render(ChatPanel, { props: { workspace: workspace('workspace-a'), agentId: 'agent-a' } });
    await tick();
    await Promise.resolve();
    await tick();

    mocks.pendingQuestions = null;
    mocks.agentMessages.set([]);
    await tick();
    await fireEvent.input(screen.getByTestId('mock-rich-input-editor'), {
      target: { value: 'Keep this newer draft' },
    });
    mocks.dispatch.mockClear();

    mocks.pendingQuestions = { messageId: 'question-retry', questions: [] };
    mocks.agentMessages.set([{ id: 'question-retry' }]);
    await tick();
    const registration = mocks.dispatch.mock.calls.find(
      ([action]) => action?.type === 'questionUi/wizardConsumed',
    );
    expect(registration).toBeDefined();
    expect(registration![0].payload[5]).toBe(false);
    expect(screen.getByTestId('mock-rich-input').getAttribute('data-value')).toBe(
      'Keep this newer draft',
    );
  });

  it('retains the empty composer as noninteractive while questions are expanded and restores it when cleared', async () => {
    mocks.draftGet.mockResolvedValue(null);
    render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    await Promise.resolve();
    await tick();

    const editor = screen.getByTestId('mock-rich-input-editor') as HTMLInputElement;
    const composer = screen.getByTestId('question-composer-input');
    const questionComposer = screen.getByTestId('question-composer');
    expect(editor.value).toBe('');
    expect(questionComposer.getAttribute('data-expanded')).toBe('false');
    expect(composer.contains(editor)).toBe(true);
    expect(composer.inert).toBe(false);
    expect(editor.closest('[aria-hidden="true"]')).toBeNull();

    mocks.pendingQuestions = { messageId: 'question-1', questions: [] };
    mocks.agentMessages.set([{ id: 'question-1' }]);
    await tick();
    expect(screen.getByTestId('question-wizard-slot')).not.toBeNull();
    expect(questionComposer.getAttribute('data-expanded')).toBe('true');
    expect(screen.getByTestId('mock-rich-input-editor')).toBe(editor);
    expect(editor.value).toBe('');
    expect(composer.contains(editor)).toBe(true);
    expect(composer.inert).toBe(true);
    expect(editor.closest('[aria-hidden="true"]')).toBe(composer);

    mocks.pendingQuestions = null;
    mocks.agentMessages.set([]);
    await tick();
    await Promise.resolve();
    await tick();
    expect(questionComposer.getAttribute('data-expanded')).toBe('false');
    expect(screen.getByTestId('mock-rich-input-editor')).toBe(editor);
    expect(editor.value).toBe('');
    expect(composer.contains(editor)).toBe(true);
    expect(composer.inert).toBe(false);
    expect(editor.closest('[aria-hidden="true"]')).toBeNull();
    mocks.dispatch.mockClear();
    await fireEvent.input(editor, { target: { value: 'ready after questions' } });
    expect(screen.getByTestId('mock-rich-input').getAttribute('data-value')).toBe(
      'ready after questions',
    );
    fireEvent.focusOut(screen.getByTestId('chat-composer-controls-inner'));
    const draftActions = mocks.dispatch.mock.calls.filter(
      ([action]) => action?.type === 'transientUi/setChatDraft',
    );
    expect(draftActions).toHaveLength(1);
    expect(draftActions[0][0].payload).toEqual(['workspace-a', 'agent-a', 'ready after questions']);
  });

  it('does not overwrite typing that races delayed draft hydration', async () => {
    const draft = deferred<{ text: string }>();
    mocks.draftGet.mockReturnValue(draft.promise);
    render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();

    draft.resolve({ text: 'restored draft' });
    await Promise.resolve();
    await tick();
    await fireEvent.input(screen.getByTestId('mock-rich-input-editor'), {
      target: { value: 'restored draft plus new typing' },
    });
    await vi.advanceTimersByTimeAsync(50);

    expect(screen.getByTestId('mock-rich-input').getAttribute('data-value')).toBe(
      'restored draft plus new typing',
    );
  });

  it('ignores a pending draft restore while inactive and restores again on reactivation', async () => {
    const inactiveRestore = deferred<{ text: string }>();
    mocks.draftGet
      .mockImplementationOnce(() => inactiveRestore.promise)
      .mockResolvedValueOnce({ text: 'restored when active' });
    const currentWorkspace = workspace('workspace-a');
    const view = render(ChatPanel, {
      props: { workspace: currentWorkspace, agentId: 'agent-a', isActive: true },
    });
    await tick();

    await view.rerender({ workspace: currentWorkspace, agentId: 'agent-a', isActive: false });
    inactiveRestore.resolve({ text: 'must stay inactive' });
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(50);
    expect(screen.getByTestId('mock-rich-input').getAttribute('data-value')).toBe('');

    await view.rerender({ workspace: currentWorkspace, agentId: 'agent-a', isActive: true });
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(50);
    expect(screen.getByTestId('mock-rich-input').getAttribute('data-value')).toBe(
      'restored when active',
    );
  });

  it('keeps the composer clear when a pending draft restore resolves after send', async () => {
    const draft = deferred<{ text: string }>();
    mocks.draftGet.mockReturnValue(draft.promise);
    mocks.draftClear.mockResolvedValue({ ok: true });
    render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();

    await fireEvent.input(screen.getByTestId('mock-rich-input-editor'), {
      target: { value: 'send this once' },
    });
    await fireEvent.click(screen.getByTestId('mock-input-submit'));
    await tick();

    expect(screen.getByTestId('mock-rich-input').getAttribute('data-value')).toBe('');
    expect(mocks.draftClear).toHaveBeenCalledWith('workspace-a', 'agent-a');
    // The checked multi-panel context rode along with this send, so it is
    // released before the backend draft clear is issued.
    const clearCheckedIndex = mocks.dispatch.mock.calls.findIndex(
      ([action]) => action?.type === 'multiPanelContext/clearChecked',
    );
    expect(clearCheckedIndex).toBeGreaterThanOrEqual(0);
    expect(mocks.dispatch.mock.invocationCallOrder[clearCheckedIndex]).toBeLessThan(
      mocks.draftClear.mock.invocationCallOrder[0],
    );

    draft.resolve({ text: 'send this once' });
    await Promise.resolve();
    await tick();
    await vi.advanceTimersByTimeAsync(60);

    expect(screen.getByTestId('mock-rich-input').getAttribute('data-value')).toBe('');
  });

  it('keeps the daemon-owned initial prompt until its user row arrives while displaying a separate new submission', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.draftClear.mockResolvedValue({ ok: true });
    const view = render(ChatPanel, {
      props: {
        workspace: workspace('workspace-a'),
        agentId: 'agent-a',
        initialPrompt: 'Initial daemon prompt',
      },
    });
    await tick();
    expect(
      view.container.querySelectorAll('[data-message-key="pending-initial-message"]'),
    ).toHaveLength(1);
    await fireEvent.input(screen.getByTestId('mock-rich-input-editor'), {
      target: { value: 'Separate follow-up' },
    });
    await fireEvent.click(screen.getByTestId('mock-input-submit'));
    expect(view.container.querySelectorAll('[data-send-app-message-id]')).toHaveLength(1);
    expect(
      view.container.querySelectorAll('[data-message-key="pending-initial-message"]'),
    ).toHaveLength(1);
    mocks.agentMessages.set([
      optimisticUserMessage('initial-daemon-app-id', 'Initial daemon prompt'),
    ]);
    await tick();
    expect(view.container.querySelector('[data-message-key="pending-initial-message"]')).toBeNull();
    expect(view.container.querySelectorAll('[data-send-app-message-id]')).toHaveLength(2);
  });

  it('hides staged content on workspace rebind and on participation loss', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.draftClear.mockResolvedValue({ ok: true });
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    await fireEvent.input(screen.getByTestId('mock-rich-input-editor'), {
      target: { value: 'Private pending content' },
    });
    await fireEvent.click(screen.getByTestId('mock-input-submit'));
    const id = latestSentAppMessageId();
    expect(view.container.querySelector(`[data-send-app-message-id="${id}"]`)).not.toBeNull();
    await view.rerender({ workspace: workspace('workspace-b'), agentId: 'agent-a' });
    (appStore as unknown as { emitState(): void }).emitState();
    await tick();
    expect(view.container.querySelector(`[data-send-app-message-id="${id}"]`)).toBeNull();
    await view.rerender({ workspace: workspace('workspace-a'), agentId: 'agent-a' });
    appStore.dispatch(
      setWorkspaceEntity({ ...workspace('workspace-a'), myRole: 'viewer', canManage: false }),
    );
    await tick();
    expect(view.container.querySelector(`[data-send-app-message-id="${id}"]`)).toBeNull();
  });

  it('animates immediately into the staged row before transcript preparation', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.draftClear.mockResolvedValue({ ok: true });
    render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();

    await fireEvent.input(screen.getByTestId('mock-rich-input-editor'), {
      target: { value: 'send without an optimistic transcript row' },
    });
    await fireEvent.click(screen.getByTestId('mock-input-submit'));
    await tick();
    await Promise.resolve();
    expect(mocks.animateMessageSend).toHaveBeenCalledOnce();
    expect(document.querySelector('[data-message-send-transition]')).toBeNull();
  });

  it('removes a pending send launch bubble when the panel is destroyed', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.draftClear.mockResolvedValue({ ok: true });
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();

    await fireEvent.input(screen.getByTestId('mock-rich-input-editor'), {
      target: { value: 'pending handoff' },
    });
    (screen.getByTestId('mock-input-submit') as HTMLButtonElement).click();
    const bubble = mocks.createMessageSendLaunchBubble.mock.results.at(-1)?.value as HTMLElement;
    expect(bubble.isConnected).toBe(true);

    view.unmount();
    expect(bubble.isConnected).toBe(false);
  });

  it.each([false, true])(
    'hands the staged row to delayed transcript content without duplicate content or focus loss (condensed=%s)',
    async (condensed) => {
      mocks.collapseToolRuns.set(condensed);
      mocks.draftGet.mockResolvedValue(null);
      mocks.draftClear.mockResolvedValue({ ok: true });
      const finish = deferred<void>();
      mocks.animateMessageSend.mockImplementation(
        async ({ launchBubble }: { launchBubble?: HTMLElement | null }) => {
          await finish.promise;
          launchBubble?.remove();
        },
      );
      const view = render(ChatPanel, {
        props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
      });
      await tick();
      const editor = screen.getByTestId('mock-rich-input-editor');
      editor.focus();
      await fireEvent.input(editor, { target: { value: 'delayed optimistic row' } });
      (screen.getByTestId('mock-input-submit') as HTMLButtonElement).click();

      await vi.advanceTimersByTimeAsync(2500);
      const appMessageId = latestSentAppMessageId();
      mocks.agentMessages.set([optimisticUserMessage(appMessageId, 'delayed optimistic row')]);
      await tick();
      await Promise.resolve();
      await tick();

      expect(mocks.animateMessageSend).toHaveBeenCalledOnce();
      expect(
        view.container.querySelectorAll(`[data-send-app-message-id="${appMessageId}"]`),
      ).toHaveLength(1);
      expect(
        view.container
          .querySelector<HTMLElement>(`[data-send-app-message-id="${appMessageId}"]`)
          ?.getAttribute('aria-hidden'),
      ).toBe('true');
      expect(document.activeElement).toBe(editor);
      finish.resolve();
      await Promise.resolve();
      await tick();

      const row = view.container.querySelector<HTMLElement>(
        `[data-send-app-message-id="${appMessageId}"]`,
      );
      expect(row?.getAttribute('aria-hidden')).not.toBe('true');
      expect(document.querySelector('[data-message-send-transition]')).toBeNull();
      expect(document.activeElement).toBe(editor);
    },
  );

  it('aborts an active handoff on destroy and removes its launch bubble', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.draftClear.mockResolvedValue({ ok: true });
    let signal: AbortSignal | undefined;
    mocks.animateMessageSend.mockImplementation(
      ({
        signal: nextSignal,
        launchBubble,
      }: {
        signal?: AbortSignal;
        launchBubble?: HTMLElement | null;
      }) =>
        new Promise<void>((resolve) => {
          signal = nextSignal;
          nextSignal?.addEventListener(
            'abort',
            () => {
              launchBubble?.remove();
              resolve();
            },
            { once: true },
          );
        }),
    );
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    await fireEvent.input(screen.getByTestId('mock-rich-input-editor'), {
      target: { value: 'active handoff' },
    });
    await fireEvent.click(screen.getByTestId('mock-input-submit'));
    const appMessageId = latestSentAppMessageId();
    mocks.agentMessages.set([optimisticUserMessage(appMessageId, 'active handoff')]);
    await tick();
    await Promise.resolve();
    await tick();
    expect(signal?.aborted).toBe(false);

    view.unmount();

    expect(signal?.aborted).toBe(true);
    expect(document.querySelector('[data-message-send-transition]')).toBeNull();
  });

  it('aborts an active handoff when the mounted panel changes agent', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.draftClear.mockResolvedValue({ ok: true });
    let signal: AbortSignal | undefined;
    mocks.animateMessageSend.mockImplementation(
      ({ signal: nextSignal }: { signal?: AbortSignal }) =>
        new Promise<void>((resolve) => {
          signal = nextSignal;
          nextSignal?.addEventListener('abort', () => resolve(), { once: true });
        }),
    );
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    await fireEvent.input(screen.getByTestId('mock-rich-input-editor'), {
      target: { value: 'handoff before agent rebind' },
    });
    await fireEvent.click(screen.getByTestId('mock-input-submit'));
    const appMessageId = latestSentAppMessageId();
    mocks.agentMessages.set([optimisticUserMessage(appMessageId, 'handoff before agent rebind')]);
    await tick();
    await Promise.resolve();
    await tick();
    expect(signal?.aborted).toBe(false);

    await view.rerender({ workspace: workspace('workspace-a'), agentId: 'agent-b' });
    await tick();

    expect(signal?.aborted).toBe(true);
  });

  it('keeps rapid ordinary sends unique while their immediate handoff is in flight', async () => {
    mocks.draftGet.mockResolvedValue(null);
    const finish = deferred<void>();
    mocks.animateMessageSend.mockImplementation(async ({ launchBubble }) => {
      await finish.promise;
      launchBubble?.remove();
    });
    mocks.draftClear.mockResolvedValue({ ok: true });
    render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();

    for (const text of ['first rapid send', 'second rapid send']) {
      await fireEvent.input(screen.getByTestId('mock-rich-input-editor'), {
        target: { value: text },
      });
      await fireEvent.click(screen.getByTestId('mock-input-submit'));
    }
    const sendActions = mocks.dispatch.mock.calls
      .map(([action]) => action)
      .filter((action) => action?.type === 'chatState/sendMessage');
    const identities = sendActions.map((action) => action.payload.payload.userAppMessageId);

    expect(new Set(identities).size).toBe(2);
    expect(mocks.createMessageSendLaunchBubble).toHaveBeenCalledTimes(2);
    expect(mocks.animateMessageSend).toHaveBeenCalledTimes(2);
    expect(document.querySelectorAll('[data-message-send-transition]')).toHaveLength(2);
    finish.resolve();
    await Promise.resolve();
    await tick();
    expect(document.querySelector('[data-message-send-transition]')).toBeNull();
  });

  it('re-engages follow and scrolls to the bottom on send even when scrolled up', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'hello', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    const scrollContainer = view.container.querySelector('.overflow-y-auto') as HTMLDivElement;

    // Simulate the user scrolling up mid-conversation: auto-follow disengages.
    mocks.followBottomOptions?.onFollowChange?.(false);
    await tick();
    vi.mocked(scrollToBottomUtil).mockClear();

    await fireEvent.input(screen.getByTestId('mock-rich-input-editor'), {
      target: { value: 'sent from a scrolled-up transcript' },
    });
    await fireEvent.click(screen.getByTestId('mock-input-submit'));
    await tick();
    await Promise.resolve();
    await tick();

    expect(vi.mocked(scrollToBottomUtil)).toHaveBeenCalledWith(scrollContainer);

    // Follow was re-engaged: the unmount-time cache records follow=true.
    view.unmount();
    expect(getCachedChatScroll('workspace-a', 'agent-a')).toMatchObject({
      shouldFollowBottom: true,
    });
  });

  it('re-engages follow and scrolls to the bottom on send even when drafts.clear never settles', async () => {
    // Regression: the followBottom branch of performLocalSendCleanup used to
    // run after `await appClient.drafts.clear(...)`, so a stalled (or
    // rejecting) clear delayed or skipped the scroll + follow re-lock. It must
    // run synchronously, before the drafts round-trip.
    mocks.draftGet.mockResolvedValue(null);
    mocks.draftClear.mockReturnValue(new Promise(() => {}));
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'hello', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    const scrollContainer = view.container.querySelector('.overflow-y-auto') as HTMLDivElement;

    // Simulate the user scrolling up mid-conversation: auto-follow disengages.
    mocks.followBottomOptions?.onFollowChange?.(false);
    await tick();
    vi.mocked(scrollToBottomUtil).mockClear();

    await fireEvent.input(screen.getByTestId('mock-rich-input-editor'), {
      target: { value: 'sent while drafts.clear hangs' },
    });
    await fireEvent.click(screen.getByTestId('mock-input-submit'));
    await tick();

    // The clear is still pending, yet the scroll + re-lock already happened,
    // and the checked multi-panel context was already released.
    expect(mocks.draftClear).toHaveBeenCalledWith('workspace-a', 'agent-a');
    expect(vi.mocked(scrollToBottomUtil)).toHaveBeenCalledWith(scrollContainer);
    expect(dispatchedTypes()).toContain('multiPanelContext/clearChecked');

    // Follow was re-engaged: the unmount-time cache records follow=true.
    view.unmount();
    expect(getCachedChatScroll('workspace-a', 'agent-a')).toMatchObject({
      shouldFollowBottom: true,
    });
  });

  it('folds a same-frame editor selection into the send cleanup instead of re-checking it', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.draftClear.mockResolvedValue({ ok: true });
    render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();

    await fireEvent.input(screen.getByTestId('mock-rich-input-editor'), {
      target: { value: 'send with a selection made this frame' },
    });
    window.dispatchEvent(
      new CustomEvent('editor:selection-change', {
        detail: {
          text: 'const answer = 42;',
          file: 'src/app.ts',
          language: 'typescript',
          source: 'editor',
        },
      }),
    );
    // The selection write is still deferred to the next animation frame.
    expect(dispatchedTypes()).not.toContain('multiPanelContext/setSelection');

    await fireEvent.click(screen.getByTestId('mock-input-submit'));
    await tick();

    // The deferred write lands before the checked context is released, so the
    // selection is part of the cleared set rather than a survivor of it.
    const types = dispatchedTypes();
    const setSelectionIndex = types.indexOf('multiPanelContext/setSelection');
    const clearCheckedIndex = types.indexOf('multiPanelContext/clearChecked');
    expect(setSelectionIndex).toBeGreaterThanOrEqual(0);
    expect(clearCheckedIndex).toBeGreaterThan(setSelectionIndex);

    // Any frame left in the queue must not re-check the selection after cleanup.
    while (frames.length > 0) flushFrame();
    await tick();
    expect(dispatchedTypes().lastIndexOf('multiPanelContext/setSelection')).toBe(setSelectionIndex);
  });

  it('re-engages follow and scrolls to the bottom on edit-and-regenerate when scrolled up', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      { id: 'u1', role: 'user', content: 'original prompt', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    const scrollContainer = view.container.querySelector('.overflow-y-auto') as HTMLDivElement;

    // Simulate the user scrolling up mid-conversation: auto-follow disengages.
    mocks.followBottomOptions?.onFollowChange?.(false);
    await tick();
    vi.mocked(scrollToBottomUtil).mockClear();

    // Confirm an edit-and-regenerate on the user message.
    await fireEvent.click(screen.getByTestId('mock-edit-submit'));
    await tick();
    await Promise.resolve();
    await tick();

    expect(vi.mocked(scrollToBottomUtil)).toHaveBeenCalledWith(scrollContainer);

    // Follow was re-engaged: the unmount-time cache records follow=true.
    view.unmount();
    expect(getCachedChatScroll('workspace-a', 'agent-a')).toMatchObject({
      shouldFollowBottom: true,
    });
  });

  it.each([false, true])(
    'preserves incoming shared attachments when changing pairs (cached=%s)',
    async (cached) => {
      const incoming = {
        id: 'incoming',
        type: 'file' as const,
        label: 'incoming.png',
        imageData: 'aW5jb21pbmc=',
        imageMimeType: 'image/png',
      };
      const outgoing = { ...incoming, id: 'outgoing', label: 'outgoing.png' };
      mocks.transientUi = transientUiReducer(
        transientUiReducer(
          initialTransientUi,
          setComposerContextItems('workspace-a', 'agent-a', [outgoing]),
        ),
        setComposerContextItems('workspace-b', 'agent-b', [incoming]),
      );
      if (cached) setCachedDraft('workspace-b', 'agent-b', { text: '', attachments: [] });
      const restore = deferred<null>();
      mocks.draftGet.mockImplementation((workspaceId: string) =>
        workspaceId === 'workspace-a' ? Promise.resolve(null) : restore.promise,
      );
      const view = render(ChatPanel, {
        props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
      });
      await tick();
      await view.rerender({ workspace: workspace('workspace-b'), agentId: 'agent-b' });
      await tick();
      expect(selectComposerContextItems.select(appStore.state, 'workspace-b', 'agent-b')).toEqual([
        incoming,
      ]);
      expect(selectComposerContextItems.select(appStore.state, 'workspace-a', 'agent-a')).toEqual([
        outgoing,
      ]);
      expect(screen.getByTestId('mock-context-incoming')).toBeTruthy();
      expect(screen.getByTestId('mock-rich-input').getAttribute('data-input-locked')).toBe(
        String(!cached),
      );
      restore.resolve(null);
      await Promise.resolve();
      await tick();
      expect(screen.getByTestId('mock-context-incoming')).toBeTruthy();
      await vi.advanceTimersByTimeAsync(550);
      expect(mocks.draftSet).toHaveBeenCalledWith('workspace-b', 'agent-b', '', [incoming]);
    },
  );

  it('keeps draft restore and save ownership with the rebound workspace and agent', async () => {
    const draftA = deferred<{ text: string }>();
    const draftB = deferred<{ text: string }>();
    mocks.draftGet.mockImplementation((workspaceId: string) =>
      workspaceId === 'workspace-a' ? draftA.promise : draftB.promise,
    );
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();

    await view.rerender({ workspace: workspace('workspace-b'), agentId: 'agent-b' });
    await tick();
    draftA.resolve({ text: 'draft from A' });
    await Promise.resolve();
    await tick();
    expect(screen.getByTestId('mock-rich-input').getAttribute('data-value')).toBe('');

    draftB.resolve({ text: 'draft from B' });
    await Promise.resolve();
    await tick();
    expect(screen.getByTestId('mock-rich-input').getAttribute('data-value')).toBe('draft from B');

    await fireEvent.input(screen.getByTestId('mock-rich-input-editor'), {
      target: { value: 'draft from B plus typing' },
    });
    await vi.advanceTimersByTimeAsync(550);
    expect(mocks.draftSet).toHaveBeenCalledWith(
      'workspace-b',
      'agent-b',
      'draft from B plus typing',
      undefined,
    );
    expect(mocks.draftSet).not.toHaveBeenCalledWith('workspace-b', 'agent-b', 'draft from A');
    expect(mocks.draftSet).not.toHaveBeenCalledWith('workspace-a', 'agent-a', expect.anything());
  });

  it('flushes the pending debounced draft save on unmount instead of dropping it', async () => {
    mocks.draftGet.mockResolvedValue(null);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    await Promise.resolve();
    await tick();

    await fireEvent.input(screen.getByTestId('mock-rich-input-editor'), {
      target: { value: 'final keystrokes' },
    });
    await vi.advanceTimersByTimeAsync(200);
    expect(mocks.draftSet).not.toHaveBeenCalled();

    view.unmount();

    expect(mocks.draftSet).toHaveBeenCalledWith(
      'workspace-a',
      'agent-a',
      'final keystrokes',
      undefined,
    );
  });

  it('flushes the pending debounced draft save when rebinding to another agent', async () => {
    mocks.draftGet.mockResolvedValue(null);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    await Promise.resolve();
    await tick();

    await fireEvent.input(screen.getByTestId('mock-rich-input-editor'), {
      target: { value: 'typed just before switching' },
    });
    await vi.advanceTimersByTimeAsync(200);
    expect(mocks.draftSet).not.toHaveBeenCalled();

    await view.rerender({ workspace: workspace('workspace-b'), agentId: 'agent-b' });
    await tick();

    expect(mocks.draftSet).toHaveBeenCalledWith(
      'workspace-a',
      'agent-a',
      'typed just before switching',
      undefined,
    );
    expect(screen.getByTestId('mock-rich-input').getAttribute('data-value')).toBe('');
  });

  it('gates the composer silently during a slow first restore without showing a loading indicator', async () => {
    const draft = deferred<{ text: string } | null>();
    mocks.draftGet.mockReturnValue(draft.promise);
    render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();

    expect(screen.getByTestId('mock-rich-input').getAttribute('data-input-locked')).toBe('true');
    expect(screen.queryByTestId('chat-draft-loading-gate')).toBeNull();

    await vi.advanceTimersByTimeAsync(500);
    expect(screen.getByTestId('mock-rich-input').getAttribute('data-input-locked')).toBe('true');
    expect(screen.queryByTestId('chat-draft-loading-gate')).toBeNull();
    expect(screen.queryByText(/Loading draft message/i)).toBeNull();

    draft.resolve({ text: 'restored draft' });
    await Promise.resolve();
    await tick();

    expect(screen.queryByTestId('chat-draft-loading-gate')).toBeNull();
    expect(screen.getByTestId('mock-rich-input').getAttribute('data-input-locked')).toBe('false');
    expect(screen.getByTestId('mock-rich-input').getAttribute('data-value')).toBe('restored draft');
  });

  it('releases the composer gate after 5s if the draft restore hangs', async () => {
    mocks.draftGet.mockReturnValue(new Promise(() => {}));
    render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();

    await vi.advanceTimersByTimeAsync(500);
    expect(screen.queryByTestId('chat-draft-loading-gate')).toBeNull();
    expect(screen.getByTestId('mock-rich-input').getAttribute('data-input-locked')).toBe('true');

    await vi.advanceTimersByTimeAsync(4500);
    expect(screen.queryByTestId('chat-draft-loading-gate')).toBeNull();
    expect(screen.getByTestId('mock-rich-input').getAttribute('data-input-locked')).toBe('false');
  });

  it('settles only a current-owner restore error and saves after the user edits', async () => {
    const draftA = deferred<never>();
    const draftB = deferred<never>();
    mocks.draftGet.mockImplementation((workspaceId: string) =>
      workspaceId === 'workspace-a' ? draftA.promise : draftB.promise,
    );
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();

    await view.rerender({ workspace: workspace('workspace-b'), agentId: 'agent-b' });
    draftA.reject(new Error('stale restore failed'));
    await Promise.resolve();
    await tick();
    await vi.advanceTimersByTimeAsync(500);
    expect(mocks.draftSet).not.toHaveBeenCalled();

    draftB.reject(new Error('current restore failed'));
    await Promise.resolve();
    await tick();
    await vi.advanceTimersByTimeAsync(500);
    expect(mocks.draftSet).not.toHaveBeenCalled();
    expect(mocks.draftClear).not.toHaveBeenCalled();

    await fireEvent.input(screen.getByTestId('mock-rich-input-editor'), {
      target: { value: 'local edit after restore failure' },
    });
    await tick();
    await vi.advanceTimersByTimeAsync(500);

    expect(mocks.draftSet).toHaveBeenCalledOnce();
    expect(mocks.draftSet).toHaveBeenCalledWith(
      'workspace-b',
      'agent-b',
      'local edit after restore failure',
      undefined,
    );
  });

  it('tears down container-owned prompt tracking when destroyed immediately', async () => {
    mocks.draftGet.mockResolvedValue(null);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    expect(frames.length).toBeGreaterThan(0);

    view.unmount();
    flushFrame();

    expect(mocks.resizeConstructor).not.toHaveBeenCalled();
    expect(mocks.resizeDisconnect).not.toHaveBeenCalled();
    expect(frames).toHaveLength(0);
  });

  it('releases the retained chat PR lease while inactive and reacquires on return', async () => {
    mocks.draftGet.mockResolvedValue(null);
    const currentWorkspace = workspace('workspace-a');
    const view = render(ChatPanel, {
      props: { workspace: currentWorkspace, agentId: 'agent-a', isActive: true },
    });
    await tick();
    const leases = () =>
      mocks.dispatch.mock.calls
        .map(([action]) => action)
        .filter(
          (action) =>
            action.type === 'prMonitor/subscribeRequested' ||
            action.type === 'prMonitor/unsubscribeRequested',
        );
    expect(leases()).toEqual([
      expect.objectContaining({ type: 'prMonitor/subscribeRequested', payload: ['workspace-a'] }),
    ]);

    await view.rerender({ workspace: currentWorkspace, agentId: 'agent-a', isActive: false });
    await tick();
    expect(leases().map((action) => action.type)).toEqual([
      'prMonitor/subscribeRequested',
      'prMonitor/unsubscribeRequested',
    ]);

    await view.rerender({ workspace: currentWorkspace, agentId: 'agent-a', isActive: true });
    await tick();
    expect(leases().map((action) => action.type)).toEqual([
      'prMonitor/subscribeRequested',
      'prMonitor/unsubscribeRequested',
      'prMonitor/subscribeRequested',
    ]);
    view.unmount();
    expect(leases().map((action) => action.type)).toEqual([
      'prMonitor/subscribeRequested',
      'prMonitor/unsubscribeRequested',
      'prMonitor/subscribeRequested',
      'prMonitor/unsubscribeRequested',
    ]);
  });

  it('does not acquire a PR lease when hydration mounts an inactive retained footer', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.transcriptHydratedOnce.set(false);
    mocks.transcriptHydration.set('loading');
    const currentWorkspace = workspace('workspace-a');
    const view = render(ChatPanel, {
      props: { workspace: currentWorkspace, agentId: 'agent-a', isActive: false },
    });
    await tick();
    mocks.transcriptHydration.set('settled');
    mocks.transcriptHydratedOnce.set(true);
    await tick();
    expect(dispatchedTypes()).not.toContain('prMonitor/subscribeRequested');

    await view.rerender({ workspace: currentWorkspace, agentId: 'agent-a', isActive: true });
    await tick();
    expect(mocks.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'prMonitor/subscribeRequested',
        payload: ['workspace-a'],
      }),
    );
  });

  it('releases saga read interest, observers, and scroll actions while inactive and restores them', async () => {
    mocks.draftGet.mockResolvedValue(null);
    const currentWorkspace = workspace('workspace-a');
    const view = render(ChatPanel, {
      props: { workspace: currentWorkspace, agentId: 'agent-a', isActive: true },
    });
    await tick();

    expect(mocks.listenSync).not.toHaveBeenCalled();
    const readRequest = mocks.dispatch.mock.calls
      .map(([action]) => action)
      .find((action) => action.type === 'git/readRequested');
    expect(readRequest?.payload).toEqual([
      'workspace-a',
      expect.any(String),
      expect.any(String),
      { kind: 'autoCommitStatus', agentId: 'agent-a' },
    ]);
    expect(mocks.followBottomOptions?.enabled).toBe(true);

    flushFrame();
    const transcript = screen.getByTestId('chat-transcript-scroll-viewport');
    const sizeObserverCallback = mocks.resizeConstructor.mock.calls[0]?.[0] as
      ResizeObserverCallback | undefined;
    sizeObserverCallback?.(
      [{ target: transcript, contentRect: { height: 600 } }] as unknown as ResizeObserverEntry[],
      {} as ResizeObserver,
    );
    await tick();
    expect(mocks.pinnedPromptOptions?.enabled).toBe(true);

    const disconnectsBeforeDeactivate = mocks.resizeDisconnect.mock.calls.length;
    await view.rerender({ workspace: currentWorkspace, agentId: 'agent-a', isActive: false });
    await tick();

    expect(mocks.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'git/releaseRead',
        payload: readRequest.payload.slice(0, 3),
      }),
    );
    expect(mocks.followBottomOptions?.enabled).toBe(false);
    expect(mocks.pinnedPromptOptions?.enabled).toBe(false);
    expect(mocks.resizeDisconnect.mock.calls.length).toBeGreaterThan(disconnectsBeforeDeactivate);

    await view.rerender({ workspace: currentWorkspace, agentId: 'agent-a', isActive: true });
    await tick();
    expect(mocks.listenSync).not.toHaveBeenCalled();
    const readRequests = mocks.dispatch.mock.calls
      .map(([action]) => action)
      .filter((action) => action.type === 'git/readRequested');
    expect(readRequests).toHaveLength(2);
    expect(readRequests[1].payload[1]).toBe(readRequest.payload[1]);
    expect(readRequests[1].payload[2]).not.toBe(readRequest.payload[2]);
    expect(mocks.followBottomOptions?.enabled).toBe(true);
  });

  it('cancels pending spacer work on deactivation and permits a fresh active schedule', async () => {
    mocks.draftGet.mockResolvedValue(null);
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const currentWorkspace = workspace('workspace-a');
    const view = render(ChatPanel, {
      props: { workspace: currentWorkspace, agentId: 'agent-a', isActive: true },
    });
    await tick();
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'first', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    await tick();

    const spacerCallIndex = setTimeoutSpy.mock.calls.findLastIndex(([, delay]) => delay === 400);
    expect(spacerCallIndex).toBeGreaterThanOrEqual(0);
    const spacerTimer = setTimeoutSpy.mock.results[spacerCallIndex]?.value;
    const staleSpacerCallback = setTimeoutSpy.mock.calls[spacerCallIndex]?.[0] as () => void;

    await view.rerender({ workspace: currentWorkspace, agentId: 'agent-a', isActive: false });
    expect(clearTimeoutSpy).toHaveBeenCalledWith(spacerTimer);
    const dispatchCount = mocks.dispatch.mock.calls.length;
    staleSpacerCallback();
    expect(mocks.dispatch).toHaveBeenCalledTimes(dispatchCount);

    const schedulesBeforeReactivate = setTimeoutSpy.mock.calls.filter(
      ([, delay]) => delay === 400,
    ).length;
    await view.rerender({ workspace: currentWorkspace, agentId: 'agent-a', isActive: true });
    mocks.agentMessages.set([
      { id: 'm2', role: 'assistant', content: 'second', timestamp: '2026-01-01T00:00:01.000Z' },
    ]);
    await tick();
    expect(setTimeoutSpy.mock.calls.filter(([, delay]) => delay === 400).length).toBeGreaterThan(
      schedulesBeforeReactivate,
    );
  });

  it('restarts a pending search debounce when a retained panel reactivates', async () => {
    const highlightPasses = installSearchHighlightSpy();
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([searchableAssistant('message-a', 'reactivation needle')]);
    const currentWorkspace = workspace('workspace-a');
    const view = render(ChatPanel, {
      props: {
        workspace: currentWorkspace,
        agentId: 'agent-a',
        isActive: true,
        isPanelFocused: true,
      },
    });
    await tick();
    const search = await openChatSearch();
    await fireEvent.input(search, { target: { value: 'needle' } });

    await view.rerender({
      workspace: currentWorkspace,
      agentId: 'agent-a',
      isActive: false,
      isPanelFocused: true,
    });
    await vi.advanceTimersByTimeAsync(300);
    expect(screen.queryByText('1 / 1')).toBeNull();

    await view.rerender({
      workspace: currentWorkspace,
      agentId: 'agent-a',
      isActive: true,
      isPanelFocused: true,
    });
    await settleSearchHighlight();
    expect(screen.getByText('1 / 1')).toBeTruthy();
    expect(highlightPasses()).toBe(1);
  });

  it('keeps one restartable search through rapid activation changes', async () => {
    const highlightPasses = installSearchHighlightSpy();
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([searchableAssistant('message-a', 'rapid needle')]);
    const currentWorkspace = workspace('workspace-a');
    const view = render(ChatPanel, {
      props: {
        workspace: currentWorkspace,
        agentId: 'agent-a',
        isActive: true,
        isPanelFocused: true,
      },
    });
    await tick();
    await fireEvent.input(await openChatSearch(), { target: { value: 'needle' } });

    await view.rerender({
      workspace: currentWorkspace,
      agentId: 'agent-a',
      isActive: false,
      isPanelFocused: true,
    });
    await view.rerender({
      workspace: currentWorkspace,
      agentId: 'agent-a',
      isActive: true,
      isPanelFocused: true,
    });
    await vi.advanceTimersByTimeAsync(50);
    await view.rerender({
      workspace: currentWorkspace,
      agentId: 'agent-a',
      isActive: false,
      isPanelFocused: true,
    });
    await vi.advanceTimersByTimeAsync(200);
    expect(highlightPasses()).toBe(0);

    await view.rerender({
      workspace: currentWorkspace,
      agentId: 'agent-a',
      isActive: true,
      isPanelFocused: true,
    });
    await settleSearchHighlight();
    expect(screen.getByText('1 / 1')).toBeTruthy();
    expect(highlightPasses()).toBe(1);
  });

  it('does not restart search after it closes while inactive', async () => {
    const highlightPasses = installSearchHighlightSpy();
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([searchableAssistant('message-a', 'closed needle')]);
    const currentWorkspace = workspace('workspace-a');
    const view = render(ChatPanel, {
      props: {
        workspace: currentWorkspace,
        agentId: 'agent-a',
        isActive: true,
        isPanelFocused: true,
      },
    });
    await tick();
    const search = await openChatSearch();
    await fireEvent.input(search, { target: { value: 'needle' } });
    await view.rerender({
      workspace: currentWorkspace,
      agentId: 'agent-a',
      isActive: false,
      isPanelFocused: true,
    });
    await fireEvent.keyDown(search, { key: 'Escape' });

    await view.rerender({
      workspace: currentWorkspace,
      agentId: 'agent-a',
      isActive: true,
      isPanelFocused: true,
    });
    await vi.advanceTimersByTimeAsync(300);
    expect(screen.queryByRole('search')).toBeNull();
    expect(highlightPasses()).toBe(0);
  });

  it('drops an inactive search restart when the agent binding changes', async () => {
    const highlightPasses = installSearchHighlightSpy();
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([searchableAssistant('message-a', 'old needle')]);
    const currentWorkspace = workspace('workspace-a');
    const view = render(ChatPanel, {
      props: {
        workspace: currentWorkspace,
        agentId: 'agent-a',
        isActive: true,
        isPanelFocused: true,
      },
    });
    await tick();
    const search = await openChatSearch();
    await fireEvent.input(search, { target: { value: 'needle' } });
    await view.rerender({
      workspace: currentWorkspace,
      agentId: 'agent-a',
      isActive: false,
      isPanelFocused: true,
    });
    await view.rerender({
      workspace: currentWorkspace,
      agentId: 'agent-b',
      isActive: false,
      isPanelFocused: true,
    });
    mocks.agentMessages.set([searchableAssistant('message-b', 'needle final')]);
    await view.rerender({
      workspace: currentWorkspace,
      agentId: 'agent-b',
      isActive: true,
      isPanelFocused: true,
    });
    await vi.advanceTimersByTimeAsync(300);
    expect(screen.queryByText('1 / 1')).toBeNull();
    expect(highlightPasses()).toBe(0);

    await fireEvent.input(screen.getByRole('search').querySelector('input')!, {
      target: { value: 'final' },
    });
    await settleSearchHighlight();
    expect(screen.getByText('1 / 1')).toBeTruthy();
    expect(highlightPasses()).toBe(1);
  });

  it('invalidates a late highlight generation as soon as a newer query arrives', async () => {
    const highlightPasses = installSearchHighlightSpy();
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([searchableAssistant('message-a', 'old old final')]);
    render(ChatPanel, {
      props: {
        workspace: workspace('workspace-a'),
        agentId: 'agent-a',
        isActive: true,
        isPanelFocused: true,
      },
    });
    await tick();
    const search = await openChatSearch();
    await fireEvent.input(search, { target: { value: 'old' } });
    await vi.advanceTimersByTimeAsync(150);
    await tick();
    await tick();
    expect(screen.getByText('1 / 2')).toBeTruthy();

    await fireEvent.input(search, { target: { value: 'final' } });
    while (frames.length > 0) flushFrame();
    await Promise.resolve();
    await settleSearchHighlight();
    expect(screen.getByText('1 / 1')).toBeTruthy();
    expect(highlightPasses()).toBe(1);
  });

  it('clears restartable search work when the query returns to the published value', async () => {
    const highlightPasses = installSearchHighlightSpy();
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([searchableAssistant('message-a', 'needle other')]);
    const currentWorkspace = workspace('workspace-a');
    const view = render(ChatPanel, {
      props: {
        workspace: currentWorkspace,
        agentId: 'agent-a',
        isActive: true,
        isPanelFocused: true,
      },
    });
    await tick();
    const search = await openChatSearch();
    await fireEvent.input(search, { target: { value: 'needle' } });
    await settleSearchHighlight();
    expect(highlightPasses()).toBe(1);

    await fireEvent.input(search, { target: { value: 'other' } });
    await fireEvent.input(search, { target: { value: 'needle' } });
    await view.rerender({
      workspace: currentWorkspace,
      agentId: 'agent-a',
      isActive: false,
      isPanelFocused: true,
    });
    await view.rerender({
      workspace: currentWorkspace,
      agentId: 'agent-a',
      isActive: true,
      isPanelFocused: true,
    });
    await vi.advanceTimersByTimeAsync(300);
    expect(highlightPasses()).toBe(1);
  });

  it('invalidates a cleared search timer callback when destroyed', async () => {
    const highlightPasses = installSearchHighlightSpy();
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    mocks.draftGet.mockResolvedValue(null);
    const view = render(ChatPanel, {
      props: {
        workspace: workspace('workspace-a'),
        agentId: 'agent-a',
        isActive: true,
        isPanelFocused: true,
      },
    });
    await tick();
    await fireEvent.input(await openChatSearch(), { target: { value: 'needle' } });
    const searchTimerCall = setTimeoutSpy.mock.calls.findLastIndex(([, delay]) => delay === 150);
    expect(searchTimerCall).toBeGreaterThanOrEqual(0);
    const staleCallback = setTimeoutSpy.mock.calls[searchTimerCall]?.[0] as () => void;

    view.unmount();
    staleCallback();
    await tick();
    while (frames.length > 0) flushFrame();
    expect(highlightPasses()).toBe(0);
  });

  it('cancels pending turn highlights and open-message frames while inactive', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      {
        id: 'message-a',
        role: 'assistant',
        timestamp: '2026-01-01T00:00:00.000Z',
        contentBlocks: [{ type: 'tool_use', id: 'subscription-a' }],
      },
    ]);
    const currentWorkspace = workspace('workspace-a');
    const view = render(ChatPanel, {
      props: { workspace: currentWorkspace, agentId: 'agent-a', isActive: true },
    });
    await tick();
    const transcript = screen.getByTestId('chat-transcript-scroll-viewport');
    const target = document.createElement('div');
    target.dataset.turnNumber = '7';
    target.dataset.messageId = 'message-a';
    transcript.appendChild(target);

    window.dispatchEvent(
      new CustomEvent('agent:scroll-to-turn', {
        detail: { agentId: 'agent-a', turnNumber: 7 },
      }),
    );
    expect(target.classList.contains('highlight-flash')).toBe(true);
    window.dispatchEvent(
      new CustomEvent('agent:scroll-to-subscription', {
        detail: { agentId: 'agent-a', subscriptionId: 'subscription-a' },
      }),
    );
    window.dispatchEvent(
      new CustomEvent('chat:open-message', {
        detail: {
          agentId: 'agent-a',
          messageId: 'message-a',
          query: 'needle',
          requestId: 'request-a',
        },
      }),
    );
    await tick();

    await view.rerender({ workspace: currentWorkspace, agentId: 'agent-a', isActive: false });
    await vi.advanceTimersByTimeAsync(1600);
    while (frames.length > 0) flushFrame();
    expect(target.classList.contains('highlight-flash')).toBe(true);
    expect(target.classList.contains('message-highlight-flash')).toBe(false);

    await view.rerender({ workspace: currentWorkspace, agentId: 'agent-a', isActive: true });
    window.dispatchEvent(
      new CustomEvent('agent:scroll-to-turn', {
        detail: { agentId: 'agent-a', turnNumber: 7 },
      }),
    );
    await vi.advanceTimersByTimeAsync(1600);
    expect(target.classList.contains('highlight-flash')).toBe(false);
  });

  it('a history deep link reveals the collapsed block containing its query', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([searchableAssistant('tail', 'Latest reply')]);
    mocks.agentHistoryMessages.set([
      {
        ...searchableAssistant('history-target', ''),
        contentBlocks: [
          { type: 'text', text: '<group:Completed>Summary' },
          { type: 'text', text: 'history needle</group>' },
        ],
      },
    ]);
    render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a', isActive: true },
    });
    await tick();
    const target = screen
      .getByTestId('chat-transcript-scroll-viewport')
      .querySelector<HTMLElement>('[data-message-id="history-target"]')!;
    const disclosure = document.createElement('div');
    disclosure.dataset.chatSearchDisclosureId = 'group:b:0';
    disclosure.dataset.chatSearchExpanded = 'false';
    const expand = vi.fn();
    disclosure.addEventListener('chatsearchexpand', expand);
    target.append(disclosure);
    window.dispatchEvent(
      new CustomEvent('chat:open-message', {
        detail: {
          agentId: 'agent-a',
          messageId: 'history-target',
          query: 'history needle',
          requestId: 'history-search',
        },
      }),
    );
    await tick();
    for (let frame = 0; frame < 90; frame++) {
      flushFrame();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(expand).toHaveBeenCalledTimes(1);
  });

  it('reveals only the requested active tab when the same agent has two visible viewers', async () => {
    mocks.draftGet.mockResolvedValue(null);
    for (const tabId of ['left-agent-tab', 'right-agent-tab']) {
      render(ChatPanel, {
        props: { workspace: workspace('workspace-a'), agentId: 'agent-a', tabId, isActive: true },
      });
    }
    await tick();
    const targets = screen.getAllByTestId('chat-transcript-scroll-viewport').map((viewport) => {
      const target = document.createElement('div');
      target.dataset.messageId = 'message-a';
      viewport.append(target);
      return target;
    });
    mocks.animateScrollTo.mockClear();
    window.dispatchEvent(
      new CustomEvent('chat:open-message', {
        detail: {
          agentId: 'agent-a',
          messageId: 'message-a',
          targetTabId: 'right-agent-tab',
          requestId: 'scoped-request',
        },
      }),
    );
    await tick();
    for (let frame = 0; frame < 3; frame++) {
      flushFrame();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(targets[0].classList.contains('message-highlight-flash')).toBe(false);
    expect(targets[1].classList.contains('message-highlight-flash')).toBe(true);
    expect(mocks.animateScrollTo).toHaveBeenCalledTimes(1);
    expect(mocks.animateScrollTo.mock.calls[0][0]()).toBe(targets[1].parentElement);
  });

  it('ignores a targeted request while its viewer is inactive, then accepts the retry when active', async () => {
    mocks.draftGet.mockResolvedValue(null);
    const props = {
      workspace: workspace('workspace-a'),
      agentId: 'agent-a',
      tabId: 'target-tab',
      isActive: false,
    };
    const view = render(ChatPanel, { props });
    await tick();
    const target = document.createElement('div');
    target.dataset.messageId = 'message-a';
    screen.getByTestId('chat-transcript-scroll-viewport').append(target);
    const detail = {
      agentId: 'agent-a',
      messageId: 'message-a',
      targetTabId: 'target-tab',
      requestId: 'inactive-request',
    };
    window.dispatchEvent(new CustomEvent('chat:open-message', { detail }));
    await tick();
    flushFrame();
    await vi.advanceTimersByTimeAsync(0);
    expect(target.classList.contains('message-highlight-flash')).toBe(false);
    await view.rerender({ ...props, isActive: true });
    window.dispatchEvent(new CustomEvent('chat:open-message', { detail }));
    await tick();
    for (let frame = 0; frame < 3; frame++) {
      flushFrame();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(target.classList.contains('message-highlight-flash')).toBe(true);
  });

  it('does not finish a cancelled reveal or restart it on a delayed retry', async () => {
    mocks.draftGet.mockResolvedValue(null);
    render(ChatPanel, {
      props: {
        workspace: workspace('workspace-a'),
        agentId: 'agent-a',
        tabId: 'target-tab',
        isActive: true,
      },
    });
    await tick();
    const target = document.createElement('div');
    target.dataset.messageId = 'message-a';
    screen.getByTestId('chat-transcript-scroll-viewport').append(target);
    const controller = new AbortController();
    const detail = {
      agentId: 'agent-a',
      messageId: 'message-a',
      targetTabId: 'target-tab',
      requestId: 'cancelled-request',
      signal: controller.signal,
    };
    mocks.animateScrollTo.mockClear();
    window.dispatchEvent(new CustomEvent('chat:open-message', { detail }));
    await tick();
    controller.abort();
    for (let frame = 0; frame < 3; frame++) {
      flushFrame();
      await vi.advanceTimersByTimeAsync(0);
    }
    window.dispatchEvent(new CustomEvent('chat:open-message', { detail }));
    await tick();
    flushFrame();
    await vi.advanceTimersByTimeAsync(0);
    expect(target.classList.contains('message-highlight-flash')).toBe(false);
    expect(mocks.animateScrollTo).not.toHaveBeenCalled();
  });

  it('supersedes a pending same-agent deep link with the newer target', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      searchableAssistant('old-target', 'old needle'),
      searchableAssistant('new-target', 'new needle'),
    ]);
    render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a', isActive: true },
    });
    await tick();
    const transcript = screen.getByTestId('chat-transcript-scroll-viewport');
    const targets = ['old-target', 'new-target'].map((id) =>
      transcript.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!,
    );
    expect(targets.every(Boolean)).toBe(true);
    window.dispatchEvent(
      new CustomEvent('chat:open-message', {
        detail: {
          agentId: 'agent-a',
          messageId: 'old-target',
          query: 'old',
          requestId: 'old-request',
        },
      }),
    );
    await tick();
    flushFrame();
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(
      new CustomEvent('chat:open-message', {
        detail: { agentId: 'agent-a', messageId: 'new-target', requestId: 'new-request' },
      }),
    );
    await tick();
    for (let frame = 0; frame < 45; frame++) {
      flushFrame();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(targets[1].classList.contains('message-highlight-flash')).toBe(true);
    expect(targets[0].classList.contains('message-highlight-flash')).toBe(false);
  });

  it('closing empty search leaves an unrelated return-to-bottom animation active', async () => {
    mocks.draftGet.mockResolvedValue(null);
    const view = render(ChatPanel, {
      props: {
        workspace: workspace('workspace-a'),
        agentId: 'agent-a',
        isActive: true,
        isPanelFocused: true,
      },
    });
    await tick();
    const search = await openChatSearch();
    mocks.animateScrollTo.mockClear();
    view.component.scrollToBottom();
    const [getContainer, , , onComplete] = mocks.animateScrollTo.mock.calls[0];
    const container = getContainer();
    expect(container).not.toBeNull();
    vi.mocked(scrollToBottomUtil).mockClear();
    await fireEvent.keyDown(search, { key: 'Escape' });
    await tick();
    expect(getContainer()).toBe(container);
    onComplete(container);
    expect(scrollToBottomUtil).toHaveBeenCalledWith(container);
  });

  it.each(['turn', 'query', 'close'] as const)(
    'a completed search scroll yields to %s cancellation',
    async (cancel) => {
      installSearchHighlightSpy();
      vi.stubGlobal('Highlight', class {});
      const rangeSpy = vi.spyOn(document, 'createRange').mockImplementation(() =>
        Object.assign(new Range(), {
          getBoundingClientRect: () => new DOMRect(0, 100, 20, 20),
        }),
      );
      onTestFinished(() => rangeSpy.mockRestore());
      mocks.draftGet.mockResolvedValue(null);
      mocks.agentMessages.set([searchableAssistant('message-a', 'needle')]);
      render(ChatPanel, {
        props: {
          workspace: workspace('workspace-a'),
          agentId: 'agent-a',
          isActive: true,
          isPanelFocused: true,
        },
      });
      await tick();
      const container = screen.getByTestId('chat-transcript-scroll-viewport');
      const target = container.querySelector<HTMLElement>('[data-message-id="message-a"]')!;
      const body = document.createElement('p');
      body.dataset.chatSearchBlockPath = 'b:0';
      body.textContent = 'needle';
      target.append(body);
      target.dataset.turnNumber = '7';
      mocks.animateScrollTo.mockClear();
      const search = await openChatSearch();
      await fireEvent.input(search, { target: { value: 'needle' } });
      await settleSearchHighlight();
      expect(mocks.animateScrollTo).toHaveBeenCalledOnce();
      const [getContainer] = mocks.animateScrollTo.mock.calls[0];
      expect(getContainer()).toBe(container);
      if (cancel === 'turn')
        window.dispatchEvent(
          new CustomEvent('agent:scroll-to-turn', {
            detail: { agentId: 'agent-a', turnNumber: 7 },
          }),
        );
      else if (cancel === 'query') await fireEvent.input(search, { target: { value: 'changed' } });
      else await fireEvent.keyDown(search, { key: 'Escape' });
      expect(getContainer()).toBeNull();
    },
  );

  it('search navigation cancels a pending return-to-bottom animation and completion', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([searchableAssistant('message-a', 'needle')]);
    const view = render(ChatPanel, {
      props: {
        workspace: workspace('workspace-a'),
        agentId: 'agent-a',
        isActive: true,
        isPanelFocused: true,
      },
    });
    await tick();
    const search = await openChatSearch();
    mocks.animateScrollTo.mockClear();
    view.component.scrollToBottom();
    const [getContainer, , , onComplete] = mocks.animateScrollTo.mock.calls[0];
    expect(getContainer()).not.toBeNull();
    vi.mocked(scrollToBottomUtil).mockClear();
    await fireEvent.input(search, { target: { value: 'needle' } });
    await vi.advanceTimersByTimeAsync(150);
    await tick();
    expect(getContainer()).toBeNull();
    onComplete(screen.getByTestId('chat-transcript-scroll-viewport'));
    expect(scrollToBottomUtil).not.toHaveBeenCalled();
  });

  it('explicit turn navigation cancels a pending search highlight', async () => {
    const highlightPasses = installSearchHighlightSpy();
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([searchableAssistant('message-a', 'needle')]);
    render(ChatPanel, {
      props: {
        workspace: workspace('workspace-a'),
        agentId: 'agent-a',
        isActive: true,
        isPanelFocused: true,
      },
    });
    await tick();
    const target = screen
      .getByTestId('chat-transcript-scroll-viewport')
      .querySelector<HTMLElement>('[data-message-id="message-a"]')!;
    target.dataset.turnNumber = '7';
    await fireEvent.input(await openChatSearch(), { target: { value: 'needle' } });
    await vi.advanceTimersByTimeAsync(150);
    await tick();
    window.dispatchEvent(
      new CustomEvent('agent:scroll-to-turn', {
        detail: { agentId: 'agent-a', turnNumber: 7 },
      }),
    );
    for (let frame = 0; frame < 45; frame++) {
      flushFrame();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(target.classList.contains('highlight-flash')).toBe(true);
    expect(highlightPasses()).toBe(0);
  });

  it('does not revive a deep-link retry superseded by explicit turn navigation', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([searchableAssistant('message-a', 'needle')]);
    render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a', isActive: true },
    });
    await tick();
    const target = screen
      .getByTestId('chat-transcript-scroll-viewport')
      .querySelector<HTMLElement>('[data-message-id="message-a"]')!;
    target.dataset.turnNumber = '7';
    const detail = { agentId: 'agent-a', messageId: 'message-a', requestId: 'old-request' };
    window.dispatchEvent(new CustomEvent('chat:open-message', { detail }));
    await tick();
    window.dispatchEvent(
      new CustomEvent('agent:scroll-to-turn', {
        detail: { agentId: 'agent-a', turnNumber: 7 },
      }),
    );
    for (let frame = 0; frame < 3; frame++) {
      flushFrame();
      await vi.advanceTimersByTimeAsync(0);
    }
    window.dispatchEvent(new CustomEvent('chat:open-message', { detail }));
    for (let frame = 0; frame < 3; frame++) {
      flushFrame();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(target.classList.contains('highlight-flash')).toBe(true);
    expect(target.classList.contains('message-highlight-flash')).toBe(false);
  });

  it('deduplicates retry-ladder deep links before their first frame', async () => {
    mocks.draftGet.mockResolvedValue(null);
    render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a', isActive: true },
    });
    await tick();
    const target = document.createElement('div');
    target.dataset.messageId = 'message-a';
    screen.getByTestId('chat-transcript-scroll-viewport').append(target);
    const add = vi.spyOn(target.classList, 'add');
    for (let retry = 0; retry < 2; retry++)
      window.dispatchEvent(
        new CustomEvent('chat:open-message', {
          detail: { agentId: 'agent-a', messageId: 'message-a', requestId: 'same-request' },
        }),
      );
    await tick();
    for (let frame = 0; frame < 3; frame++) {
      flushFrame();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(add.mock.calls.filter(([name]) => name === 'message-highlight-flash')).toHaveLength(1);
  });

  it('cancels active highlight timers and open-message frames on unmount', async () => {
    mocks.draftGet.mockResolvedValue(null);
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const cancelAnimationFrameSpy = vi.spyOn(globalThis, 'cancelAnimationFrame');
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a', isActive: true },
    });
    await tick();
    while (frames.length > 0) flushFrame();

    const transcript = screen.getByTestId('chat-transcript-scroll-viewport');
    const target = document.createElement('div');
    target.dataset.turnNumber = '7';
    target.dataset.messageId = 'message-a';
    transcript.appendChild(target);

    window.dispatchEvent(
      new CustomEvent('agent:scroll-to-turn', {
        detail: { agentId: 'agent-a', turnNumber: 7 },
      }),
    );
    const highlightTimerCall = setTimeoutSpy.mock.calls.findLastIndex(
      ([, delay]) => delay === 1500,
    );
    expect(highlightTimerCall).toBeGreaterThanOrEqual(0);
    const highlightTimer = setTimeoutSpy.mock.results[highlightTimerCall]?.value;

    const frameIdsBeforeOpen = new Set(frames.map((frame) => frame.id));
    window.dispatchEvent(
      new CustomEvent('chat:open-message', {
        detail: {
          agentId: 'agent-a',
          messageId: 'message-a',
          requestId: 'request-a',
        },
      }),
    );
    await tick();
    await tick();
    const openFrame = frames.find((frame) => !frameIdsBeforeOpen.has(frame.id));
    expect(openFrame).toBeDefined();

    view.unmount();
    expect(clearTimeoutSpy).toHaveBeenCalledWith(highlightTimer);
    expect(cancelAnimationFrameSpy).toHaveBeenCalledWith(openFrame?.id);

    openFrame?.callback(performance.now());
    const staleHighlightCallback = setTimeoutSpy.mock.calls[highlightTimerCall]?.[0] as () => void;
    staleHighlightCallback();
    expect(target.classList.contains('message-highlight-flash')).toBe(false);
    expect(target.classList.contains('highlight-flash')).toBe(true);
  });

  it('shows a pending-proposal chip for an off-screen inline card and scrolls to it', async () => {
    mocks.draftGet.mockResolvedValue(null);
    MockChatIntersectionObserver.instances = [];
    vi.stubGlobal('IntersectionObserver', MockChatIntersectionObserver);
    const pendingSession = {
      id: 'agent-a',
      status: 'idle',
      messages: [],
      backendSessionId: 'backend-session-a',
      metadata: {
        pendingProposals: [{ proposalId: 'toolu-1', messageId: 'proposal-message' }],
      },
    };
    mocks.agentSession.set(pendingSession);
    mocks.agentMessages.set([
      {
        id: 'proposal-message',
        role: 'assistant',
        content: 'Proposal',
        createdAt: new Date().toISOString(),
      },
    ]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a', isActive: true },
    });
    await tick();

    const message = view.container.querySelector<HTMLElement>(
      '[data-message-id="proposal-message"]',
    );
    expect(message).not.toBeNull();
    const card = document.createElement('section');
    card.dataset.proposalKind = 'workspace-create';
    card.dataset.applyToolCallId = 'toolu-1';
    message?.append(card);
    await view.rerender({
      workspace: workspace('workspace-a'),
      agentId: 'agent-a',
      isActive: false,
    });
    await view.rerender({
      workspace: workspace('workspace-a'),
      agentId: 'agent-a',
      isActive: true,
    });
    await tick();
    await tick();

    const shell = message?.closest('[data-lazy-turn-key]');
    expect(shell).not.toBeNull();
    const observer = MockChatIntersectionObserver.instances.find(
      (candidate) => candidate.options?.threshold === 0.01 && candidate.observed.has(shell!),
    );
    expect(observer).toBeDefined();
    expect(screen.queryByTestId('pending-proposal-chip')).toBeNull();

    observer?.fire([{ target: shell!, isIntersecting: false }]);
    await tick();
    expect(screen.queryByTestId('pending-proposal-chip')).not.toBeNull();

    await fireEvent.click(screen.getByTestId('pending-proposal-chip'));
    await tick();
    expect(frames.length).toBeGreaterThan(0);

    observer?.fire([{ target: shell!, isIntersecting: true }]);
    await tick();
    expect(screen.queryByTestId('pending-proposal-chip')).toBeNull();
  });

  it('keeps the pending-proposal chip during streaming observer refreshes', async () => {
    mocks.draftGet.mockResolvedValue(null);
    MockChatIntersectionObserver.instances = [];
    vi.stubGlobal('IntersectionObserver', MockChatIntersectionObserver);
    const session = {
      id: 'agent-a',
      status: 'active',
      messages: [],
      backendSessionId: 'backend-session-a',
      metadata: {
        pendingProposals: [{ proposalId: 'toolu-1', messageId: 'proposal-message' }],
      },
    };
    const proposalMessage = {
      id: 'proposal-message',
      role: 'assistant',
      content: 'Proposal',
      createdAt: '2026-09-23T12:00:00.000Z',
    };
    const liveMessage = {
      id: 'live-message',
      role: 'assistant',
      content: 'Streaming response',
      createdAt: '2026-09-23T12:01:00.000Z',
      isStreaming: true,
    };
    mocks.agentSession.set(session);
    mocks.agentSessionIsStreaming.set(true);
    mocks.agentMessages.set([proposalMessage, liveMessage]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a', isActive: true },
    });
    await tick();
    await tick();
    const shell = view.container
      .querySelector('[data-message-id="proposal-message"]')!
      .closest('[data-lazy-turn-key]')!;
    const currentObserver = () =>
      MockChatIntersectionObserver.instances.findLast(
        (candidate) => candidate.options?.threshold === 0.01 && candidate.observed.has(shell),
      )!;
    let observer = currentObserver();
    expect(observer).toBeDefined();
    observer.fire([{ target: shell, isIntersecting: false }]);
    await tick();
    const chip = screen.getByTestId('pending-proposal-chip');

    for (let chunk = 1; chunk <= 3; chunk += 1) {
      const previousObserver = observer;
      mocks.agentMessages.set([
        proposalMessage,
        { ...liveMessage, content: `${liveMessage.content} ${chunk}` },
      ]);
      await tick();
      await tick();
      expect(screen.queryByTestId('pending-proposal-chip')).toBe(chip);
      observer = currentObserver();
      expect(observer).not.toBe(previousObserver);
      previousObserver.fire([{ target: shell, isIntersecting: true }]);
      await tick();
      expect(screen.queryByTestId('pending-proposal-chip')).toBe(chip);
      observer.fire([{ target: shell, isIntersecting: false }]);
      await tick();
      expect(screen.queryByTestId('pending-proposal-chip')).toBe(chip);
    }

    observer.fire([{ target: shell, isIntersecting: true }]);
    await tick();
    expect(screen.queryByTestId('pending-proposal-chip')).toBeNull();
    observer.fire([{ target: shell, isIntersecting: false }]);
    await tick();
    expect(screen.queryByTestId('pending-proposal-chip')).not.toBeNull();
    mocks.agentSession.set({ ...session, metadata: { pendingProposals: [] } });
    await tick();
    observer.fire([{ target: shell, isIntersecting: false }]);
    await tick();
    expect(screen.queryByTestId('pending-proposal-chip')).toBeNull();
  });

  it('retains only still-pending chip targets while replacement observations are delayed', async () => {
    mocks.draftGet.mockResolvedValue(null);
    MockChatIntersectionObserver.instances = [];
    vi.stubGlobal('IntersectionObserver', MockChatIntersectionObserver);
    const proposalA = { proposalId: 'toolu-a', messageId: 'proposal-a' };
    const proposalB = { proposalId: 'toolu-b', messageId: 'proposal-b' };
    const session = {
      id: 'agent-a',
      status: 'active',
      messages: [],
      backendSessionId: 'backend-session-a',
      metadata: { pendingProposals: [proposalA] },
    };
    mocks.agentSession.set(session);
    mocks.agentMessages.set([
      searchableAssistant('proposal-a', 'First proposal'),
      searchableAssistant('proposal-b', 'Replacement proposal'),
    ]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a', isActive: true },
    });
    await tick();
    await tick();
    const messageA = view.container.querySelector<HTMLElement>('[data-message-id="proposal-a"]')!;
    const messageB = view.container.querySelector<HTMLElement>('[data-message-id="proposal-b"]')!;
    const shellA = messageA.closest('[data-lazy-turn-key]')!;
    const shellB = messageB.closest('[data-lazy-turn-key]')!;
    const currentObserver = (shell: Element) =>
      MockChatIntersectionObserver.instances.findLast(
        (candidate) => candidate.options?.threshold === 0.01 && candidate.observed.has(shell),
      )!;
    const initialObserver = currentObserver(shellA);
    expect(initialObserver).toBeDefined();
    initialObserver.fire([{ target: shellA, isIntersecting: false }]);
    await tick();
    const chip = screen.getByTestId('pending-proposal-chip');

    mocks.agentSession.set({ ...session, metadata: { pendingProposals: [proposalB, proposalA] } });
    await tick();
    await tick();
    expect(screen.queryByTestId('pending-proposal-chip')).toBe(chip);
    const previousObserver = currentObserver(shellA);
    expect(previousObserver).not.toBe(initialObserver);

    mocks.agentSession.set({ ...session, metadata: { pendingProposals: [proposalB] } });
    await tick();
    await tick();
    expect(screen.queryByTestId('pending-proposal-chip')).toBeNull();
    previousObserver.fire([{ target: shellA, isIntersecting: false }]);
    await tick();
    expect(screen.queryByTestId('pending-proposal-chip')).toBeNull();

    const replacementObserver = currentObserver(shellB);
    expect(replacementObserver).not.toBe(previousObserver);
    replacementObserver.fire([{ target: shellB, isIntersecting: false }]);
    await tick();
    // The pill scrolls to the pending card itself (found by its daemon key),
    // not merely to the carrying message.
    const cardB = document.createElement('div');
    cardB.setAttribute('data-pending-proposal-key', proposalB.proposalId);
    messageB.append(cardB);
    const replacementBounds = vi.spyOn(cardB, 'getBoundingClientRect');
    mocks.animateScrollTo.mockClear();
    await fireEvent.click(screen.getByTestId('pending-proposal-chip'));
    await tick();
    flushFrame();
    await vi.waitFor(() => expect(mocks.animateScrollTo).toHaveBeenCalledOnce());
    const [getContainer, measureTarget] = mocks.animateScrollTo.mock.calls[0];
    const scroll = screen.getByTestId('chat-transcript-scroll-viewport');
    expect(getContainer()).toBe(scroll);
    expect(measureTarget).toEqual(expect.any(Function));
    expect(replacementBounds).not.toHaveBeenCalled();
    measureTarget(scroll);
    expect(replacementBounds).toHaveBeenCalledOnce();
    messageB.remove();
    expect(getContainer()).toBeNull();
  });

  it('loads a recovered nonresident proposal message before scrolling to its inline card', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentSession.set({
      id: 'agent-a',
      status: 'idle',
      messages: [],
      backendSessionId: 'backend-session-a',
      metadata: {
        pendingProposals: [{ proposalId: 'toolu-far', messageId: 'proposal-message-far' }],
      },
    });
    mocks.agentMessages.set([
      {
        id: 'tail-message',
        role: 'assistant',
        content: 'Tail',
        createdAt: new Date().toISOString(),
      },
    ]);
    mocks.pendingProposalRecovery.set({
      'proposal-message-far': {
        status: 'found',
        proposals: [
          {
            proposalId: 'toolu-far',
            proposal: { kind: 'workspace-create', applyToolCallId: 'toolu-far' },
          },
        ],
      },
    });
    mocks.seekConversationToMessage.mockImplementation(async () => {
      mocks.agentMessages.set([
        {
          id: 'proposal-message-far',
          role: 'assistant',
          content: 'Recovered proposal',
          createdAt: new Date().toISOString(),
        },
      ]);
      return true;
    });

    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a', isActive: true },
    });
    await tick();
    await tick();

    expect(screen.queryByTestId('pending-proposal-chip')).not.toBeNull();
    await fireEvent.click(screen.getByTestId('pending-proposal-chip'));
    await tick();
    flushFrame();
    await tick();

    expect(mocks.seekConversationToMessage).toHaveBeenCalledWith(
      'agent-a',
      'proposal-message-far',
      'workspace-a',
    );
    expect(view.container.querySelector('[data-message-id="proposal-message-far"]')).not.toBeNull();
  });

  it('cancels draftPrompt apply and focus while inactive and restores on reactivation', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentSession.set({
      id: 'agent-a',
      status: 'idle',
      messages: [],
      backendSessionId: 'backend-session-a',
    });
    const currentWorkspace = workspace('workspace-a');
    const view = render(ChatPanel, {
      props: {
        workspace: currentWorkspace,
        agentId: 'agent-a',
        isActive: true,
        draftPrompt: 'review this change',
      },
    });
    await tick();

    await view.rerender({
      workspace: currentWorkspace,
      agentId: 'agent-a',
      isActive: false,
      draftPrompt: 'review this change',
    });
    await vi.advanceTimersByTimeAsync(700);
    expect(screen.getByTestId('mock-rich-input').getAttribute('data-value')).toBe('');

    await view.rerender({
      workspace: currentWorkspace,
      agentId: 'agent-a',
      isActive: true,
      draftPrompt: 'review this change',
    });
    await tick();
    await vi.advanceTimersByTimeAsync(100);
    await tick();
    expect(screen.getByTestId('mock-rich-input').getAttribute('data-value')).toBe(
      'review this change',
    );
  });

  it('does not render the moved bottom control inside the transcript', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([{ id: 'message-1' }]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();

    expect(view.container.querySelector('[data-testid="chat-scroll-to-bottom-button"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="chat-scroll-to-bottom-lane"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="chat-scroll-lock-button"]')).toBeNull();
  });

  it.each([
    ['regular', 'workspace-a'],
    ['Chief', '__chief__'],
  ])('keeps %s transcript suggestions editable and hides them on retirement', async (_, id) => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      {
        id: 'assistant-with-prompts',
        role: 'assistant',
        timestamp: '2026-01-01T00:00:00.000Z',
        contentBlocks: [
          {
            type: 'text',
            text: 'Done.\n\n<!-- suggested-prompts\nRun the tests\nReview the diff\n-->',
          },
        ],
      },
    ]);
    render(ChatPanel, {
      props: { workspace: workspace(id), agentId: 'agent-a' },
    });
    await tick();

    const prompts = screen.getByTestId('suggested-prompts-surface');
    expect(screen.getByTestId('chat-composer-controls-inner').contains(prompts)).toBe(false);
    expect(screen.getByTestId('chat-transcript-inner').contains(prompts)).toBe(true);
    await fireEvent.click(screen.getAllByRole('button', { name: 'Edit in input' })[0]);
    await tick();
    expect(screen.getByTestId('mock-rich-input').getAttribute('data-value')).toBe('Run the tests');

    mocks.agentSession.set({ id: 'agent-a', retiredAt: '2026-01-02T00:00:00.000Z' });
    await tick();
    expect(screen.queryByTestId('suggested-prompts-surface')).toBeNull();
  });

  it('sends to a purged (retired) workspace directly, like any archived workspace', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentSession.set({ id: 'agent-a', messages: [] });
    const purgedWorkspace = { ...workspace('workspace-a'), status: WorkspaceStatus.Retired };
    render(ChatPanel, {
      props: { workspace: purgedWorkspace, agentId: 'agent-a', isActive: true },
    });
    await tick();
    expect(screen.getByTestId('mock-rich-input').getAttribute('data-disabled')).toBe('false');
    const sends = () =>
      mocks.dispatch.mock.calls.filter(([action]) => action?.type === 'chatState/sendMessage');

    await fireEvent.input(screen.getByTestId('mock-rich-input-editor'), {
      target: { value: 'Pick this back up' },
    });
    await fireEvent.click(screen.getByTestId('mock-input-submit'));
    await tick();
    expect(screen.queryByTestId('retired-send-confirm')).toBeNull();
    expect(sends()).toHaveLength(1);
    expect(sends()[0][0].payload.payload).toMatchObject({
      wsId: 'workspace-a',
      text: 'Pick this back up',
    });
  });

  it('sends a suggested prompt directly in a purged (retired) workspace', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentSession.set({ id: 'agent-a', messages: [] });
    mocks.agentMessages.set([
      {
        id: 'assistant-with-prompts',
        role: 'assistant',
        timestamp: '2026-01-01T00:00:00.000Z',
        contentBlocks: [
          { type: 'text', text: 'Done.\n\n<!-- suggested-prompts\nRun the tests\n-->' },
        ],
      },
    ]);
    render(ChatPanel, {
      props: {
        workspace: { ...workspace('workspace-a'), status: WorkspaceStatus.Retired },
        agentId: 'agent-a',
        isActive: true,
      },
    });
    await tick();
    const sends = () =>
      mocks.dispatch.mock.calls.filter(([action]) => action?.type === 'chatState/sendMessage');

    await fireEvent.click(screen.getByRole('button', { name: 'Run the tests' }));
    await tick();
    expect(screen.queryByTestId('retired-send-confirm')).toBeNull();
    expect(sends()).toHaveLength(1);
    expect(sends()[0][0].payload.payload).toMatchObject({ text: 'Run the tests' });
  });

  it('records picked chips for composer sends but not for suggested prompts', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentSession.set({ id: 'agent-a', messages: [] });
    mocks.agentMessages.set([
      {
        id: 'assistant-with-prompts',
        role: 'assistant',
        timestamp: '2026-01-01T00:00:00.000Z',
        contentBlocks: [
          { type: 'text', text: 'Done.\n\n<!-- suggested-prompts\nReview @src/a.ts\n-->' },
        ],
      },
    ]);
    render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a', isActive: true },
    });
    await tick();
    const sends = () =>
      mocks.dispatch.mock.calls
        .map(([action]) => action)
        .filter((action) => action?.type === 'chatState/sendMessage');

    // A suggested prompt's text was never in the composer: no record, so the
    // bubble keeps guessing its paths.
    await fireEvent.click(screen.getByRole('button', { name: 'Review @src/a.ts' }));
    await tick();
    expect(sends()).toHaveLength(1);
    expect(sends()[0].payload.payload).toMatchObject({ text: 'Review @src/a.ts' });
    expect(sends()[0].payload.payload.messageMetadata).toBeUndefined();

    await fireEvent.input(screen.getByTestId('mock-rich-input-editor'), {
      target: { value: 'see @src/picked.ts' },
    });
    await fireEvent.click(screen.getByTestId('mock-input-submit'));
    await tick();
    expect(sends()).toHaveLength(2);
    expect(sends()[1].payload.payload).toMatchObject({
      text: 'see @src/picked.ts',
      messageMetadata: { mentionTokens: ['@src/picked.ts'] },
    });
  });

  it('reports true-bottom state to the stable header control', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      {
        id: 'message-1',
        role: 'user',
        timestamp: '2026-01-01T00:00:00.000Z',
        contentBlocks: [{ type: 'text', text: 'User prompt' }],
      },
    ]);
    const onNavigationStateChange = vi.fn();
    const view = render(ChatPanel, {
      props: {
        workspace: workspace('workspace-a'),
        agentId: 'agent-a',
        onNavigationStateChange,
      },
    });
    await tick();
    const scrollContainer = view.container.querySelector('.overflow-y-auto') as HTMLDivElement;
    flushFrame(); // bind the distance-from-bottom scroll tracker

    // Scrolling up still updates header navigation state, but the former
    // floating bottom-right arrow stays removed.
    Object.defineProperty(scrollContainer, 'scrollHeight', { configurable: true, value: 1000 });
    Object.defineProperty(scrollContainer, 'clientHeight', { configurable: true, value: 400 });
    scrollContainer.scrollTop = 100; // 500px from the bottom
    await fireEvent.scroll(scrollContainer);
    await tick();
    expect(view.container.querySelector('[data-testid="chat-scroll-to-bottom-button"]')).toBeNull();
    await vi.advanceTimersByTimeAsync(SCROLL_BUTTON_SHOW_SETTLE_MS);
    await tick();
    expect(view.container.querySelector('[data-testid="chat-scroll-to-bottom-button"]')).toBeNull();
    expect(onNavigationStateChange).toHaveBeenLastCalledWith({
      isAtBottom: false,
      userMessages: [{ id: 'message-1', text: 'User prompt' }],
      isLoadingUserMessageIndex: false,
    });

    scrollContainer.scrollTop = 600;
    await fireEvent.scroll(scrollContainer);
    await tick();
    expect(onNavigationStateChange).toHaveBeenLastCalledWith({
      isAtBottom: true,
      userMessages: [{ id: 'message-1', text: 'User prompt' }],
      isLoadingUserMessageIndex: false,
    });
    expect(view.container.querySelector('[data-testid="chat-scroll-to-bottom-button"]')).toBeNull();
  });

  it('reports a loading index only while the first index fetch is in flight', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      {
        id: 'message-1',
        role: 'user',
        timestamp: '2026-01-01T00:00:00.000Z',
        contentBlocks: [{ type: 'text', text: 'User prompt' }],
      },
    ]);
    const onNavigationStateChange = vi.fn();
    const view = render(ChatPanel, {
      props: {
        workspace: workspace('workspace-a'),
        agentId: 'agent-a',
        onNavigationStateChange,
      },
    });
    await tick();

    view.component.refreshUserMessageIndex();
    const request = mocks.dispatch.mock.calls
      .map(([action]) => action)
      .find((action) => action.type === 'chatPanelUi/userMessageIndexRequested');
    expect(request?.payload).toEqual([
      'workspace-a',
      expect.any(String),
      expect.any(String),
      'agent-a',
      0,
    ]);
    const [, consumerId, requestId] = request.payload as string[];
    mocks.userMessageIndexUi.set({
      id: consumerId,
      requestId,
      agentId: 'agent-a',
      epoch: 0,
      status: 'pending',
    });
    await tick();
    expect(onNavigationStateChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ isLoadingUserMessageIndex: true }),
    );

    mocks.userMessageIndexUi.set({
      id: consumerId,
      requestId,
      agentId: 'agent-a',
      epoch: 0,
      status: 'succeeded',
      result: {
        ok: true,
        items: [
          { id: 'older-1', preview: 'Older prompt', createdAt: '2025-12-31T00:00:00.000Z' },
          { id: 'message-1', preview: 'User prompt', createdAt: '2026-01-01T00:00:00.000Z' },
        ],
        total: 2,
      },
    });
    await tick();
    expect(onNavigationStateChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        isLoadingUserMessageIndex: false,
        userMessages: [
          { id: 'older-1', text: 'Older prompt' },
          { id: 'message-1', text: 'User prompt' },
        ],
      }),
    );

    // Reopen with a cached index: single-flight refresh must not re-report loading.
    onNavigationStateChange.mockClear();
    view.component.refreshUserMessageIndex();
    await tick();
    expect(
      onNavigationStateChange.mock.calls.some(([state]) => state.isLoadingUserMessageIndex),
    ).toBe(false);
  });

  it('smoothly scrolls the header action before re-locking at the live bottom', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([{ id: 'message-1' }]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    const scrollContainer = view.container.querySelector('.overflow-y-auto') as HTMLDivElement;
    flushFrame();
    Object.defineProperties(scrollContainer, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 400 },
    });
    scrollContainer.scrollTop = 100;
    mocks.followBottomOptions?.onFollowChange?.(false);
    await tick();
    vi.mocked(scrollToBottomUtil).mockClear();
    mocks.animateScrollTo.mockClear();

    view.component.scrollToBottom();

    expect(animateScrollToUtil).toHaveBeenCalledOnce();
    const [getContainer, target, duration, onComplete] = mocks.animateScrollTo.mock.calls[0];
    expect(getContainer()).toBe(scrollContainer);
    expect(typeof target).toBe('function');
    const resolveTarget = target as (el: HTMLElement) => number;
    expect(resolveTarget(scrollContainer)).toBe(600);
    Object.defineProperty(scrollContainer, 'scrollHeight', { configurable: true, value: 1250 });
    expect(resolveTarget(scrollContainer)).toBe(850);
    expect(duration).toBeGreaterThan(0);
    expect(scrollToBottomUtil).not.toHaveBeenCalled();

    onComplete(scrollContainer);
    await tick();
    expect(scrollToBottomUtil).toHaveBeenCalledOnce();
    expect(scrollToBottomUtil).toHaveBeenCalledWith(scrollContainer);
    expect(mocks.followBottomOptions?.follow).toBe(true);
  });

  it('scrolls the header action immediately when reduced motion is preferred', async () => {
    mocks.prefersReducedMotion = true;
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([{ id: 'message-1' }]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    const scrollContainer = view.container.querySelector('.overflow-y-auto') as HTMLDivElement;
    flushFrame();
    mocks.followBottomOptions?.onFollowChange?.(false);
    await tick();
    vi.mocked(scrollToBottomUtil).mockClear();
    mocks.animateScrollTo.mockClear();

    view.component.scrollToBottom();
    await tick();

    expect(animateScrollToUtil).not.toHaveBeenCalled();
    expect(scrollToBottomUtil).toHaveBeenCalledOnce();
    expect(scrollToBottomUtil).toHaveBeenCalledWith(scrollContainer);
    expect(mocks.followBottomOptions?.follow).toBe(true);
  });

  it('keeps the button stable while the distance jitters across the threshold', async () => {
    // Regression: transient scrollHeight changes (lazy-turn placeholder swaps,
    // image loads) bounce distance-from-bottom across the 30px threshold every
    // frame. The button must not strobe in.
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([{ id: 'message-1' }]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    const scrollContainer = view.container.querySelector('.overflow-y-auto') as HTMLDivElement;
    flushFrame(); // bind the distance-from-bottom scroll tracker

    Object.defineProperty(scrollContainer, 'clientHeight', { configurable: true, value: 400 });
    scrollContainer.scrollTop = 600;
    // Oscillate scrollHeight so the distance alternates 0px ↔ 300px per frame,
    // crossing the at-bottom threshold in both directions every ~16ms.
    for (let frame = 0; frame < 60; frame++) {
      Object.defineProperty(scrollContainer, 'scrollHeight', {
        configurable: true,
        value: frame % 2 === 0 ? 1300 : 1000,
      });
      await fireEvent.scroll(scrollContainer);
      await vi.advanceTimersByTimeAsync(16);
    }
    await tick();
    expect(
      view.container.querySelector('[data-testid="chat-floating-scroll-to-bottom-button"]'),
    ).toBeNull();
  });

  it('tears down the single scroll authority and resize observation normally', async () => {
    mocks.draftGet.mockResolvedValue(null);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    const scrollContainer = view.container.querySelector('.overflow-y-auto') as HTMLDivElement;
    const removeListener = vi.spyOn(scrollContainer, 'removeEventListener');

    flushFrame();
    expect(mocks.resizeObserve).toHaveBeenCalledWith(scrollContainer);

    scrollContainer.dispatchEvent(new Event('scroll'));
    view.unmount();

    // Scroll authority + read-only pinned-prompt tracker + older-history
    // scrollback trigger.
    expect(removeListener.mock.calls.filter(([type]) => type === 'scroll')).toHaveLength(3);
    expect(mocks.resizeDisconnect).toHaveBeenCalledOnce();
    expect(frames).toHaveLength(0);
  });

  it('caches the scroll position on unmount when the user scrolled away from the bottom', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'hello', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    const scrollContainer = view.container.querySelector('.overflow-y-auto') as HTMLDivElement;
    Object.defineProperties(scrollContainer, {
      scrollHeight: { configurable: true, value: 2000 },
      clientHeight: { configurable: true, value: 500 },
    });

    // Simulate the user scrolling up: followBottom reports follow=false and
    // the container sits at a mid-transcript offset.
    mocks.followBottomOptions?.onFollowChange?.(false);
    await tick();
    scrollContainer.scrollTop = 1234;

    view.unmount();

    expect(getCachedChatScroll('workspace-a', 'agent-a')).toEqual({
      scrollTop: 1234,
      shouldFollowBottom: false,
    });
  });

  it('caches the active reading position before a panel-column remount destroys it', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'hello', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    const firstView = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    const firstScroll = firstView.container.querySelector('.overflow-y-auto') as HTMLDivElement;
    Object.defineProperties(firstScroll, {
      scrollHeight: { configurable: true, value: 2000 },
      clientHeight: { configurable: true, value: 500 },
    });
    mocks.followBottomOptions?.onFollowChange?.(false);
    await tick();
    firstScroll.scrollTop = 432;
    await fireEvent.scroll(firstScroll);

    expect(getCachedChatScroll('workspace-a', 'agent-a')).toEqual({
      scrollTop: 432,
      shouldFollowBottom: false,
    });

    // A root panel becoming a split can mount the replacement before Svelte
    // destroys the original branch. The replacement must still see the cache.
    const replacement = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    const replacementScroll = replacement.container.querySelector(
      '.overflow-y-auto',
    ) as HTMLDivElement;
    Object.defineProperties(replacementScroll, {
      scrollHeight: { configurable: true, value: 2000 },
      clientHeight: { configurable: true, value: 500 },
    });
    await tick();
    await Promise.resolve();
    await tick();
    flushFrame();
    expect(replacementScroll.scrollTop).toBe(432);
  });

  it('does not cache scroll state for an empty transcript', async () => {
    mocks.draftGet.mockResolvedValue(null);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();

    view.unmount();

    expect(getCachedChatScroll('workspace-a', 'agent-a')).toBeUndefined();
  });

  it('restores the cached reading position on remount instead of scrolling to bottom', async () => {
    mocks.draftGet.mockResolvedValue(null);
    setCachedChatScroll('workspace-a', 'agent-a', {
      scrollTop: 987,
      shouldFollowBottom: false,
    });
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'hello', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    const scrollContainer = view.container.querySelector('.overflow-y-auto') as HTMLDivElement;
    Object.defineProperties(scrollContainer, {
      scrollHeight: { configurable: true, value: 2000 },
      clientHeight: { configurable: true, value: 500 },
    });
    await tick();
    // Let the first-hydration restore (tick continuation) and the mount-time
    // rAF entry scroll both run.
    await Promise.resolve();
    await tick();
    flushFrame();

    expect(scrollContainer.scrollTop).toBe(987);
    expect(scrollToBottomUtil).not.toHaveBeenCalled();
  });

  it('defers the cached restore until the transcript can hold it instead of clamping to the top', async () => {
    // Regression (top-landing on workspace re-entry): the cached position
    // used to be applied and consumed against the still-short (skeleton)
    // container, where the browser clamps the write to ~0 — the panel then
    // stayed at the top once the real transcript rendered.
    mocks.draftGet.mockResolvedValue(null);
    setCachedChatScroll('workspace-a', 'agent-a', {
      scrollTop: 987,
      shouldFollowBottom: false,
    });
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'hello', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    const scrollContainer = view.container.querySelector('.overflow-y-auto') as HTMLDivElement;
    // Real browsers clamp scrollTop writes to the scrollable range; jsdom
    // stores them verbatim, so emulate the clamp.
    let scrollTopValue = 0;
    Object.defineProperty(scrollContainer, 'scrollTop', {
      configurable: true,
      get: () => scrollTopValue,
      set(value: number) {
        const max = Math.max(0, this.scrollHeight - this.clientHeight);
        scrollTopValue = Math.max(0, Math.min(value, max));
      },
    });

    // First paint: the container is still collapsed (scrollHeight 0), so any
    // restore attempt here would clamp to the top.
    await tick();
    await Promise.resolve();
    await tick();
    flushFrame();
    expect(scrollContainer.scrollTop).toBe(0);

    // The transcript finishes rendering: the container becomes tall enough
    // to hold the cached position, and the deferred restore applies it.
    Object.defineProperties(scrollContainer, {
      scrollHeight: { configurable: true, value: 2000 },
      clientHeight: { configurable: true, value: 500 },
    });
    flushFrame();
    expect(scrollContainer.scrollTop).toBe(987);
  });

  it('cancels a cached-scroll retry while inactive and restores it after reactivation', async () => {
    mocks.draftGet.mockResolvedValue(null);
    setCachedChatScroll('workspace-a', 'agent-a', {
      scrollTop: 987,
      shouldFollowBottom: false,
    });
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'hello', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    const currentWorkspace = workspace('workspace-a');
    const view = render(ChatPanel, {
      props: { workspace: currentWorkspace, agentId: 'agent-a', isActive: true },
    });
    const scrollContainer = view.container.querySelector('.overflow-y-auto') as HTMLDivElement;
    let scrollTopValue = 0;
    Object.defineProperty(scrollContainer, 'scrollTop', {
      configurable: true,
      get: () => scrollTopValue,
      set(value: number) {
        const max = Math.max(0, this.scrollHeight - this.clientHeight);
        scrollTopValue = Math.max(0, Math.min(value, max));
      },
    });
    await tick();
    await Promise.resolve();
    await tick();
    flushFrame();

    await view.rerender({ workspace: currentWorkspace, agentId: 'agent-a', isActive: false });
    Object.defineProperties(scrollContainer, {
      scrollHeight: { configurable: true, value: 2000 },
      clientHeight: { configurable: true, value: 500 },
    });
    flushFrame();
    expect(scrollContainer.scrollTop).toBe(0);

    await view.rerender({ workspace: currentWorkspace, agentId: 'agent-a', isActive: true });
    await tick();
    while (frames.length > 0) flushFrame();
    expect(scrollContainer.scrollTop).toBe(987);
  });

  it('does not overwrite a useful cached position when unmounted while collapsed', async () => {
    // Regression (top-landing on workspace re-entry): a panel unmounted
    // before its container ever rendered (collapsed, scrollTop 0) used to
    // record { scrollTop: 0 } over the previous instance's real reading
    // position, so the next mount landed at the top.
    mocks.draftGet.mockResolvedValue(null);
    setCachedChatScroll('workspace-a', 'agent-a', {
      scrollTop: 987,
      shouldFollowBottom: false,
    });
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'hello', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();

    // The container never rendered any scrollable content before destroy.
    view.unmount();

    expect(getCachedChatScroll('workspace-a', 'agent-a')).toEqual({
      scrollTop: 987,
      shouldFollowBottom: false,
    });
  });

  it('applies the clamped position once the rendered container exhausts the retry budget', async () => {
    // Exhausted-budget branch: the container has rendered (non-zero client
    // height) but the transcript is genuinely shorter than the cached
    // position (e.g. pruned scrollback rows). After the bounded retry
    // budget, the restore applies clamped — the nearest valid position.
    mocks.draftGet.mockResolvedValue(null);
    setCachedChatScroll('workspace-a', 'agent-a', {
      scrollTop: 987,
      shouldFollowBottom: false,
    });
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'hello', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    const scrollContainer = view.container.querySelector('.overflow-y-auto') as HTMLDivElement;
    let scrollTopValue = 0;
    Object.defineProperty(scrollContainer, 'scrollTop', {
      configurable: true,
      get: () => scrollTopValue,
      set(value: number) {
        const max = Math.max(0, this.scrollHeight - this.clientHeight);
        scrollTopValue = Math.max(0, Math.min(value, max));
      },
    });
    // Rendered but held too short for the cached position for the whole run.
    Object.defineProperties(scrollContainer, {
      scrollHeight: { configurable: true, value: 800 },
      clientHeight: { configurable: true, value: 500 },
    });
    await tick();
    await Promise.resolve();
    await tick();
    expect(scrollContainer.scrollTop).toBe(0);

    // Drain the bounded retry budget (60 rendered-frame attempts, plus the
    // mount-time entry-scroll frame): the loop must terminate on its own —
    // never an unbounded rAF retry — and the final attempt applies clamped
    // to the nearest valid position (max scrollTop 300).
    for (let frame = 0; frame < 100 && frames.length > 0; frame++) flushFrame();
    expect(frames).toHaveLength(0);
    expect(scrollContainer.scrollTop).toBe(300);
  });

  it('cancels the pending deferred restore on the first user-initiated scroll', async () => {
    // A late deferred apply must never yank the viewport after the user has
    // started scrolling: the first wheel/touch input while the restore is
    // still pending cancels it for good.
    mocks.draftGet.mockResolvedValue(null);
    setCachedChatScroll('workspace-a', 'agent-a', {
      scrollTop: 987,
      shouldFollowBottom: false,
    });
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'hello', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    const scrollContainer = view.container.querySelector('.overflow-y-auto') as HTMLDivElement;
    let scrollTopValue = 0;
    Object.defineProperty(scrollContainer, 'scrollTop', {
      configurable: true,
      get: () => scrollTopValue,
      set(value: number) {
        const max = Math.max(0, this.scrollHeight - this.clientHeight);
        scrollTopValue = Math.max(0, Math.min(value, max));
      },
    });
    // Container still collapsed: the restore stays pending on the rAF loop.
    await tick();
    await Promise.resolve();
    await tick();
    flushFrame();
    expect(scrollContainer.scrollTop).toBe(0);

    // The user starts scrolling before the transcript grows tall enough.
    scrollContainer.dispatchEvent(new Event('wheel'));

    // The container then becomes tall enough — the cancelled restore must
    // NOT fire, even across further frames.
    Object.defineProperties(scrollContainer, {
      scrollHeight: { configurable: true, value: 2000 },
      clientHeight: { configurable: true, value: 500 },
    });
    flushFrame();
    flushFrame();
    expect(scrollContainer.scrollTop).toBe(0);
  });

  it('does not record a destroy-time cache write after the divider session ended (boundary)', async () => {
    // Stop-looking boundary ordering: the boundary saga clears the cache and
    // dispatches endDividerSession in the same tick, BEFORE Svelte's
    // teardown flush runs this panel's onDestroy. The destroy-time write
    // must observe the ended session and refuse to repopulate the cleared
    // entry, or re-entry would restore the stale position instead of
    // following the entry policy (bottom / divider).
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'hello', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    const scrollContainer = view.container.querySelector('.overflow-y-auto') as HTMLDivElement;
    Object.defineProperties(scrollContainer, {
      scrollHeight: { configurable: true, value: 2000 },
      clientHeight: { configurable: true, value: 500 },
    });
    mocks.followBottomOptions?.onFollowChange?.(false);
    await tick();
    scrollContainer.scrollTop = 1234;

    // The boundary: cache cleared, divider session ended — both before the
    // teardown flush destroys this panel.
    clearCachedChatScroll(['agent-a']);
    mocks.dividerSessionValue = null;
    view.unmount();

    expect(getCachedChatScroll('workspace-a', 'agent-a')).toBeUndefined();
  });

  it('re-enters at the bottom on remount when the previous instance was following the bottom', async () => {
    mocks.draftGet.mockResolvedValue(null);
    setCachedChatScroll('workspace-a', 'agent-a', {
      scrollTop: 500,
      shouldFollowBottom: true,
    });
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'hello', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    await Promise.resolve();
    await tick();
    flushFrame();

    expect(scrollToBottomUtil).toHaveBeenCalled();
  });

  it('holds the indeterminate skeleton on switch-back until the resubscribe snapshot applies', async () => {
    // Switch-back reveal gate: the retained transcript may be stale while the
    // re-opened standing subscription's seq-0 snapshot is in flight — the
    // skeleton must cover it, then the transcript reveals in one paint.
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      {
        id: 'm1',
        role: 'assistant',
        content: 'stale hello',
        timestamp: '2026-01-01T00:00:00.000Z',
      },
    ]);
    mocks.awaitingSwitchBackSnapshot.set(true);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();

    // Gate armed: skeleton up, retained message list suppressed.
    expect(view.container.querySelector('[data-testid="chat-transcript-skeleton"]')).not.toBeNull();
    expect(view.container.querySelector('[data-conversation-turn]')).toBeNull();

    // Snapshot applied (slice clears the flag) → transcript reveals.
    mocks.awaitingSwitchBackSnapshot.set(false);
    await tick();

    expect(view.container.querySelector('[data-testid="chat-transcript-skeleton"]')).toBeNull();
    expect(view.container.querySelector('[data-conversation-turn]')).not.toBeNull();
  });

  it('keeps a retained transcript painted when the switch-back gate arms on a same-instance return', async () => {
    // A hidden (retained) panel already painted this transcript; swapping it
    // for the skeleton on return flashed text → blank → text.
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'in flight', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    const currentWorkspace = workspace('workspace-a');
    const view = render(ChatPanel, {
      props: { workspace: currentWorkspace, agentId: 'agent-a', isActive: true },
    });
    await tick();
    expect(view.container.querySelector('[data-conversation-turn]')).not.toBeNull();

    await view.rerender({ workspace: currentWorkspace, agentId: 'agent-a', isActive: false });
    await view.rerender({ workspace: currentWorkspace, agentId: 'agent-a', isActive: true });
    mocks.awaitingSwitchBackSnapshot.set(true);
    await tick();

    expect(view.container.querySelector('[data-testid="chat-transcript-skeleton"]')).toBeNull();
    expect(view.container.querySelector('[data-conversation-turn]')).not.toBeNull();

    mocks.awaitingSwitchBackSnapshot.set(false);
    await tick();
    expect(view.container.querySelector('[data-testid="chat-transcript-skeleton"]')).toBeNull();
    expect(view.container.querySelector('[data-conversation-turn]')).not.toBeNull();
  });

  it('holds follow off on a retained return until progressive history completes', async () => {
    // A reopened snapshot that streams history progressively latches the
    // unread divider only at completion: following the bottom before then
    // snaps to the newest rows and the divider landing scrolls back up.
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'read', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    const snapshot = { seq: 1, truncated: true, totalMessages: 400 };
    mocks.transcriptSnapshotMeta.set(snapshot);
    const currentWorkspace = workspace('workspace-a');
    const view = render(ChatPanel, {
      props: { workspace: currentWorkspace, agentId: 'agent-a', isActive: true },
    });
    await tick();
    flushFrame();

    await view.rerender({ workspace: currentWorkspace, agentId: 'agent-a', isActive: false });
    // Workspace boundary: the divider session ends and the hidden panel's
    // subscription closes.
    mocks.dividerSessionValue = null;
    mocks.transcriptSnapshotMeta.set(undefined);
    await view.rerender({ workspace: currentWorkspace, agentId: 'agent-a', isActive: true });
    mocks.awaitingSwitchBackSnapshot.set(true);
    await tick();
    vi.mocked(scrollToBottomUtil).mockClear();
    expect(mocks.followBottomOptions?.follow).toBe(false);

    // Snapshot lands, but history is still streaming in.
    mocks.initialHistoryPending.set(true);
    mocks.transcriptSnapshotMeta.set(snapshot);
    mocks.awaitingSwitchBackSnapshot.set(false);
    await tick();
    await Promise.resolve();
    await tick();
    flushFrame();

    expect(mocks.followBottomOptions?.follow).toBe(false);
    expect(scrollToBottomUtil).not.toHaveBeenCalled();

    // Completion without a divider: the landing follows the bottom.
    mocks.initialHistoryPending.set(false);
    await tick();
    await Promise.resolve();
    await tick();
    flushFrame();

    expect(mocks.followBottomOptions?.follow).toBe(true);
  });

  it('keeps a retained Redux transcript painted when the switch-back gate arms after a remount', async () => {
    // Switching back to an evicted workspace or expired agent tab mounts a new
    // ChatPanel while Redux already holds the hydrated transcript. Arming the
    // switch-back gate after mount must not swap the painted chat out for the
    // skeleton (chat → skeleton → chat flicker).
    mocks.draftGet.mockResolvedValue(null);
    mocks.dividerSessionValue = null;
    mocks.agentMessages.set([
      {
        id: 'm1',
        role: 'assistant',
        content: 'already viewed',
        timestamp: '2026-01-01T00:00:00.000Z',
      },
    ]);
    const currentWorkspace = workspace('workspace-a');
    const view = render(ChatPanel, {
      props: { workspace: currentWorkspace, agentId: 'agent-a', isActive: true },
    });
    await tick();
    expect(view.container.querySelector('[data-testid="chat-transcript-skeleton"]')).toBeNull();
    expect(view.container.querySelector('[data-conversation-turn]')).not.toBeNull();
    expect(mocks.followBottomOptions?.follow).toBe(false);

    // Panel's markAgentAsViewed effect arms awaitingSwitchBackSnapshot.
    mocks.awaitingSwitchBackSnapshot.set(true);
    await tick();
    expect(view.container.querySelector('[data-testid="chat-transcript-skeleton"]')).toBeNull();
    expect(view.container.querySelector('[data-conversation-turn]')).not.toBeNull();
    expect(mocks.followBottomOptions?.follow).toBe(false);

    // Fresh snapshot lands while progressive initial history is still streaming:
    // follow stays off until initial history finishes so the unread divider latches first.
    mocks.initialHistoryPending.set(true);
    mocks.transcriptHydration.set('loading');
    mocks.transcriptSnapshotMeta.set({ seq: 1, truncated: false, totalMessages: 1 });
    mocks.awaitingSwitchBackSnapshot.set(false);
    await tick();
    await Promise.resolve();
    await tick();
    expect(mocks.followBottomOptions?.follow).toBe(false);

    // Once initial history finishes, a retained remount reveals immediately even
    // while chat-read's parallel agents.get hydration is still 'loading'.
    mocks.initialHistoryPending.set(false);
    await tick();
    await Promise.resolve();
    await tick();
    flushFrame();
    expect(view.container.querySelector('[data-testid="chat-transcript-skeleton"]')).toBeNull();
    expect(view.container.querySelector('[data-conversation-turn]')).not.toBeNull();
    expect(mocks.followBottomOptions?.follow).toBe(true);
  });

  it('does not clobber a fast retained-workspace divider landing when initialScrollFrame fires after reveal', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.dividerSessionValue = null;
    mocks.agentMessages.set([
      {
        id: 'm1',
        role: 'assistant',
        content: 'seen row',
        timestamp: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'm2',
        role: 'assistant',
        content: 'unread row',
        timestamp: '2026-01-01T00:01:00.000Z',
      },
    ]);
    const currentWorkspace = workspace('workspace-a');
    render(ChatPanel, {
      props: { workspace: currentWorkspace, agentId: 'agent-a', isActive: true },
    });
    await tick();
    expect(mocks.followBottomOptions?.follow).toBe(false);

    // Fast local daemon delivers the snapshot and latches the unread divider
    // BEFORE onMount's initialScrollFrame requestAnimationFrame fires.
    mocks.awaitingSwitchBackSnapshot.set(true);
    await tick();
    mocks.dividerSessionValue = { anchorId: 'm1' };
    mocks.transcriptSnapshotMeta.set({ seq: 1, truncated: false, totalMessages: 2 });
    mocks.awaitingSwitchBackSnapshot.set(false);
    await tick();
    await Promise.resolve();
    await tick();

    vi.mocked(scrollToBottomUtil).mockClear();
    flushFrame();
    await tick();

    expect(mocks.followBottomOptions?.follow).toBe(false);
    expect(scrollToBottomUtil).not.toHaveBeenCalled();
  });

  it('keeps a retained Redux transcript painted when an initially-inactive mount activates', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.dividerSessionValue = null;
    mocks.agentMessages.set([
      {
        id: 'm1',
        role: 'assistant',
        content: 'background tab',
        timestamp: '2026-01-01T00:00:00.000Z',
      },
    ]);
    const currentWorkspace = workspace('workspace-a');
    const view = render(ChatPanel, {
      props: { workspace: currentWorkspace, agentId: 'agent-a', isActive: false },
    });
    await tick();
    expect(
      mocks.dispatch.mock.calls.some(
        ([action]) => action.type === 'unreadTracking/startDividerSession',
      ),
    ).toBe(false);

    await view.rerender({ workspace: currentWorkspace, agentId: 'agent-a', isActive: true });
    expect(mocks.followBottomOptions?.follow).toBe(false);
    expect(
      mocks.dispatch.mock.calls.some(
        ([action]) => action.type === 'unreadTracking/startDividerSession',
      ),
    ).toBe(false);

    mocks.awaitingSwitchBackSnapshot.set(true);
    await tick();
    expect(view.container.querySelector('[data-testid="chat-transcript-skeleton"]')).toBeNull();
    expect(view.container.querySelector('[data-conversation-turn]')).not.toBeNull();
    expect(mocks.followBottomOptions?.follow).toBe(false);

    mocks.transcriptSnapshotMeta.set({ seq: 1, truncated: false, totalMessages: 1 });
    mocks.awaitingSwitchBackSnapshot.set(false);
    await tick();
    await Promise.resolve();
    await tick();
    flushFrame();

    expect(
      mocks.dispatch.mock.calls.some(
        ([action]) => action.type === 'unreadTracking/startDividerSession',
      ),
    ).toBe(true);
    expect(mocks.followBottomOptions?.follow).toBe(true);
  });

  it('holds the skeleton on a same-instance return for a different agent', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'hello', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    const currentWorkspace = workspace('workspace-a');
    const view = render(ChatPanel, {
      props: { workspace: currentWorkspace, agentId: 'agent-a', isActive: true },
    });
    await tick();

    await view.rerender({ workspace: currentWorkspace, agentId: 'agent-a', isActive: false });
    await view.rerender({ workspace: currentWorkspace, agentId: 'agent-b', isActive: true });
    mocks.awaitingSwitchBackSnapshot.set(true);
    await tick();

    expect(view.container.querySelector('[data-testid="chat-transcript-skeleton"]')).not.toBeNull();
  });

  it('reveals the retained transcript when the bounded fallback clears the gate', async () => {
    // The saga-owned fallback (no snapshot within the wait window) clears the
    // same flag — the retained messages must come back rather than a
    // permanently stuck skeleton.
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'retained', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    mocks.awaitingSwitchBackSnapshot.set(true);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    expect(view.container.querySelector('[data-testid="chat-transcript-skeleton"]')).not.toBeNull();

    // Fallback timeout fires in the saga → flag cleared, retained list shown.
    mocks.awaitingSwitchBackSnapshot.set(false);
    await tick();

    expect(view.container.querySelector('[data-testid="chat-transcript-skeleton"]')).toBeNull();
    expect(view.container.querySelector('[data-conversation-turn]')).not.toBeNull();
  });

  it('hides the pinned-prompt overlay while the switch-back reveal is deferred', async () => {
    // The overlay renders from retained `pinnedPrompt` state that
    // trackPinnedPrompt only clears on a later animation frame after the
    // turns unmount — it must not paint stale message content above the
    // skeleton while the gate holds.
    mocks.draftGet.mockResolvedValue(null);
    const message = {
      id: 'm1',
      role: 'user',
      content: 'stale pinned prompt',
      timestamp: '2026-01-01T00:00:00.000Z',
    };
    mocks.agentMessages.set([message]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();

    // The user is scrolled into a pinned user prompt.
    mocks.pinnedPromptOptions?.onChange({ id: 'm1', message });
    await tick();
    expect(
      view.container.querySelector('[data-testid="pinned-prompt-overlay-lane"]'),
    ).not.toBeNull();

    // Gate arms for a different agent with no retained transcript on this
    // instance: the skeleton and the overlay swap in the same paint — no stale
    // pinned content above the skeleton.
    await view.rerender({ workspace: workspace('workspace-a'), agentId: 'agent-b' });
    mocks.awaitingSwitchBackSnapshot.set(true);
    await tick();
    expect(view.container.querySelector('[data-testid="chat-transcript-skeleton"]')).not.toBeNull();
    expect(view.container.querySelector('[data-testid="pinned-prompt-overlay-lane"]')).toBeNull();

    // Snapshot applies (slice clears the flag) → transcript and overlay return.
    mocks.awaitingSwitchBackSnapshot.set(false);
    await tick();
    expect(view.container.querySelector('[data-testid="chat-transcript-skeleton"]')).toBeNull();
    expect(
      view.container.querySelector('[data-testid="pinned-prompt-overlay-lane"]'),
    ).not.toBeNull();
  });

  it('does not defer the reveal when the gate is not armed', async () => {
    // Baseline: a normal mount with retained messages and no switch-back gate
    // renders the transcript immediately (no skeleton).
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'hello', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();

    expect(view.container.querySelector('[data-testid="chat-transcript-skeleton"]')).toBeNull();
    expect(view.container.querySelector('[data-conversation-turn]')).not.toBeNull();
  });

  it('reveals the transcript as soon as the switch-back snapshot settles', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'hello', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    mocks.awaitingSwitchBackSnapshot.set(true);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();

    expect(view.container.querySelector('[data-testid="chat-transcript-skeleton"]')).not.toBeNull();
    expect(view.container.querySelector('[data-testid="event-subscriptions-card"]')).toBeNull();

    // Utility reads are not part of this transition: the fresh transcript
    // snapshot is the only reveal condition.
    mocks.awaitingSwitchBackSnapshot.set(false);
    await tick();
    expect(view.container.querySelector('[data-testid="chat-transcript-skeleton"]')).toBeNull();
    expect(view.container.querySelector('[data-conversation-turn]')).not.toBeNull();
    expect(view.container.querySelector('[data-testid="event-subscriptions-card"]')).not.toBeNull();
  });

  it('reveals the transcript immediately after first-open hydration settles', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'first', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();

    expect(view.container.querySelector('[data-testid="chat-transcript-skeleton"]')).toBeNull();
    expect(view.container.querySelector('[data-conversation-turn]')).not.toBeNull();
    expect(view.container.querySelector('[data-testid="event-subscriptions-card"]')).not.toBeNull();
  });

  it('reveals when bounded recovery clears a missing switch-back snapshot', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'retained', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    mocks.awaitingSwitchBackSnapshot.set(true);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    expect(view.container.querySelector('[data-testid="chat-transcript-skeleton"]')).not.toBeNull();

    // chatSwitchBackRevealTimedOut clears the transcript snapshot gate.
    mocks.awaitingSwitchBackSnapshot.set(false);
    await tick();
    expect(view.container.querySelector('[data-testid="chat-transcript-skeleton"]')).toBeNull();
    expect(view.container.querySelector('[data-conversation-turn]')).not.toBeNull();
  });

  it('renders no visible utility footer when all footer data is empty', async () => {
    // Empty data renders nothing: the card wrapper mounts with the reveal but
    // stays hidden (no visible footprint) while no subscriptions/hooks/PRs
    // exist.
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'hello', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    mocks.agentSubscriptionUIEntries['workspace-a:agent-a'] = {
      subscriptions: [],
      delegationGroups: [],
      agentStatuses: {},
      waitingState: 'idle',
      wokenUpInfo: null,
      snapshotStatus: 'ready',
    };
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();

    const area = view.container.querySelector('[data-testid="subscription-utility-area"]');
    expect(area).not.toBeNull();
    expect(area!.getAttribute('data-has-subscriptions')).toBe('false');
    expect(area!.classList.contains('hidden')).toBe(true);
    const composer = view.container.querySelector('[data-testid="composer-prompt-layer"]');
    expect(composer?.getAttribute('data-has-transcript-utility')).toBe('false');
    expect(composer?.classList.contains('pb-3')).toBe(false);
    expect(view.container.querySelector('[data-testid="chat-composer-lane"]')).not.toBeNull();
  });

  it('renders one visible subscription utility and clears it when the agent changes', async () => {
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'hello', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    mocks.agentSubscriptionUIEntries['workspace-a:agent-with-visible-subscription'] = {
      subscriptions: [
        {
          id: 'watch-worker',
          description: 'Waiting for worker',
          agentId: 'agent-with-visible-subscription',
          actorIds: ['worker'],
          eventTypes: ['agent:idle'],
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
      delegationGroups: [],
      agentStatuses: {},
      waitingState: 'waiting',
      wokenUpInfo: null,
      snapshotStatus: 'ready',
    };
    const currentWorkspace = workspace('workspace-a');
    const view = render(ChatPanel, {
      props: {
        workspace: currentWorkspace,
        agentId: 'agent-with-visible-subscription',
      },
    });
    await tick();

    await tick();
    await tick();
    const area = view.container.querySelector('[data-testid="subscription-utility-area"]');
    const composer = view.container.querySelector('[data-testid="composer-prompt-layer"]');
    expect(area?.getAttribute('data-has-subscriptions')).toBe('true');
    expect(area?.classList.contains('hidden')).toBe(false);
    expect(
      view.container.querySelectorAll('[data-testid="event-subscriptions-card"]'),
    ).toHaveLength(1);

    mocks.agentSubscriptionUIEntries['workspace-a:agent-without-subscriptions'] = {
      subscriptions: [],
      delegationGroups: [],
      agentStatuses: {},
      waitingState: 'idle',
      wokenUpInfo: null,
      snapshotStatus: 'ready',
    };
    await view.rerender({ workspace: currentWorkspace, agentId: 'agent-without-subscriptions' });
    await tick();
    // The mock selector runtime needs an explicit emission after the agent rebinds.
    (appStore as unknown as { emitState: () => void }).emitState();

    await tick();
    await tick();
    const reboundArea = view.container.querySelector('[data-testid="subscription-utility-area"]');
    expect(reboundArea?.getAttribute('data-has-subscriptions')).toBe('false');
    expect(reboundArea?.classList.contains('hidden')).toBe(true);
    expect(composer?.getAttribute('data-has-transcript-utility')).toBe('false');
  });

  it('resets the viewport on a resumed:false discard across the restart sequence (snapshot cleared first)', async () => {
    // Full §7.1 daemon-restart sequence: an established snapshot, then
    // phase→null CLEARS it (subscription teardown resets seq), then the new
    // subscription's seq-0 resumed:false snapshot lands. The discard reset
    // must fire on the fresh snapshot — a seq-keyed guard rebaselined by the
    // intermediate clear would miss it.
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'hello', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    mocks.transcriptSnapshotMeta.set({ seq: 1, truncated: true, totalMessages: 50 });
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    const scrollContainer = view.container.querySelector('.overflow-y-auto') as HTMLDivElement;
    flushFrame();
    vi.mocked(scrollToBottomUtil).mockClear();

    // Subscription teardown: the snapshot clears (phase→null in the reducer).
    mocks.transcriptSnapshotMeta.set(undefined);
    await tick();
    await tick();
    expect(scrollToBottomUtil).not.toHaveBeenCalled();

    // Fresh subscription's first snapshot: resumed:false — transcript
    // discarded. The panel must zero its walk geometry and re-anchor.
    mocks.transcriptSnapshotMeta.set({
      seq: 1,
      truncated: false,
      totalMessages: 3,
      resumed: false,
    });
    await tick();
    await tick();
    expect(scrollToBottomUtil).toHaveBeenCalledWith(scrollContainer);
  });

  it('fires the discard reset only for NEW resumed:false snapshots after the baseline', async () => {
    // Mount over an already-discarded snapshot only records the baseline
    // (nothing to undo — panel-local geometry starts zeroed). Afterwards a
    // fresh resumed:true snapshot must NOT reset, and a fresh resumed:false
    // snapshot must.
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'hello', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    mocks.transcriptSnapshotMeta.set({
      seq: 1,
      truncated: false,
      totalMessages: 3,
      resumed: false,
    });
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    const scrollContainer = view.container.querySelector('.overflow-y-auto') as HTMLDivElement;
    flushFrame();
    await tick();
    vi.mocked(scrollToBottomUtil).mockClear();

    // Fresh (new object identity) resumed:true snapshot: no discard, no reset.
    mocks.transcriptSnapshotMeta.set({ seq: 2, truncated: false, totalMessages: 4, resumed: true });
    await tick();
    await tick();
    expect(scrollToBottomUtil).not.toHaveBeenCalled();

    // Fresh resumed:false snapshot: a new discard — reset fires.
    mocks.transcriptSnapshotMeta.set({
      seq: 3,
      truncated: false,
      totalMessages: 2,
      resumed: false,
    });
    await tick();
    await tick();
    expect(scrollToBottomUtil).toHaveBeenCalledWith(scrollContainer);
  });

  it('suppresses the failed-seek fallback when a discard clears the in-flight seek', async () => {
    // The same dispatch that applies a resumed:false snapshot also clears
    // fetchingHistorySeek (the atomic reducer reset). The seek-settle
    // effect (created earlier, flushed earlier) observes that as a settle
    // and schedules its landing handler one microtask BEFORE the discard
    // effect's followToBottom — with pendingSeekTargetOrdinal already
    // nulled it would take the failed-seek fallback and dispatch a
    // spurious older-history page against the clamped scrollTop. The
    // discard's re-anchor-pending flag must make it stand down.
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'hello', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    mocks.transcriptSnapshotMeta.set({ seq: 1, truncated: true, totalMessages: 50 });
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();
    const scrollContainer = view.container.querySelector('.overflow-y-auto') as HTMLDivElement;
    // Overflowing viewport at the top: exactly the geometry where the
    // fallback's maybeRequestOlderHistory() would dispatch a page.
    Object.defineProperties(scrollContainer, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 400 },
    });
    scrollContainer.scrollTop = 0;
    flushFrame();

    // A far-flick seek is in flight at discard time.
    mocks.fetchingHistorySeek.set(true);
    await tick();
    mocks.dispatch.mockClear();
    vi.mocked(scrollToBottomUtil).mockClear();

    // The discard dispatch: clears the fetching flag and applies the
    // resumed:false snapshot atomically (one reducer write → one flush).
    mocks.fetchingHistorySeek.set(false);
    mocks.transcriptSnapshotMeta.set({
      seq: 1,
      truncated: true,
      totalMessages: 50,
      resumed: false,
    });
    await tick();
    await tick();

    // The fallback stood down; the discard's re-anchor still ran.
    const olderHistoryDispatches = mocks.dispatch.mock.calls
      .map(([action]) => action)
      .filter((action) => action?.type === 'chatState/olderHistoryPageRequested');
    expect(olderHistoryDispatches).toHaveLength(0);
    expect(scrollToBottomUtil).toHaveBeenCalledWith(scrollContainer);
  });

  it('drops the older-history indicator instantly when switching agents mid-walk', async () => {
    // The indicator state (visible flag, hide timer, pending evaluation)
    // is panel-local: switching agents mid-walk must not carry the visible
    // indicator over to the new agent for the quiet window — the switch
    // flips $fetchingOlderHistory$ to the new agent's false, which used to
    // read as a spurious settle (evaluation → arm-hide → ~300ms later).
    mocks.draftGet.mockResolvedValue(null);
    mocks.agentMessages.set([
      { id: 'm1', role: 'assistant', content: 'hello', timestamp: '2026-01-01T00:00:00.000Z' },
    ]);
    mocks.transcriptSnapshotMeta.set({ seq: 1, truncated: true, totalMessages: 50 });
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a' },
    });
    await tick();

    // Mid-walk: a fetch is in flight, the indicator shows.
    mocks.fetchingOlderHistory.set(true);
    await tick();
    expect(
      view.container.querySelector('[data-testid="chat-older-history-loading"]'),
    ).not.toBeNull();

    // Switch agents; the new agent's fetching flag is false.
    mocks.fetchingOlderHistory.set(false);
    await view.rerender({ workspace: workspace('workspace-a'), agentId: 'agent-b' });
    await tick();

    // Hidden IMMEDIATELY — no quiet-window timer needed.
    expect(view.container.querySelector('[data-testid="chat-older-history-loading"]')).toBeNull();
  });

  it('does not commit the empty-chat entry while the transcript is hydrating', async () => {
    // Regression (blank transcript on workspace switch-back): only the active
    // and the most-recently-inactive surfaces are retained, so switching back
    // to an older workspace remounts ChatPanel fresh. The mount-time entry
    // frame used to treat a still-empty store (hydration in flight) as an
    // empty chat — scrollTop 0, follow off — ahead of the hydration that
    // fills it. The first-hydration snap must be the only entry commit.
    mocks.draftGet.mockResolvedValue(null);
    mocks.transcriptHydration.set('loading');
    mocks.transcriptHydratedOnce.set(false);
    mocks.awaitingSwitchBackSnapshot.set(true);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a', isActive: true },
    });
    const scrollContainer = view.container.querySelector('.overflow-y-auto') as HTMLDivElement;
    // Emulate the browser's clamp to the scrollable range and record every
    // programmatic write so an entry commit is observable even at 0.
    const scrollTopWrites: number[] = [];
    let scrollTopValue = 0;
    Object.defineProperty(scrollContainer, 'scrollTop', {
      configurable: true,
      get: () => scrollTopValue,
      set(value: number) {
        scrollTopWrites.push(value);
        const max = Math.max(0, this.scrollHeight - this.clientHeight);
        scrollTopValue = Math.max(0, Math.min(value, max));
      },
    });
    await tick();
    await Promise.resolve();
    await tick();

    // Mount-time entry frame: the store is still empty and the container is
    // collapsed. Nothing may be committed yet.
    flushFrame();
    expect(scrollTopWrites).toEqual([]);
    expect(scrollToBottomUtil).not.toHaveBeenCalled();

    // Hydration lands a multi-row transcript before the rows are laid out.
    mocks.transcriptHydration.set('settled');
    mocks.transcriptHydratedOnce.set(true);
    mocks.awaitingSwitchBackSnapshot.set(false);
    mocks.agentMessages.set([
      { id: 'm1', role: 'user', content: 'one', timestamp: '2026-01-01T00:00:00.000Z' },
      { id: 'm2', role: 'assistant', content: 'two', timestamp: '2026-01-01T00:00:01.000Z' },
      { id: 'm3', role: 'user', content: 'three', timestamp: '2026-01-01T00:00:02.000Z' },
    ]);
    await tick();
    await tick();
    expect(mocks.followBottomOptions?.follow).toBe(true);
    expect(scrollToBottomUtil).toHaveBeenCalledWith(scrollContainer);
  });

  it('still enters a settled-empty transcript at the top', async () => {
    // Guard for the genuinely-empty chat: hydration settled with no messages
    // and no conversation evidence keeps the top entry (specialist switcher
    // visible).
    mocks.draftGet.mockResolvedValue(null);
    const view = render(ChatPanel, {
      props: { workspace: workspace('workspace-a'), agentId: 'agent-a', isActive: true },
    });
    const scrollContainer = view.container.querySelector('.overflow-y-auto') as HTMLDivElement;
    Object.defineProperties(scrollContainer, {
      scrollHeight: { configurable: true, value: 800 },
      clientHeight: { configurable: true, value: 500 },
    });
    scrollContainer.scrollTop = 120;
    await tick();
    await Promise.resolve();
    await tick();
    flushFrame();

    expect(scrollContainer.scrollTop).toBe(0);
    expect(scrollToBottomUtil).not.toHaveBeenCalled();
  });
});

describe.each(['workspace-a', 'workspace-b'])(
  'ChatPanel specialist picker in %s',
  (workspaceId) => {
    it.each([
      {
        name: 'resolved-only model',
        selection: 'shared',
        resolved: true,
        explicit: false,
        empty: false,
      },
      {
        name: 'explicit model before resolved preview',
        selection: 'shared',
        resolved: true,
        explicit: true,
        empty: false,
      },
      {
        name: 'absent model retains session',
        selection: 'shared',
        resolved: false,
        explicit: false,
        empty: false,
      },
      {
        name: 'empty model fields retain session',
        selection: 'shared',
        resolved: false,
        explicit: false,
        empty: true,
      },
      {
        name: 'unknown specialist retains session',
        selection: 'unknown',
        resolved: true,
        explicit: false,
        empty: false,
      },
      {
        name: 'blank selection retains session',
        selection: null,
        resolved: true,
        explicit: false,
        empty: false,
      },
    ])('$name preserves local fields and persisted workspace', async (c) => {
      const snapshots = Object.fromEntries(
        ['workspace-a', 'workspace-b'].map((id) => [
          id,
          {
            catalog: MOCK_PROVIDER_CATALOG,
            settings: [],
            readiness: {},
            specialists: [
              {
                id: 'shared',
                name: `Specialist ${id}`,
                description: '',
                source: 'user',
                behaviorPrompt: `Prompt ${id}`,
                codingAgent: 'codex',
                resolvedProvider: 'codex',
                ...(c.resolved ? { resolvedModel: `resolved-${id}` } : {}),
                ...(c.explicit ? { model: `explicit-${id}` } : {}),
                ...(c.empty ? { model: '', resolvedModel: '' } : {}),
              },
            ],
          },
        ]),
      );
      mocks.storeState = {
        providerCatalog: { ...providerCatalogInitialState, byWorkspaceId: snapshots },
        specialists: {
          bundledSpecialists: [
            {
              id: 'shared',
              name: 'Global specialist',
              description: '',
              defaultBehaviorPrompt: 'Global prompt',
              defaultModel: 'global-model',
              resolvedModel: 'global-resolved-model',
            },
          ],
          userOverrides: {},
        },
      };
      const metadata = {
        unrelated: 'keep',
        specialist: 'previous',
        behaviorPrompt: 'Previous prompt',
      };
      mocks.agentSession.set({
        id: 'agent-a',
        workspaceId,
        model: 'session-model',
        codingAgent: 'codex',
        metadata,
        messages: [],
        status: 'idle',
        name: 'Agent',
      });
      mocks.draftGet.mockResolvedValue(null);
      render(ChatPanel, { props: { workspace: workspace(workspaceId), agentId: 'agent-a' } });
      await tick();
      await tick();
      expect(screen.getByTestId('specialist-picker-trigger')).toBeTruthy();
      expect(mocks.specialistChange).toBeTypeOf('function');
      mocks.dispatch.mockClear();
      mocks.dispatch.mockResolvedValue(undefined);
      mocks.specialistChange!(c.selection);
      await tick();
      const selected = c.selection === 'shared';
      const model =
        selected && c.explicit
          ? `explicit-${workspaceId}`
          : selected && c.resolved
            ? `resolved-${workspaceId}`
            : 'session-model';
      const local = mocks.dispatch.mock.calls
        .map(([action]) => action)
        .find((action) => action.type === 'agentSessions/updateSession');
      const save = mocks.dispatch.mock.calls
        .map(([action]) => action)
        .find((action) => action.type === 'workspaceAgents/saveAgentSessionRequested');
      const remembered = mocks.dispatch.mock.calls
        .map(([action]) => action)
        .find((action) => action.type === 'workspaceInitializer/rememberRecentSpecialist');
      expect(remembered.payload).toEqual([c.selection]);
      expect(local.payload).toEqual([
        'agent-a',
        {
          model,
          metadataPatch: {
            specialist: c.selection === null ? { op: 'clear' } : { op: 'set', value: c.selection },
            behaviorPrompt: { op: 'set', value: selected ? `Prompt ${workspaceId}` : '' },
            specialistName: { op: 'set', value: selected ? `Specialist ${workspaceId}` : '' },
          },
        },
      ]);
      expect(save.payload).toEqual([
        workspaceId,
        'agent-a',
        true,
        {
          specialistUpdate:
            c.selection === null
              ? { specialist: null, systemPrompt: null, rememberSpecialist: true }
              : {
                  specialist: c.selection,
                  rememberSpecialist: true,
                  model,
                  ...(selected ? { systemPrompt: `Prompt ${workspaceId}` } : {}),
                },
          specialistRollback: {
            model: 'session-model',
            metadataPatch: {
              specialist: { op: 'set', value: metadata.specialist },
              behaviorPrompt: { op: 'set', value: metadata.behaviorPrompt },
              specialistName: { op: 'clear' },
            },
          },
        },
      ]);
    });
  },
);

describe('chat return landing decisions', () => {
  it('classifies a same-instance return by whether the stop-looking boundary ran while away', () => {
    expect(
      classifyChatReturn({ sameInstance: true, dividerSessionEnded: true, hasCachedScroll: true }),
    ).toBe('workspace');
    expect(
      classifyChatReturn({
        sameInstance: true,
        dividerSessionEnded: false,
        hasCachedScroll: false,
      }),
    ).toBe('tab');
  });

  it('classifies a remount by whether the scroll cache survived the boundary', () => {
    expect(
      classifyChatReturn({
        sameInstance: false,
        dividerSessionEnded: false,
        hasCachedScroll: true,
      }),
    ).toBe('tab');
    expect(
      classifyChatReturn({
        sameInstance: false,
        dividerSessionEnded: false,
        hasCachedScroll: false,
      }),
    ).toBe('workspace');
  });

  const probe = (overrides: Partial<ReturnViewportProbe>): ReturnViewportProbe => ({
    kind: 'workspace',
    settling: true,
    userScrolled: false,
    busy: false,
    following: false,
    hasVisibleRow: true,
    divider: 'none',
    ...overrides,
  });

  it('moves a blank viewport to the bottom, or to the divider when one is rendered', () => {
    expect(decideReturnCorrection(probe({ hasVisibleRow: false }))).toBe('bottom');
    expect(decideReturnCorrection(probe({ hasVisibleRow: false, divider: 'above' }))).toBe(
      'divider',
    );
    expect(decideReturnCorrection(probe({ hasVisibleRow: false, divider: 'below' }))).toBe(
      'divider',
    );
  });

  it('re-lands on the divider when following the bottom pushed it above the viewport', () => {
    expect(decideReturnCorrection(probe({ following: true, divider: 'above' }))).toBe('divider');
    expect(decideReturnCorrection(probe({ following: true, divider: 'visible' }))).toBe('none');
    // A reader who is not following chose this position.
    expect(decideReturnCorrection(probe({ following: false, divider: 'above' }))).toBe('none');
  });

  it('re-lands on the divider only while the entry is settling; later growth is streaming', () => {
    expect(
      decideReturnCorrection(probe({ settling: false, following: true, divider: 'above' })),
    ).toBe('none');
    // A blank viewport is corrected for the whole window.
    expect(decideReturnCorrection(probe({ settling: false, hasVisibleRow: false }))).toBe('bottom');
  });

  it('keeps an agent-tab return following the bottom even with the divider above', () => {
    // Agent-tab returns keep today's behavior: the divider session survives
    // the switch, so a following reader must not be pulled up to it.
    expect(decideReturnCorrection(probe({ kind: 'tab', following: true, divider: 'above' }))).toBe(
      'none',
    );
    // A blank agent-tab viewport is still corrected.
    expect(decideReturnCorrection(probe({ kind: 'tab', hasVisibleRow: false }))).toBe('bottom');
  });

  it('never moves after user scroll input or while a fetch, seek, search or skeleton is active', () => {
    expect(decideReturnCorrection(probe({ hasVisibleRow: false, userScrolled: true }))).toBe(
      'none',
    );
    expect(decideReturnCorrection(probe({ hasVisibleRow: false, busy: true }))).toBe('none');
    expect(decideReturnCorrection(probe({ following: true, divider: 'above', busy: true }))).toBe(
      'none',
    );
  });

  it('leaves a viewport with visible rows alone', () => {
    expect(decideReturnCorrection(probe({}))).toBe('none');
    expect(decideReturnCorrection(probe({ following: true }))).toBe('none');
  });

  describe('safety-net schedule', () => {
    function drive(check: (elapsed: number, settling: boolean) => 'continue' | 'stop') {
      let now = 0;
      const queue: { at: number; fn: () => void }[] = [];
      const calls: { elapsed: number; settling: boolean }[] = [];
      let ended = false;
      scheduleReturnSafetyNet({
        now: () => now,
        schedule: (fn, ms) => queue.push({ at: now + ms, fn }),
        check: (settling) => {
          calls.push({ elapsed: now, settling });
          return check(now, settling);
        },
        onEnd: () => {
          ended = true;
        },
      });
      while (queue.length > 0) {
        queue.sort((a, b) => a.at - b.at);
        const next = queue.shift()!;
        now = next.at;
        next.fn();
      }
      return { calls, ended };
    }

    it('re-checks after a gated history fetch ends, so a still-blank viewport is corrected', () => {
      // The fetch gates the net for 2 s; the viewport is still blank after.
      const corrected: number[] = [];
      const { calls } = drive((elapsed) => {
        const busy = elapsed < 2000;
        const correction = decideReturnCorrection(
          probe({ busy, hasVisibleRow: corrected.length > 0 }),
        );
        if (correction !== 'none') corrected.push(elapsed);
        return 'continue';
      });
      expect(corrected).toHaveLength(1);
      // Corrected on the first check after the gate lifted, within one interval.
      expect(corrected[0]).toBeGreaterThanOrEqual(2000);
      expect(corrected[0]).toBeLessThan(2000 + 250 + 1);
      expect(calls.at(-1)!.elapsed).toBeLessThanOrEqual(5000);
    });

    it('checks within 1 s of the reveal and limits the divider re-landing to the settle window', () => {
      const { calls, ended } = drive(() => 'continue');
      expect(calls[0].elapsed).toBeLessThan(1000);
      expect(calls.filter((c) => c.settling).every((c) => c.elapsed <= 1500)).toBe(true);
      expect(calls.some((c) => !c.settling)).toBe(true);
      expect(ended).toBe(true);
    });

    it('stops at the first stop signal (user scroll input or cancelled landing)', () => {
      const { calls, ended } = drive((elapsed) => (elapsed >= 400 ? 'stop' : 'continue'));
      expect(calls.at(-1)!.elapsed).toBeLessThan(1000);
      expect(ended).toBe(true);
    });
  });

  it('records at most two breadcrumbs per return landing', () => {
    // A correction that does not take would otherwise re-log every check.
    const recorded = Array.from({ length: 19 }).reduce<number>(
      (count) => (shouldRecordReturnBreadcrumb(count) ? count + 1 : count),
      0,
    );
    expect(recorded).toBe(2);
  });

  it('restores a cached tab position only once the transcript can hold it', () => {
    const base = { restoreTop: 3000, clientHeight: 800, attempts: 0, maxAttempts: 10 };
    expect(resolveTabReturnRestore({ ...base, scrollHeight: 3800 })).toBe('restore');
    expect(resolveTabReturnRestore({ ...base, scrollHeight: 1200 })).toBe('wait');
    expect(resolveTabReturnRestore({ ...base, scrollHeight: 1200, attempts: 10 })).toBe('landing');
  });
});
