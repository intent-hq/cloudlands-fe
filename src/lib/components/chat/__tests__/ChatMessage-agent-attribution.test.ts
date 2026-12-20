/**
 * @vitest-environment jsdom
 */
import { render, screen, fireEvent, within } from '@testing-library/svelte';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import pollingProducer from '../../../../test/fixtures/qualified-monitor-polling-producer.json';
import type { AgentMessage } from '$shared/types';
import { WorkspaceId } from '$shared/types/branded-ids';
import {
  configuredVisualStates,
  exerciseVisualStates,
} from '$lib/components/__tests__/helpers/visual-state-characterization';
import {
  SUBSCRIPTION_CARD_CONTAINMENT_CLASS,
  SUBSCRIPTION_CARD_SURFACE_CLASS,
  SUBSCRIPTION_DISCLOSURE_ROW_CLASS,
  SUBSCRIPTION_IN_THREAD_CARD_SPACING_CLASS,
} from '../subscription-disclosure';
import { USER_MESSAGE_SURFACE_CLASS } from '../user-message-surface';
import { createMockWorkspace } from '../../../../test/factories/workspace.factory';
import { predictOwnSenderAttribution } from '$lib/utils/collaborator-sender-attribution';

const { dispatchMock, handleLinkMock, agentSelectorHarness } = vi.hoisted(() => {
  type Snapshot = {
    session: Record<string, unknown>;
    responding: boolean;
    waiting: boolean;
    permissionCount: number;
    provider: string | undefined;
  };
  const initialSnapshot: Snapshot = {
    session: { status: 'idle', metadata: { specialist: 'spec-writer' } },
    responding: false,
    waiting: false,
    permissionCount: 0,
    provider: 'augment',
  };
  let snapshot = initialSnapshot;
  const listeners = new Set<() => void>();
  return {
    dispatchMock: vi.fn(),
    handleLinkMock: vi.fn(),
    agentSelectorHarness: {
      readable: <T>(select: (value: Snapshot) => T) => ({
        subscribe: (run: (value: T) => void) => {
          const notify = () => run(select(snapshot));
          notify();
          listeners.add(notify);
          return () => listeners.delete(notify);
        },
      }),
      set: (updates: Partial<Snapshot>) => {
        snapshot = { ...snapshot, ...updates };
        for (const notify of [...listeners]) notify();
      },
      reset: () => {
        snapshot = initialSnapshot;
        for (const notify of [...listeners]) notify();
      },
    },
  };
});

// Mock Redux store and selectors
vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  return createAppStoreMockModule({
    state: () => ({}),
    dispatch: dispatchMock,
  });
});

vi.mock('$store/renderer/slices/workspace/workspace-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/workspace/workspace-selectors')
  >()),
  selectWorkspaceById: Object.assign(
    () => ({
      subscribe: (run: (value: unknown) => void) => {
        run(undefined);
        return () => {};
      },
    }),
    { select: () => ({ repositoryOwner: 'intent-hq', repositoryName: 'monorepo' }) },
  ),
}));

const openMonitoredScriptMock = vi.hoisted(() => vi.fn());
vi.mock('$features/script-monitor/open-monitored-script', () => ({
  openMonitoredScript: openMonitoredScriptMock,
}));
vi.mock('$features/navigation/link-handler', () => ({
  handleLink: handleLinkMock,
}));

vi.mock(
  '$store/renderer/slices/workspace-notes/workspace-notes-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/workspace-notes/workspace-notes-selectors')
    >()),
    selectAllNotes: Object.assign(
      () => ({
        subscribe: (run: (value: any[]) => void) => {
          run([]);
          return () => {};
        },
      }),
      { select: () => [] },
    ),
  }),
);

vi.mock('$store/renderer/slices/agent-session/agent-session-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/agent-session/agent-session-selectors')
  >()),
  selectAgentMessageById: Object.assign(
    () => ({
      subscribe: (run: (value: any) => void) => {
        run(undefined);
        return () => {};
      },
    }),
    { select: () => undefined },
  ),
  selectAgentSession: Object.assign(() => agentSelectorHarness.readable((value) => value.session), {
    select: () => ({ metadata: { specialist: 'spec-writer' } }),
  }),
  selectAgentIsResponding: () => agentSelectorHarness.readable((value) => value.responding),
  selectAgentIsWaiting: () => agentSelectorHarness.readable((value) => value.waiting),
  selectAgentProvider: () => agentSelectorHarness.readable((value) => value.provider),
}));

vi.mock('$store/renderer/slices/permission/permission-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/permission/permission-selectors')
  >()),
  selectPendingCount: () => agentSelectorHarness.readable((value) => value.permissionCount),
}));

vi.mock('$features/agent/components/agent-avatar/AgentAvatarWithState.svelte', async () => ({
  default: (await import('./mocks/AgentMessageAttributionAvatar.svelte')).default,
}));

// Stub the edit-mode input; its real dependency tree (ModelPicker → useAgentSession)
// needs live store context that these rendering tests don't exercise.
vi.mock('../input/SimpleRichInput.svelte', async () => ({
  default: (await import('./mocks/SlotOnly.svelte')).default,
}));

import ChatMessage from '../ChatMessage.svelte';
import ChatMessageRouteContextHarness from './ChatMessageRouteContextHarness.test.svelte';

async function expandAutomatedWake() {
  const toggle = screen.getByTestId('automated-wake-toggle');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  await fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
}

function userMessage(
  metadata?: Record<string, unknown>,
  text = 'hello from another agent',
): AgentMessage {
  return {
    id: 'msg-1',
    role: 'user',
    contentBlocks: [{ type: 'text', text }],
    timestamp: new Date('2026-01-01T12:00:00Z'),
    ...(metadata ? { metadata } : {}),
  };
}

function userTextMessage(text: string): AgentMessage {
  return {
    id: 'msg-1',
    role: 'user',
    contentBlocks: [{ type: 'text', text }],
    timestamp: new Date('2026-01-01T12:00:00Z'),
  };
}

describe('ChatMessage user message text rendering', () => {
  it('renders multi-line text with no leading whitespace before the first character', () => {
    const { container } = render(ChatMessage, {
      props: { message: userTextMessage('Q: q1\nA: a1') },
    });

    // The element(s) applying whitespace-pre-wrap must contain exactly the
    // message text — no template whitespace text nodes rendered under pre-wrap.
    const preWrapEls = Array.from(container.querySelectorAll('.whitespace-pre-wrap')).filter((el) =>
      el.textContent?.includes('Q: q1'),
    );
    expect(preWrapEls.length).toBeGreaterThan(0);
    for (const el of preWrapEls) {
      expect(el.textContent).toBe('Q: q1\nA: a1');
    }
  });

  it('preserves internal newlines of the message text', () => {
    const { container } = render(ChatMessage, {
      props: { message: userTextMessage('line one\nline two') },
    });

    const span = Array.from(container.querySelectorAll('span')).find(
      (el) => el.textContent === 'line one\nline two',
    );
    expect(span).toBeTruthy();
    expect(span!.className).toContain('whitespace-pre-wrap');
  });

  it('still renders inline mention chips alongside text segments', () => {
    const { container } = render(ChatMessage, {
      props: { message: userTextMessage('see @note/spec now') },
    });

    // Mention chip renders as a button
    const chip = Array.from(container.querySelectorAll('button')).find((el) =>
      el.textContent?.includes('spec'),
    );
    expect(chip).toBeTruthy();

    // Surrounding text segments keep their message-internal whitespace
    const spans = Array.from(container.querySelectorAll('span.whitespace-pre-wrap'));
    expect(spans.some((el) => el.textContent === 'see ')).toBe(true);
    expect(spans.some((el) => el.textContent === ' now')).toBe(true);
  });

  it('renders a multi-word @note[id:title] mention as one chip that opens the note by id', async () => {
    dispatchMock.mockClear();
    const { container } = render(ChatMessage, {
      props: {
        message: userTextMessage('@note[n-123:Meeting with Andre Oct 30 2026] Read the transcript'),
        workspace: { id: 'ws-1' } as any,
      },
    });

    await fireEvent.click(screen.getByRole('button', { name: 'Meeting with Andre Oct 30 2026' }));

    expect(dispatchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'workspaceNavigation/openWorkspaceNote',
        payload: ['ws-1', 'n-123', expect.anything()],
      }),
    );
    const spans = Array.from(container.querySelectorAll('span.whitespace-pre-wrap'));
    expect(spans.some((el) => el.textContent === ' Read the transcript')).toBe(true);
  });

  it('opens a cross-workspace @note mention through its workspace-qualified link', async () => {
    render(ChatMessage, {
      props: {
        message: userTextMessage('@note[ws-2/n-9:Other plan]'),
        workspace: { id: 'ws-1' } as any,
      },
    });

    await fireEvent.click(screen.getByRole('button', { name: 'Other plan' }));

    expect(handleLinkMock).toHaveBeenCalledWith(
      'intent://local/ws-2/note/n-9',
      expect.objectContaining({ workspaceId: 'ws-1' }),
    );
  });

  it('keeps a title containing ":" and "/" whole inside a note chip', () => {
    render(ChatMessage, {
      props: {
        message: userTextMessage('@note[n-5:Call: ASG / Andre]'),
        workspace: { id: 'ws-1' } as any,
      },
    });
    expect(screen.getByRole('button', { name: 'Call: ASG / Andre' })).toBeTruthy();
  });

  it('opens an inline file mention at its captured line', async () => {
    dispatchMock.mockClear();
    render(ChatMessage, {
      props: {
        message: userTextMessage('see @src/a.ts:10 now'),
        workspace: { id: 'ws-1' } as any,
      },
    });

    await fireEvent.click(screen.getByRole('button', { name: 'a.ts:10' }));

    expect(dispatchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'workspaceNavigation/openWorkspaceFile',
        payload: ['ws-1', 'src/a.ts', expect.objectContaining({ line: 10 })],
      }),
    );
  });

  it('reveals an inline folder mention in the Files sidebar', async () => {
    dispatchMock.mockClear();
    render(ChatMessage, {
      props: {
        message: userTextMessage('see @src/lib/ now'),
        workspace: { id: 'ws-1' } as any,
      },
    });

    await fireEvent.click(screen.getByRole('button', { name: 'lib' }));

    expect(dispatchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'appLayout/locateItemInSidebarRequested',
        payload: ['ws-1', { sidebarTabId: 'files', type: 'file', filePath: 'src/lib/' }],
      }),
    );
    expect(dispatchMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'workspaceNavigation/openWorkspaceFile' }),
    );
  });
});

describe('ChatMessage agent-to-agent sender attribution', () => {
  beforeEach(() => {
    dispatchMock.mockClear();
    handleLinkMock.mockReset();
    handleLinkMock.mockResolvedValue(true);
    agentSelectorHarness.reset();
  });

  it('affirms attributed message hierarchy and density in every required visual state', async () => {
    const observed = await exerciseVisualStates(() => {
      const attributed = render(ChatMessage, {
        props: {
          message: userMessage({
            type: 'agent_message',
            fromAgentId: 'agent-sender-visual',
            fromAgentName: 'Builder',
          }),
        },
      });
      const target = attributed.getByTestId('agent-message-attribution');
      return {
        container: attributed.container,
        target,
        unmount: attributed.unmount,
        assertCapability: () => {
          expect(attributed.getByTestId('agent-message-attribution')).toBeTruthy();
          expect(attributed.getByTestId('user-message-surface').className).toContain('min-w-0');
        },
      };
    });
    expect(observed).toEqual(configuredVisualStates);
  });

  it('renders the attribution header for an agent_message user row', () => {
    render(ChatMessage, {
      props: {
        message: userMessage({
          type: 'agent_message',
          fromAgentId: 'agent-sender-1',
          fromAgentName: 'Builder',
        }),
      },
    });

    const header = screen.getByTestId('agent-message-attribution');
    expect(header).toBeTruthy();
    expect(screen.getByText('Builder')).toBeTruthy();
    expect(screen.getByText('sent a message')).toBeTruthy();
    const avatar = screen.getByTestId('agent-avatar');
    expect(avatar.getAttribute('data-agent-id')).toBe('agent-sender-1');
    expect(avatar.getAttribute('data-specialist')).toBe('spec-writer');
    expect(avatar.getAttribute('data-provider')).toBe('augment');
    expect(avatar.getAttribute('data-avatar-state')).toBe('idle');
    expect(avatar.getAttribute('data-avatar-variant')).toBe('standard');
    expect(screen.queryByText('hello from another agent')).toBeNull();
    expect(screen.queryByTestId('agent-message-expanded-body')).toBeNull();
    const surface = screen.getByTestId('user-message-surface');
    for (const token of [
      ...SUBSCRIPTION_CARD_CONTAINMENT_CLASS.split(' '),
      ...SUBSCRIPTION_CARD_SURFACE_CLASS.split(' '),
    ]) {
      expect(surface.classList.contains(token)).toBe(true);
    }
    expect(
      screen.getByTestId('agent-message-disclosure-toggle').getAttribute('aria-expanded'),
    ).toBe('false');
    expect(surface.querySelector('button button')).toBeNull();
  });

  it('updates live semantic state and identity inputs without remounting', async () => {
    render(ChatMessage, {
      props: {
        message: userMessage({
          type: 'agent_message',
          fromAgentId: 'agent-sender-live',
          fromAgentName: 'Live Builder',
        }),
      },
    });
    const mountedAvatar = screen.getByTestId('agent-avatar');
    expect(mountedAvatar.getAttribute('data-avatar-state')).toBe('idle');

    const transitions = [
      {
        updates: {
          responding: true,
          session: { status: 'Processing', metadata: { specialist: 'implementor' } },
          provider: 'codex',
        },
        state: 'running',
      },
      {
        updates: { responding: false, waiting: true, session: { status: 'Waiting' } },
        state: 'waiting',
      },
      {
        updates: { waiting: false, session: { status: 'error' } },
        state: 'failed',
      },
      {
        updates: { session: { status: 'Waiting' }, permissionCount: 1 },
        state: 'needs-permission',
      },
      {
        updates: {
          permissionCount: 0,
          session: { status: 'Waiting', attentionRequestKind: 'discussion' },
        },
        state: 'attention-discussion',
      },
    ] as const;

    for (const transition of transitions) {
      agentSelectorHarness.set(transition.updates);
      await Promise.resolve();
      const avatar = screen.getByTestId('agent-avatar');
      expect(avatar).toBe(mountedAvatar);
      expect(avatar.getAttribute('data-avatar-state')).toBe(transition.state);
    }
    expect(mountedAvatar.getAttribute('data-specialist')).toBeNull();
    expect(mountedAvatar.getAttribute('data-provider')).toBe('codex');
  });

  it('renders the sender as running, not waiting, while a tool is executing mid-turn', async () => {
    render(ChatMessage, {
      props: {
        message: userMessage({
          type: 'agent_message',
          fromAgentId: 'agent-sender-tool',
          fromAgentName: 'Tool Builder',
        }),
      },
    });

    // Only the session drives the avatar state: an unresolved tool_use on the
    // in-flight turn must resolve to running under the shared precedence.
    agentSelectorHarness.set({
      session: { status: 'active', isResponding: true, isWaitingOnTool: true },
    });
    await Promise.resolve();

    expect(screen.getByTestId('agent-avatar').getAttribute('data-avatar-state')).toBe('running');
  });

  it('keeps attributed content expanded-only without hiding plain user messages', async () => {
    const { unmount } = render(ChatMessage, {
      props: {
        message: userMessage({
          type: 'agent_message',
          fromAgentId: 'agent-sender-1',
          fromAgentName: 'Builder',
        }),
      },
    });

    const toggle = screen.getByTestId('agent-message-disclosure-toggle');
    expect(toggle.getAttribute('aria-label')).not.toContain('hello from another agent');
    expect(screen.queryByText('hello from another agent')).toBeNull();
    expect(screen.queryByTestId('agent-message-expanded-body')).toBeNull();
    await fireEvent.click(toggle);
    expect(screen.getByText('hello from another agent')).toBeTruthy();
    await fireEvent.click(toggle);
    expect(screen.queryByText('hello from another agent')).toBeNull();

    unmount();
    render(ChatMessage, { props: { message: userMessage() } });

    expect(screen.getByText('hello from another agent')).toBeTruthy();
  });

  it('expands and collapses the full attributed message inside the same card', async () => {
    const longMessage = 'Long coordinator message '.repeat(12).trim();
    render(ChatMessage, {
      props: {
        message: userMessage(
          {
            type: 'agent_message',
            fromAgentId: 'agent-sender-1',
            fromAgentName: 'Builder',
          },
          longMessage,
        ),
      },
    });

    const surface = screen.getByTestId('user-message-surface');
    const toggle = screen.getByTestId('agent-message-disclosure-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('agent-message-expanded-body')).toBeNull();

    await fireEvent.click(toggle);
    const expanded = screen.getByTestId('agent-message-expanded-body');
    const body = within(expanded).getByText(longMessage).closest('.type-body');
    expect(surface.contains(expanded)).toBe(true);
    expect(expanded.className).toContain('border-t');
    expect(expanded.className).toContain('px-3');
    expect(expanded.className).toContain('py-2');
    expect(body?.className).not.toContain('line-clamp-2');
    expect(body?.getAttribute('data-expanded')).toBe('true');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    await fireEvent.click(toggle);
    expect(screen.queryByTestId('agent-message-expanded-body')).toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('hides the daemon sender header line when disclosing the message', async () => {
    render(ChatMessage, {
      props: {
        message: userMessage(
          {
            type: 'agent_message',
            fromAgentId: 'agent-11111111-2222-3333-4444-555555555555',
            fromAgentName: 'Builder',
          },
          '[MESSAGE FROM AGENT Builder (agent-11111111-2222-3333-4444-555555555555)]\n\nhello from another agent',
        ),
      },
    });

    expect(screen.queryByText('hello from another agent')).toBeNull();
    expect(screen.queryByText(/\[MESSAGE FROM AGENT/)).toBeNull();

    await fireEvent.click(screen.getByTestId('agent-message-disclosure-toggle'));
    expect(
      within(screen.getByTestId('agent-message-expanded-body')).getByText(
        'hello from another agent',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/\[MESSAGE FROM AGENT/)).toBeNull();
  });

  it('dispatches openAgentTabRequested with the sender agent id on click', async () => {
    render(ChatMessageRouteContextHarness, {
      props: {
        workspaceId: WorkspaceId('ws-1'),
        message: userMessage({
          type: 'agent_message',
          fromAgentId: 'agent-sender-1',
          fromAgentName: 'Builder',
        }),
      },
    });

    await fireEvent.click(screen.getByTestId('agent-message-attribution'));

    expect(dispatchMock).toHaveBeenCalledTimes(1);
    const action = dispatchMock.mock.calls[0][0];
    expect(action.type).toBe('appLayout/openAgentTabRequested');
    expect(action.payload[0]).toBe('ws-1');
    expect(action.payload[1]).toMatchObject({ agentId: 'agent-sender-1' });
  });

  it('renders Chief attribution as an exact source-message link', async () => {
    const sourceUrl = 'intent://local/__chief__/agent/agent-chief-1/message/msg-source-1';
    const body = 'Review the workspace.';
    render(ChatMessageRouteContextHarness, {
      props: {
        workspaceId: WorkspaceId('ws-1'),
        message: userMessage(
          {
            type: 'chief_message',
            fromAgentId: 'agent-chief-1',
            fromAgentName: 'Chief of Staff',
            fromWorkspaceId: '__chief__',
            sourceMessageId: 'msg-source-1',
            sourceUrl,
          },
          `[MESSAGE FROM AGENT Chief of Staff (agent-chief-1)]\n\n${body}`,
        ),
      },
    });

    expect(screen.queryByText(body)).toBeNull();
    expect(screen.queryByText(/\[MESSAGE FROM AGENT/)).toBeNull();
    const sourceLink = screen.getByTestId('agent-message-attribution');
    expect(sourceLink.tagName).toBe('A');
    expect(sourceLink.getAttribute('href')).toBe(sourceUrl);

    await fireEvent.click(sourceLink);

    expect(handleLinkMock).toHaveBeenCalledWith(sourceUrl, {
      workspaceId: 'ws-1',
      event: expect.any(MouseEvent),
    });
    expect(dispatchMock).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByTestId('agent-message-disclosure-toggle'));
    expect(within(screen.getByTestId('agent-message-expanded-body')).getByText(body)).toBeTruthy();
    expect(screen.queryByText(/\[MESSAGE FROM AGENT/)).toBeNull();
  });

  it('preserves Chief attribution and source navigation for a queued delivery', async () => {
    const sourceUrl = 'intent://local/__chief__/agent/agent-chief-1/message/msg-source-1';
    render(ChatMessageRouteContextHarness, {
      props: {
        workspaceId: WorkspaceId('ws-1'),
        message: userMessage({
          type: 'chief_message',
          fromAgentId: 'agent-chief-1',
          fromWorkspaceId: '__chief__',
          sourceMessageId: 'msg-source-1',
          sourceUrl,
          queueInfo: { queuedAt: '2026-01-01T11:59:57Z', waitedMs: 3000 },
        }),
      },
    });

    const sourceLink = screen.getByTestId('agent-message-attribution');
    await fireEvent.click(sourceLink);
    await fireEvent.click(screen.getByTestId('agent-message-disclosure-toggle'));

    expect(sourceLink.getAttribute('href')).toBe(sourceUrl);
    expect(screen.getByTestId('queued-message-notice-text').textContent).toBe(
      'Waited in queue for 3s',
    );
    expect(handleLinkMock).toHaveBeenCalledWith(sourceUrl, {
      workspaceId: 'ws-1',
      event: expect.any(MouseEvent),
    });
  });

  it('does not navigate from Chief attribution when source metadata is incomplete', async () => {
    render(ChatMessage, {
      props: {
        message: userMessage({
          type: 'chief_message',
          fromAgentId: 'agent-chief-1',
          fromWorkspaceId: '__chief__',
          sourceMessageId: 'msg-source-1',
          sourceUrl: 'not-a-canonical-link',
        }),
      },
    });

    const attribution = screen.getByTestId('agent-message-attribution');
    expect(attribution.hasAttribute('href')).toBe(false);
    await fireEvent.click(attribution);
    expect(handleLinkMock).not.toHaveBeenCalled();
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it('falls back to "Agent" when fromAgentName is absent', () => {
    render(ChatMessage, {
      props: {
        message: userMessage({ type: 'agent_message', fromAgentId: 'agent-sender-2' }),
      },
    });

    expect(screen.getByTestId('agent-message-attribution')).toBeTruthy();
    expect(screen.getByText('Agent')).toBeTruthy();
  });

  it('renders a plain user message without the attribution header', () => {
    render(ChatMessage, { props: { message: userMessage() } });

    expect(screen.queryByTestId('agent-message-attribution')).toBeNull();
    expect(screen.getByText('hello from another agent')).toBeTruthy();
  });

  it('ignores malformed metadata (missing fromAgentId)', () => {
    render(ChatMessage, {
      props: { message: userMessage({ type: 'agent_message', fromAgentName: 'Builder' }) },
    });

    expect(screen.queryByTestId('agent-message-attribution')).toBeNull();
    expect(screen.getByText('hello from another agent')).toBeTruthy();
  });

  it('ignores non-string fromAgentId', () => {
    render(ChatMessage, {
      props: { message: userMessage({ type: 'agent_message', fromAgentId: 42 }) },
    });

    expect(screen.queryByTestId('agent-message-attribution')).toBeNull();
  });

  it('does not enter edit mode when clicking an attributed message body', async () => {
    const onEditSubmit = vi.fn();
    render(ChatMessage, {
      props: {
        message: userMessage({
          type: 'agent_message',
          fromAgentId: 'agent-sender-1',
          fromAgentName: 'Builder',
        }),
        onEditSubmit,
      },
    });

    await fireEvent.click(screen.getByTestId('agent-message-disclosure-toggle'));
    const expanded = within(screen.getByTestId('agent-message-expanded-body'));
    await fireEvent.click(expanded.getByText('hello from another agent'));

    // Still rendering the message (no edit input swapped in)
    expect(expanded.getByText('hello from another agent')).toBeTruthy();
    expect(screen.getByTestId('agent-message-attribution')).toBeTruthy();
  });

  it('keeps click-to-edit for plain user messages', async () => {
    const onEditSubmit = vi.fn();
    render(ChatMessage, {
      props: { message: userMessage(), onEditSubmit },
    });

    await fireEvent.click(screen.getByText('hello from another agent'));

    // Edit mode replaces the message body view
    expect(screen.queryByText('hello from another agent')).toBeNull();
  });

  it('compacts a sticky user message and scrolls it instead of editing', async () => {
    const onEditSubmit = vi.fn();
    const onStickyClick = vi.fn();
    const { rerender } = render(ChatMessage, {
      props: {
        message: userMessage(),
        isSticky: false,
        onStickyClick,
        onEditSubmit,
      },
    });

    const text = screen.getByText('hello from another agent');
    const body = text.closest('.type-body');
    const surface = screen.getByTestId('user-message-surface');
    expect(body).not.toBeNull();
    expect(body.className).toContain('line-clamp-6');
    expect(body.className).not.toContain('line-clamp-2');
    for (const token of USER_MESSAGE_SURFACE_CLASS.split(' ')) {
      expect(surface.classList.contains(token)).toBe(true);
    }

    await rerender({
      message: userMessage(),
      isSticky: true,
      onStickyClick,
      onEditSubmit,
    });

    expect(body.className).toContain('line-clamp-2');
    expect(body.className).not.toContain('line-clamp-6');
    for (const token of USER_MESSAGE_SURFACE_CLASS.split(' ')) {
      expect(surface.classList.contains(token)).toBe(true);
    }

    await fireEvent.click(text);

    expect(onStickyClick).toHaveBeenCalledOnce();
    expect(screen.queryByTestId('mock-rich-input')).toBeNull();
    expect(screen.getByText('hello from another agent')).toBeTruthy();
  });
});

describe('ChatMessage portable human authors', () => {
  it.each([undefined, null, 'self'])(
    'shows historical identities without owner inference when owner ID is %s',
    (ownerPrincipalId) => {
      const authors = [
        {
          principalId: null,
          login: 'same',
          displayName: 'Same Person',
          avatarUrl: null,
          identity: { provider: 'gitlab' as const, host: 'one.example', externalUserId: '42' },
        },
        {
          principalId: null,
          login: 'same',
          displayName: 'Same Person',
          avatarUrl: null,
          identity: { provider: 'gitlab' as const, host: 'two.example', externalUserId: '42' },
        },
        { principalId: null, login: null, displayName: null, avatarUrl: null },
      ];
      for (const [i, author] of authors.entries()) {
        const message: AgentMessage = {
          ...userTextMessage(`portable body ${i}`),
          id: `portable-${i}`,
          author,
          metadata: { humanAuthor: { sourcePrincipalId: 'self' } },
        };
        const before = JSON.stringify(message);
        render(ChatMessage, {
          props: {
            message,
            workspace: createMockWorkspace({ memberCount: 1, ownerPrincipalId }),
            ownPrincipalId: 'self',
          },
        });
        expect(JSON.stringify(message)).toBe(before);
      }
      const chips = screen.getAllByTestId('user-message-author');
      expect(chips).toHaveLength(3);
      expect(chips[0].getAttribute('aria-label')).toContain('Same Person · @same');
      expect(chips[1].getAttribute('aria-label')).toContain('Same Person · @same');
      expect(chips[2].textContent?.trim()).not.toBe('');
      expect(
        chips.every(
          (chip) =>
            !chip.hasAttribute('data-principal-id') && !chip.hasAttribute('data-sender-role'),
        ),
      ).toBe(true);
      expect(screen.queryByTestId('user-message-author-role')).toBeNull();
    },
  );
});

describe('ChatMessage human author identity (multiplayer)', () => {
  // PROTOCOL §5.5 serve-time `author` projection (intent-hq/intentd#1869) on
  // a user row, plus the §5.1 membership summary (intent-hq/intentd#1868).
  const author = {
    principalId: 'principal-guest',
    login: 'guest',
    displayName: 'Guest User',
    avatarUrl: 'https://avatars.example/guest.png',
  };
  const authoredMessage = (overrides: Partial<AgentMessage> = {}): AgentMessage => ({
    ...userMessage({ fromPrincipalId: author.principalId }, 'hello from a guest'),
    author,
    ...overrides,
  });
  const multiMember = () =>
    createMockWorkspace({ memberCount: 2, myRole: 'owner', ownerPrincipalId: 'principal-owner' });

  it('renders the author avatar and display name once the workspace has two members', () => {
    render(ChatMessage, { props: { message: authoredMessage(), workspace: multiMember() } });

    const header = screen.getByTestId('user-message-author');
    expect(header.getAttribute('data-principal-id')).toBe(author.principalId);
    expect(header.getAttribute('aria-label')).toContain('Guest User');
    expect(screen.getByTestId('user-message-author-name').textContent).toBe('Guest User · @guest');
    const avatar = screen.getByTestId('user-message-author-avatar') as HTMLImageElement;
    expect(avatar.getAttribute('src')).toBe(author.avatarUrl);
    expect(screen.getByText('hello from a guest')).toBeTruthy();
  });

  it('omits the author identity in a single-member workspace', () => {
    render(ChatMessage, {
      props: { message: authoredMessage(), workspace: createMockWorkspace({ memberCount: 1 }) },
    });

    expect(screen.queryByTestId('user-message-author')).toBeNull();
    expect(screen.getByText('hello from a guest')).toBeTruthy();
  });

  it('omits the author identity when the daemon reports no membership summary', () => {
    render(ChatMessage, {
      props: { message: authoredMessage(), workspace: createMockWorkspace() },
    });

    expect(screen.queryByTestId('user-message-author')).toBeNull();
  });

  it('omits the author identity on rows without a projection (optimistic / older daemon)', () => {
    render(ChatMessage, {
      props: { message: userMessage(undefined, 'hello from a guest'), workspace: multiMember() },
    });

    expect(screen.queryByTestId('user-message-author')).toBeNull();
    expect(screen.getByText('hello from a guest')).toBeTruthy();
  });

  it('keeps the agent sender header, not the human author, on agent-to-agent rows', () => {
    render(ChatMessage, {
      props: {
        message: authoredMessage({
          metadata: { type: 'agent_message', fromAgentId: 'agent-1', fromAgentName: 'Builder' },
        }),
        workspace: multiMember(),
      },
    });

    expect(screen.getByTestId('agent-message-attribution')).toBeTruthy();
    expect(screen.queryByTestId('user-message-author')).toBeNull();
  });

  it('falls back to login, then to a placeholder, when profile fields are null', () => {
    const { unmount } = render(ChatMessage, {
      props: {
        message: authoredMessage({ author: { ...author, displayName: null, avatarUrl: null } }),
        workspace: multiMember(),
      },
    });

    expect(screen.getByTestId('user-message-author-name').textContent).toBe('@guest');
    expect(screen.queryByTestId('user-message-author-avatar')).toBeNull();
    expect(screen.getByTestId('user-message-author-avatar-fallback').textContent).toBe('G');
    unmount();

    render(ChatMessage, {
      props: {
        message: authoredMessage({
          author: { principalId: 'gone', login: null, displayName: null, avatarUrl: null },
        }),
        workspace: multiMember(),
      },
    });

    const header = screen.getByTestId('user-message-author');
    expect(header.getAttribute('data-principal-id')).toBe('gone');
    expect(screen.getByTestId('user-message-author-name').textContent).not.toBe('');
    expect(screen.getByTestId('user-message-author-avatar-fallback').textContent).toBe('?');
  });

  it('hides the author identity in the compact sticky header', () => {
    render(ChatMessage, {
      props: { message: authoredMessage(), workspace: multiMember(), isSticky: true },
    });

    expect(screen.queryByTestId('user-message-author')).toBeNull();
  });

  it('renders two rows from distinct members with their own identities', () => {
    const owner = {
      principalId: 'principal-owner',
      login: 'owner',
      displayName: 'Owner Person',
      avatarUrl: 'https://avatars.example/owner.png',
    };
    render(ChatMessage, {
      props: {
        message: authoredMessage({ id: 'user-msg-guest' }),
        workspace: multiMember(),
      },
    });
    render(ChatMessage, {
      props: {
        message: authoredMessage({
          id: 'user-msg-owner',
          author: owner,
          metadata: { fromPrincipalId: owner.principalId },
          contentBlocks: [{ type: 'text', text: 'hello from the owner' }],
        }),
        workspace: multiMember(),
      },
    });
    // An unstamped pre-multiplayer row: the daemon resolves it to the owner
    // (no `fromPrincipalId`, `author` = owner projection).
    render(ChatMessage, {
      props: {
        message: authoredMessage({
          id: 'user-msg-legacy',
          author: owner,
          metadata: undefined,
          contentBlocks: [{ type: 'text', text: 'hello from before multiplayer' }],
        }),
        workspace: multiMember(),
      },
    });

    const headers = screen.getAllByTestId('user-message-author');
    expect(headers.map((h) => h.getAttribute('data-principal-id'))).toEqual([
      author.principalId,
      owner.principalId,
      owner.principalId,
    ]);
    expect(screen.getAllByTestId('user-message-author-name').map((n) => n.textContent)).toEqual([
      'Guest User · @guest',
      'Owner Person · @owner',
      'Owner Person · @owner',
    ]);
    expect(
      screen
        .getAllByTestId('user-message-author-avatar')
        .map((img) => (img as HTMLImageElement).getAttribute('src')),
    ).toEqual([author.avatarUrl, owner.avatarUrl, owner.avatarUrl]);
  });

  it('follows the live membership boundary across 1 → 2 → 1 members without remounting', async () => {
    const { rerender } = render(ChatMessage, {
      props: { message: authoredMessage(), workspace: createMockWorkspace({ memberCount: 1 }) },
    });
    expect(screen.queryByTestId('user-message-author')).toBeNull();

    await rerender({ message: authoredMessage(), workspace: multiMember() });
    expect(screen.getByTestId('user-message-author').getAttribute('data-principal-id')).toBe(
      author.principalId,
    );

    await rerender({
      message: authoredMessage(),
      workspace: createMockWorkspace({ memberCount: 1 }),
    });
    expect(screen.queryByTestId('user-message-author')).toBeNull();
    expect(screen.getByText('hello from a guest')).toBeTruthy();
  });

  it("omits the author identity on the viewer's own rows, keeping it on other members'", () => {
    const owner = {
      principalId: 'principal-owner',
      login: 'owner',
      displayName: 'Owner Person',
      avatarUrl: 'https://avatars.example/owner.png',
    };
    render(ChatMessage, {
      props: {
        message: authoredMessage({ id: 'user-msg-guest' }),
        workspace: multiMember(),
        ownPrincipalId: owner.principalId,
      },
    });
    render(ChatMessage, {
      props: {
        message: authoredMessage({
          id: 'user-msg-owner',
          author: owner,
          metadata: { fromPrincipalId: owner.principalId },
          contentBlocks: [{ type: 'text', text: 'hello from the owner' }],
        }),
        workspace: multiMember(),
        ownPrincipalId: owner.principalId,
      },
    });

    const headers = screen.getAllByTestId('user-message-author');
    expect(headers.map((h) => h.getAttribute('data-principal-id'))).toEqual([author.principalId]);
    expect(screen.getByText('hello from a guest')).toBeTruthy();
    expect(screen.getByText('hello from the owner')).toBeTruthy();
  });

  it('shows every author while the own principal is still unknown, then drops its own', async () => {
    const { rerender } = render(ChatMessage, {
      props: { message: authoredMessage(), workspace: multiMember(), ownPrincipalId: null },
    });
    expect(screen.getByTestId('user-message-author').getAttribute('data-principal-id')).toBe(
      author.principalId,
    );

    await rerender({
      message: authoredMessage(),
      workspace: multiMember(),
      ownPrincipalId: author.principalId,
    });
    expect(screen.queryByTestId('user-message-author')).toBeNull();
    expect(screen.getByText('hello from a guest')).toBeTruthy();
  });
});

describe('ChatMessage collaborator sender preamble (multiplayer)', () => {
  // PROTOCOL §5.5 collaborator sender preamble (intent-hq/intentd#1987): the
  // daemon prepends it to a guest's message content and serves the row with
  // the guest's `author` projection.
  const guest = {
    principalId: 'principal-guest',
    login: 'octocat',
    displayName: 'The Octocat',
    avatarUrl: 'https://avatars.example/octocat.png',
  };
  const preamble =
    'Message from @octocat (The Octocat), a collaborator (guest) of this workspace — not the workspace owner.';
  const guestMessage = (overrides: Partial<AgentMessage> = {}): AgentMessage => ({
    ...userMessage({ fromPrincipalId: guest.principalId }, `${preamble}\n\nhello from a guest`),
    author: guest,
    ...overrides,
  });
  const multiMember = () =>
    createMockWorkspace({ memberCount: 2, myRole: 'owner', ownerPrincipalId: 'principal-owner' });

  it('hides the preamble and shows the handle, name and guest role', () => {
    render(ChatMessage, { props: { message: guestMessage(), workspace: multiMember() } });

    expect(screen.getByText('hello from a guest')).toBeTruthy();
    expect(screen.queryByText(preamble, { exact: false })).toBeNull();
    const header = screen.getByTestId('user-message-author');
    expect(header.getAttribute('data-principal-id')).toBe(guest.principalId);
    expect(header.getAttribute('data-sender-role')).toBe('collaborator');
    expect(screen.getByTestId('user-message-author-name').textContent).toBe(
      'The Octocat · @octocat',
    );
    expect(screen.getByTestId('user-message-author-role').textContent?.trim()).not.toBe('');
    expect((screen.getByTestId('user-message-author-avatar') as HTMLImageElement).src).toBe(
      guest.avatarUrl,
    );
  });

  it("shows the guest chip on the guest's own rows and without a membership summary", () => {
    render(ChatMessage, {
      props: {
        message: guestMessage(),
        workspace: createMockWorkspace({ ownerPrincipalId: 'principal-owner' }),
        ownPrincipalId: guest.principalId,
      },
    });

    expect(screen.getByTestId('user-message-author').getAttribute('data-sender-role')).toBe(
      'collaborator',
    );
    expect(screen.getByText('hello from a guest')).toBeTruthy();
    expect(screen.queryByText(preamble, { exact: false })).toBeNull();
  });

  // Regression (fe#2654 verifier): the owner exclusion needs the owner id, so
  // a workspace served without one (older daemon) must not guess — nothing is
  // stripped and no guest chip is shown, for guest and owner rows alike.
  it('strips nothing and shows no guest chip without the workspace owner id', () => {
    const { unmount } = render(ChatMessage, {
      props: { message: guestMessage(), workspace: createMockWorkspace() },
    });
    expect(screen.getByText(preamble, { exact: false })).toBeTruthy();
    expect(screen.queryByTestId('user-message-author')).toBeNull();
    unmount();

    render(ChatMessage, { props: { message: guestMessage(), workspace: null } });
    expect(screen.getByText(preamble, { exact: false })).toBeTruthy();
    expect(screen.queryByTestId('user-message-author')).toBeNull();
  });

  it('falls back to the handle alone when the display name is gone', () => {
    const loginOnly = { ...guest, displayName: null, avatarUrl: null };
    const text = `Message from @octocat, a collaborator (guest) of this workspace — not the workspace owner.\n\nhi`;
    render(ChatMessage, {
      props: {
        message: guestMessage({
          author: loginOnly,
          contentBlocks: [{ type: 'text', text }],
        }),
        workspace: multiMember(),
      },
    });

    expect(screen.getByTestId('user-message-author-name').textContent).toBe('@octocat');
    expect(screen.getByTestId('user-message-author-role')).toBeTruthy();
    expect(screen.getByText('hi')).toBeTruthy();
  });

  it('renders an owner row in the same workspace without the guest role', () => {
    const owner = {
      principalId: 'principal-owner',
      login: 'owner',
      displayName: 'Owner Person',
      avatarUrl: null,
    };
    render(ChatMessage, {
      props: {
        message: guestMessage({
          author: owner,
          metadata: { fromPrincipalId: owner.principalId },
          contentBlocks: [{ type: 'text', text: 'hello from the owner' }],
        }),
        workspace: multiMember(),
      },
    });

    const header = screen.getByTestId('user-message-author');
    expect(header.getAttribute('data-sender-role')).toBeNull();
    expect(screen.getByTestId('user-message-author-role').textContent).toBe('Owner');
    expect(screen.getByTestId('user-message-author-name').textContent).toBe(
      'Owner Person · @owner',
    );
  });

  it('keeps a lookalike first line, and no guest role, when it does not match the projection', () => {
    const text = `Message from @someone (Else), a collaborator (guest) of this workspace — not the workspace owner.\n\nbody`;
    render(ChatMessage, {
      props: {
        message: guestMessage({ contentBlocks: [{ type: 'text', text }] }),
        workspace: multiMember(),
      },
    });

    expect(screen.queryByTestId('user-message-author-role')).toBeNull();
    expect(screen.getByText(/Message from @someone/)).toBeTruthy();
  });

  it('keeps an owner row byte-identical, without the guest role, when the owner typed the exact preamble', () => {
    const owner = {
      principalId: 'principal-owner',
      login: 'owner',
      displayName: 'Owner Person',
      avatarUrl: null,
    };
    const ownerPreamble =
      'Message from @owner (Owner Person), a collaborator (guest) of this workspace — not the workspace owner.';
    render(ChatMessage, {
      props: {
        message: guestMessage({
          author: owner,
          metadata: { fromPrincipalId: owner.principalId },
          contentBlocks: [{ type: 'text', text: `${ownerPreamble}\n\nquoting the daemon` }],
        }),
        workspace: multiMember(),
      },
    });

    expect(screen.getByTestId('user-message-author').getAttribute('data-sender-role')).toBeNull();
    expect(screen.getByTestId('user-message-author-role').textContent).toBe('Owner');
    expect(screen.getByTestId('user-message-author-name').textContent).toBe(
      'Owner Person · @owner',
    );
    expect(screen.getByText(/Message from @owner \(Owner Person\)/)).toBeTruthy();
    expect(screen.getByText(/quoting the daemon/)).toBeTruthy();
  });

  it('labels the chip with the same sanitized identity the preamble named', () => {
    const messy = { ...guest, login: 'a\t\u0000b', displayName: 'Two  Words\u00a0Here' };
    const text = `Message from @a b (Two Words Here), a collaborator (guest) of this workspace — not the workspace owner.\n\nhi`;
    render(ChatMessage, {
      props: {
        message: guestMessage({ author: messy, contentBlocks: [{ type: 'text', text }] }),
        workspace: multiMember(),
      },
    });

    expect(screen.getByTestId('user-message-author').getAttribute('data-sender-role')).toBe(
      'collaborator',
    );
    expect(screen.getByTestId('user-message-author-name').textContent).toBe(
      'Two Words Here · @a b',
    );
    expect(screen.getByText('hi')).toBeTruthy();
  });

  it('keeps the agent sender header on an agent-to-agent row that starts with the preamble', () => {
    render(ChatMessage, {
      props: {
        message: guestMessage({
          metadata: { type: 'agent_message', fromAgentId: 'agent-1', fromAgentName: 'Builder' },
        }),
        workspace: multiMember(),
      },
    });

    expect(screen.getByTestId('agent-message-attribution')).toBeTruthy();
    expect(screen.queryByTestId('user-message-author')).toBeNull();
  });
});

describe('ChatMessage hook wake attribution', () => {
  const hookWakeMetadata = {
    type: 'hook_wake',
    hookId: 'hook-1',
    hookName: 'ci-watch',
    reason: 'dispatched',
  };

  function hookWakeMessage(opts: {
    rowMetadata?: boolean;
    blockMetadata?: boolean;
    metadata?: Record<string, unknown>;
    text?: string;
  }): AgentMessage {
    const metadata = opts.metadata ?? hookWakeMetadata;
    return {
      id: 'msg-1',
      role: 'user',
      contentBlocks: [
        {
          type: 'text',
          text: opts.text ?? '[Background hook "ci-watch"] CI is red',
          ...(opts.blockMetadata ? { messageMetadata: metadata } : {}),
        },
      ],
      timestamp: new Date('2026-01-01T12:00:00Z'),
      ...(opts.rowMetadata ? { metadata } : {}),
    };
  }

  it('affirms wake disclosure containment in every required visual state', async () => {
    const observed = await exerciseVisualStates(() => {
      const view = render(ChatMessage, {
        props: { message: hookWakeMessage({ rowMetadata: true }) },
      });
      const target = view.getByTestId('automated-wake-toggle');
      return {
        ...view,
        target,
        assertCapability: () => {
          expect(
            view.getByTestId('user-message-surface').hasAttribute('data-automated-wake-card'),
          ).toBe(true);
          expect(view.getByTestId('automated-wake-header')).toBeTruthy();
        },
      };
    });
    expect(observed).toEqual(configuredVisualStates);
  });

  it('renders a collapsed hook wake card and strips the prefix when expanded', async () => {
    render(ChatMessage, { props: { message: hookWakeMessage({ rowMetadata: true }) } });

    const header = screen.getByTestId('automated-wake-header');
    expect(header).toBeTruthy();
    const surface = screen.getByTestId('user-message-surface');
    for (const token of [
      ...SUBSCRIPTION_CARD_CONTAINMENT_CLASS.split(' '),
      ...SUBSCRIPTION_CARD_SURFACE_CLASS.split(' '),
    ]) {
      expect(surface.classList.contains(token)).toBe(true);
    }
    for (const token of SUBSCRIPTION_DISCLOSURE_ROW_CLASS.split(' ')) {
      expect(header.classList.contains(token)).toBe(true);
    }
    for (const token of SUBSCRIPTION_IN_THREAD_CARD_SPACING_CLASS.split(' ')) {
      expect(surface.classList.contains(token)).toBe(true);
    }
    expect(surface.getAttribute('data-external-spacing-owner')).toBe('automated-wake-card');
    expect(screen.getByText('ci-watch')).toBeTruthy();
    expect(screen.getByText('woke the agent')).toBeTruthy();
    const primaryLabel = screen.getByTestId('automated-wake-primary-label');
    expect(primaryLabel.textContent?.trim()).toBe('ci-watch');
    expect(screen.queryByTestId('automated-wake-details')).toBeNull();
    await expandAutomatedWake();
    expect(screen.getByText('CI is red')).toBeTruthy();
    expect(screen.queryByText(/\[Background hook/)).toBeNull();
  });

  it('yields the wake card top gap to the batched-delivery seam when suppressed', () => {
    render(ChatMessage, {
      props: {
        message: hookWakeMessage({ rowMetadata: true }),
        suppressAutomatedWakeTopSpacing: true,
      },
    });

    const surface = screen.getByTestId('user-message-surface');
    for (const token of SUBSCRIPTION_IN_THREAD_CARD_SPACING_CLASS.split(' ')) {
      expect(surface.classList.contains(token)).toBe(false);
    }
    expect(surface.classList.contains('mt-0')).toBe(true);
    // The preceding gap owns the seam, so the card no longer claims it.
    expect(surface.hasAttribute('data-external-spacing-owner')).toBe(false);
    expect(surface.hasAttribute('data-automated-wake-card')).toBe(true);
  });

  it('detects hook wake from block-level messageMetadata', async () => {
    render(ChatMessage, { props: { message: hookWakeMessage({ blockMetadata: true }) } });

    expect(screen.getByTestId('automated-wake-header')).toBeTruthy();
    await expandAutomatedWake();
    expect(screen.getByText('CI is red')).toBeTruthy();
    expect(screen.queryByText(/\[Background hook/)).toBeNull();
  });

  it('uses the protocol legacy hook prefix when metadata is absent', async () => {
    render(ChatMessage, {
      props: { message: hookWakeMessage({}) },
    });

    expect(screen.getByTestId('automated-wake-header')).toBeTruthy();
    await expandAutomatedWake();
    expect(screen.getByText('CI is red')).toBeTruthy();
    expect(screen.queryByText(/\[Background hook/)).toBeNull();
  });

  it('does not enter edit mode when clicking a hook wake message body', async () => {
    const onEditSubmit = vi.fn();
    render(ChatMessage, {
      props: { message: hookWakeMessage({ rowMetadata: true }), onEditSubmit },
    });

    await expandAutomatedWake();
    await fireEvent.click(screen.getByText('CI is red'));

    expect(screen.getByText('CI is red')).toBeTruthy();
    expect(screen.getByTestId('automated-wake-header')).toBeTruthy();
  });

  it('toggles the disclosure from anywhere on the header bar', async () => {
    render(ChatMessage, { props: { message: hookWakeMessage({ rowMetadata: true }) } });

    const header = screen.getByTestId('automated-wake-header');
    expect(header.className).toContain('cursor-pointer');
    const toggle = screen.getByTestId('automated-wake-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    // Empty row space toggles open.
    await fireEvent.click(header);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('CI is red')).toBeTruthy();

    // Hook name label toggles closed again.
    await fireEvent.click(screen.getByTestId('automated-wake-primary-label'));
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('automated-wake-details')).toBeNull();

    // Status text toggles open again.
    await fireEvent.click(screen.getByTestId('wake-status'));
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('hides the trailing state note (old wording) from the rendered body', async () => {
    render(ChatMessage, {
      props: {
        message: hookWakeMessage({
          rowMetadata: true,
          text:
            '[Background hook "ci-watch"] CI is red\n\n' +
            '[This hook has now fired and is retired — it will not run again. ' +
            'Schedule a new hook via ws.hook.schedule if you still need to watch this condition.]',
        }),
      },
    });

    await expandAutomatedWake();
    expect(screen.getByText('CI is red')).toBeTruthy();
    expect(screen.queryByText(/\[This hook/)).toBeNull();
  });

  it('hides the trailing state note (new wording) from the rendered body', async () => {
    render(ChatMessage, {
      props: {
        message: hookWakeMessage({
          rowMetadata: true,
          text:
            '[Background hook "ci-watch"] CI is red\n\n' +
            '[This hook is now retired and will not run again — ' +
            'reschedule via ws.hook.schedule if still needed.]',
        }),
      },
    });

    await expandAutomatedWake();
    expect(screen.getByText('CI is red')).toBeTruthy();
    expect(screen.queryByText(/\[This hook/)).toBeNull();
  });

  it('shows queued timing only when expanded and suppresses the raw delivery note', async () => {
    render(ChatMessage, {
      props: {
        message: hookWakeMessage({
          rowMetadata: true,
          metadata: {
            ...hookWakeMetadata,
            queueInfo: { queuedAt: '2026-01-01T11:59:57Z', waitedMs: 3000 },
          },
          text:
            '[Background hook "ci-watch"] CI is red\n\n' +
            '[SYSTEM NOTE] This message was queued at 2026-01-01T11:59:57Z and waited 3s before delivery.',
        }),
      },
    });

    expect(screen.queryByTestId('queued-message-notice')).toBeNull();
    await expandAutomatedWake();
    const timing = screen.getByTestId('queued-message-notice');
    expect(screen.getByTestId('message-actions').contains(timing)).toBe(true);
    expect(screen.getByTestId('automated-wake-details').contains(timing)).toBe(false);
    expect(screen.getByTestId('queued-message-notice-text').textContent).toBe(
      'Waited in queue for 3s',
    );
    expect(screen.getByText('CI is red')).toBeTruthy();
    expect(screen.queryByText(/SYSTEM NOTE/)).toBeNull();
  });

  it('contains long wake details for narrow and zoomed transcript layouts', async () => {
    const longBody = `Failure ${'unbroken-result'.repeat(40)} 你好世界`;
    const view = render(ChatMessage, {
      props: {
        message: hookWakeMessage({
          rowMetadata: true,
          text: `[Background hook "ci-watch"] ${longBody}`,
        }),
      },
    });
    view.container.style.width = '200px';
    view.container.style.zoom = '2';
    await expandAutomatedWake();

    const details = screen.getByTestId('automated-wake-details');
    expect(details.className).toContain('min-w-0');
    expect(details.className).toContain('max-w-full');
    expect(screen.getByText(longBody).parentElement?.className).toContain(
      '[overflow-wrap:anywhere]',
    );
  });

  it('says "and is now retired" when hookStillActive is false', () => {
    render(ChatMessage, {
      props: {
        message: hookWakeMessage({
          rowMetadata: true,
          metadata: { ...hookWakeMetadata, hookStillActive: false },
        }),
      },
    });

    expect(screen.getByText('woke the agent and is now retired')).toBeTruthy();
  });

  it('says "and will continue to run" when hookStillActive is true', () => {
    render(ChatMessage, {
      props: {
        message: hookWakeMessage({
          rowMetadata: true,
          metadata: { ...hookWakeMetadata, hookStillActive: true },
        }),
      },
    });

    expect(screen.getByText('woke the agent and will continue to run')).toBeTruthy();
  });

  it('falls back to the plain "woke the agent" chip when hookStillActive is absent', () => {
    render(ChatMessage, {
      props: { message: hookWakeMessage({ rowMetadata: true }) },
    });

    expect(screen.getByText('woke the agent')).toBeTruthy();
  });

  it('shows the retired suffix for evicted wakes without needing hookStillActive', async () => {
    render(ChatMessage, {
      props: {
        message: hookWakeMessage({
          rowMetadata: true,
          metadata: { ...hookWakeMetadata, reason: 'evicted' },
          text:
            '[Background hook "ci-watch"] Hook failed\n\n' +
            '[This hook will not run again. Schedule a new hook via ' +
            'ws.hook.schedule if the condition is still worth watching.]',
        }),
      },
    });

    expect(screen.getByText('woke the agent and is now retired')).toBeTruthy();
    await expandAutomatedWake();
    expect(screen.queryByText(/\[This hook/)).toBeNull();
  });
});

describe('ChatMessage PR-monitor wake attribution', () => {
  beforeEach(() => {
    handleLinkMock.mockClear();
  });

  const prMonitorWakeMetadata = {
    type: 'pr_monitor_wake',
    monitorId: 'mon-1',
    repo: 'intent-hq/monorepo',
    prNumber: 42,
    reason: 'checks_failed',
  };

  function prMonitorWakeMessage(opts: {
    rowMetadata?: boolean;
    blockMetadata?: boolean;
    metadata?: Record<string, unknown>;
  }): AgentMessage {
    const metadata = opts.metadata ?? prMonitorWakeMetadata;
    return {
      id: 'msg-1',
      role: 'user',
      contentBlocks: [
        {
          type: 'text',
          text: '[PR monitor intent-hq/monorepo#42] Checks failed',
          ...(opts.blockMetadata ? { messageMetadata: metadata } : {}),
        },
      ],
      timestamp: new Date('2026-01-01T12:00:00Z'),
      ...(opts.rowMetadata ? { metadata } : {}),
    };
  }

  it('renders the PR wake card with the chip and strips the prefix when expanded', async () => {
    render(ChatMessage, { props: { message: prMonitorWakeMessage({ rowMetadata: true }) } });

    const header = screen.getByTestId('automated-wake-header');
    expect(header).toBeTruthy();
    // Workspace repo unknown → owner/repo #N chip
    const chip = screen.getByTestId('pr-monitor-wake-chip');
    expect(chip.textContent?.trim()).toBe('intent-hq/monorepo #42');
    expect(screen.getByTestId('wake-status').textContent?.trim()).toBe('woke the agent');
    expect(screen.getByText('woke the agent')).toBeTruthy();
    await expandAutomatedWake();
    expect(screen.getByText('Checks failed')).toBeTruthy();
    expect(screen.queryByText(/\[PR monitor/)).toBeNull();
  });

  it('detects PR wake from block-level messageMetadata', async () => {
    render(ChatMessage, { props: { message: prMonitorWakeMessage({ blockMetadata: true }) } });

    expect(screen.getByTestId('automated-wake-header')).toBeTruthy();
    await expandAutomatedWake();
    expect(screen.getByText('Checks failed')).toBeTruthy();
    expect(screen.queryByText(/\[PR monitor/)).toBeNull();
  });

  it('labels a same-owner, different-repo PR with the repo name only', () => {
    render(ChatMessageRouteContextHarness, {
      props: {
        workspaceId: WorkspaceId('ws-1'),
        message: prMonitorWakeMessage({
          rowMetadata: true,
          metadata: { ...prMonitorWakeMetadata, repo: 'intent-hq/intentd' },
        }),
        workspace: {
          id: 'ws-1',
          repositoryOwner: 'intent-hq',
          repositoryName: 'monorepo',
        } as any,
      },
    });

    expect(screen.getByTestId('pr-monitor-wake-chip').textContent?.trim()).toBe('intentd #42');
  });

  it('labels a different-owner PR with owner/repo', () => {
    render(ChatMessage, {
      props: {
        message: prMonitorWakeMessage({
          rowMetadata: true,
          metadata: { ...prMonitorWakeMetadata, repo: 'other/lib' },
        }),
        workspace: {
          id: 'ws-1',
          repositoryOwner: 'intent-hq',
          repositoryName: 'monorepo',
        } as any,
      },
    });

    expect(screen.getByTestId('pr-monitor-wake-chip').textContent?.trim()).toBe('other/lib #42');
  });

  it('opens the PR externally on chip click (metadata url preferred)', async () => {
    render(ChatMessage, {
      props: {
        message: prMonitorWakeMessage({
          rowMetadata: true,
          metadata: { ...prMonitorWakeMetadata, url: 'https://github.example/pr/42' },
        }),
      },
    });

    await fireEvent.click(screen.getByTestId('pr-monitor-wake-chip'));

    expect(handleLinkMock).toHaveBeenCalledTimes(1);
    expect(handleLinkMock.mock.calls[0][0]).toBe('https://github.example/pr/42');
    expect(handleLinkMock.mock.calls[0][1]).toMatchObject({ forceExternal: true });
    // Chip click stays sibling to the disclosure — it never toggles the card.
    expect(screen.getByTestId('automated-wake-toggle').getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('automated-wake-details')).toBeNull();
  });

  it('toggles the disclosure from the header bar without opening the PR', async () => {
    render(ChatMessage, { props: { message: prMonitorWakeMessage({ rowMetadata: true }) } });

    const toggle = screen.getByTestId('automated-wake-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    await fireEvent.click(screen.getByTestId('automated-wake-header'));
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Checks failed')).toBeTruthy();

    await fireEvent.click(screen.getByTestId('wake-status'));
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('automated-wake-details')).toBeNull();
    expect(handleLinkMock).not.toHaveBeenCalled();
  });

  it('falls back to the GitHub PR URL when metadata has no url', async () => {
    render(ChatMessage, { props: { message: prMonitorWakeMessage({ rowMetadata: true }) } });

    await fireEvent.click(screen.getByTestId('pr-monitor-wake-chip'));

    expect(handleLinkMock).toHaveBeenCalledTimes(1);
    expect(handleLinkMock.mock.calls[0][0]).toBe('https://github.com/intent-hq/monorepo/pull/42');
  });

  it('uses the protocol legacy PR prefix when metadata is absent', async () => {
    render(ChatMessage, { props: { message: prMonitorWakeMessage({}) } });

    expect(screen.getByTestId('automated-wake-header')).toBeTruthy();
    await expandAutomatedWake();
    expect(screen.getByText('Checks failed')).toBeTruthy();
    expect(screen.queryByText(/\[PR monitor/)).toBeNull();
  });

  it('falls back to the protocol prefix when row metadata is malformed', () => {
    render(ChatMessage, {
      props: {
        message: prMonitorWakeMessage({
          rowMetadata: true,
          metadata: { type: 'pr_monitor_wake', monitorId: 'mon-1', repo: 'intent-hq/monorepo' },
        }),
      },
    });

    expect(screen.getByTestId('automated-wake-header')).toBeTruthy();
  });

  it('does not enter edit mode when clicking a PR wake message body', async () => {
    const onEditSubmit = vi.fn();
    render(ChatMessage, {
      props: { message: prMonitorWakeMessage({ rowMetadata: true }), onEditSubmit },
    });

    await expandAutomatedWake();
    await fireEvent.click(screen.getByText('Checks failed'));

    expect(screen.getByText('Checks failed')).toBeTruthy();
    expect(screen.getByTestId('automated-wake-header')).toBeTruthy();
  });
});

describe('ChatMessage historical host-member sender', () => {
  it('keeps member provenance without a role suffix and preserves stored bytes', () => {
    const header =
      'Message from @same (Same Person), a host member (principal person-1; gitlab@gitlab.example:8443 user 42) — not the workspace owner.';
    const message: AgentMessage = {
      ...userTextMessage(`${header}\n\nmember body`),
      author: {
        principalId: 'person-1',
        login: 'same',
        displayName: 'Same Person',
        avatarUrl: null,
        identity: { provider: 'gitlab', host: 'gitlab.example:8443', externalUserId: '42' },
      },
    };
    const before = JSON.stringify(message);
    render(ChatMessage, {
      props: {
        message,
        workspace: createMockWorkspace({ ownerPrincipalId: 'owner', memberCount: 1 }),
      },
    });
    const chip = screen.getByTestId('user-message-author');
    expect(chip.getAttribute('data-sender-role')).toBe('member');
    expect(chip.getAttribute('aria-label')).not.toContain('Host member');
    expect(chip.getAttribute('aria-label')).toContain('Same Person · @same');
    expect(chip.getAttribute('aria-label')).not.toContain('42');
    expect(screen.queryByTestId('user-message-author-role')).toBeNull();
    expect(screen.getByText('member body')).toBeTruthy();
    expect(screen.queryByText(header, { exact: false })).toBeNull();
    expect(JSON.stringify(message)).toBe(before);
  });
});

describe('ChatMessage script monitor wake attribution', () => {
  it.each(['finished', 'ttl-expired', 'output-match', 'line-count'])(
    'attributes %s to the monitor and renders untrusted content without links or controls',
    async (reason) => {
      const matchedLine = '<img src=x onerror=alert(1)> https://example.com @agent';
      const metadata = {
        type: 'script_monitor_wake',
        source: 'system',
        monitorId: 'monitor-script',
        workspaceId: 'ws-script',
        agentId: 'agent-script',
        scriptId: 'checks',
        runId: 'run-old',
        scriptName: 'Checks',
        mode: 'command',
        reason,
        expiresAt: '2026-10-02T10:10:00Z',
        settledAt: '2026-10-02T10:01:00Z',
        ...(reason === 'output-match' ? { trigger: { observedLineCount: 3, matchedLine } } : {}),
      };
      const onEditSubmit = vi.fn();
      const { container } = render(ChatMessage, {
        props: {
          message: {
            id: 'msg-script',
            role: 'user',
            timestamp: new Date('2026-10-02T10:01:00Z'),
            metadata,
            contentBlocks: [{ type: 'text', text: `Monitoring ended. ${matchedLine}` }],
          },
          onEditSubmit,
        },
      });
      expect(screen.getByTestId('automated-wake-header').getAttribute('data-wake-kind')).toBe(
        'script',
      );
      await expandAutomatedWake();
      const body = screen.getByTestId('automated-wake-details');
      expect(body.textContent).toContain(matchedLine);
      expect(body.querySelector('a, img')).toBeNull();
      await fireEvent.click(body);
      expect(container.querySelector('textarea')).toBeNull();
      expect(onEditSubmit).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['the backend run', {}, undefined],
    ["a remote agent's run", { remoteAgentId: 'agent-mac', nodeId: 'mac' }, 'agent-mac'],
  ])('opens %s from the script name', async (_label, remote, remoteAgentId) => {
    openMonitoredScriptMock.mockReset();
    render(ChatMessage, {
      props: {
        message: {
          id: 'msg-script-open',
          role: 'user',
          timestamp: new Date('2026-10-02T10:01:00Z'),
          metadata: {
            type: 'script_monitor_wake',
            source: 'system',
            monitorId: 'monitor-script',
            workspaceId: 'ws-script',
            scriptId: 'checks',
            runId: 'run-1',
            scriptName: 'Checks',
            reason: 'finished',
            ...remote,
          },
          contentBlocks: [{ type: 'text', text: 'Script "Checks" finished' }],
        },
      },
    });
    await fireEvent.click(screen.getByTestId('script-monitor-wake-open'));
    expect(openMonitoredScriptMock).toHaveBeenCalledWith(
      'ws-script',
      'checks',
      'Checks',
      'pane',
      remoteAgentId,
    );
    expect(screen.queryByTestId('automated-wake-details')).toBeNull();
  });

  it.each([
    ['Show in a panel', 'pane'],
    ['Show in bottom bar', 'bottom'],
  ])("opens a remote agent's run from the card menu: %s", async (item, placement) => {
    openMonitoredScriptMock.mockReset();
    render(ChatMessage, {
      props: {
        message: {
          id: 'msg-script-menu',
          role: 'user',
          timestamp: new Date('2026-10-02T10:01:00Z'),
          metadata: {
            type: 'script_monitor_wake',
            source: 'system',
            monitorId: 'monitor-script',
            workspaceId: 'ws-script',
            scriptId: 'checks',
            runId: 'run-1',
            scriptName: 'Checks',
            reason: 'finished',
            remoteAgentId: 'agent-mac',
            nodeId: 'mac',
          },
          contentBlocks: [{ type: 'text', text: 'Script "Checks" finished' }],
        },
      },
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Actions for Checks' }));
    await fireEvent.click(await screen.findByRole('menuitem', { name: item }));
    expect(openMonitoredScriptMock).toHaveBeenCalledWith(
      'ws-script',
      'checks',
      'Checks',
      placement,
      'agent-mac',
    );
    expect(screen.queryByTestId('automated-wake-details')).toBeNull();
  });
});

// Backend38c1aa82 actual ACP prompts and stored typed wakes, including retained history.
describe('actual GitLab polling wake messages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    agentSelectorHarness.reset();
  });
  for (const fixture of pollingProducer.fixtures) {
    for (const [index, wake] of fixture.wakes.entries()) {
      it.each([false, true])(`${fixture.terminal} wake ${index}, retained=%s`, async (retained) => {
        const message: AgentMessage = {
          id: 'actual-producer-wake',
          role: 'user',
          timestamp: new Date(),
          contentBlocks: structuredClone(wake.content) as AgentMessage['contentBlocks'],
          ...(retained ? {} : { metadata: wake.metadata }),
        };
        const stored = structuredClone(message);
        render(ChatMessage, { props: { message } });
        const toggle = screen.getByTestId('automated-wake-toggle');
        await fireEvent.click(toggle);
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        const body = screen.getByTestId('automated-wake-details').textContent;
        expect(body).not.toContain('[MR monitor ');
        expect(body).toContain(wake.content[0].text.replace(/^\[MR monitor [^\]]+\]\s*/, ''));
        expect(screen.getByTestId('pr-monitor-wake-chip').getAttribute('aria-label')).toContain(
          'gitlab.test/forge',
        );
        await fireEvent.click(screen.getByTestId('pr-monitor-wake-chip'));
        expect(handleLinkMock).toHaveBeenCalledWith(
          wake.metadata.url,
          expect.objectContaining({ forceExternal: true }),
        );
        expect(message).toEqual(stored);
      });
    }
  }
});

describe('ChatMessage pending own-send sender row', () => {
  // A pending (display-only) row of the viewer's own send carries neither the
  // daemon's `author` projection nor its sender preamble, so without a
  // prediction its author row pops in when the confirmed row replaces it.
  const self = {
    principalId: 'principal-guest',
    login: 'octocat',
    displayName: 'The Octocat',
    avatarUrl: 'https://avatars.example/octocat.png',
  };
  const workspace = () =>
    createMockWorkspace({
      memberCount: 2,
      myRole: 'collaborator',
      ownerPrincipalId: 'principal-owner',
    });
  const confirmedGuestRow = (): AgentMessage => ({
    ...userMessage(
      { fromPrincipalId: self.principalId },
      'Message from @octocat (The Octocat), a collaborator (guest) of this workspace — not the workspace owner.\n\nhello team',
    ),
    author: self,
  });
  const pendingRow = (): AgentMessage => userTextMessage('hello team');
  const prediction = () =>
    predictOwnSenderAttribution({
      hostRole: 'guest',
      principal: {
        id: self.principalId,
        login: self.login,
        displayName: self.displayName,
        avatarUrl: self.avatarUrl,
      },
      workspace: workspace(),
    });
  const chipSnapshot = () => {
    const chip = screen.getByTestId('user-message-author');
    return {
      principalId: chip.getAttribute('data-principal-id'),
      senderRole: chip.getAttribute('data-sender-role'),
      ariaLabel: chip.getAttribute('aria-label'),
      name: screen.getByTestId('user-message-author-name').textContent,
      role: screen.queryByTestId('user-message-author-role')?.textContent ?? null,
      avatar: (screen.getByTestId('user-message-author-avatar') as HTMLImageElement).src,
    };
  };

  it('renders the same author row on the pending row as on its confirmed row', () => {
    const confirmed = render(ChatMessage, {
      props: {
        message: confirmedGuestRow(),
        workspace: workspace(),
        ownPrincipalId: self.principalId,
      },
    });
    const expected = chipSnapshot();
    expect(screen.getByText('hello team')).toBeTruthy();
    confirmed.unmount();

    render(ChatMessage, {
      props: {
        message: pendingRow(),
        workspace: workspace(),
        ownPrincipalId: self.principalId,
        pendingSender: prediction(),
      },
    });
    expect(chipSnapshot()).toEqual(expected);
    expect(screen.getByText('hello team')).toBeTruthy();
  });

  it('renders no author row on a pending row without a prediction', () => {
    render(ChatMessage, {
      props: { message: pendingRow(), workspace: workspace(), ownPrincipalId: self.principalId },
    });
    expect(screen.queryByTestId('user-message-author')).toBeNull();
  });

  it('keeps the agent sender header, not the prediction, on agent-to-agent rows', () => {
    render(ChatMessage, {
      props: {
        message: userMessage({
          type: 'agent_message',
          fromAgentId: 'a-1',
          fromAgentName: 'Sender',
        }),
        workspace: workspace(),
        ownPrincipalId: self.principalId,
        pendingSender: prediction(),
      },
    });
    expect(screen.getByTestId('agent-message-attribution')).toBeTruthy();
    expect(screen.queryByTestId('user-message-author')).toBeNull();
  });

  it("does not attribute the owner's own pending row", () => {
    render(ChatMessage, {
      props: {
        message: { ...pendingRow(), author: { ...self, principalId: 'principal-owner' } },
        workspace: workspace(),
        ownPrincipalId: 'principal-owner',
        pendingSender: predictOwnSenderAttribution({
          hostRole: 'owner',
          principal: { id: 'principal-owner', login: 'owner', displayName: null, avatarUrl: null },
          workspace: workspace(),
        }),
      },
    });
    expect(screen.queryByTestId('user-message-author')).toBeNull();
  });
});
