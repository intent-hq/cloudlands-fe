/**
 * @vitest-environment jsdom
 *
 * Agent composer screen-evidence hand-off preparation:
 * - burns and places screen-evidence screenshots, carrying placed imageBlocks,
 *   ordinary fileBlocks, checked noteIds and agent-readable screen-evidence context
 * - fails closed on invalid screen evidence or a changed draft (never downgrading
 *   screen evidence to raw unburned images)
 * - hands off through `HandOffAgentModal` + `resumeCostSaga` and clears the composer
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/client/live/backend-transport', async () => {
  const mod = await import('../../test/mocks/backend-transport.mock');
  return mod.mockBackendTransportModule;
});
vi.mock('$lib/components/patterns/notify', () => ({ notify: { warning: vi.fn() } }));
vi.mock('$features/hud/composer/dock-evidence-render', () => ({
  burnDockEvidenceImage: vi.fn(
    async (source: { base64: string }, _image: { id: string }, marks: { n: number }[]) => ({
      base64: `burned:${source.base64}:${marks.map((row) => row.n).join(',')}`,
      mimeType: 'image/jpeg',
    }),
  ),
}));

import {
  installMockBackend,
  resetMockBackend,
  type MockBackendHandle,
} from '../../test/mocks/backend-transport.mock';
import { createAdmittedLegacyPrincipal } from '../../test/fixtures/admitted-legacy-principal';
import { warmImport } from '../../test/warm-import';
import { m } from '$shared/paraglide/messages.js';
import { DOCK_EVIDENCE_CONTEXT_HEADER } from '$shared/dock-evidence';
import { createAgentId, createWorkspaceId } from '$shared/types/branded-ids';
import { WorkspaceStatus, type AgentSession, type Workspace } from '$shared/types';
import type { ContextItem } from '$lib/components/chat/input/context-api';
import { serializeDraftAttachments } from '$lib/components/chat/chat-draft-attachments';
import {
  clearDraftCacheForTests,
  getCachedDraft,
  setCachedDraft,
} from '$lib/components/chat/chat-draft-cache';
import { createChatDraftManager } from '$lib/components/chat/chat-panel-draft.svelte';
import type { ChatRecordingWarmOwner } from '$lib/components/chat/chat-recording-warm.svelte';
import { __resetDockRetentionProbesForTests } from '$features/hud/composer/dock-evidence-placement';
import { resumeCostSaga } from '$features/resume-cost/resume-cost-saga';
import { store as appStore } from '$store/renderer/store';
import { getPrincipalActionContext } from '$store/renderer/slices/principal/principal-context';
import { setWorkspaceEntity } from '$store/renderer/slices/workspace/workspace-slice';
import { selectPendingSubmissionsState } from '$store/renderer/slices/pending-submissions/pending-submissions-selectors';
import {
  prepareChatHandOffCarry,
  submitPreparedChatMessage,
  type PreparedChatDraftCapture,
  type PreparedChatDraftPort,
} from './prepare-chat-submission';

warmImport(() => import('$features/resume-cost/components/HandOffAgentModal.svelte'));

const timestamp = '2026-12-07T07:00:00Z';

describe('prepareChatHandOffCarry', () => {
  let backend: MockBackendHandle;
  let workspaceId: ReturnType<typeof createWorkspaceId>;
  let agentId: ReturnType<typeof createAgentId>;
  let cleanups: Array<() => void>;

  function makeCapture(
    text: string,
    items: ContextItem[],
    screens: Record<string, unknown>,
  ): PreparedChatDraftCapture {
    return {
      authority: getPrincipalActionContext(appStore.state)!,
      ownerId: 'chat-owner-1',
      workspaceId,
      agentId,
      text,
      attachments: serializeDraftAttachments(items, screens),
      generation: 1,
      attachmentEpoch: 0,
    };
  }

  function makeEvidenceFixture() {
    const items: ContextItem[] = [
      {
        id: 'shot-item',
        type: 'file',
        label: 'screenshot.png',
        imageData: btoa('raw-screenshot'),
        imageMimeType: 'image/png',
      },
      {
        id: 'log-item',
        type: 'file',
        label: 'build.log',
        attachmentId: 'log-attach-1',
        attachmentMimeType: 'text/plain',
        attachmentSize: 128,
      },
    ];
    const screens = {
      'shot-item': {
        kind: 'image',
        image: {
          id: 'img-1',
          width: 1280,
          height: 800,
          displayScale: 2,
          capturedAt: timestamp,
          source: 'capture',
        },
        marks: [
          {
            index: 0,
            mark: {
              id: 'mark-1',
              imageId: 'img-1',
              tool: 'box',
              geometry: { kind: 'rect', x: 10, y: 20, w: 100, h: 40 },
              bounds: { x: 10, y: 20, w: 100, h: 40 },
              element: null,
              createdAt: 1,
            },
          },
        ],
      },
    };
    return { items, screens };
  }

  beforeEach(() => {
    __resetDockRetentionProbesForTests();
    workspaceId = createWorkspaceId(crypto.randomUUID());
    agentId = createAgentId(`agent-${workspaceId}`);
    backend = installMockBackend();
    const initial = createAdmittedLegacyPrincipal();
    cleanups = [appStore.init(initial)];
    const workspace: Workspace = {
      id: workspaceId,
      title: 'Test Workspace',
      branch: 'main',
      changesets: [],
      timeline: [],
      conversationInfo: [],
      status: WorkspaceStatus.Active,
      myRole: 'owner',
      canManage: true,
      path: '/fake-workspace',
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    appStore.dispatch(setWorkspaceEntity(workspace));
    let placed = 0;
    backend.onRequest('client.hello', () => ({ server: { capabilities: {} } }));
    backend.onRequest('agent.get', () => ({
      agent: {
        id: agentId,
        name: 'Backend Dev',
        workspaceId,
        provider: 'codex',
        model: 'gpt-5.5',
        status: 'idle',
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    }));
    backend.onRequest('file.placeAttachment', (params) => {
      const { fileName, mimeType } = params as { fileName: string; mimeType?: string };
      placed += 1;
      return {
        ok: true,
        path: `.intent/attachments/${fileName}`,
        fileName,
        size: 10,
        attachmentId: `placed-${placed}`,
        ...(mimeType ? { mimeType } : {}),
        uploadedAt: timestamp,
      };
    });
    backend.onRequest('agent.handOff', () => ({
      agentId: 'agent-successor',
      agentName: 'Backend Dev',
      retired: true,
      transferred: { prMonitors: 0, watches: 0 },
    }));
  });

  afterEach(() => {
    cleanup();
    cleanups.reverse().forEach((dispose) => dispose());
    clearDraftCacheForTests();
    resetMockBackend();
    vi.restoreAllMocks();
  });

  it('keeps immediate delivery and prepared screen evidence together', async () => {
    const { items, screens } = makeEvidenceFixture();
    const text = 'Look at [[mark:1]]';
    const dispatch = vi.spyOn(appStore, 'dispatch');
    await submitPreparedChatMessage({
      capture: makeCapture(text, items, screens),
      drafts: { isCurrentDraft: () => true, flushDraft: async () => true },
      items,
      payload: { wsId: workspaceId, text, forceSubmit: true },
      signal: new AbortController().signal,
    });
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'chatState/sendMessage',
        payload: {
          agentId,
          payload: expect.objectContaining({
            forceSubmit: true,
            imageBlocks: [{ type: 'image', attachmentId: 'placed-1', mimeType: 'image/jpeg' }],
            workspaceContextStr: expect.stringContaining(DOCK_EVIDENCE_CONTEXT_HEADER),
          }),
        },
      }),
    );
  });

  it('prepares screen evidence, hands off fully through the modal, and clears the composer', async () => {
    cleanups.push(appStore.runSaga(resumeCostSaga));
    const { items, screens } = makeEvidenceFixture();
    let draftText = 'Look at [[mark:1]] in this screenshot';
    let composerItems = items;
    const capture = makeCapture(draftText, composerItems, screens);
    const drafts: PreparedChatDraftPort = {
      isCurrentDraft: (candidate) =>
        candidate.text === draftText && composerItems.length === items.length,
      flushDraft: async () => true,
    };
    const clearComposer = vi.fn(() => {
      draftText = '';
      composerItems = [];
    });

    const HandOffAgentModal = (
      await import('$features/resume-cost/components/HandOffAgentModal.svelte')
    ).default;
    const agent = {
      id: agentId,
      name: 'Backend Dev',
      workspaceId,
      provider: 'codex',
      model: 'gpt-5.5',
    } as AgentSession;

    render(HandOffAgentModal, {
      props: {
        open: true,
        workspaceId,
        agent,
        kickoff: 'Kickoff',
        draft: draftText,
        carry: {
          noteIds: ['note-1'],
          contextText: '[Currently viewing file: src/a.ts]',
        },
        prepareCarry: (signal: AbortSignal) =>
          prepareChatHandOffCarry({
            capture,
            drafts,
            items: composerItems,
            text: draftText,
            noteIds: ['note-1'],
            signal,
          }),
        onDone: () => {
          if (drafts.isCurrentDraft(capture)) clearComposer();
        },
      },
    });

    await screen.findByRole('dialog', { name: m.resumeCost_handOff_title() });
    await fireEvent.click(screen.getByRole('button', { name: m.resumeCost_handOff_send_label() }));

    await waitFor(() => expect(clearComposer).toHaveBeenCalledOnce());
    expect(draftText).toBe('');
    expect(composerItems).toEqual([]);

    const placements = backend.requests.filter((row) => row.method === 'file.placeAttachment');
    expect(placements).toHaveLength(1);
    expect((placements[0].params as { data: string }).data).toBe(
      `burned:${btoa('raw-screenshot')}:1`,
    );

    const handOffCalls = backend.requests.filter((row) => row.method === 'agent.handOff');
    expect(handOffCalls).toHaveLength(1);
    const params = handOffCalls[0].params as {
      message: string;
      imageBlocks?: unknown[];
      fileBlocks?: unknown[];
      noteIds?: string[];
    };
    expect(params.imageBlocks).toEqual([
      { type: 'image', attachmentId: 'placed-1', mimeType: 'image/jpeg' },
    ]);
    expect(params.fileBlocks).toEqual([
      {
        type: 'file',
        attachmentId: 'log-attach-1',
        fileName: 'build.log',
        mimeType: 'text/plain',
        size: 128,
      },
    ]);
    expect(params.noteIds).toEqual(['note-1']);
    expect(params.message).toContain('[Currently viewing file: src/a.ts]');
    expect(params.message).toContain(DOCK_EVIDENCE_CONTEXT_HEADER);
    expect(params.message).toContain('"attachment_id":"placed-1"');
  });

  it('fails closed without downgrading when screen evidence is invalid or the draft changed', async () => {
    const { items } = makeEvidenceFixture();
    const invalidCapture = makeCapture('Look at [[mark:1]]', items, {
      'shot-item': { kind: 'unknown-future-evidence' },
    });
    const drafts: PreparedChatDraftPort = {
      isCurrentDraft: () => true,
      flushDraft: async () => true,
    };

    const invalid = await prepareChatHandOffCarry({
      capture: invalidCapture,
      drafts,
      items,
      text: 'Look at [[mark:1]]',
      signal: new AbortController().signal,
    });
    expect(invalid).toEqual({ ok: false, error: m.dock_conversation_sendFailed_error() });
    expect(backend.requests.filter((row) => row.method === 'file.placeAttachment')).toHaveLength(0);

    const { screens } = makeEvidenceFixture();
    const staleCapture = makeCapture('Look at [[mark:1]]', items, screens);
    const stale = await prepareChatHandOffCarry({
      capture: staleCapture,
      drafts: {
        isCurrentDraft: () => false,
        flushDraft: async () => true,
      },
      items,
      text: 'Look at [[mark:1]]',
      signal: new AbortController().signal,
    });
    expect(stale).toEqual({ ok: false, error: m.dock_conversation_sendFailed_error() });
  });

  it('does not admit or return carry when aborted or invalidated while native disposal is pending', async () => {
    const { items, screens } = makeEvidenceFixture();
    const capture = makeCapture('Look at [[mark:1]]', items, screens);

    // Case 1: AbortSignal fires while native.dispose() is awaiting IPC close on ordinary send.
    let resolveDispose!: () => void;
    let disposeStarted!: () => void;
    const disposePending = new Promise<void>((res) => {
      disposeStarted = res;
    });
    const warm: ChatRecordingWarmOwner = {
      take: () => ({
        service: {
          exportMedia: vi.fn(),
          transcribeMedia: vi.fn(),
          releaseMediaJob: vi.fn(),
          adoptMediaJob: vi.fn(),
        },
        dispose: () => {
          disposeStarted();
          return new Promise<void>((res) => {
            resolveDispose = res;
          });
        },
      }),
      cancel: async () => {},
      beforeEditorOpen: async () => {},
      editorState: () => {},
    };
    const abortController = new AbortController();
    const sendPromise = submitPreparedChatMessage({
      capture,
      drafts: {
        isCurrentDraft: () => true,
        flushDraft: async () => true,
      },
      items,
      payload: { wsId: workspaceId, text: 'Look at [[mark:1]]' },
      signal: abortController.signal,
      warm,
    });
    await disposePending;
    abortController.abort();
    resolveDispose();
    expect(await sendPromise).toBe(false);
    expect(selectPendingSubmissionsState.select(appStore.state).byAgentId[agentId]).toBeUndefined();

    // Case 2: Draft changes while native.dispose() is pending during hand-off preparation.
    let draftCurrent = true;
    const disposePending2 = new Promise<void>((res) => {
      disposeStarted = res;
    });
    const handOffPromise = prepareChatHandOffCarry({
      capture,
      drafts: {
        isCurrentDraft: () => draftCurrent,
        flushDraft: async () => true,
      },
      items,
      text: 'Look at [[mark:1]]',
      signal: new AbortController().signal,
      warm,
    });
    await disposePending2;
    draftCurrent = false;
    resolveDispose();
    expect(await handOffPromise).toEqual({
      ok: false,
      error: m.dock_conversation_sendFailed_error(),
    });
  });

  it('matches an unchanged captured draft and clears cache/screens even after the panel becomes inactive', () => {
    const { items, screens } = makeEvidenceFixture();
    let active = true;
    let text = 'Look at [[mark:1]]';
    let contextItems = items;
    const attachments = serializeDraftAttachments(items, screens);
    setCachedDraft(workspaceId, agentId, { text, attachments });

    let manager!: ReturnType<typeof createChatDraftManager>;
    const stopRoot = $effect.root(() => {
      manager = createChatDraftManager({
        workspaceId: () => workspaceId,
        agentId: () => agentId,
        active: () => active,
        inputValue: () => text,
        setInputValue: (next) => {
          text = next;
        },
        contextItems: () => contextItems,
        setContextItems: (next) => {
          contextItems = next;
        },
        applyEditorContent: () => {},
      });
    });
    cleanups.push(stopRoot);
    flushSync();

    const capture = manager.captureDraft();
    expect(capture).not.toBeNull();
    expect(capture!.attachments.some((item) => item.screen !== undefined)).toBe(true);

    // Simulates openAgentTabRequested activating the successor tab in the same panel before onDone.
    active = false;
    flushSync();

    expect(manager.isCurrentDraft(capture!)).toBe(false);
    expect(manager.isCurrentDraft(capture!, { allowInactive: true })).toBe(true);

    // Cleanup while inactive must still clear the switch-back cache so reopening never resurrects it.
    manager.invalidatePendingRestore();
    expect(getCachedDraft(workspaceId, agentId)).toEqual({ text: '', attachments: [] });
    expect(manager.isCurrentDraft(capture!, { allowInactive: true })).toBe(false);
  });
});
