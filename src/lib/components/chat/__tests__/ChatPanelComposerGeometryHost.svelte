<script module lang="ts">
  import type { QueuedMessage } from '$shared/types';
  declare global {
    interface Window {
      __queueLifecycle?: {
        setResponse: (queue: QueuedMessage[], hold?: boolean) => void;
        setConversation: (messages: AgentMessage[]) => void;
        replaceTranscript: (messages: AgentMessage[]) => void;
        activateScope: () => { principalId: string };
        release: () => void;
        emit: (type: string, data?: Record<string, unknown>) => void;
        reads: () => number;
        conversationReads: () => number;
      };
    }
  }
</script>

<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { appClient } from '$lib/client';
  import { routeDaemonEventsNotification } from '$features/events/daemon-events-bridge.client';
  import {
    createComposerDraftTransport,
    type ComposerDraftRequest,
  } from './mocks/composer-draft-transport';
  import { faComment } from '@fortawesome/free-solid-svg-icons';
  import {
    AgentStatus,
    WorkspaceStatus,
    type AgentMessage,
    type AgentSession,
    type Workspace,
  } from '$shared/types';
  import { QUESTION_RESOURCE_MIME_TYPE } from '$shared/types/question-resource';
  import { CHIEF_WORKSPACE_ID, WorkspaceId } from '$shared/types/branded-ids';
  import AgentTabType from '$features/layout/tab-types/AgentTabType.svelte';
  import HomeWorkspaceDetail from '$features/home/HomeWorkspaceDetail.svelte';
  import { tabTypeRegistry } from '$features/layout/tab-types/registry';
  import PanelLayout from '$lib/components/layout/panel-system/PanelLayout.svelte';
  import ChiefCard from '$lib/components/layout/sidebar-nav/cards/ChiefCard.svelte';
  import { startPreviewStore } from '$store/renderer/preview-store-lifecycle';
  import { chatReadSaga } from '$store/renderer/slices/chat-state/sagas/chat-read-saga';
  import { startChatFixtureSagas } from '../../../../test/chat-fixture-sagas';
  import { store } from '$store/renderer/store';
  import { clearDraftCacheForTests } from '../chat-draft-cache';
  import { selectAgentMessages } from '$store/renderer/slices/agent-session/agent-session-selectors';
  import { admitLegacyPrincipal } from '../../../../test/fixtures/principal-state';
  import {
    createChatDraftFixture,
    type DraftFixtureRequest,
  } from '../../../../test/fixtures/chat-drafts';
  import {
    principalContextChanged,
    principalReceived,
  } from '$store/renderer/slices/principal/principal-slice';
  import {
    bulkUpsertSessions,
    updateSession,
  } from '$store/renderer/slices/agent-session/agent-session-slice';
  import {
    initializeLayout,
    setRestoreStatus,
  } from '$store/renderer/slices/panel-layout/panel-layout-slice';
  import { admitAgentSubmission } from '$store/renderer/slices/pending-submissions/pending-submissions-admission';
  import { beginSubmissionRead } from '$features/agent/submission-evidence';
  import { buildRecordedAttempt } from '$features/agent/utils/build-recorded-attempt';
  import {
    chatLastAttemptedMessageSet,
    chatSendFailed,
    chatSendStarted,
    chatTurnEnded,
  } from '$store/renderer/slices/chat-state/chat-state-slice';
  import { setChatDraft } from '$store/renderer/slices/transient-ui/transient-ui-slice';
  import { replaceAgentQueue } from '$store/renderer/slices/agent-queue/agent-queue-slice';
  import { selectAgentSubmissionDisplay } from '$store/renderer/slices/pending-submissions/pending-submissions-selectors';
  import {
    pendingEvidenceObserved,
    pendingSubmissionSettled,
  } from '$store/renderer/slices/pending-submissions/pending-submissions-slice';
  import { setWorkspaceEntity } from '$store/renderer/slices/workspace/workspace-slice';
  import { setAgents } from '$store/renderer/slices/workspace-agents/workspace-agents-slice';
  import {
    desktopEntryPatched,
    desktopEventReceived,
  } from '$store/renderer/slices/desktop-control/desktop-control-slice';
  import { request as desktopRequest } from '$features/desktop/renderer/desktop-test-fixtures';
  import { m } from '$shared/paraglide/messages.js';
  import { setCondensedConversation } from '$store/renderer/slices/user-preferences/user-preferences-slice';
  import {
    condensedTimelineCleared,
    condensedTimelineStreamEventApplied,
  } from '$store/renderer/slices/condensed-timeline/condensed-timeline-slice';
  import type { CondensedTimelineItem } from '$shared/types/condensed-timeline';

  let {
    theme = 'light',
    zoom = 1,
    width = 720,
    height = 640,
    fullTranscript = true,
    daemonCondensed = false,
    chief = false,
    streaming = false,
    interruptedTurnEnd = false,
    draft = '',
    restoredDraft,
    holdDraftRestore = false,
    onDraftRequest,
    persistedDraft = '',
    attention = null,
    queued = false,
    queueLifecycle = false,
    suggestions = false,
    questions = false,
    newerQuestion = false,
    staleAnswerTranscript = false,
    transcript = false,
    responseDelivered = false,
    initializeStore = true,
    submissionSupport = false,
    settleSubmission,
    submissionStage,
    queuePhase,
    drainedRow = false,
    followUp,
    historyNotice,
    messages,
    ownerPrincipalId,
    desktopNotice,
    contextUsage,
    surface = 'tab',
  }: {
    theme?: 'light' | 'dark';
    zoom?: number;
    width?: number;
    height?: number;
    fullTranscript?: boolean;
    daemonCondensed?: boolean;
    chief?: boolean;
    streaming?: boolean;
    /** When `streaming` turns off, end the turn with a §7.2 interrupt terminal that names no row. */
    interruptedTurnEnd?: boolean;
    draft?: string;
    restoredDraft?: string;
    holdDraftRestore?: boolean;
    onDraftRequest?: (request: ComposerDraftRequest) => void;
    persistedDraft?: string;
    attention?: 'blocker' | 'discussion' | null;
    queued?: boolean;
    queueLifecycle?: boolean;
    suggestions?: boolean;
    questions?: boolean;
    newerQuestion?: boolean;
    staleAnswerTranscript?: boolean;
    transcript?: boolean;
    responseDelivered?: boolean;
    initializeStore?: boolean;
    submissionSupport?: boolean;
    settleSubmission?: 'history' | 'condensed' | 'queue' | 'rejected' | 'uncertain' | 'evidence';
    submissionStage?: 'started' | 'ack';
    queuePhase?: 'ready' | 'foreign' | 'restored';
    /** With `queuePhase`, show a drained (processing) row above the queue card with no working status. */
    drainedRow?: boolean;
    followUp?: 'blocker' | 'discussion';
    historyNotice?: 'blocker-report' | 'discussion-request' | 'turn-failure' | 'interruption';
    messages?: AgentMessage[];
    ownerPrincipalId?: string;
    /** `guidance`: macOS setup notice left after a request expired; `request`: consent card. */
    desktopNotice?: 'guidance' | 'request';
    contextUsage?: AgentSession['contextUsage'];
    surface?: 'tab' | 'home' | 'assistant';
  } = $props();

  // This fixture exercises the composer recovery surface in full transcript.
  // The live request fixture covers condensed questions at their source row.
  store.dispatch(setCondensedConversation(!untrack(() => fullTranscript)));
  $effect(() => {
    const raw = fullTranscript;
    untrack(() => store.dispatch(setCondensedConversation(!raw)));
  });

  $effect(() => {
    const root = document.documentElement;
    const hadLight = root.classList.contains('light');
    const hadDark = root.classList.contains('dark');
    root.classList.toggle('light', theme === 'light');
    root.classList.toggle('dark', theme === 'dark');
    return () => {
      root.classList.toggle('light', hadLight);
      root.classList.toggle('dark', hadDark);
    };
  });

  const fixture = untrack(() => ({
    chief,
    daemonCondensed,
    streaming,
    draft,
    persistedDraft,
    suggestions,
    questions,
    transcript,
    followUp,
    historyNotice,
    messages,
    ownerPrincipalId,
    contextUsage,
  }));
  let appliedStreaming = fixture.streaming;
  const workspaceId = fixture.chief
    ? CHIEF_WORKSPACE_ID
    : WorkspaceId('chat-panel-composer-geometry');
  const agentId = fixture.chief ? 'chief-composer-agent' : 'regular-composer-agent';
  const timestamp = '2026-08-23T12:00:00.000Z';
  let draftRequests = $state<DraftFixtureRequest[]>([]);
  const draftFixture = createChatDraftFixture((request) => {
    draftRequests = [...draftRequests, request];
  });
  const initialDraft = fixture.persistedDraft || fixture.draft;
  if (initialDraft) draftFixture.seed(workspaceId, agentId, initialDraft);
  const ownsStore = untrack(() => initializeStore);
  // These fixed fixture IDs are reused across same-page preview/test mounts.
  clearDraftCacheForTests({ workspaceId, agentId });
  const drafts = untrack(() =>
    createComposerDraftTransport(
      workspaceId,
      agentId,
      restoredDraft ?? initialDraft,
      holdDraftRestore,
      (request) => {
        draftRequests = [...draftRequests, request];
        onDraftRequest?.(request);
      },
    ),
  );
  const draftTransport = untrack(() =>
    restoredDraft !== undefined || holdDraftRestore || onDraftRequest
      ? drafts.transport
      : draftFixture.client,
  );
  const startFixtureSagas = (appStore: Parameters<typeof startChatFixtureSagas>[0]) =>
    startChatFixtureSagas(appStore, draftTransport);
  const previousPrincipal = store.state.principal;
  const disposeStore = ownsStore ? startPreviewStore(store, startFixtureSagas) : () => {};
  const stopChatSagas = ownsStore ? [] : startFixtureSagas(store);
  $effect(() => {
    if (!holdDraftRestore) drafts.releaseRestore();
  });
  if (ownsStore) admitLegacyPrincipal();
  if (submissionSupport || fixture.contextUsage || fixture.daemonCondensed) {
    const current = store.state.principal;
    store.dispatch(
      principalReceived(
        {
          context: current.context!,
          invalidation: current.invalidation,
          presentationVersion: current.presentationVersion,
        },
        {
          ...current.snapshot!,
          capabilities: {
            ...current.snapshot!.capabilities,
            ...(submissionSupport ? { submissionCorrelation: 1 } : {}),
            ...(fixture.daemonCondensed ? { condensedTimeline: 1 } : {}),
            ...(fixture.contextUsage ? { agentCompact: 1, agentHandOff: 1 } : {}),
          },
        },
      ),
    );
  }
  const session = {
    id: agentId,
    workspaceId,
    name: fixture.chief ? 'Chief' : 'Composer geometry agent',
    status: fixture.streaming ? AgentStatus.Active : AgentStatus.RuntimeIdle,
    contextUsage: fixture.contextUsage,
    compactable: !!fixture.contextUsage,
    isActive: true,
    isStreaming: fixture.streaming,
    isProcessing: fixture.streaming,
    isResponding: fixture.streaming,
    metadata: fixture.questions ? { pendingQuestionsMessageId: 'composer-question' } : undefined,
    messages: fixture.questions
      ? [
          {
            id: 'composer-question',
            role: 'assistant',
            timestamp,
            contentBlocks: [
              {
                type: 'resource',
                resource: {
                  uri: 'intent-question://composer-review',
                  name: 'Review plan',
                  mimeType: QUESTION_RESOURCE_MIME_TYPE,
                  text: JSON.stringify({
                    attachmentId: 'composer-review',
                    header: 'Review plan',
                    question: 'How should we approach the next improvement?',
                    explanation: 'Choose an approach, or write a different answer below.',
                    multiSelect: true,
                    options: [
                      {
                        label: 'Start with the smallest change',
                        description: 'Preserve the current behavior and verify the result.',
                      },
                      {
                        label: 'Compare two approaches',
                        description: 'Review safe fixture examples before choosing.',
                      },
                      {
                        label: 'Discuss the tradeoffs',
                        description: 'Agree on the scope before making changes.',
                      },
                    ],
                  }),
                },
              },
            ],
          },
        ]
      : fixture.suggestions
        ? [
            {
              id: 'suggestion-response',
              role: 'assistant',
              timestamp,
              contentBlocks: [
                {
                  type: 'text',
                  text: 'The layout is ready to review.\n\n<!-- suggested-prompts\nReview the layout.\nCheck the narrow panel too.\n-->',
                },
              ],
            },
          ]
        : [],
    createdAt: timestamp,
    updatedAt: timestamp,
  } as unknown as AgentSession;
  if (fixture.messages) session.messages = fixture.messages;
  const storedMessages$ = selectAgentMessages(agentId);

  if (fixture.followUp || fixture.historyNotice) {
    session.messages = [
      {
        id: 'follow-up-user',
        role: 'user',
        timestamp,
        contentBlocks: [
          { type: 'text', text: 'Check the release readiness and share the next steps.' },
        ],
      },
      {
        id: 'follow-up-assistant',
        role: 'assistant',
        timestamp,
        contentBlocks: [
          {
            type: 'text',
            text: [
              '## Release readiness',
              'The implementation is complete. Here is the verification summary.',
              ...Array.from(
                { length: 8 },
                (_, index) =>
                  `### Check ${index + 1}\nThe focused checks passed. The changes remain scoped to the requested behavior.`,
              ),
              '## Ready for your review',
              'Automated validation is complete. Native accessibility checks still need guided manual testing.',
              'No merge action was taken.',
              '<!-- suggested-prompts\nWalk me through the manual checks.\nHold off on opening the PR.\n-->',
            ].join('\n\n'),
          },
        ],
      },
    ];
    if (fixture.historyNotice) {
      session.messages.push({
        id: 'follow-up-notice',
        role: 'system',
        timestamp,
        contentBlocks: [
          {
            type: 'text',
            text:
              fixture.historyNotice === 'interruption'
                ? 'This conversation was interrupted because intentd restarted.'
                : fixture.historyNotice === 'turn-failure'
                  ? 'The agent stopped before it could finish the response. Please retry when the connection is restored.'
                  : 'Native accessibility checks need manual confirmation. Choose guided testing or resolve the permission entry before continuing.',
            meta: { kind: fixture.historyNotice },
          },
        ],
      });
    }
  }

  if (fixture.transcript) {
    const history = Array.from({ length: 12 }, (_, index) => {
      const time = Date.parse(timestamp) - (12 - index) * 60_000;
      return [
        {
          id: 'attention-user-' + index,
          role: 'user' as const,
          timestamp: new Date(time).toISOString(),
          contentBlocks: [{ type: 'text' as const, text: 'Review step ' + (index + 1) + '.' }],
        },
        {
          id: 'attention-assistant-' + index,
          role: 'assistant' as const,
          timestamp: new Date(time + 1_000).toISOString(),
          contentBlocks: [
            {
              type: 'text' as const,
              text: 'The implementation preserves the current behavior. We will verify the transcript layout and review the result before continuing.',
            },
          ],
        },
      ];
    }).flat();
    session.messages = [...history, ...session.messages];
  }

  tabTypeRegistry.register({
    type: 'agent',
    component: AgentTabType,
    icon: faComment,
    defaultTitle: 'Agent',
    categoryLabel: 'Agents',
    defaultWidthTier: 'narrow',
    sidebarTabId: 'agents',
    renameable: true,
  });
  const workspace: Workspace = {
    ownerPrincipalId: fixture.ownerPrincipalId,
    id: workspaceId,
    title: fixture.chief ? 'Chief' : 'Composer geometry',
    myRole: 'owner',
    branch: 'test',
    status: WorkspaceStatus.Active,
    path: '/tmp/chat-panel-composer-geometry',
    createdAt: timestamp,
    updatedAt: timestamp,
    lastActivity: timestamp,
    changesets: [],
    timeline: [],
    conversationInfo: [],
  };
  store.dispatch(setWorkspaceEntity(workspace, { detailRead: surface === 'home' }));
  store.dispatch(bulkUpsertSessions([session], { preserveExplicitRuntimeFlags: false }));
  store.dispatch(setAgents(workspaceId, [session]));
  if (fixture.daemonCondensed) {
    const condensedItems: CondensedTimelineItem[] = session.messages.map((message, index) =>
      message.role === 'user'
        ? {
            kind: 'request',
            id: `request-${message.id}`,
            startSeq: index,
            endSeq: index,
            message: { ...message, seq: index },
          }
        : {
            kind: 'reply',
            id: `reply-${message.id}`,
            startSeq: index,
            endSeq: index,
            messages: [{ ...message, seq: index }],
          },
    );
    store.dispatch(
      condensedTimelineStreamEventApplied(agentId, {
        kind: 'snapshot',
        classifierVersion: 1,
        items: condensedItems,
        hasOlder: false,
        nextToken: null,
        totalMessages: session.messages.length,
        turnInFlight: fixture.streaming,
      }),
    );
  }
  $effect(() => {
    if (!fixture.questions) return;
    store.dispatch(
      updateSession(agentId, {
        metadataPatch: {
          pendingQuestionsMessageId: { op: 'set', value: questions ? 'composer-question' : '' },
        },
      }),
    );
  });
  $effect(() => {
    const nextStreaming = streaming;
    if (nextStreaming === appliedStreaming) return;
    appliedStreaming = nextStreaming;
    if (!nextStreaming)
      store.dispatch(
        chatTurnEnded(
          agentId,
          untrack(() => interruptedTurnEnd),
        ),
      );
    store.dispatch(
      updateSession(agentId, {
        status: nextStreaming ? AgentStatus.Active : AgentStatus.RuntimeIdle,
        isStreaming: nextStreaming,
        isProcessing: nextStreaming,
        isResponding: nextStreaming,
      }),
    );
  });
  // Drive the projected delivered user message separately from the daemon's
  // attention-field update below. This fixture does not emulate a native send.
  $effect(() => {
    if (!responseDelivered) return;
    store.dispatch(
      updateSession(agentId, {
        messages: [
          ...session.messages,
          {
            id: 'attention-user-response',
            role: 'user',
            timestamp: '2026-08-23T12:01:00.000Z',
            contentBlocks: [{ type: 'text', text: 'Proceed with the reviewed plan.' }],
          },
        ],
      }),
    );
  });
  $effect(() => {
    if (!submissionStage) return;
    const pending = selectAgentSubmissionDisplay.select(store.state, agentId, workspaceId)
      .conversation[0];
    const scope = store.state.pendingSubmissions.byAgentId[agentId]?.scope;
    if (submissionStage === 'started') {
      if (!pending || !scope) return;
      // The direct-send saga records ownership before the request can emit stream-start.
      store.dispatch(chatSendStarted(agentId, workspaceId));
      store.dispatch(
        chatLastAttemptedMessageSet(
          agentId,
          buildRecordedAttempt(pending.content, {
            messageMetadata: pending.messageMetadata,
            submission: { scope, id: pending.id },
          }),
        ),
      );
    } else {
      const reference =
        store.state.chatState.byAgentId[agentId]?.lastAttemptedMessage?.submission?.reference;
      if (reference)
        store.dispatch(
          pendingSubmissionSettled(reference.scope, reference.id, 'accepted', Date.now()),
        );
    }
  });
  $effect(() => {
    if (!settleSubmission) return;
    const pending = selectAgentSubmissionDisplay.select(store.state, agentId, workspaceId)
      .conversation[0];
    const scope = store.state.pendingSubmissions.byAgentId[agentId]?.scope;
    if (!pending || !scope) return;
    const author = {
      principalId: scope.principalId,
      login: null,
      displayName: null,
      avatarUrl: null,
    };
    if (settleSubmission === 'rejected' || settleSubmission === 'uncertain') {
      store.dispatch(
        chatLastAttemptedMessageSet(
          agentId,
          buildRecordedAttempt(pending.content, {
            messageMetadata: pending.messageMetadata,
            submission: { scope, id: pending.id },
          }),
        ),
      );
      store.dispatch(pendingSubmissionSettled(scope, pending.id, settleSubmission, Date.now()));
      store.dispatch(
        chatSendFailed(
          agentId,
          settleSubmission === 'rejected' ? 'Request rejected' : 'Connection lost after write',
        ),
      );
    } else if (settleSubmission === 'evidence') {
      store.dispatch(
        pendingEvidenceObserved(
          scope,
          'history',
          [{ submissionIds: [pending.id], author }],
          Date.now(),
        ),
      );
    } else if (settleSubmission === 'queue') {
      store.dispatch(
        pendingSubmissionSettled(scope, pending.id, 'accepted', Date.now(), undefined, true),
      );
    } else if (settleSubmission === 'condensed') {
      const nextSeq = store.state.condensedTimeline.byAgentId[agentId]?.totalMessages ?? 0;
      const confirmed: AgentMessage = {
        id: `daemon-${pending.id}`,
        seq: nextSeq,
        appMessageId: pending.appMessageId,
        role: 'user',
        timestamp,
        contentBlocks: [{ type: 'text', text: pending.content }],
        author,
        metadata: { ...pending.messageMetadata, submissionIds: [pending.id] },
      };
      store.dispatch(
        condensedTimelineStreamEventApplied(agentId, {
          kind: 'timeline_delta',
          classifierVersion: 1,
          replaceFromSeq: nextSeq,
          items: [
            {
              kind: 'request',
              id: `request-${confirmed.id}`,
              startSeq: nextSeq,
              endSeq: nextSeq,
              message: confirmed,
            },
          ],
          hasOlder: false,
          nextToken: null,
          totalMessages: nextSeq + 1,
          turnInFlight: streaming,
        }),
      );
    } else {
      const message: AgentMessage = {
        id: daemonCondensed ? `daemon-${pending.id}` : pending.id,
        appMessageId: pending.appMessageId,
        role: 'user' as const,
        timestamp,
        contentBlocks: [{ type: 'text' as const, text: pending.content }],
        author,
        metadata: { ...pending.messageMetadata, submissionIds: [pending.id] },
      };
      store.dispatch(
        pendingEvidenceObserved(
          scope,
          'history',
          [{ ...message, submissionIds: [pending.id] }],
          Date.now(),
        ),
      );
      store.dispatch(
        updateSession(agentId, {
          messages: [...store.state.agentSessions.byAgentId[agentId].messages, message],
        }),
      );
      if (daemonCondensed) {
        const condensed = store.state.condensedTimeline.byAgentId[agentId];
        const alreadyPresent = condensed?.items.ids.includes(`request-${message.id}`);
        if (!alreadyPresent) {
          const nextSeq = condensed?.totalMessages ?? 0;
          store.dispatch(
            condensedTimelineStreamEventApplied(agentId, {
              kind: 'timeline_delta',
              classifierVersion: 1,
              replaceFromSeq: nextSeq,
              items: [
                {
                  kind: 'request',
                  id: `request-${message.id}`,
                  startSeq: nextSeq,
                  endSeq: nextSeq,
                  message: { ...message, seq: nextSeq },
                },
              ],
              hasOlder: false,
              nextToken: null,
              totalMessages: nextSeq + 1,
              turnInFlight: streaming,
            }),
          );
        }
      }
    }
  });
  $effect(() => {
    if (!staleAnswerTranscript) return;
    store.dispatch(updateSession(agentId, { messages: session.messages }));
  });
  $effect(() => {
    if (!newerQuestion) return;
    const next = { ...session.messages[0], id: 'composer-question-new' };
    store.dispatch(
      updateSession(agentId, {
        messages: [...store.state.agentSessions.byAgentId[agentId].messages, next],
        metadataPatch: { pendingQuestionsMessageId: { op: 'set', value: next.id } },
      }),
    );
  });
  $effect(() => {
    if (!queuePhase) return;
    const author = {
      principalId: store.state.principal.snapshot!.principal.id,
      login: null,
      displayName: null,
      avatarUrl: null,
    };
    const base = {
      id: 'queue-a',
      content: 'Confirmed A',
      queuedAt: timestamp,
      position: 0,
      author,
      submissionIds: ['queue-a'],
      mergeEligible: true,
    };
    if (queuePhase === 'ready' && !store.state.pendingSubmissions.byAgentId[agentId]) {
      const setup = admitAgentSubmission(store, agentId, workspaceId, 1, {
        content: 'setup',
        destination: 'queue',
      })!;
      store.dispatch(
        pendingSubmissionSettled(setup.scope, setup.submission.id, 'rejected', Date.now()),
      );
    }
    const pending = selectAgentSubmissionDisplay
      .select(store.state, agentId, workspaceId)
      .queue.flatMap((row) => row.contributions);
    const queue =
      queuePhase === 'foreign' && pending.length > 0
        ? [
            { ...base, mergeEligible: false },
            {
              ...base,
              id: 'queue-foreign',
              content: 'Other participant',
              position: 1,
              author: { ...author, principalId: 'other' },
              submissionIds: ['queue-foreign'],
              mergeEligible: false,
            },
            {
              ...base,
              id: pending[0].id,
              content: pending[0].content,
              position: 2,
              submissionIds: [pending[0].id],
            },
          ]
        : [
            {
              ...base,
              requeuedAfterFailure: queuePhase === 'restored',
              mergeEligible: queuePhase !== 'restored',
            },
          ];
    store.dispatch(replaceAgentQueue(agentId, queue, workspaceId));
    const scope = store.state.pendingSubmissions.byAgentId[agentId]?.scope;
    if (scope) store.dispatch(pendingEvidenceObserved(scope, 'queue', queue, Date.now()));
    beginSubmissionRead(agentId, workspaceId, 'queue').complete(queue);
    beginSubmissionRead(agentId, workspaceId, 'history').complete([]);
    const drainedScope = store.state.pendingSubmissions.byAgentId[agentId]?.scope;
    if (drainedRow && drainedScope)
      store.dispatch(
        pendingEvidenceObserved(
          drainedScope,
          'processing',
          [
            {
              id: 'drained-row',
              turnId: 'drained-row',
              content: 'Delivered ahead of the queued file',
              queuedAt: timestamp,
              position: 0,
              author,
              submissionIds: ['drained-row'],
            },
          ],
          Date.now(),
        ),
      );
    if (queuePhase === 'restored')
      store.dispatch(
        updateSession(agentId, {
          messages: [
            ...session.messages,
            {
              id: 'persisted-queue-a',
              role: 'user',
              timestamp,
              contentBlocks: [{ type: 'text', text: 'Persisted A' }],
              author,
              metadata: { submissionIds: ['queue-a'], queueInfo: { queuedMessageId: 'queue-a' } },
            },
          ],
        }),
      );
  });
  if (fixture.draft) store.dispatch(setChatDraft(workspaceId, agentId, fixture.draft));
  $effect(() => {
    const kind = attention ?? followUp;
    store.dispatch(
      updateSession(agentId, {
        attentionRequestKind: kind,
        attentionRequestReason: kind
          ? followUp
            ? 'Native accessibility checks need manual confirmation. Choose guided testing or resolve the permission entry before continuing.'
            : 'Please review the fixture plan before continuing. This longer explanation must stay readable without covering the prompt or queued messages.'
          : undefined,
        attentionRequestTimestamp: kind ? timestamp : undefined,
      }),
    );
  });
  $effect(() => {
    if (queuePhase) return;
    store.dispatch(
      replaceAgentQueue(
        agentId,
        queued
          ? [
              {
                id: 'attention-queue-fixture',
                content: 'Check the narrow layout too.',
                queuedAt: timestamp,
                position: 0,
              },
            ]
          : [],
      ),
    );
  });
  if (fixture.contextUsage) {
    const original = appClient.agents.getQueue;
    appClient.agents.getQueue = async () => [];
    onDestroy(() => {
      appClient.agents.getQueue = original;
    });
  } else if (queueLifecycle) {
    const original = appClient.agents.getQueue;
    const originalConversation = appClient.agents.getConversation;
    let response: QueuedMessage[] = [
      {
        id: 'attention-queue-fixture',
        content: 'Check the narrow layout too.',
        queuedAt: timestamp,
        position: 0,
      },
    ];
    let conversationResponse: AgentMessage[] | null = null;
    let held = false;
    let reads = 0;
    let conversationReads = 0;
    let release = () => {};
    let stopReadSaga: (() => void) | null = null;
    appClient.agents.getQueue = async () => {
      reads++;
      const captured = structuredClone(response);
      if (held)
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      return captured;
    };
    appClient.agents.getConversation = async (...args) => {
      if (!conversationResponse) return originalConversation.apply(appClient.agents, args);
      conversationReads++;
      const messages = structuredClone(conversationResponse);
      return {
        messages,
        truncated: true,
        totalMessages: messages.length + 10,
        nextToken: 'older-page',
        prevToken: null,
      };
    };
    window.__queueLifecycle = {
      setResponse: (queue, hold = false) => {
        response = queue;
        held = hold;
      },
      setConversation: (nextMessages) => {
        conversationResponse = nextMessages;
      },
      replaceTranscript: (nextMessages) => {
        store.dispatch(updateSession(agentId, { messages: nextMessages }));
      },
      activateScope: () => {
        if (!store.state.pendingSubmissions.byAgentId[agentId]) {
          const setup = admitAgentSubmission(store, agentId, workspaceId, 1, {
            content: 'setup',
            destination: 'queue',
          })!;
          store.dispatch(
            pendingSubmissionSettled(setup.scope, setup.submission.id, 'rejected', Date.now()),
          );
        }
        if (!stopReadSaga) stopReadSaga = store.runSaga(chatReadSaga);
        return { principalId: store.state.principal.snapshot!.principal.id };
      },
      release: () => {
        held = false;
        release();
      },
      reads: () => reads,
      conversationReads: () => conversationReads,
      emit: (type, data = {}) =>
        // eslint-disable-next-line intent/no-component-async-data-fetch -- Test-only protocol event injection into the production bridge.
        routeDaemonEventsNotification('events.event', {
          event: {
            type,
            workspaceId,
            timestamp: new Date().toISOString(),
            data: { agentId, ...data },
          },
        }),
    };
    onDestroy(() => {
      stopReadSaga?.();
      release();
      appClient.agents.getQueue = original;
      appClient.agents.getConversation = originalConversation;
      delete window.__queueLifecycle;
    });
  }
  store.dispatch(
    initializeLayout(workspaceId, {
      root: { type: 'panel', panelId: 'chat-panel' },
      panels: {
        'chat-panel': {
          id: 'chat-panel',
          tabs: [
            {
              id: 'agent-tab',
              type: 'agent',
              title: session.name,
              agentId,
              workspaceId,
              closable: true,
            },
          ],
          activeTabId: 'agent-tab',
        },
      },
      focusedPanelId: 'chat-panel',
    }),
  );
  store.dispatch(setRestoreStatus(workspaceId, 'restored'));
  let appliedDesktopNotice: typeof desktopNotice;
  $effect(() => {
    const notice = desktopNotice;
    if (notice === appliedDesktopNotice) return;
    appliedDesktopNotice = notice;
    if (notice === 'request')
      store.dispatch(
        desktopEventReceived({
          id: 'composer-desktop-request',
          type: 'desktop:permission-requested',
          data: { ...desktopRequest, workspaceId, agentId, computerName: 'MacBook' },
        }),
      );
    store.dispatch(
      desktopEntryPatched(workspaceId, agentId, store.state.desktopControl.generation, {
        error: notice ? m.desktop_os_setup_description() : undefined,
        osChecklist: notice
          ? { accessibility: false, screenRecording: false, screenCapture: 'blocked' }
          : undefined,
      }),
    );
  });
  onDestroy(() => {
    if (fixture.daemonCondensed) store.dispatch(condensedTimelineCleared(agentId));
    stopChatSagas.forEach((stop) => stop());
    disposeStore();
    drafts.dispose();
    clearDraftCacheForTests({ workspaceId, agentId });
    if (!ownsStore) return;
    store.dispatch(principalContextChanged(previousPrincipal.context));
    if (previousPrincipal.context && previousPrincipal.snapshot)
      store.dispatch(
        principalReceived(
          { context: previousPrincipal.context, invalidation: 0, presentationVersion: 0 },
          previousPrincipal.snapshot,
        ),
      );
  });
</script>

<section style:zoom data-testid="chat-panel-composer-host">
  <output hidden data-testid="stored-messages">{JSON.stringify($storedMessages$)}</output>
  <output hidden data-testid="composer-draft-requests">{JSON.stringify(draftRequests)}</output>
  <div class="relative" style:width="{width}px" style:height="{height}px">
    <div class="absolute inset-0 h-full w-full">
      {#if surface === 'home'}
        <HomeWorkspaceDetail {workspace} onclose={() => {}} showBackToList={false} />
      {:else if surface === 'assistant'}
        <ChiefCard threadPicker={false} />
      {:else}
        <PanelLayout {workspaceId} layoutId={workspaceId} />
      {/if}
    </div>
  </div>
</section>
