// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockProcessMarkdownToHTML = vi.hoisted(() =>
  vi.fn(async (content: string) => `<p>${content}</p>`),
);

vi.mock('$lib/utils/markdown-processor', () => ({
  processMarkdownToHTML: mockProcessMarkdownToHTML,
  processHTMLToMarkdown: vi.fn(() => ''),
}));

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');

  return createAppStoreMockModule({
    state: () => ({}),
  });
});

vi.mock('$store/renderer/slices/comments/comments-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/comments/comments-selectors')>()),
  selectCommentById: { select: vi.fn(() => null) },
}));

import { cleanup, render, fireEvent, waitFor } from '@testing-library/svelte';
import UnifiedCommentThread from '../UnifiedCommentThread.svelte';
import ResponsiveCommentThread from '../ResponsiveCommentThread.svelte';
import TooltipWrapper from './TooltipWrapper.svelte';

describe('UnifiedCommentThread', () => {
  const mockComment = {
    id: 'comment-1',
    author: 'Test User',
    content: 'This is a test comment',
    createdAt: new Date().toISOString(),
    status: 'open',
    type: 'comment',
  };

  const mockReplies = [
    {
      id: 'reply-1',
      author: 'Reply User',
      content: 'This is a reply',
      createdAt: new Date().toISOString(),
      status: 'open',
      type: 'comment',
    },
  ];

  afterEach(() => {
    // Clean up DOM after each test
    if (typeof document !== 'undefined') {
      document.body.innerHTML = '';
    }
    vi.clearAllTimers();
    mockProcessMarkdownToHTML.mockClear();
  });

  it('passes the workspace to markdown conversion for comments and replies', async () => {
    render(UnifiedCommentThread, {
      props: {
        comment: mockComment,
        replies: mockReplies,
        workspace: { id: 'workspace-1' } as any,
      },
    });

    await waitFor(() => {
      expect(mockProcessMarkdownToHTML).toHaveBeenCalledWith(mockComment.content, {
        allowEmpty: true,
        workspaceId: 'workspace-1',
        workspaceFileVersion: expect.any(String),
      });
      expect(mockProcessMarkdownToHTML).toHaveBeenCalledWith(mockReplies[0].content, {
        allowEmpty: true,
        workspaceId: 'workspace-1',
        workspaceFileVersion: expect.any(String),
      });
    });
  });

  it('renders in collapsed state', () => {
    const { container } = render(TooltipWrapper, {
      props: {
        component: UnifiedCommentThread,
        props: {
          comment: mockComment,
          replies: [],
          isCollapsed: true,
        },
      },
    });

    // Outer container exists
    const outer = container.querySelector('.flex.flex-col.bg-background.rounded');
    expect(outer).toBeTruthy();

    // Should show truncated text
    const textElement = container.querySelector('.line-clamp-2');
    expect(textElement).toBeTruthy();
  });

  it('renders in expanded state', () => {
    const { container } = render(TooltipWrapper, {
      props: {
        component: UnifiedCommentThread,
        props: {
          comment: mockComment,
          replies: [],
          isCollapsed: false,
        },
      },
    });

    // Should show full thread view
    const threadContainer = container.querySelector('.flex.flex-col.bg-background.rounded');
    expect(threadContainer).toBeTruthy();

    // Should have reply input area
    const replyArea = container.querySelector('.px-3.py-1\\.5.border-t.border-border');
    expect(replyArea).toBeTruthy();
  });

  it('renders the reply composer avatar as the user, not the hardcoded agent "A"', () => {
    const { container } = render(TooltipWrapper, {
      props: {
        component: UnifiedCommentThread,
        props: {
          comment: mockComment,
          replies: [],
          isCollapsed: false,
        },
      },
    });

    const replyArea = container.querySelector('.px-3.py-1\\.5.border-t.border-border');
    expect(replyArea).toBeTruthy();

    const composerAvatar = replyArea?.querySelector('div[aria-hidden="true"]');
    expect(composerAvatar).toBeTruthy();
    expect(composerAvatar?.textContent?.trim()).toBe('U');
  });

  it('shows replies count in collapsed state', () => {
    const { getByText } = render(UnifiedCommentThread, {
      props: {
        comment: mockComment,
        replies: mockReplies,
        isCollapsed: true,
      },
    });

    // Should show reply count
    expect(getByText('Show 1 reply')).toBeTruthy();
  });

  it('shows replies in expanded state', () => {
    const { getByText } = render(TooltipWrapper, {
      props: {
        component: UnifiedCommentThread,
        props: {
          comment: mockComment,
          replies: mockReplies,
          isCollapsed: false,
        },
      },
    });

    // Should show reply content
    expect(getByText('Reply User')).toBeTruthy();
  });

  it('retains the reply draft when the async send is rejected', async () => {
    const onReply = vi.fn(async () => false);
    const onReplyValueChange = vi.fn();
    const { getByRole } = render(TooltipWrapper, {
      props: {
        component: UnifiedCommentThread,
        props: {
          comment: mockComment,
          replies: [],
          isCollapsed: false,
          replyValue: 'draft reply',
          onReply,
          onReplyValueChange,
        },
      },
    });

    await fireEvent.click(getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(onReply).toHaveBeenCalledWith('draft reply'));
    expect(onReplyValueChange).not.toHaveBeenCalledWith('');
  });

  it('prevents duplicate reply submission until the pending send settles', async () => {
    let resolveReply!: (accepted: boolean) => void;
    const onReply = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveReply = resolve;
        }),
    );
    const onReplyValueChange = vi.fn();
    const { getByRole } = render(UnifiedCommentThread, {
      props: {
        comment: mockComment,
        replies: [],
        isCollapsed: false,
        replyValue: 'draft reply',
        onReply,
        onReplyValueChange,
      },
    });

    const send = getByRole('button', { name: 'Send' });
    await fireEvent.click(send);
    await fireEvent.click(send);
    expect(onReply).toHaveBeenCalledExactlyOnceWith('draft reply');

    resolveReply(true);
    await waitFor(() => expect(onReplyValueChange).toHaveBeenLastCalledWith(''));
  });

  it('calls onShow when clicking show replies in collapsed state', async () => {
    const onShow = vi.fn();
    const { getByText } = render(TooltipWrapper, {
      props: {
        component: UnifiedCommentThread,
        props: {
          comment: mockComment,
          replies: mockReplies,
          isCollapsed: true,
          onShow,
        },
      },
    });

    const showButton = getByText('Show 1 reply');
    await fireEvent.click(showButton);

    expect(onShow).toHaveBeenCalled();
  });

  it('closes without reactivating its clickable ancestor and preserves other comment clicks', async () => {
    const onClose = vi.fn();
    const onResolve = vi.fn();
    const onAncestorClick = vi.fn();
    const ancestor = document.createElement('div');
    const target = document.createElement('div');
    ancestor.append(target);
    document.body.append(ancestor);
    ancestor.addEventListener('click', onAncestorClick);
    const { getByRole, findByText } = render(TooltipWrapper, {
      target,
      props: {
        component: UnifiedCommentThread,
        props: {
          comment: mockComment,
          replies: [],
          isCollapsed: false,
          onClose,
          onResolve,
        },
      },
    });

    await fireEvent.click(await findByText(mockComment.content));
    expect(onAncestorClick).toHaveBeenCalledTimes(1);
    onAncestorClick.mockClear();

    await fireEvent.click(getByRole('button', { name: 'Collapse' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onAncestorClick).not.toHaveBeenCalled();

    await fireEvent.click(getByRole('button', { name: 'Resolve' }));
    expect(onResolve).toHaveBeenCalledTimes(1);
    expect(onAncestorClick).toHaveBeenCalledTimes(1);
  });

  it('transitions smoothly between collapsed and expanded states', async () => {
    const { container, rerender } = render(TooltipWrapper, {
      props: {
        component: UnifiedCommentThread,
        props: {
          comment: mockComment,
          replies: mockReplies,
          isCollapsed: true,
        },
      },
    });

    // Initially collapsed
    let lineClamp = container.querySelector('.line-clamp-2');
    expect(lineClamp).toBeTruthy();

    // Change to expanded
    await rerender({
      component: UnifiedCommentThread,
      props: {
        comment: mockComment,
        replies: mockReplies,
        isCollapsed: false,
      },
    });

    // Should now be expanded
    const threadContainer = container.querySelector('.flex.flex-col.bg-background.rounded');
    expect(threadContainer).toBeTruthy();

    // Change back to collapsed
    await rerender({
      component: UnifiedCommentThread,
      props: {
        comment: mockComment,
        replies: mockReplies,
        isCollapsed: true,
      },
    });

    // Should be collapsed again
    lineClamp = container.querySelector('.line-clamp-2');
    expect(lineClamp).toBeTruthy();
  });
});

describe('qualified comment author presentation', () => {
  let previousResizeObserver: PropertyDescriptor | undefined;
  const observers = new Set<AttributionResizeObserver>();

  // Follow the local observer fixtures used by ScrollArea and panel ownership tests.
  // These cases select a display mode explicitly; no resize geometry is synthesized.
  class AttributionResizeObserver {
    readonly targets = new Set<Element>();

    constructor() {
      observers.add(this);
    }

    observe(target: Element) {
      this.targets.add(target);
    }

    unobserve(target: Element) {
      this.targets.delete(target);
    }

    disconnect() {
      this.targets.clear();
      observers.delete(this);
    }
  }

  beforeEach(() => {
    previousResizeObserver = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      writable: true,
      value: AttributionResizeObserver,
    });
  });

  afterEach(() => {
    try {
      cleanup();
    } finally {
      for (const observer of observers) observer.disconnect();
      if (previousResizeObserver) {
        Object.defineProperty(globalThis, 'ResizeObserver', previousResizeObserver);
      } else {
        Reflect.deleteProperty(globalThis, 'ResizeObserver');
      }
    }
  });

  it.each(['full', 'compact', 'icon'] as const)(
    'distinguishes identical labels in %s mode without requiring a local principal',
    async (displayMode) => {
      const people = [
        { provider: 'github', host: 'github.com', externalUserId: '42' },
        { provider: 'gitlab', host: 'gitlab.com', externalUserId: '42' },
        { provider: 'gitlab', host: 'other.example', externalUserId: '42' },
        { provider: 'gitlab', host: 'other.example', externalUserId: '43' },
      ];
      const labels: string[] = [];
      for (const [index, authorIdentity] of people.entries()) {
        const comment = {
          id: `c-${index}`,
          author: 'same',
          authorType: 'user',
          authorIdentity,
          content: 'body',
          type: 'comment',
          createdAt: '2026-01-01T00:00:00Z',
        };
        const view = render(TooltipWrapper, {
          props: {
            component: ResponsiveCommentThread,
            props: { comment, displayMode, workspace: { id: 'ws' } },
          },
        });
        await waitFor(() =>
          expect(view.container.querySelector('[data-comment-author]')).not.toBeNull(),
        );
        const label =
          view.container.querySelector('[data-comment-author]')?.getAttribute('aria-label') ?? '';
        expect(label).toContain('same');
        expect(label).toContain(authorIdentity.host);
        expect(label).toContain(authorIdentity.externalUserId);
        labels.push(label);
        view.unmount();
      }
      expect(new Set(labels).size).toBe(4);
    },
  );
});
