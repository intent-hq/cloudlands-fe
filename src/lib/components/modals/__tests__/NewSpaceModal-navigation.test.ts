import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { goto } from '$app/navigation';

vi.mock('$lib/components/workspace/CompactWorkspaceInitializer.svelte', async () => ({
  default: (await import('./mocks/MockCompactWorkspaceInitializer.svelte')).default,
}));

import NewSpaceModal from '../NewSpaceModal.svelte';
import { isBootRedirectPending, runBootRedirect } from '$lib/utils/boot-route-gate';

const title = 'New Workspace';

async function openModal() {
  window.history.replaceState({}, '', '/workspace/current?drawerOpen=0');
  const onClose = vi.fn();
  render(NewSpaceModal, { props: { open: true, onClose } });
  await waitFor(() => expect(screen.getByText(title)).toBeTruthy());
  return onClose;
}

async function expectClosedOnce(onClose: ReturnType<typeof vi.fn>) {
  await waitFor(() => expect(screen.queryByText(title)).toBeNull());
  expect(onClose).toHaveBeenCalledOnce();
}

describe('NewSpaceModal page changes', () => {
  afterEach(() => cleanup());

  it.each(['/settings?tab=connections#integrations', '/workspace/current?drawerOpen=1'])(
    'closes once when the app goes to %s',
    async (target) => {
      const onClose = await openModal();
      await goto(target);
      await expectClosedOnce(onClose);
    },
  );

  it('stays open when only the hash changes', async () => {
    const onClose = await openModal();
    await goto('/workspace/current?drawerOpen=0#notes');
    expect(screen.getByText(title)).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes once when it opens the workspace it created', async () => {
    const onClose = await openModal();
    await fireEvent.click(screen.getByRole('button', { name: 'Create fixture workspace' }));
    await expectClosedOnce(onClose);
    expect(window.location.pathname).toBe('/workspace/created');
  });

  it('stays open while the window settles on its startup route, then closes on a later page change', async () => {
    const onClose = await openModal();
    runBootRedirect(() => goto('/workspace/persisted', { replaceState: true }));
    await waitFor(() => expect(isBootRedirectPending()).toBe(false));
    expect(window.location.pathname).toBe('/workspace/persisted');
    expect(screen.getByText(title)).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();

    await goto('/settings');
    await expectClosedOnce(onClose);
  });
});
