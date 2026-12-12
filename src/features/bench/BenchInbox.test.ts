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
vi.mock('$features/home/HomeWorkspaceDetail.svelte', () => ({ default: vi.fn() }));
vi.mock('$features/home/home-workspaces-selectors', async () => {
  const { readable } = await import('svelte/store');
  return {
    selectHomePersistenceScope: Object.assign(() => readable('inbox-test'), {
      select: () => 'inbox-test',
    }),
  };
});
vi.mock('./bench-inbox', async () => {
  const { readable } = await import('svelte/store');
  return {
    selectBenchInbox: () =>
      readable([
        {
          workspace: { id: 'w', title: 'Example' },
          events: [
            { id: 'approval', kind: 'approval', snoozed: false },
            { id: 'update', kind: 'update', snoozed: false },
          ],
        },
      ]),
  };
});
afterEach(async () => {
  toast.dismiss();
  await waitFor(() => expect(document.querySelectorAll('[data-sonner-toast]')).toHaveLength(0));
  cleanup();
  safeLocalStorage.removeItem('bench-inbox:inbox-test');
});

it('offers Done only for the update and reverses it from the notification', async () => {
  render(Toast);
  render(BenchInbox, { remoteItems: [], openRemote: vi.fn(), onOpenConversation: vi.fn() });
  expect(screen.getAllByRole('button', { name: 'Snooze 1 hour' })).toHaveLength(2);
  await fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  expect(readInboxTriage('inbox-test')).toEqual({ update: 0 });
  await fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  expect(readInboxTriage('inbox-test')).toEqual({});
});

it('can undo snoozing an approval without marking it done', async () => {
  render(Toast);
  render(BenchInbox, { remoteItems: [], openRemote: vi.fn(), onOpenConversation: vi.fn() });
  const before = Date.now();
  await fireEvent.click(screen.getAllByRole('button', { name: 'Snooze 1 hour' })[0]);
  expect(readInboxTriage('inbox-test').approval).toBeGreaterThanOrEqual(before + 3600000);
  await fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  expect(readInboxTriage('inbox-test')).toEqual({});
});
