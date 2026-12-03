import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
const navigation = vi.hoisted(() => vi.fn());
vi.mock('../discussion-reference-navigation', () => ({ openDiscussionReference: navigation }));
import DiscussionMessageView from './DiscussionMessageView.svelte';
import type { DiscussionMessage } from '$shared/types/workspace-discussion';
const author = { principalId: 'person', displayName: 'Alex', login: 'alex', avatarUrl: null };
const original = { id: 'original', body: 'First line\nLater detail', author };
const message: DiscussionMessage = {
  id: 'reply',
  workspaceId: 'ws',
  sequence: 2,
  body: 'Reply text',
  author,
  createdAt: '2026-10-20T12:00:00Z',
  replyTo: original,
};
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
describe('discussion message presentation', () => {
  it('opens the immutable author identity from both its avatar and name', async () => {
    render(DiscussionMessageView, {
      workspaceId: 'ws',
      sourcePanelId: 'pane',
      message: {
        ...message,
        author: { ...author, principalId: null, agentId: 'agent-1' },
      },
    });
    const controls = screen.getAllByRole('button', { name: 'Open agent Alex' });
    expect(controls).toHaveLength(2);
    for (const control of controls) {
      navigation.mockClear();
      await fireEvent.click(control);
      expect(navigation).toHaveBeenCalledExactlyOnceWith(
        { kind: 'agent', label: 'Alex', url: 'intent://local/ws/agent/agent-1' },
        'ws',
        'pane',
        expect.any(MouseEvent),
      );
    }
  });

  it('does not navigate an author without a workspace destination', async () => {
    render(DiscussionMessageView, {
      message: {
        ...message,
        author: { ...author, principalId: null, agentId: 'agent-1' },
      },
    });
    for (const control of screen.getAllByRole('button', { name: 'Open agent Alex' })) {
      expect(control.hasAttribute('disabled')).toBe(true);
      await fireEvent.click(control);
    }
    expect(navigation).not.toHaveBeenCalled();
  });

  it('keeps human authors noninteractive', () => {
    render(DiscussionMessageView, { message, workspaceId: 'ws' });
    expect(screen.queryByRole('button', { name: 'Open agent Alex' })).toBeNull();
  });

  it('keeps cached expanded reactions read-only after reconnecting to a legacy daemon', async () => {
    const onReaction = vi.fn();
    render(DiscussionMessageView, {
      message,
      onReaction,
      reactions: [{ emoji: '👀', count: 2, reacted: true }],
    });
    const chip = screen.getByRole('button', { name: '👀, 2 reactions' });
    expect(chip.getAttribute('aria-disabled')).toBe('true');
    await fireEvent.click(chip);
    expect(onReaction).not.toHaveBeenCalled();
  });

  it('navigates the one-line reply reference above the author and outside the bubble', async () => {
    const onReplyNavigate = vi.fn();
    const { container } = render(DiscussionMessageView, { message, onReplyNavigate });
    const reply = screen.getByRole('button', { name: 'Jump to message from Alex' });
    expect(reply.textContent).toContain('First line');
    expect(reply.textContent).not.toContain('Later detail');
    expect(reply.closest('[data-discussion-bubble]')).toBeNull();
    expect(container.querySelector('blockquote')).toBeNull();
    expect(
      reply.compareDocumentPosition(container.querySelector('time')!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await fireEvent.click(reply);
    expect(onReplyNavigate).toHaveBeenCalledExactlyOnceWith('original');
  });
  it('keeps reply references for continuation rows without another author or avatar', () => {
    const { container } = render(DiscussionMessageView, {
      message,
      continuation: true,
      replySelected: true,
    });
    expect(container.querySelector('time')).toBeNull();
    expect(container.querySelector('[data-discussion-reply-to="original"]')).toBeTruthy();
    expect(container.querySelector('[data-discussion-reply-selected]')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Jump to message from Alex' }).hasAttribute('disabled'),
    ).toBe(true);
  });
  it('renders immutable selected mentions inline without a duplicate recipient row', () => {
    const { container } = render(DiscussionMessageView, {
      message: {
        ...message,
        body: '@Old name please review; plain @Other',
        recipientAgentIds: ['agent-1'],
      },
      agentMentions: [{ agentId: 'agent-1', name: 'Old name', start: 0, end: 9 }],
    });
    expect(container.querySelector('[data-discussion-agent-mention="agent-1"]')?.textContent).toBe(
      '@Old name',
    );
    expect(container.querySelectorAll('[data-discussion-agent-mention]')).toHaveLength(1);
    expect(container.querySelector('[data-discussion-agent-targets]')).toBeNull();
  });
  it('shows a renamed agent by its current name and opens it by ID from a human message', async () => {
    const { container } = render(DiscussionMessageView, {
      workspaceId: 'ws',
      sourcePanelId: 'pane',
      message: {
        ...message,
        body: '@Agent d4e317 tell us about this codebase',
        recipientAgentIds: ['agent-1'],
      },
      agentMentions: [{ agentId: 'agent-1', name: 'Agent d4e317', start: 0, end: 13 }],
      agentNames: { 'agent-1': 'Codebase guide' },
    });
    const chip = screen.getByRole('button', { name: '@Codebase guide' });
    expect(chip.getAttribute('data-discussion-agent-mention')).toBe('agent-1');
    expect(container.textContent).not.toContain('Agent d4e317');
    await fireEvent.click(chip);
    expect(navigation).toHaveBeenCalledExactlyOnceWith(
      {
        kind: 'agent',
        label: 'Codebase guide',
        url: 'intent://local/ws/agent/agent-1',
        agentId: 'agent-1',
      },
      'ws',
      'pane',
      expect.any(MouseEvent),
    );
  });
  it('relabels renamed agent authors and mentions in the reply preview', () => {
    render(DiscussionMessageView, {
      workspaceId: 'ws',
      message: {
        ...message,
        author: { ...author, principalId: null, agentId: 'agent-1', displayName: 'Agent d4e317' },
        replyTo: {
          ...original,
          author: { ...author, principalId: null, agentId: 'agent-2', displayName: 'Old helper' },
          body: 'Ask @Agent d4e317 about it',
        },
      },
      replyAgentMentions: [{ agentId: 'agent-1', name: 'Agent d4e317', start: 4, end: 17 }],
      agentNames: { 'agent-1': 'Codebase guide', 'agent-2': 'Helper' },
    });
    expect(screen.getAllByRole('button', { name: 'Open agent Codebase guide' })).toHaveLength(2);
    const reply = screen.getByRole('button', { name: 'Jump to message from Helper' });
    expect(reply.textContent).toContain('Ask @Codebase guide about it');
  });
  it('uses safe read-only markdown for agents and keeps navigable references in the same bubble', async () => {
    const { container } = render(DiscussionMessageView, {
      workspaceId: 'ws',
      sourcePanelId: 'pane',
      message: {
        ...message,
        author: { ...author, principalId: null, agentId: 'agent-1' },
        body: 'Summary\n\n- Check `createInviteLink`.\n- Keep the empty state.\n\n[file](intent://local/ws/file/src/main.ts)\n\n<script>alert(1)</script>\n[unsafe](javascript:alert(1))',
      },
    });
    await waitFor(() => expect(container.querySelectorAll('li')).toHaveLength(2));
    expect(container.querySelector('code')?.textContent).toBe('createInviteLink');
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
    const reference = screen.getByRole('button', { name: 'file' });
    expect(reference.closest('[data-discussion-bubble="agent"]')).toBeTruthy();
    expect(container.querySelector('[data-discussion-agent-author]')).toBeTruthy();
    await fireEvent.click(reference);
    expect(navigation).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'file', url: 'intent://local/ws/file/src/main.ts' }),
      'ws',
      'pane',
      expect.any(MouseEvent),
    );
  });
  it('keeps human text literal and reference-like code unlinked', () => {
    const { container } = render(DiscussionMessageView, {
      workspaceId: 'ws',
      message: {
        ...message,
        body: '<img src=x onerror=alert(1)> **plain** `[source](intent://local/ws/file/src/main.ts)`',
      },
    });
    expect(container.querySelector('[data-discussion-bubble]')?.textContent).toContain('**plain**');
    expect(container.querySelector('img')).toBeNull();
    expect(screen.queryByRole('button', { name: 'source' })).toBeNull();
  });
  it('routes saved agent mentions in markdown and rejects references to another workspace', async () => {
    const { container } = render(DiscussionMessageView, {
      workspaceId: 'ws',
      sourcePanelId: 'pane',
      agentMentions: [{ agentId: 'agent-2', name: 'Reviewer', start: 0, end: 9 }],
      message: {
        ...message,
        author: { ...author, principalId: null, agentId: 'agent-1' },
        body: '@Reviewer please check. [Elsewhere](intent://local/other/agent/agent-3) [Mixed case](Intent://local/other/agent/agent-3)',
      },
    });
    const selected = await screen.findByRole('link', { name: '@Reviewer' });
    await fireEvent.click(selected);
    expect(navigation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ kind: 'agent', agentId: 'agent-2' }),
      'ws',
      'pane',
      expect.any(MouseEvent),
    );
    navigation.mockClear();
    const wrongWorkspace = container.querySelector('a[href="intent://local/other/agent/agent-3"]');
    expect(wrongWorkspace).toBeTruthy();
    expect(await fireEvent.click(wrongWorkspace!)).toBe(false);
    expect(await fireEvent.click(screen.getByRole('link', { name: 'Mixed case' }))).toBe(false);
    expect(navigation).not.toHaveBeenCalled();
  });
  it('routes same-workspace message chips and markdown links while blocking foreign-workspace and Assistant message links', async () => {
    const { container } = render(DiscussionMessageView, {
      workspaceId: 'ws',
      sourcePanelId: 'pane',
      message: {
        ...message,
        author: { ...author, principalId: null, agentId: 'agent-1' },
        body: [
          'See [Chip message](intent://local/ws/agent/agent-2/message/msg-chip),',
          '[Markdown long][1], [Markdown short][2],',
          '[Foreign message](intent://local/other/agent/agent-3/message/msg-other),',
          'and [Assistant message](intent://local/__chief__/agent/agent-4/message/msg-chief).',
          '',
          '[1]: intent://local/ws/agent/agent-2/message/msg-long',
          '[2]: intent://local/agent/agent-2/message/msg-short',
        ].join('\n'),
      },
    });

    const chip = screen.getByRole('button', { name: 'Chip message' });
    await fireEvent.click(chip);
    expect(navigation).toHaveBeenCalledExactlyOnceWith(
      {
        kind: 'message',
        label: 'Chip message',
        url: 'intent://local/ws/agent/agent-2/message/msg-chip',
        agentId: 'agent-2',
        messageId: 'msg-chip',
      },
      'ws',
      'pane',
      expect.any(MouseEvent),
    );

    navigation.mockClear();
    const longLink = await screen.findByRole('link', { name: 'Markdown long' });
    expect(await fireEvent.click(longLink)).toBe(false);
    expect(navigation).toHaveBeenCalledExactlyOnceWith(
      {
        kind: 'message',
        label: 'Markdown long',
        url: 'intent://local/ws/agent/agent-2/message/msg-long',
        agentId: 'agent-2',
        messageId: 'msg-long',
      },
      'ws',
      'pane',
      expect.any(MouseEvent),
    );

    navigation.mockClear();
    const shortLink = screen.getByRole('link', { name: 'Markdown short' });
    expect(await fireEvent.click(shortLink)).toBe(false);
    expect(navigation).toHaveBeenCalledExactlyOnceWith(
      {
        kind: 'message',
        label: 'Markdown short',
        url: 'intent://local/agent/agent-2/message/msg-short',
        agentId: 'agent-2',
        messageId: 'msg-short',
      },
      'ws',
      'pane',
      expect.any(MouseEvent),
    );

    navigation.mockClear();
    expect(screen.queryByRole('button', { name: 'Foreign message' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Assistant message' })).toBeNull();
    const foreignLink = container.querySelector(
      'a[href="intent://local/other/agent/agent-3/message/msg-other"]',
    );
    const chiefLink = container.querySelector(
      'a[href="intent://local/__chief__/agent/agent-4/message/msg-chief"]',
    );
    expect(foreignLink).toBeTruthy();
    expect(chiefLink).toBeTruthy();
    expect(await fireEvent.click(foreignLink!)).toBe(false);
    expect(await fireEvent.click(chiefLink!)).toBe(false);
    expect(navigation).not.toHaveBeenCalled();
  });
});
