/** @vitest-environment jsdom */
import { cleanup, render } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get, writable } from 'svelte/store';
import { afterEach, expect, it, vi } from 'vitest';
import type { HostRole } from '$shared/types/principal';
import ProviderSetupHost from './ProviderSetupHost.svelte';

const connection = writable<string | null>(null);
const role = writable<HostRole | null>(null);

vi.mock('$store/renderer/slices/principal/principal-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/principal/principal-selectors')
  >()),
  selectPrincipalConnectionContext: Object.assign(() => connection, {
    select: () => get(connection),
  }),
  selectHostRole: Object.assign(() => role, { select: () => get(role) }),
}));

vi.mock('./AuggieSetupGate.svelte', async () => ({
  default: (await import('../../routes/__tests__/mocks/Marker.svelte')).default,
}));

afterEach(() => {
  cleanup();
  connection.set(null);
  role.set(null);
});

it('waits for admission and removes provider setup when access is lost', async () => {
  const { queryByTestId } = render(ProviderSetupHost);
  const gate = () => queryByTestId('generic-marker');
  expect(gate()).toBeNull();
  connection.set('machine-a');
  await tick();
  expect(gate()).toBeNull();
  role.set('member');
  await tick();
  expect(gate()).not.toBeNull();
  role.set('guest');
  await tick();
  expect(gate()).toBeNull();
  role.set('owner');
  await tick();
  expect(gate()).not.toBeNull();
  connection.set(null);
  await tick();
  expect(gate()).toBeNull();
});

it('mounts a fresh setup gate when switching between admitted hosts', async () => {
  connection.set('machine-a');
  role.set('owner');
  const { getByTestId } = render(ProviderSetupHost);
  const original = getByTestId('generic-marker');
  connection.set('machine-b');
  await tick();
  expect(getByTestId('generic-marker')).not.toBe(original);
  expect(original.isConnected).toBe(false);
});
