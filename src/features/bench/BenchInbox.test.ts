import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, expect, it, vi } from 'vitest';
import { toast } from 'svelte-sonner';
import Toast from '$lib/components/ui/toast/Toast.svelte';
import { safeLocalStorage } from '$lib/utils/safe-storage';
import BenchInbox from './BenchInbox.svelte';
import { readInboxTriage } from './bench-inbox-triage';

vi.mock('$store/renderer/store', async () =>
  (await import('$store/renderer/utils/test-helpers/store-mock')).createAppStoreMockModule({
    dispatch: vi.fn(),
    state: { theme: { name: 'light' } },
  }),
);
vi.mock(
  '$features/home/HomeWorkspaceDetail.svelte',
  () => import('./__tests__/InboxPreviewStub.svelte'),
);
vi.mock('$features/home/home-workspaces-selectors', async () => {
  const { readable } = await import('svelte/store');
  return {
    selectHomePersistenceScope: Object.assign(() => readable('inbox-test'), {
      select: () => 'inbox-test',
    }),
  };
});
vi.mock('./bench-inbox', async () => {
  const { writable } = await import('svelte/store');
  const initial = [
    {
      workspace: { id: 'w', title: 'Example' },
      events: [
        { id: 'approval', kind: 'approval', snoozed: false },
        { id: 'update', kind: 'update', snoozed: false },
      ],
    },
  ];
  const items = writable(initial);
  const toggle = () =>
    items.update((rows) =>
      rows.map((row) => ({
        ...row,
        events: row.events.map((event) =>
          event.id === 'approval' ? { ...event, snoozed: !event.snoozed } : event,
        ),
      })),
    );
  const setUnread = (unread: boolean) =>
    items.set([{
      workspace: { id: 'w', title: 'Example' },
      events: unread ? [{ id: 'reply', kind: 'unread', snoozed: false }] : [],
    }]);
  return { selectBenchInbox: () => items, toggle, setUnread, reset: () => items.set(initial) };
});
function renderInbox() {
  render(BenchInbox, {
    remoteItems: [], openRemote: vi.fn(), onOpenConversation: vi.fn(),
    markRemoteRead: vi.fn(), onMute: vi.fn(),
  });
}
afterEach(async () => {
  toast.dismiss();
  await waitFor(() => expect(document.querySelectorAll('[data-sonner-toast]')).toHaveLength(0));
  cleanup();
  (await vi.importMock<{ reset: () => void }>('./bench-inbox')).reset();
  safeLocalStorage.removeItem('bench-inbox:inbox-test');
});

it('offers Done only for the update and reverses it from the notification', async () => {
  render(Toast);
  renderInbox();
  expect(screen.getAllByRole('button', { name: 'Snooze 1 hour' })).toHaveLength(2);
  await fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  expect(readInboxTriage('inbox-test')).toEqual({ update: 0 });
  await fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  expect(readInboxTriage('inbox-test')).toEqual({});
});

it('can undo snoozing an approval without marking it done', async () => {
  render(Toast);
  renderInbox();
  const before = Date.now();
  await fireEvent.click(screen.getAllByRole('button', { name: 'Snooze 1 hour' })[0]);
  expect(readInboxTriage('inbox-test').approval).toBeGreaterThanOrEqual(before + 3600000);
  await fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  expect(readInboxTriage('inbox-test')).toEqual({});
});

it('returns focus to the request and drops a preview when only its sibling remains', async () => {
  const { toggle } = await vi.importMock<{ toggle: () => void }>('./bench-inbox');
  renderInbox();
  const request = screen.getAllByRole('button', { name: /Example/ })[0];
  await fireEvent.click(request);
  await fireEvent.click(screen.getByRole('button', { name: 'Close preview' }));
  await waitFor(() => expect(document.activeElement).toBe(request));
  await fireEvent.click(request);
  toggle();
  await waitFor(() => expect(screen.queryByText('Close preview')).toBeNull());
  toggle();
  await screen.findAllByText('Example');
  expect(screen.queryByText('Close preview')).toBeNull();
});

it('keeps the conversation open after the last unread event clears and allows Escape', async () => {
  const { setUnread } = await vi.importMock<{ setUnread: (value: boolean) => void }>('./bench-inbox');
  setUnread(true);
  renderInbox();
  await fireEvent.click(screen.getByRole('button', { name: /Example/ }));
  const close = screen.getByRole('button', { name: 'Close preview' });
  setUnread(false);
  await waitFor(() => expect(document.querySelector('[data-bench-inbox-row]')).toBeNull());
  expect(close.isConnected).toBe(true);
  await fireEvent.keyDown(close, { key: 'Escape' });
  await waitFor(() => expect(close.isConnected).toBe(false));
});
