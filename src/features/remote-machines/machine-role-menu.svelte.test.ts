/**
 * @vitest-environment jsdom
 *
 * Per-runner roles live inside each row's ellipsis menu (never inline in the
 * list), editable for owners and read-only for members.
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { store } from '$store/renderer/store';
import DevicesSettings from '$lib/components/settings/DevicesSettings.svelte';
import {
  setupMachineOrderFixture,
  type MachineOrderPreviewState,
} from '../../test/machine-order-preview';
import { machineRoleSetRequested, remoteMachinesLoaded } from './remote-machines-slice';

let restore: (() => void) | null = null;
afterEach(() => {
  cleanup();
  restore?.();
  restore = null;
});

function renderOrdered(state: MachineOrderPreviewState) {
  store.init();
  restore = setupMachineOrderFixture(state);
  const view = render(DevicesSettings);
  const section = view.container.querySelector('[data-machine-order-section]') as HTMLElement;
  expect(section).toBeTruthy();
  return section;
}

const row = (section: HTMLElement, name: string) =>
  within(section).getByText(name, { selector: 'article *' }).closest('article') as HTMLElement;

const menuButton = (article: HTMLElement) =>
  article.querySelector<HTMLButtonElement>('[data-slot="row-actions"] [aria-haspopup="menu"]');

describe('runner role in row ellipsis menu', () => {
  it('shows no role labels inline in the runner list', () => {
    for (const state of ['least-busy', 'least-busy-member'] as const) {
      cleanup();
      restore?.();
      const section = renderOrdered(state);
      expect(within(section).queryByText('Automatic')).toBeNull();
      expect(within(section).queryByText('Overflow')).toBeNull();
      expect(within(section).queryByText('On request')).toBeNull();
    }
  });

  it('lets owners view and choose a runner role from the ellipsis menu', async () => {
    const section = renderOrdered('least-busy');

    const localMenu = menuButton(row(section, 'build-box'));
    expect(localMenu).toBeTruthy();
    await fireEvent.click(localMenu!);

    const automatic = screen.getByRole('menuitemradio', { name: 'Automatic' });
    const overflow = screen.getByRole('menuitemradio', { name: 'Overflow' });
    const onRequest = screen.getByRole('menuitemradio', { name: 'On request' });

    expect(automatic.getAttribute('aria-checked')).toBe('true');
    expect(overflow.getAttribute('aria-checked')).toBe('false');
    expect(onRequest.getAttribute('aria-checked')).toBe('false');
    expect(onRequest.getAttribute('aria-disabled')).not.toBe('true');

    const dispatchSpy = vi.spyOn(store, 'dispatch');
    try {
      await fireEvent.click(onRequest);
      expect(dispatchSpy).toHaveBeenCalledWith(
        machineRoleSetRequested({ kind: 'local' }, 'onRequest'),
      );
    } finally {
      dispatchSpy.mockRestore();
    }
  });

  it('lets members see the active role read-only in every row menu', async () => {
    const section = renderOrdered('least-busy-member');

    // Real member sessions lack exposed machine/cloud lists, so every row uses MachineOrderPlainRow.
    store.dispatch(
      remoteMachinesLoaded({
        supported: true,
        machineOrder: true,
        order: store.state.remoteMachines.order,
        machineStrategy: true,
        machineRoles: true,
        strategy: 'leastBusy',
        machines: [],
        localFingerprint: 'EE:FF',
        executorBackends: [],
      }),
    );

    const studioRow = row(section, 'Studio Mac');
    const trigger = menuButton(studioRow);
    expect(trigger).toBeTruthy();
    await fireEvent.click(trigger!);

    const automatic = screen.getByRole('menuitemradio', { name: 'Automatic' });
    const overflow = screen.getByRole('menuitemradio', { name: 'Overflow' });
    const onRequest = screen.getByRole('menuitemradio', { name: 'On request' });

    expect(onRequest.getAttribute('aria-checked')).toBe('true');
    expect(automatic.getAttribute('aria-checked')).toBe('false');
    expect(overflow.getAttribute('aria-checked')).toBe('false');
    expect(automatic.getAttribute('aria-disabled')).toBe('true');
    expect(overflow.getAttribute('aria-disabled')).toBe('true');
    expect(onRequest.getAttribute('aria-disabled')).toBe('true');

    const dispatchSpy = vi.spyOn(store, 'dispatch');
    try {
      await fireEvent.click(automatic);
      expect(dispatchSpy).not.toHaveBeenCalled();
    } finally {
      dispatchSpy.mockRestore();
    }
  });

  it('omits runner roles when the backend does not advertise machineRoles', async () => {
    const section = renderOrdered('owner');
    const studioMenu = menuButton(row(section, 'Studio Mac'));
    expect(studioMenu).toBeTruthy();
    await fireEvent.click(studioMenu!);

    expect(screen.queryByRole('menuitemradio', { name: 'Automatic' })).toBeNull();
    expect(screen.queryByRole('menuitemradio', { name: 'Overflow' })).toBeNull();
    expect(screen.queryByRole('menuitemradio', { name: 'On request' })).toBeNull();
  });
});
