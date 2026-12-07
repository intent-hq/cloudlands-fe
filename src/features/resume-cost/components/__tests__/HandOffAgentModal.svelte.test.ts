/**
 * @vitest-environment jsdom
 *
 * HandOffAgentModal defaults: the successor starts on the old agent's
 * provider, model and reasoning level, the message is the kickoff plus the
 * draft and is editable, and Send dispatches one `agent.handOff` request.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { m } from '$shared/paraglide/messages.js';
import type { AgentSession } from '$shared/types/agent-session';
import { store } from '$store/renderer/store';
import { agentHandOffRequested, handOffKickoffRequested } from '../../resume-cost-slice';
import type { HandOffOutcome } from '../../utils/hand-off';
import { warmImport } from '../../../../test/warm-import';

warmImport(() => import('../HandOffAgentModal.svelte'));

const agent = {
  id: 'agent-old',
  name: 'Backend Dev',
  workspaceId: 'ws-1',
  provider: 'codex',
  model: 'gpt-5.5',
  reasoningEffort: 'high',
} as AgentSession;

const outcome: HandOffOutcome = {
  ok: true,
  result: {
    agentId: 'agent-new',
    agentName: 'Backend Dev 2',
    retired: true,
    transferred: { prMonitors: 0, watches: 0 },
  },
};

type Dispatched = { type: string; payload?: unknown[] };

function stubDispatch(handOff: () => Promise<HandOffOutcome>, kickoff = Promise.resolve('Built')) {
  const original = store.dispatch.bind(store);
  return vi.spyOn(store, 'dispatch').mockImplementation(((action: Dispatched) => {
    if (action.type === agentHandOffRequested.type) return handOff();
    if (action.type === handOffKickoffRequested.type) return kickoff;
    return original(action as never);
  }) as never);
}

async function renderModal(props: Record<string, unknown> = {}) {
  const HandOffAgentModal = (await import('../HandOffAgentModal.svelte')).default;
  render(HandOffAgentModal, {
    props: { open: true, workspaceId: 'ws-1', agent, draft: 'Please continue', ...props },
  });
  await screen.findByRole('dialog', { name: m.resumeCost_handOff_title() });
}

const textarea = () =>
  screen.getByRole('textbox', {
    name: m.resumeCost_handOff_message_ariaLabel(),
  }) as HTMLTextAreaElement;
const sendButton = () =>
  screen.getByRole('button', { name: m.resumeCost_handOff_send_label() }) as HTMLButtonElement;

describe('HandOffAgentModal', () => {
  beforeEach(() => {
    store.init();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('builds the message from the stored kickoff and the draft', async () => {
    stubDispatch(() => Promise.resolve(outcome));
    await renderModal();
    await waitFor(() =>
      expect(textarea().value).toBe("Built\n\nThe user's new message:\n\nPlease continue"),
    );
  });

  it("sends on the old agent's provider, model and reasoning level", async () => {
    const handOff = vi.fn(() => Promise.resolve(outcome));
    const dispatch = stubDispatch(handOff);
    const onDone = vi.fn();
    await renderModal({ kickoff: 'Kickoff', onDone, sourcePanelId: 'panel-1' });

    await fireEvent.input(textarea(), { target: { value: 'Edited kickoff' } });
    await fireEvent.click(sendButton());

    await waitFor(() => expect(onDone).toHaveBeenCalledExactlyOnceWith(outcome.result));
    const sent = dispatch.mock.calls
      .map(([action]) => action as unknown as Dispatched)
      .filter((action) => action.type === agentHandOffRequested.type);
    expect(sent).toHaveLength(1);
    expect(sent[0].payload).toEqual([
      {
        workspaceId: 'ws-1',
        fromAgentId: 'agent-old',
        message: 'Edited kickoff',
        provider: 'codex',
        model: 'gpt-5.5',
        reasoningEffort: 'high',
        idempotencyKey: expect.any(String),
      },
      { sourcePanelId: 'panel-1' },
    ]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps the modal open with the error when the hand-off fails', async () => {
    stubDispatch(() => Promise.resolve({ ok: false, error: 'No capacity' }));
    const onDone = vi.fn();
    await renderModal({ kickoff: 'Kickoff', onDone });

    await fireEvent.click(sendButton());

    expect(await screen.findByText('No capacity')).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('retries with the same idempotency key so the daemon never starts a second successor', async () => {
    let calls = 0;
    const dispatch = stubDispatch(() =>
      Promise.resolve(++calls === 1 ? { ok: false, error: 'Connection lost' } : outcome),
    );
    const onDone = vi.fn();
    await renderModal({ kickoff: 'Kickoff', onDone });

    await fireEvent.click(sendButton());
    await screen.findByText('Connection lost');
    await fireEvent.click(sendButton());

    await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
    const keys = dispatch.mock.calls
      .map(([action]) => action as unknown as Dispatched)
      .filter((action) => action.type === agentHandOffRequested.type)
      .map((action) => (action.payload?.[0] as { idempotencyKey?: string }).idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  it("carries the draft's attachments, notes and context into the first message", async () => {
    const dispatch = stubDispatch(() => Promise.resolve(outcome));
    const imageBlocks = [{ type: 'image' as const, data: 'aGVsbG8=', mimeType: 'image/png' }];
    const fileBlocks = [{ type: 'file' as const, attachmentId: 'file-1', fileName: 'log.txt' }];
    await renderModal({
      kickoff: 'Kickoff',
      draft: 'Continue',
      carry: {
        imageBlocks,
        fileBlocks,
        noteIds: ['note-1'],
        contextText: '[Currently viewing file: src/a.ts]',
      },
    });

    // The context is part of the editable message.
    expect(textarea().value).toContain('[Currently viewing file: src/a.ts]');
    await fireEvent.click(sendButton());

    await waitFor(() =>
      expect(
        dispatch.mock.calls.some(
          ([action]) => (action as unknown as Dispatched).type === agentHandOffRequested.type,
        ),
      ).toBe(true),
    );
    const sent = dispatch.mock.calls
      .map(([action]) => action as unknown as Dispatched)
      .find((action) => action.type === agentHandOffRequested.type)!;
    expect(sent.payload?.[0]).toMatchObject({
      message: expect.stringContaining('[Currently viewing file: src/a.ts]'),
      imageBlocks,
      fileBlocks,
      noteIds: ['note-1'],
    });
  });

  it('says when composer attachments and context stay behind', async () => {
    stubDispatch(() => Promise.resolve(outcome));
    await renderModal({ kickoff: 'Kickoff', contextLeftBehind: true });
    expect(screen.getByText(m.resumeCost_handOff_contextLeftBehind_description())).toBeTruthy();
  });

  it('says nothing about context when the draft had none', async () => {
    stubDispatch(() => Promise.resolve(outcome));
    await renderModal({ kickoff: 'Kickoff' });
    expect(screen.queryByText(m.resumeCost_handOff_contextLeftBehind_description())).toBeNull();
  });

  it('disables Send for a blank message', async () => {
    const handOff = vi.fn(() => Promise.resolve(outcome));
    stubDispatch(handOff);
    await renderModal({ kickoff: '', draft: '' });

    expect(sendButton().disabled).toBe(true);
    await fireEvent.click(sendButton());
    expect(handOff).not.toHaveBeenCalled();
  });

  it('Cancel closes without handing off', async () => {
    const handOff = vi.fn(() => Promise.resolve(outcome));
    stubDispatch(handOff);
    const onCancel = vi.fn();
    await renderModal({ kickoff: 'Kickoff', onCancel });

    const cancel = screen
      .getAllByRole('button', { name: m.resumeCost_handOff_cancel_label() })
      .at(-1)!;
    await fireEvent.click(cancel);

    expect(onCancel).toHaveBeenCalledOnce();
    expect(handOff).not.toHaveBeenCalled();
  });
});
