import { afterEach, describe, expect, it, vi } from 'vitest';
import { StreamingStore } from '@themislib/themis/streaming-store';
import { AgentStatus, type AgentSession, type Workspace } from '$shared/types';
import { createAdmittedLegacyPrincipal } from '../../../../test/fixtures/admitted-legacy-principal';
import { reducers } from '../../reducer';
import { admitAgentSubmission } from './pending-submissions-admission';
import { replaceAgentQueue } from '../agent-queue/agent-queue-slice';
import {
  bulkUpsertSessions,
  replaceMessages,
  updateSession,
} from '../agent-session/agent-session-slice';
import { chatSendFailed, chatErrorCleared } from '../chat-state/chat-state-slice';
import {
  selectAgentSubmissionDisplay,
  selectPendingSubmissionDisplay,
} from './pending-submissions-selectors';
import {
  bulkUpdateWorkspaceEntities,
  updateWorkspaceEntity,
  removeWorkspaceEntity,
  setWorkspaceEntity,
} from '../workspace/workspace-slice';
import {
  pendingReadStarted,
  pendingReadCompleted,
  pendingSubmissionSettled,
} from './pending-submissions-slice';

vi.mock('$lib/client/live/backend-transport', async () =>
  (await import('../../../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    onBackendReconnected: () => () => undefined,
  }),
);
import { submissionReadIsCurrent } from './pending-submissions-model';

const disposers: (() => void)[] = [];
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
});
function fixture() {
  const store = new StreamingStore(reducers, []);
  disposers.push(store.init(createAdmittedLegacyPrincipal()));
  store.dispatch(setWorkspaceEntity({ id: 'workspace', myRole: 'owner' } as Workspace));
  return store;
}

describe('pending submissions with the production renderer store', () => {
  it('keeps failure history out of queue-only projection and preserves queue controls', () => {
    const store = fixture();
    const timestamp = '2026-10-07T06:00:00.123456Z';
    store.dispatch(
      bulkUpsertSessions([
        {
          id: 'agent',
          workspaceId: 'workspace',
          name: 'Agent',
          backendSessionId: null,
          messages: [],
          status: AgentStatus.Error,
          stopReason: 'Provider failed',
          stopReasonTimestamp: timestamp,
          createdAt: timestamp,
          updatedAt: timestamp,
        } as AgentSession,
      ]),
    );
    store.dispatch(
      replaceMessages('agent', [
        {
          id: 'failure',
          role: 'system',
          timestamp,
          seq: 1,
          contentBlocks: [
            { type: 'text', text: 'Provider failed', meta: { kind: 'turn-failure' } },
          ],
        },
      ]),
    );
    store.dispatch(chatSendFailed('agent', 'Provider failed'));
    store.dispatch(
      replaceAgentQueue(
        'agent',
        [
          {
            id: 'q',
            turnId: 'turn',
            content: 'Keep this original message',
            position: 0,
            queuedAt: timestamp,
            requeuedAfterFailure: true,
            fileBlocks: [
              {
                type: 'file',
                attachmentId: 'attachment',
                fileName: 'input.txt',
                mimeType: 'text/plain',
              },
            ],
          },
        ],
        'workspace',
      ),
    );
    const projected = selectAgentSubmissionDisplay.select(store.state, 'agent', 'workspace');
    expect(projected).not.toHaveProperty('failureSummary');
    expect(projected.queue[0]).toMatchObject({
      confirmedId: 'q',
      blocksMutations: false,
      fileBlocks: [{ attachmentId: 'attachment' }],
    });
    expect(selectAgentSubmissionDisplay.select(store.state, 'agent', 'other').queue).toEqual([]);
    store.dispatch(replaceAgentQueue('agent', [], 'workspace'));
    store.dispatch(chatErrorCleared('agent'));
    store.dispatch(
      updateSession('agent', { status: AgentStatus.RuntimeIdle, stopReason: 'end_turn' }),
    );
    expect(selectAgentSubmissionDisplay.select(store.state, 'agent', 'workspace').queue).toEqual(
      [],
    );
  });

  it('retains confirmed queue display before the first local admission', () => {
    const store = fixture();
    store.dispatch(
      replaceAgentQueue(
        'agent',
        [{ id: 'q', content: 'confirmed', position: 0, queuedAt: '2026-10-03T12:00:00Z' }],
        'workspace',
      ),
    );
    expect(
      selectAgentSubmissionDisplay
        .select(store.state, 'agent', 'workspace')
        .queue.map((row) => row.content),
    ).toEqual(['confirmed']);
    expect(selectAgentSubmissionDisplay.select(store.state, 'agent', 'other').queue).toEqual([]);
  });

  it.each(['upsert', 'bulk'] as const)(
    'clears capability-only participation loss via %s and never revives old scope, reads or callbacks',
    (kind) => {
      const store = fixture();
      store.dispatch(
        setWorkspaceEntity({ id: 'workspace', myRole: null, canManage: true } as Workspace),
      );
      const old = admitAgentSubmission(store, `capability-${kind}`, 'workspace', 1, {
        content: 'old private text',
        destination: 'conversation',
      })!;
      const token = { scope: old.scope, id: 'same-read-id', kind: 'queue' as const, generation: 0 };
      store.dispatch(pendingReadStarted(token));
      const change = (canManage: boolean) =>
        store.dispatch(
          kind === 'bulk'
            ? bulkUpdateWorkspaceEntities([updateWorkspaceEntity('workspace', { canManage })])
            : setWorkspaceEntity({ id: 'workspace', canManage } as Workspace),
        );
      change(false);
      expect(old.isCurrent()).toBe(false);
      expect(selectPendingSubmissionDisplay.select(store.state, old.scope).conversation).toEqual(
        [],
      );
      expect(store.state.pendingSubmissions.byAgentId[old.scope.agentId]).toBeUndefined();
      change(true);
      expect(old.isCurrent()).toBe(false);
      const fresh = admitAgentSubmission(store, old.scope.agentId, 'workspace', 1, {
        content: 'new participation',
        destination: 'conversation',
      })!;
      expect(fresh).not.toBeNull();
      expect(fresh.scope).not.toEqual(old.scope);
      store.dispatch(pendingReadStarted({ ...token, scope: fresh.scope }));
      expect(
        submissionReadIsCurrent(store.state.pendingSubmissions.byAgentId[old.scope.agentId], token),
      ).toBe(false);
      store.dispatch(pendingReadCompleted(token, [], 9));
      store.dispatch(pendingSubmissionSettled(old.scope, old.submission.id, 'accepted', 10));
      expect(old.isCurrent()).toBe(false);
      expect(selectPendingSubmissionDisplay.select(store.state, old.scope).conversation).toEqual(
        [],
      );
      expect(
        selectPendingSubmissionDisplay
          .select(store.state, fresh.scope)
          .conversation.map((row) => row.content),
      ).toEqual(['new participation']);
    },
  );

  it.each(['upsert', 'bulk'] as const)(
    'preserves collaborator participation when only management is removed via %s',
    (kind) => {
      const store = fixture();
      store.dispatch(
        setWorkspaceEntity({
          id: 'workspace',
          myRole: 'collaborator',
          canManage: true,
        } as Workspace),
      );
      const accepted = admitAgentSubmission(store, `collaborator-${kind}`, 'workspace', 1, {
        content: 'collaborator text',
        destination: 'conversation',
      })!;
      store.dispatch(
        kind === 'bulk'
          ? bulkUpdateWorkspaceEntities([updateWorkspaceEntity('workspace', { canManage: false })])
          : setWorkspaceEntity({ id: 'workspace', canManage: false } as Workspace),
      );
      expect(accepted.isCurrent()).toBe(true);
      expect(
        selectPendingSubmissionDisplay
          .select(store.state, accepted.scope)
          .conversation.map((row) => row.content),
      ).toEqual(['collaborator text']);
    },
  );

  it('shows early pending text without modifying transcript, counts, unread or confirmed queue', async () => {
    const store = fixture();
    const before = {
      history: store.state.chatState,
      sessions: store.state.agentSessions,
      unread: store.state.unreadTracking,
      queue: store.state.agentQueue,
    };
    let resolve!: () => void;
    const preparation = new Promise<void>((done) => {
      resolve = done;
    });
    const accepted = admitAgentSubmission(store, 'agent', 'workspace', 1, {
      content: 'early',
      destination: 'conversation',
    })!;
    expect(accepted).not.toBeNull();
    expect(
      selectPendingSubmissionDisplay
        .select(store.state, accepted.scope)
        .conversation.map((s) => s.content),
    ).toEqual(['early']);
    expect(store.state.chatState).toBe(before.history);
    expect(store.state.agentSessions).toBe(before.sessions);
    expect(store.state.unreadTracking).toBe(before.unread);
    expect(store.state.agentQueue).toBe(before.queue);
    resolve();
    await preparation;
  });

  it('withholds text and callbacks after access loss and does not revive them on readmission', () => {
    const store = fixture();
    const old = admitAgentSubmission(store, 'agent', 'workspace', 1, {
      content: 'private',
      destination: 'conversation',
    })!;
    store.dispatch(removeWorkspaceEntity('workspace'));
    expect(old.isCurrent()).toBe(false);
    expect(selectPendingSubmissionDisplay.select(store.state, old.scope).conversation).toEqual([]);
    expect(
      admitAgentSubmission(store, 'agent', 'workspace', 1, {
        content: 'denied',
        destination: 'conversation',
      }),
    ).toBeNull();
    store.dispatch(setWorkspaceEntity({ id: 'workspace', myRole: 'collaborator' } as Workspace));
    const fresh = admitAgentSubmission(store, 'agent', 'workspace', 1, {
      content: 'new lifetime',
      destination: 'conversation',
    })!;
    store.dispatch(pendingSubmissionSettled(old.scope, old.submission.id, 'accepted', 1));
    expect(
      selectPendingSubmissionDisplay
        .select(store.state, fresh.scope)
        .conversation.map((s) => s.content),
    ).toEqual(['new lifetime']);
  });

  it('keeps submission display references stable across unrelated store dispatches', () => {
    const store = fixture();
    const emptyBefore = selectAgentSubmissionDisplay.select(store.state, 'agent', 'workspace');
    store.dispatch(setWorkspaceEntity({ id: 'unrelated', myRole: 'owner' } as Workspace));
    const emptyAfter = selectAgentSubmissionDisplay.select(store.state, 'agent', 'workspace');
    expect(emptyAfter).toBe(emptyBefore);

    const timestamp = '2026-10-07T06:00:00.123456Z';
    store.dispatch(
      replaceAgentQueue(
        'agent',
        [{ id: 'q1', turnId: 't1', content: 'Queued', position: 0, queuedAt: timestamp }],
        'workspace',
      ),
    );
    const queuedBefore = selectAgentSubmissionDisplay.select(store.state, 'agent', 'workspace');
    expect(queuedBefore).not.toBe(emptyBefore);
    store.dispatch(setWorkspaceEntity({ id: 'unrelated-2', myRole: 'owner' } as Workspace));
    expect(selectAgentSubmissionDisplay.select(store.state, 'agent', 'workspace')).toBe(
      queuedBefore,
    );

    const admitted = admitAgentSubmission(store, 'agent', 'workspace', 1, {
      content: 'Pending',
      destination: 'conversation',
    })!;
    const pendingBefore = selectAgentSubmissionDisplay.select(store.state, 'agent', 'workspace');
    expect(pendingBefore).not.toBe(queuedBefore);
    store.dispatch(setWorkspaceEntity({ id: 'unrelated-3', myRole: 'owner' } as Workspace));
    expect(selectAgentSubmissionDisplay.select(store.state, 'agent', 'workspace')).toBe(
      pendingBefore,
    );
    expect(selectPendingSubmissionDisplay.select(store.state, admitted.scope)).toBe(pendingBefore);
  });
});
