/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('svelte-fa', async () => ({
  default: (await import('./mocks/SlotOnly.svelte')).default,
}));

vi.mock('../InlineAgentAvatar.svelte', async () => ({
  default: (await import('./mocks/MockInlineAgentAvatar.svelte')).default,
}));

import EventWakeupBanner from '../EventWakeupBanner.svelte';
import { store as appStore } from '$store/renderer/store';
import { openAgentTabRequested } from '$store/renderer/slices/app-layout/app-layout-slice';
import { bulkUpsertSessions } from '$store/renderer/slices/agent-session/agent-session-slice';
import type { AgentSession, Workspace } from '$shared/types';
import { agentAvatarGeometry } from '$features/agent/components/agent-avatar/avatar-size';
import * as intentLinkHandler from '$lib/utils/workspaces-link-handler';
import {
  SUBSCRIPTION_CARD_CONTAINMENT_CLASS,
  SUBSCRIPTION_CARD_SURFACE_CLASS,
  SUBSCRIPTION_DISCLOSURE_ROW_CLASS,
  EVENT_WAKEUP_IN_THREAD_SPACING_CLASS,
} from '../subscription-disclosure';

type Metadata = {
  type: 'event_notification';
  eventCount: number;
  eventTypes: string[];
  events?: Array<{
    type: string;
    data: Record<string, unknown>;
    timestamp: string;
    actor?: { type: 'user' | 'agent' | 'system'; name?: string; id?: string };
  }>;
};

const WORKSPACE = { id: 'ws-event-wakeup' } as Workspace;

beforeAll(() => appStore.init());

function renderBanner(
  metadata: Metadata,
  props: Partial<{
    embedded: boolean;
    integrated: boolean;
    compact: boolean;
    suppressTopGap: boolean;
    messageText: string;
    showAgentCards: boolean;
    workspace: Workspace;
  }> = {},
) {
  return render(EventWakeupBanner, {
    props: { metadata, asDivider: true, showAgentCards: false, ...props },
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('EventWakeupBanner details disclosure', () => {
  it('lays the wake-up avatars out on the shared standard stack geometry', () => {
    renderBanner(
      {
        type: 'event_notification',
        eventCount: 3,
        eventTypes: ['agent:idle'],
        events: Array.from({ length: 3 }, (_, index) => ({
          type: 'agent:idle',
          timestamp: `2026-08-12T12:0${index}:00.000Z`,
          data: { agentId: `agent-${index}`, agentName: `Agent ${index}` },
        })),
      },
      { showAgentCards: true, workspace: WORKSPACE },
    );

    const host = screen.getByTestId('event-wakeup-avatar-stack');
    const stack = host.querySelector<HTMLElement>('[data-agent-avatar-stack]');
    expect(stack?.getAttribute('data-avatar-variant')).toBe('standard');
    const { surface, overlap } = agentAvatarGeometry.standard;
    const items = [...host.querySelectorAll<HTMLElement>('[data-agent-avatar-stack-item]')];
    expect(items).toHaveLength(3);
    expect(items.map((item) => item.style.insetInlineStart)).toEqual(
      items.map((_, index) => `${index * (surface - overlap)}px`),
    );
    expect(
      items.map((item) => item.querySelector('[data-testid="event-agent-avatar"]')),
    ).not.toContain(null);
    for (const element of [host, ...host.querySelectorAll<HTMLElement>('*')]) {
      expect(element.className).not.toMatch(/-space-x-|translate-y-|top-\[/);
    }
  });

  it('renders the production inline avatar at the named standard variant', async () => {
    const { default: InlineAgentAvatar } = await vi.importActual<
      typeof import('../InlineAgentAvatar.svelte')
    >('../InlineAgentAvatar.svelte');
    const { container } = render(InlineAgentAvatar, {
      props: { agentId: 'agent-standard', agentName: 'Builder', workspace: WORKSPACE },
    });

    const surface = container.querySelector<HTMLElement>('[data-agent-avatar-with-state]');
    expect(surface?.getAttribute('data-avatar-variant')).toBe('standard');
    expect(surface?.style.width).toBe('');
    expect(surface?.style.height).toBe('');
    for (const element of container.querySelectorAll<HTMLElement>('*')) {
      expect(element.classList.contains('rounded-full')).toBe(false);
    }
  });

  it('uses the shared compact subscription card shell, header rhythm, and separator', async () => {
    renderBanner({
      type: 'event_notification',
      eventCount: 1,
      eventTypes: ['workspace:updated'],
    });

    const card = screen.getByTestId('event-wakeup-card');
    const summary = screen.getByTestId('event-wakeup-summary');
    for (const token of [
      ...SUBSCRIPTION_CARD_CONTAINMENT_CLASS.split(' '),
      ...SUBSCRIPTION_CARD_SURFACE_CLASS.split(' '),
    ]) {
      expect(card.classList.contains(token)).toBe(true);
    }
    expect(card.classList.contains(EVENT_WAKEUP_IN_THREAD_SPACING_CLASS)).toBe(true);
    expect(card.classList.contains('mb-4')).toBe(false);
    expect(card.getAttribute('data-external-spacing-owner')).toBe('event-wakeup-card');
    for (const token of ['px-1.5', 'py-1']) {
      expect(card.classList.contains(token)).toBe(false);
    }
    const header = screen.getByTestId('event-wakeup-header');
    for (const token of SUBSCRIPTION_DISCLOSURE_ROW_CLASS.split(' ')) {
      expect(header.classList.contains(token)).toBe(true);
    }

    await fireEvent.click(summary);
    const details = screen.getByTestId('event-wakeup-details');
    expect(details.className).toContain('border-t');
    expect(details.className).toContain('border-border');
    expect(details.className).toContain('py-2');
    expect(details.className).not.toContain('border-l');
    expect(details.className).not.toContain('pl-5');
  });

  it('yields its external top gap to the batched-delivery seam when suppressed', () => {
    renderBanner(
      { type: 'event_notification', eventCount: 1, eventTypes: ['workspace:updated'] },
      { suppressTopGap: true },
    );

    const card = screen.getByTestId('event-wakeup-card');
    expect(card.classList.contains(EVENT_WAKEUP_IN_THREAD_SPACING_CLASS)).toBe(false);
    expect(card.classList.contains('mt-0')).toBe(true);
    // The preceding gap owns the seam, so the card no longer claims it.
    expect(card.hasAttribute('data-external-spacing-owner')).toBe(false);
    for (const token of SUBSCRIPTION_CARD_SURFACE_CLASS.split(' ')) {
      expect(card.classList.contains(token)).toBe(true);
    }
  });

  it('stays flat and spacing-neutral when embedded in an existing card', async () => {
    renderBanner(
      { type: 'event_notification', eventCount: 1, eventTypes: ['note:updated'] },
      { embedded: true },
    );

    const card = screen.getByTestId('event-wakeup-card');
    for (const token of SUBSCRIPTION_CARD_CONTAINMENT_CLASS.split(' ')) {
      expect(card.classList.contains(token)).toBe(true);
    }
    for (const token of SUBSCRIPTION_CARD_SURFACE_CLASS.split(' ')) {
      expect(card.classList.contains(token)).toBe(false);
    }
    expect(card.classList.contains(EVENT_WAKEUP_IN_THREAD_SPACING_CLASS)).toBe(false);
    expect(card.classList.contains('mb-4')).toBe(false);
    expect(card.getAttribute('data-embedded')).toBe('true');
    expect(card.hasAttribute('data-external-spacing-owner')).toBe(false);

    await fireEvent.click(screen.getByTestId('event-wakeup-summary'));
    expect(screen.getByTestId('event-wakeup-details').className).toContain('border-t');
  });

  it('renders structured events in daemon order with friendly labels and safe summaries', async () => {
    const longSummary = `Completed ${'a-very-long-unbroken-result'.repeat(20)} 你好世界`;
    const navigate = vi.spyOn(intentLinkHandler, 'handleIntentLink').mockResolvedValue(true);
    const snapshot = {
      type: 'task:updated',
      timestamp: '2026-08-12T12:03:00.000Z',
      actor: { type: 'agent' as const, name: 'Snapshot observer' },
      data: {
        workspaceId: 'ws-task-source',
        tasks: [
          {
            id: 'task-email',
            title: 'Simplify the issue alert email',
            status: 'complete',
            previousStatus: 'blocked',
            newStatus: 'in_progress',
            privatePayload: 'task-private-content',
          },
          { id: 'task-unknown', title: 'Investigate delivery', status: 'unrecognized_status' },
          { title: 'Unlinked task', status: 'blocked' },
          { id: 'title-missing', status: 'complete' },
          null,
        ],
        removedIds: [],
        unrelatedPayload: 'snapshot-private-content',
      },
    };
    const transition = {
      type: 'task:status-changed',
      timestamp: '2026-08-12T12:04:00.000Z',
      data: {
        noteId: 'task-review',
        noteTitle: 'Review delivery',
        previousStatus: 'review_required',
        newStatus: 'complete',
      },
    };
    const { rerender } = renderBanner(
      {
        type: 'event_notification',
        eventCount: 9,
        eventTypes: [
          'agent:idle',
          'note:updated',
          'custom:signal',
          'custom:signal',
          'task:updated',
          'task:status-changed',
        ],
        events: [
          {
            type: 'agent:idle',
            timestamp: '2026-08-12T12:00:00.000Z',
            data: {
              agentId: 'agent-private-id',
              agentName: 'Builder',
              completionReport: 'Implementation complete',
              report: 'lower priority report',
              unrelatedPayload: 'must stay hidden',
            },
          },
          {
            type: 'note:updated',
            timestamp: '2026-08-12T12:01:00.000Z',
            data: { report: 'Specification refreshed' },
          },
          {
            type: 'custom:signal',
            timestamp: '2026-08-12T12:02:00.000Z',
            data: { lastResponseSummary: longSummary },
          },
          {
            type: 'custom:signal',
            timestamp: '2026-08-12T12:02:00.000Z',
            data: { lastResponseSummary: 'Duplicate trigger remains visible' },
          },
          snapshot,
          { ...transition, actor: { type: 'user', name: 'Mina' } },
          { ...transition, actor: { type: 'agent', name: 'Reviewer' } },
          {
            type: 'task:updated',
            timestamp: '2026-08-12T12:05:00.000Z',
            data: {
              tasks: 'malformed-private-tasks',
              unrelatedPayload: 'fallback-private-content',
            },
          },
          {
            type: 'task:updated',
            timestamp: '2026-08-12T12:06:00.000Z',
            actor: { type: 'system', name: 'System' },
            data: { tasks: [], removedIds: ['removed-task', 'removed-task', '', null] },
          },
        ],
      },
      { workspace: WORKSPACE, integrated: true },
    );

    const summary = screen.getByTestId('event-wakeup-summary');
    expect(summary.tagName).toBe('BUTTON');
    expect(summary.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('event-wakeup-details')).toBeNull();

    await fireEvent.click(summary);

    const details = screen.getByTestId('event-wakeup-details');
    const items = within(details).getAllByTestId('event-wakeup-detail');
    expect(items).toHaveLength(9);
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining('Builder finished'),
      expect.stringContaining('note changes'),
      expect.stringContaining('custom:signal'),
      expect.stringContaining('custom:signal'),
      expect.stringContaining('Simplify the issue alert email'),
      expect.stringContaining('Review delivery'),
      expect.stringContaining('Review delivery'),
      expect.stringContaining('task updates'),
      expect.stringContaining('1 task removed'),
    ]);
    expect(items[0].textContent).toContain('Builder');
    expect(items[0].textContent).toContain('Implementation complete');
    expect(items[0].textContent).not.toContain('lower priority report');
    expect(details.textContent).toContain('Specification refreshed');
    expect(details.textContent).toContain(longSummary);
    expect(details.textContent).toContain('Duplicate trigger remains visible');
    expect(details.textContent).not.toContain('agent-private-id');
    expect(details.textContent).not.toContain('must stay hidden');
    expect(within(details).getAllByRole('time')).toHaveLength(9);

    const snapshotDetail = within(items[4]);
    expect(
      snapshotDetail
        .getAllByTestId('task-event-status')
        .map((status) => status.textContent?.trim()),
    ).toEqual(['Complete', 'Blocked']);
    expect(items[4].textContent).not.toContain('→');
    expect(items[4].textContent).not.toContain('Snapshot observer');
    expect(items[4].textContent).not.toContain('unrecognized_status');
    expect(snapshotDetail.queryByRole('link', { name: 'Unlinked task' })).toBeNull();
    for (const [index, actor] of [
      [5, 'Mina'],
      [6, 'Reviewer'],
    ] as const) {
      expect(within(items[index]).getByTestId('task-event-status').textContent?.trim()).toBe(
        'Review Required → Complete',
      );
      expect(items[index].textContent).toContain(actor);
    }
    expect(within(items[7]).queryByTestId('task-event-detail')).toBeNull();
    expect(within(items[8]).queryByTestId('task-event-status')).toBeNull();
    for (const hidden of [
      'task-private-content',
      'snapshot-private-content',
      'title-missing',
      'malformed-private-tasks',
      'fallback-private-content',
      'removed-task',
      'System',
    ]) {
      expect(details.textContent).not.toContain(hidden);
    }

    const sourceLink = snapshotDetail.getByRole('link', { name: 'Simplify the issue alert email' });
    expect(sourceLink.getAttribute('href')).toBe('intent://local/ws-task-source/note/task-email');
    await fireEvent.click(sourceLink);
    expect(navigate).toHaveBeenLastCalledWith('intent://local/ws-task-source/note/task-email', {
      sourcePanelId: undefined,
      openInAdjacentPanel: false,
    });
    for (const modifier of [{ metaKey: true }, { ctrlKey: true }]) {
      await fireEvent.click(sourceLink, modifier);
      expect(navigate).toHaveBeenLastCalledWith('intent://local/ws-task-source/note/task-email', {
        sourcePanelId: undefined,
        openInAdjacentPanel: true,
      });
    }
    const fallbackLink = within(items[5]).getByRole('link', { name: 'Review delivery' });
    expect(fallbackLink.getAttribute('href')).toBe(
      `intent://local/${WORKSPACE.id}/note/task-review`,
    );
    await fireEvent.click(fallbackLink);
    expect(navigate).toHaveBeenLastCalledWith(`intent://local/${WORKSPACE.id}/note/task-review`, {
      sourcePanelId: undefined,
      openInAdjacentPanel: false,
    });
    expect(navigate).toHaveBeenCalledTimes(4);
    expect(summary.getAttribute('aria-expanded')).toBe('true');

    await rerender({
      metadata: {
        type: 'event_notification',
        eventCount: 1,
        eventTypes: ['task:updated'],
        events: [snapshot],
      },
      integrated: true,
      workspace: WORKSPACE,
      asDivider: true,
      showAgentCards: false,
    });
    expect(screen.queryByTestId('event-wakeup-summary')).toBeNull();
    expect(
      screen.getByRole('link', { name: 'Simplify the issue alert email' }).getAttribute('href'),
    ).toBe('intent://local/ws-task-source/note/task-email');
  });

  it('contains long untrusted text at narrow widths without truncating the detail', async () => {
    const summaryText = 'unbroken'.repeat(80);
    const { container } = renderBanner({
      type: 'event_notification',
      eventCount: 1,
      eventTypes: ['custom:event'],
      events: [
        {
          type: 'custom:event',
          timestamp: '2026-08-12T12:00:00.000Z',
          data: { agentName: 'Agent'.repeat(40), completionReport: summaryText },
        },
      ],
    });
    container.style.width = '240px';
    await fireEvent.click(screen.getByTestId('event-wakeup-summary'));

    const details = screen.getByTestId('event-wakeup-details');
    const report = screen.getByText(summaryText);
    const card = screen.getByTestId('event-wakeup-card');
    const summary = screen.getByTestId('event-wakeup-summary');
    expect(card.className).toContain('max-w-full');
    expect(card.className).toContain('overflow-hidden');
    expect(summary.className).toContain('min-w-0');
    expect(summary.className).toContain('overflow-hidden');
    expect(details.className).toContain('min-w-0');
    expect(report.className).toContain('[overflow-wrap:anywhere]');
    expect(report.className).toContain('whitespace-pre-wrap');
  });

  it('assigns semantic, compact typography roles without a larger type class', async () => {
    const reportText =
      'Preserve this report exactly.\n\nUnicode 你好世界 and token-' + 'unbroken'.repeat(20);
    renderBanner({
      type: 'event_notification',
      eventCount: 1,
      eventTypes: ['agent:idle'],
      events: [
        {
          type: 'agent:idle',
          timestamp: '2026-08-12T12:00:00.000Z',
          data: { agentName: 'Builder', completionReport: reportText },
        },
      ],
    });

    const name = screen.getByTestId('event-wakeup-agent-name');
    const status = screen.getByTestId('event-wakeup-status');
    expect(name.tagName).toBe('STRONG');
    expect(name.className).toContain('type-body');
    expect(name.className).toContain('font-normal');
    expect(name.className).toContain('text-muted-foreground');
    expect(status.tagName).toBe('SPAN');
    expect(status.className).toContain('type-body');
    expect(status.className).toContain('font-normal');
    expect(status.className).toContain('text-muted-foreground');

    await fireEvent.click(screen.getByTestId('event-wakeup-summary'));
    const timestamp = screen.getByTestId('event-wakeup-timestamp');
    const report = screen.getByTestId('event-wakeup-report');
    expect(timestamp.tagName).toBe('TIME');
    expect(timestamp.className).toContain('type-caption');
    expect(timestamp.className).toContain('tabular-nums');
    expect(timestamp.className).toContain('text-subtle');
    expect(report.tagName).toBe('P');
    expect(report.textContent).toBe(reportText);
    expect(report.className).toContain('type-body');
    expect(report.className).toContain('max-w-[68ch]');
    expect(report.className).toContain('[overflow-wrap:anywhere]');

    for (const element of [name, status, timestamp, report]) {
      expect(element.className).not.toMatch(/type-(?:title|display)|text-(?:base|lg|xl|2xl)/);
    }
  });

  it('keeps finished and sent-a-message summaries on identical collapsed geometry', async () => {
    const { rerender } = renderBanner({
      type: 'event_notification',
      eventCount: 1,
      eventTypes: ['agent:idle'],
      events: [
        {
          type: 'agent:idle',
          timestamp: '2026-08-12T12:00:00.000Z',
          data: { agentName: 'Builder' },
        },
      ],
    });
    const finishedHeaderClass = screen.getByTestId('event-wakeup-header').className;
    const finishedSummaryClass = screen.getByTestId('event-wakeup-summary').className;
    expect(screen.getByTestId('event-wakeup-status').textContent?.trim()).toBe('finished');

    await rerender({
      metadata: {
        type: 'event_notification',
        eventCount: 1,
        eventTypes: ['agent:reportToParent'],
        events: [
          {
            type: 'agent:reportToParent',
            timestamp: '2026-08-12T12:00:00.000Z',
            data: { agentName: 'Builder' },
          },
        ],
      },
      asDivider: true,
      showAgentCards: false,
    });

    expect(screen.getByTestId('event-wakeup-status').textContent?.trim()).toBe('sent a message');
    expect(screen.getByTestId('event-wakeup-header').className).toBe(finishedHeaderClass);
    expect(screen.getByTestId('event-wakeup-summary').className).toBe(finishedSummaryClass);
  });

  it('retains useful legacy type and count-only fallbacks', async () => {
    const { rerender } = renderBanner({
      type: 'event_notification',
      eventCount: 2,
      eventTypes: ['file:updated', 'daemon:unknown'],
    });
    const summary = screen.getByTestId('event-wakeup-summary');
    await fireEvent.click(summary);
    expect(screen.getByTestId('event-wakeup-details').textContent).toContain('file changes');
    expect(screen.getByTestId('event-wakeup-details').textContent).toContain('daemon:unknown');

    await rerender({
      metadata: { type: 'event_notification', eventCount: 1, eventTypes: ['task:updated'] },
      integrated: true,
      asDivider: true,
      showAgentCards: false,
    });
    expect(screen.getByTestId('event-wakeup-summary').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('event-wakeup-details').textContent).toContain('task updates');
    expect(screen.queryByTestId('task-event-detail')).toBeNull();

    await rerender({
      metadata: { type: 'event_notification', eventCount: 3, eventTypes: [] },
      asDivider: true,
      showAgentCards: false,
    });
    expect(screen.getByTestId('event-wakeup-details').textContent).toContain(
      '3 events triggered this response',
    );
  });

  it.each([
    ['one event', [{ type: 'agent:idle', data: { agentName: 'Alpha' } }], 'Alpha finished'],
    [
      'two events with failure',
      [
        { type: 'agent:idle', data: { agentName: 'Alpha' } },
        { type: 'agent:failed', data: { agentName: 'Beta' } },
      ],
      'Alpha finished & Beta failed',
    ],
    [
      'four ordered events with duplicate and attention',
      [
        { type: 'agent:idle', data: { agentName: 'Alpha' } },
        { type: 'agent:idle', data: { agentName: 'Alpha' } },
        { type: 'agent:status-changed', data: { agentName: 'Beta', status: 'waiting' } },
        { type: 'custom:unknown', data: {} },
      ],
      'Alpha finished & Beta is waiting & Custom unknown',
    ],
  ])('uses a descriptive, ordered, deduplicated header for %s', (_, events, expected) => {
    renderBanner({
      type: 'event_notification',
      eventCount: events.length,
      eventTypes: events.map((event) => event.type),
      events: events.map((event, index) => ({
        ...event,
        timestamp: `2026-08-16T03:0${index}:00.000Z`,
      })),
    });

    const summary = screen.getByTestId('event-wakeup-summary');
    expect(summary.getAttribute('aria-label')).toBe(expected);
  });

  it('keeps five-event bursts count-only and exposes the full header accessibly', async () => {
    const events = Array.from({ length: 5 }, (_, index) => ({
      type: 'agent:completed',
      timestamp: `2026-08-16T03:0${index}:00.000Z`,
      data: { agentName: `Agent ${index}` },
    }));
    const { rerender } = renderBanner({
      type: 'event_notification',
      eventCount: events.length,
      eventTypes: events.map((event) => event.type),
      events,
    });
    expect(screen.getByTestId('event-wakeup-summary').getAttribute('aria-label')).toBe('5 events');

    const longName = 'Long agent identity '.repeat(8).trim();
    await rerender({
      metadata: {
        type: 'event_notification',
        eventCount: 1,
        eventTypes: ['agent:failed'],
        events: [
          {
            type: 'agent:failed',
            timestamp: '2026-08-16T03:00:00.000Z',
            data: { agentName: longName },
          },
        ],
      },
      asDivider: true,
      showAgentCards: false,
    });
    const fullLabel = `${longName} failed`;
    expect(screen.getByTestId('event-wakeup-summary').getAttribute('aria-label')).toBe(fullLabel);
  });

  it('renders PR notifications and a navigable legacy completion avatar inside the same surface', async () => {
    const dispatchSpy = vi.spyOn(appStore, 'dispatch');
    const { rerender } = renderBanner({
      type: 'event_notification',
      eventCount: 1,
      eventTypes: ['pull_request:updated'],
      events: [
        {
          type: 'pull_request:updated',
          timestamp: '2026-08-12T12:00:00.000Z',
          data: { report: 'Checks completed' },
        },
      ],
    });
    await fireEvent.click(screen.getByTestId('event-wakeup-summary'));
    expect(screen.getByTestId('event-wakeup-details').textContent).toContain(
      'pull_request:updated',
    );
    expect(screen.getByTestId('event-wakeup-details').textContent).toContain('Checks completed');

    await rerender({
      metadata: {
        type: 'event_notification',
        eventCount: 1,
        eventTypes: ['agent:reportToParent'],
      },
      messageText:
        '[WORKSPACE EVENTS]\n1. [agent:reportToParent] "Verifier" {{agentId:agent-verifier}} completed',
      asDivider: true,
      showAgentCards: true,
      workspace: WORKSPACE,
    });
    const avatar = screen.getByTestId('event-agent-avatar');
    expect(avatar.tagName).toBe('BUTTON');
    expect(avatar.getAttribute('data-agent-id')).toBe('agent-verifier');
    expect(screen.queryByTestId('event-wakeup-agent-list')).toBeNull();

    const summary = screen.getByTestId('event-wakeup-summary');
    expect(summary.getAttribute('aria-expanded')).toBe('true');
    await fireEvent.click(avatar, { detail: 0 });
    expect(summary.getAttribute('aria-expanded')).toBe('true');
    expect(dispatchSpy).toHaveBeenCalledTimes(1);
    expect(dispatchSpy).toHaveBeenCalledWith(
      openAgentTabRequested(WORKSPACE.id, {
        agentId: 'agent-verifier',
        sourcePanelId: undefined,
        openInAdjacentPanel: false,
      }),
    );
  });

  it('uses one completed header avatar without repeating identity in expanded details', async () => {
    const dispatchSpy = vi.spyOn(appStore, 'dispatch');
    renderBanner(
      {
        type: 'event_notification',
        eventCount: 1,
        eventTypes: ['agent:idle'],
        events: [
          {
            type: 'agent:idle',
            timestamp: '2026-08-12T12:00:00.000Z',
            data: {
              agentId: 'agent-builder',
              agentName: 'Builder',
              completionReport: 'Implementation complete',
            },
          },
        ],
      },
      { showAgentCards: true, workspace: WORKSPACE },
    );

    const avatar = screen.getByTestId('event-agent-avatar');
    expect(avatar.getAttribute('data-completed')).toBe('true');
    expect(screen.queryByTestId('event-wakeup-agent-list')).toBeNull();
    await fireEvent.click(avatar);
    expect(dispatchSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('event-wakeup-summary').getAttribute('aria-expanded')).toBe('false');

    await fireEvent.click(screen.getByTestId('event-wakeup-summary'));
    const details = screen.getByTestId('event-wakeup-details');
    expect(details.textContent).toContain('Implementation complete');
    expect(details.textContent).not.toContain('Builder');
    expect(details.textContent).not.toContain('Agent finished');
  });

  it('uses the compact five-avatar stack and overflow treatment for multiple completions', () => {
    renderBanner(
      {
        type: 'event_notification',
        eventCount: 6,
        eventTypes: ['agent:idle'],
        events: Array.from({ length: 6 }, (_, index) => ({
          type: 'agent:idle',
          timestamp: `2026-08-12T12:0${index}:00.000Z`,
          data: { agentId: `agent-${index}`, agentName: `Agent ${index}` },
        })),
      },
      { showAgentCards: true, workspace: WORKSPACE },
    );

    expect(screen.getAllByTestId('event-agent-avatar')).toHaveLength(5);
    expect(screen.getByTestId('event-wakeup-avatar-overflow').textContent?.trim()).toBe('+1');
    expect(screen.queryByTestId('event-wakeup-agent-list')).toBeNull();
  });

  it('toggles exactly once for pointer and keyboard-generated native activation', async () => {
    renderBanner({ type: 'event_notification', eventCount: 1, eventTypes: [] });
    const summary = screen.getByTestId('event-wakeup-summary') as HTMLButtonElement;
    summary.focus();
    expect(document.activeElement).toBe(summary);
    expect(summary.getAttribute('aria-expanded')).toBe('false');

    await fireEvent.click(summary);
    expect(summary.getAttribute('aria-expanded')).toBe('true');
    const detailsId = screen.getByTestId('event-wakeup-details').id;
    expect(summary.getAttribute('aria-controls')).toBe(detailsId);

    await fireEvent.click(summary);
    expect(summary.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('event-wakeup-details')).toBeNull();

    await fireEvent.click(summary, { detail: 0 });
    expect(summary.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('event-wakeup-details')).toBeTruthy();
  });
});

describe('EventWakeupBanner agent-id suppression', () => {
  const AGENT_UUID = 'agent-579724c1-fe68-450e-8188-43b7afb964c6';

  it('renders the generic label, never the UUID, for a wake with agentId but no agentName', () => {
    renderBanner({
      type: 'event_notification',
      eventCount: 1,
      eventTypes: ['agent:idle'],
      events: [
        {
          type: 'agent:idle',
          timestamp: '2026-08-12T12:00:00.000Z',
          data: { agentId: AGENT_UUID },
        },
      ],
    });

    const summary = screen.getByTestId('event-wakeup-summary');
    expect(summary.getAttribute('aria-label')).toBe('Agent finished');
    expect(summary.textContent).not.toContain(AGENT_UUID);
  });

  it('rejects an id-shaped agentName and falls back to the generic label', () => {
    renderBanner({
      type: 'event_notification',
      eventCount: 1,
      eventTypes: ['agent:idle'],
      events: [
        {
          type: 'agent:idle',
          timestamp: '2026-08-12T12:00:00.000Z',
          data: { agentId: AGENT_UUID, agentName: AGENT_UUID },
        },
      ],
    });

    const summary = screen.getByTestId('event-wakeup-summary');
    expect(summary.getAttribute('aria-label')).toBe('Agent finished');
    expect(summary.textContent).not.toContain(AGENT_UUID);
  });

  it('resolves the display name from the live agent-session store when the event has only an id', () => {
    appStore.dispatch(
      bulkUpsertSessions([
        {
          id: AGENT_UUID,
          workspaceId: WORKSPACE.id,
          name: 'Implementor',
          messages: [],
        } as unknown as AgentSession,
      ]),
    );

    renderBanner({
      type: 'event_notification',
      eventCount: 1,
      eventTypes: ['agent:idle'],
      events: [
        {
          type: 'agent:idle',
          timestamp: '2026-08-12T12:00:00.000Z',
          data: { agentId: AGENT_UUID },
        },
      ],
    });

    const summary = screen.getByTestId('event-wakeup-summary');
    expect(summary.getAttribute('aria-label')).toBe('Implementor finished');
    expect(screen.getByTestId('event-wakeup-agent-name').textContent?.trim()).toBe('Implementor');
  });

  it('parses the unquoted legacy "Child agent NAME (agent-id)" wording into the name', () => {
    renderBanner(
      {
        type: 'event_notification',
        eventCount: 1,
        eventTypes: ['agent:idle'],
      },
      {
        messageText: `[WORKSPACE EVENTS]\n1. [agent:idle] Child agent Builder (agent-00000000-0000-4000-8000-000000000000) completed.`,
        showAgentCards: true,
        workspace: WORKSPACE,
      },
    );

    const summary = screen.getByTestId('event-wakeup-summary');
    expect(summary.getAttribute('aria-label')).toBe('Builder finished');
    expect(summary.textContent).not.toContain('agent-00000000');
  });

  it('updates from the generic label to the resolved name when the session lands after render', async () => {
    const LATE_AGENT_UUID = 'agent-11111111-2222-4333-8444-555555555555';
    renderBanner({
      type: 'event_notification',
      eventCount: 1,
      eventTypes: ['agent:idle'],
      events: [
        {
          type: 'agent:idle',
          timestamp: '2026-08-12T12:00:00.000Z',
          data: { agentId: LATE_AGENT_UUID },
        },
      ],
    });

    const summary = screen.getByTestId('event-wakeup-summary');
    expect(summary.getAttribute('aria-label')).toBe('Agent finished');

    appStore.dispatch(
      bulkUpsertSessions([
        {
          id: LATE_AGENT_UUID,
          workspaceId: WORKSPACE.id,
          name: 'Late Loader',
          messages: [],
        } as unknown as AgentSession,
      ]),
    );
    await vi.waitFor(() => {
      expect(summary.getAttribute('aria-label')).toBe('Late Loader finished');
    });
  });
});

describe('EventWakeupBanner monitoring-idle advisories', () => {
  const ID_SHAPED_AGENT = 'agent-0b9d1f3e-5a7c-4e21-9c4d-2f6a8b0c1d3e';
  const advisory = (
    waiting: Record<string, unknown>,
    data: Record<string, unknown> = { agentId: 'agent-advisory', agentName: 'Builder' },
  ): Metadata & Record<string, unknown> => ({
    type: 'event_notification',
    eventCount: 1,
    eventTypes: ['agent:idle'],
    watchStillArmed: true,
    childExternallyWaiting: true,
    ...waiting,
    events: [{ type: 'agent:idle', timestamp: '2026-11-20T22:20:00.000Z', data }],
  });
  const prs = (...numbers: number[]) => ({
    waitingOnPrMonitors: numbers.map((prNumber) => ({
      monitorId: `m-${prNumber}`,
      repo: 'acme/app',
      prNumber,
    })),
  });

  it.each([
    [prs(779), 'is waiting on PR #779'],
    [prs(779, 797), 'is waiting on PRs #779 and #797'],
    [prs(1, 2, 3), 'is waiting on 3 PRs'],
    [{ waitingOnHooks: [{ hookId: 'h', name: 'Deploy' }] }, 'is waiting'],
    [{ waitingOnScriptMonitors: [{ scriptName: 'e2e', runId: 'r' }] }, 'is waiting'],
  ])('labels the row, its name, and its details as waiting (%#)', async (waiting, status) => {
    renderBanner(advisory(waiting), { showAgentCards: true, workspace: WORKSPACE });

    expect(screen.getByTestId('event-wakeup-agent-name').textContent?.trim()).toBe('Builder');
    expect(screen.getByTestId('event-wakeup-status').textContent?.trim()).toBe(status);
    const summary = screen.getByTestId('event-wakeup-summary');
    expect(summary.getAttribute('aria-label')).toBe(`Builder ${status}`);
    expect(screen.getByTestId('event-agent-avatar').dataset.completed).toBe('false');

    await fireEvent.click(summary);
    const card = screen.getByTestId('event-wakeup-card');
    expect(card.textContent).not.toMatch(/finished/i);
  });

  it('keeps detail rows waiting when the header does not own the agent identity', async () => {
    renderBanner(advisory(prs(779)));
    await fireEvent.click(screen.getByTestId('event-wakeup-summary'));
    const detail = screen.getByTestId('event-wakeup-detail');
    expect(detail.textContent?.replace(/\s+/g, ' ').trim()).toContain(
      'Builder is waiting on PR #779',
    );
    expect(detail.textContent).not.toMatch(/finished/i);
  });

  it('falls back to a generic waiting label when the name is an agent id', async () => {
    renderBanner(advisory(prs(779), { agentId: ID_SHAPED_AGENT }));
    const summary = screen.getByTestId('event-wakeup-summary');
    expect(summary.getAttribute('aria-label')).toBe('Agent is waiting on PR #779');
    await fireEvent.click(summary);
    expect(screen.getByTestId('event-wakeup-card').textContent).not.toMatch(/finished/i);
    expect(screen.getByTestId('event-wakeup-card').textContent).not.toContain(ID_SHAPED_AGENT);
  });

  it('keeps genuine completions finished', () => {
    const { childExternallyWaiting: _omit, ...genuine } = advisory(prs(779));
    renderBanner(genuine as Metadata, { showAgentCards: true, workspace: WORKSPACE });
    expect(screen.getByTestId('event-wakeup-status').textContent?.trim()).toBe('finished');
    expect(screen.getByTestId('event-agent-avatar').dataset.completed).toBe('true');
  });
});
