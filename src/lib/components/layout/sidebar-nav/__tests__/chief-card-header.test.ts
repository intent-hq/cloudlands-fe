import { setInstalledViews } from '$shared/desktop-views';
import { benchInstallation } from '$shared/bench-installation.fixture';
import { desktopViewContext } from '$features/desktop-views/context';
import { desktopView } from '$shared/desktop-views';
import { admitLegacyPrincipal } from '../../../../../test/fixtures/principal-state';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { m } from '$shared/paraglide/messages.js';
import { AgentStatus, type AgentSession } from '$shared/types';
import { AgentId, CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
import { CHIEF_PROMPT_VERSION, CHIEF_SPECIALIST_ID } from '$shared/chief-agent-config';
import { store as appStore } from '$store/renderer/store';
import {
  bulkUpsertSessions,
  removeSession,
} from '$store/renderer/slices/agent-session/agent-session-slice';
import { guestSessionsListReceived } from '$store/renderer/slices/guest-sessions/guest-sessions-slice';
import ChiefCard from '../cards/ChiefCard.svelte';
import {
  deleteAgentWithUndoRequested,
  setAgentAutoApproveProposedWorkspacesRequested,
} from '$store/renderer/slices/workspace-agents/workspace-agents-slice';

vi.mock('$lib/components/chat/ChatPanel.svelte', async () => ({
  default: (await import('./mocks/MockChiefChatPanel.svelte')).default,
}));

const agentId = 'agent-chief-header';
const threadTitle = 'Header test thread';

function makeChiefSession(): AgentSession {
  return {
    id: AgentId(agentId),
    backendSessionId: null,
    workspaceId: CHIEF_WORKSPACE_ID,
    name: threadTitle,
    status: AgentStatus.Active,
    messages: [],
    createdAt: '2026-09-02T12:00:00.000Z',
    updatedAt: '2026-09-02T12:00:00.000Z',
    lastActivity: '2026-09-02T12:00:00.000Z',
    metadata: {
      specialist: CHIEF_SPECIALIST_ID,
      chiefPromptVersion: CHIEF_PROMPT_VERSION,
    },
  } as AgentSession;
}

beforeEach(() => setInstalledViews([benchInstallation]));
afterEach(() => setInstalledViews([]));

describe('ChiefCard header', () => {
  beforeEach(() => {
    appStore.init();
    admitLegacyPrincipal();
    // A settled owner window (no joined host), so the new-thread action is offered.
    appStore.dispatch(guestSessionsListReceived({ sessions: [], openIds: [], connectedIds: [] }));
    appStore.dispatch(bulkUpsertSessions([makeChiefSession()]));
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    appStore.dispatch(removeSession(agentId));
  });

  it('closes and restores the last Bench chat without switching to a picker', async () => {
    const mountBench = () =>
      render(ChiefCard, {
        props: {},
        context: new Map([[desktopViewContext, () => desktopView('bench')]]),
      });
    const first = mountBench();
    let nav = await screen.findByRole('navigation');
    await fireEvent.click(nav.querySelector('button.tab-close')!);
    first.unmount();
    mountBench();
    nav = await screen.findByRole('navigation');
    expect(nav.querySelector('.panel-tab')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    await fireEvent.click(
      screen.getByRole('button', { name: m.layout_panelEmptyState_reopenClosed_label() }),
    );
    expect(nav.querySelector('[aria-current="page"]')?.textContent).toContain(threadTitle);
  });

  it('moves Bench thread focus without switching or intercepting rename input', async () => {
    const other = { ...makeChiefSession(), id: AgentId('other-chief'), name: 'Other thread' };
    appStore.dispatch(bulkUpsertSessions([other]));
    try {
      render(ChiefCard, {
        props: {},
        context: new Map([[desktopViewContext, () => desktopView('bench')]]),
      });
      const nav = await screen.findByRole('navigation', {
        name: m.layout_chiefCard_threadPicker_ariaLabel(),
      });
      const buttons = nav.querySelectorAll<HTMLButtonElement>('button:not(.tab-close)');
      expect(buttons).toHaveLength(2);
      const selected = nav.querySelector('[aria-current="page"]');
      buttons[0].focus();
      await fireEvent.keyDown(buttons[0], { key: 'ArrowLeft' });
      expect(document.activeElement).toBe(buttons[1]);
      await fireEvent.keyDown(buttons[1], { key: 'Home' });
      expect(document.activeElement).toBe(buttons[0]);
      await fireEvent.keyDown(buttons[0], { key: 'End' });
      expect(document.activeElement).toBe(buttons[1]);
      expect(nav.querySelector('[aria-current="page"]')).toBe(selected);
      const next = Array.from(buttons).find((button) => !selected?.contains(button));
      if (!next) throw new Error('Missing second thread');
      Object.defineProperty(nav, 'scrollWidth', { value: 600 });
      Object.defineProperty(nav, 'clientWidth', { value: 300 });
      const reveal = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {});
      next.focus();
      await fireEvent.click(next, { detail: 0 });
      const current = nav.querySelector('[aria-current="page"]');
      expect(current?.textContent?.trim()).toBe(next.textContent?.trim());
      expect(reveal.mock.contexts).toContain(current);
      const title = current?.querySelector('button');
      await waitFor(() => expect(document.activeElement).toBe(title));
      if (!title) throw new Error('Missing editable thread title');
      await fireEvent.click(title);
      const input = await screen.findByRole('textbox', {
        name: m.layout_chiefCard_threadName_label(),
      });
      input.focus();
      await fireEvent.keyDown(input, { key: 'ArrowRight' });
      expect(document.activeElement).toBe(input);
    } finally {
      appStore.dispatch(removeSession(other.id));
    }
  });

  it.each([false, true])(
    'defers chat mount until activation, then retains it across tab switches (late hydration: %s)',
    async (lateHydration) => {
      if (lateHydration) appStore.dispatch(removeSession(agentId));
      const { rerender } = render(ChiefCard, {
        props: { isActive: false },
      });
      if (lateHydration) {
        expect(screen.queryByTestId('mock-chat-panel')).toBeNull();
        appStore.dispatch(bulkUpsertSessions([makeChiefSession()]));
      }
      // Confirm the existing thread has reached the card before checking its child lifecycle.
      const heading = await screen.findByRole('heading');
      await waitFor(() => expect(heading.textContent).toContain(threadTitle));
      expect(screen.queryByTestId('mock-chat-panel')).toBeNull();

      await rerender({ isActive: true });
      const chat = await screen.findByTestId('mock-chat-panel');
      expect(chat.getAttribute('data-active')).toBe('true');
      expect(chat.getAttribute('data-autofocus')).toBe('false');

      await rerender({ isActive: false });
      expect(screen.getByTestId('mock-chat-panel')).toBe(chat);
      expect(chat.getAttribute('data-active')).toBe('false');

      await rerender({ isActive: true });
      expect(screen.getByTestId('mock-chat-panel')).toBe(chat);
      expect(chat.getAttribute('data-active')).toBe('true');
    },
  );

  it('deletes the selected thread through an independent named command without selecting a row', async () => {
    const dispatch = vi.spyOn(appStore, 'dispatch');
    render(ChiefCard, { props: {} });
    dispatch.mockClear();
    await fireEvent.click(
      screen.getByRole('button', {
        name: m.layout_chiefCard_deleteThread_ariaLabel({ title: threadTitle }),
      }),
    );
    expect(dispatch).toHaveBeenCalledOnce();
    const expected = deleteAgentWithUndoRequested(CHIEF_WORKSPACE_ID, agentId, threadTitle);
    expect(dispatch.mock.calls[0][0]).toMatchObject({
      type: expected.type,
      payload: expected.payload,
    });
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('shows and toggles Auto-approve workspaces in the Assistant header when supported', async () => {
    appStore.dispatch(
      bulkUpsertSessions([{ ...makeChiefSession(), autoApproveProposedWorkspaces: false }]),
    );
    const dispatch = vi.spyOn(appStore, 'dispatch');
    render(ChiefCard, { props: {} });
    const trigger = await screen.findByTestId('agent-view-settings-trigger');
    dispatch.mockClear();
    await fireEvent.click(trigger);
    const toggle = await screen.findByRole('menuitemcheckbox', {
      name: m.ui_viewSettings_autoApproveProposedWorkspaces_label(),
    });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    await fireEvent.click(toggle);
    const expected = setAgentAutoApproveProposedWorkspacesRequested(
      CHIEF_WORKSPACE_ID,
      agentId,
      true,
    );
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: expected.type,
        payload: expected.payload,
      }),
    );
  });
});
