/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createCollection } from '@themislib/themis/utils/collections/collection-utils';
import type { ConnectionRecord } from '$shared/types/connections';
import type { GuestSessionRecord } from '$shared/types/guest-sessions';
import type { FrameRailPopupCommand, MachineRailState } from '$shared/types/machine-rail';

const mocks = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  dispatch: vi.fn(),
  navigateToSettings: vi.fn(async () => {}),
  notify: null as (() => void) | null,
  seq: 0,
}));

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  const mod = createAppStoreMockModule({ state: () => mocks.state, dispatch: mocks.dispatch });
  mocks.notify = () => mod.store.emitState();
  return mod;
});
vi.mock('$lib/utils/workspace-navigation', () => ({
  navigateToSettings: mocks.navigateToSettings,
}));
vi.mock('$lib/components/layout/DaemonStatusIndicator.svelte', () => ({ default: () => null }));
vi.mock('svelte-fa', async () => ({
  default: (await import('$lib/components/ui/__tests__/mocks/Fa.svelte')).default,
}));

import MachineRailPopups from './MachineRailPopups.svelte';

function record(id: string, extra: Partial<ConnectionRecord> = {}): ConnectionRecord {
  return {
    id,
    label: id,
    host: id === 'local' ? null : '10.0.0.1',
    port: id === 'local' ? null : 5181,
    fingerprint: null,
    isLocal: id === 'local',
    status: 'connected',
    ...extra,
  };
}

function setState(rail: Partial<MachineRailState> = {}, zoomFactor = 1) {
  mocks.state = {
    machineRail: {
      enabled: true,
      machineIds: ['local', 'b'],
      selectedId: 'local',
      shownId: 'local',
      pendingId: '',
      degradedIds: [],
      popupEvent: null,
      ...rail,
    },
    connections: {
      windowBackendId: 'local',
      pinnedVersion: '0.10.0',
      connectedIds: ['local', 'b'],
      connections: createCollection<ConnectionRecord, 'id'>('id', [
        record('local'),
        record('b', { daemonVersion: '0.9.0', updateSupported: true }),
        record('c'),
      ]),
    },
    guestSessions: {
      sessions: createCollection<GuestSessionRecord, 'id'>('id', []),
      connectedIds: [],
    },
    userPreferences: { zoomFactor },
  };
}

function pushPopup(command: FrameRailPopupCommand) {
  mocks.seq += 1;
  mocks.state = {
    ...mocks.state,
    machineRail: {
      ...(mocks.state.machineRail as Record<string, unknown>),
      popupEvent: { seq: mocks.seq, command },
    },
  };
  mocks.notify?.();
}

beforeEach(() => {
  mocks.dispatch.mockReset();
  mocks.navigateToSettings.mockClear();
  mocks.seq = 0;
  setState();
});

afterEach(() => {
  cleanup();
});

it('shows a relayed hover tooltip scaled by window zoom and clears it on tooltip-clear', async () => {
  setState({}, 1.25);
  render(MachineRailPopups);

  pushPopup({ kind: 'tooltip', label: 'Build box', y: 100 });
  const tip = await screen.findByTestId('machine-rail-tooltip');
  expect(tip.textContent?.trim()).toBe('Build box');
  expect(tip.style.top).toBe('80px');

  pushPopup({ kind: 'tooltip-clear' });
  await waitFor(() => expect(screen.queryByTestId('machine-rail-tooltip')).toBeNull());
});

it('opens the add/remove menu on add-menu and dispatches add requests', async () => {
  render(MachineRailPopups);

  pushPopup({ kind: 'add-menu', y: 140 });
  const addCandidate = await screen.findByTestId('machine-rail-add-item');
  expect(addCandidate.dataset.machineId).toBe('c');

  await fireEvent.click(addCandidate);
  expect(mocks.dispatch).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'machineRail/addRequested', payload: ['c'] }),
  );
});

it('opens another machine context menu with update and remove actions, and closes on close', async () => {
  render(MachineRailPopups);

  pushPopup({ kind: 'item-menu', id: 'b', y: 90 });
  await screen.findByTestId('machine-rail-item-menu');
  expect(screen.getByTestId('machine-rail-menu-update')).toBeTruthy();

  await fireEvent.click(screen.getByTestId('machine-rail-menu-update'));
  expect(mocks.dispatch).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'connections/workflowRequested',
      payload: expect.objectContaining({ intent: { kind: 'updateBackend', id: 'b' } }),
    }),
  );

  pushPopup({ kind: 'close' });
  await waitFor(() => expect(screen.queryByTestId('machine-rail-item-menu')).toBeNull());
});

it('toggles the add menu closed on a second add-menu command', async () => {
  render(MachineRailPopups);

  pushPopup({ kind: 'add-menu', y: 140 });
  await screen.findByTestId('machine-rail-add-menu');

  pushPopup({ kind: 'add-menu', y: 140 });
  await waitFor(() => expect(screen.queryByTestId('machine-rail-add-menu')).toBeNull());
});

it('replaces the anchor element at the new Y position when switching item-menu between two machines', async () => {
  setState({ machineIds: ['local', 'b', 'c'] });
  render(MachineRailPopups);

  pushPopup({ kind: 'item-menu', id: 'b', y: 90 });
  await screen.findByTestId('machine-rail-item-menu');
  const firstAnchor = screen.getByTestId('machine-rail-item-anchor');
  expect(firstAnchor.style.top).toBe('90px');

  pushPopup({ kind: 'item-menu', id: 'c', y: 170 });
  await waitFor(() => {
    const nextAnchor = screen.getByTestId('machine-rail-item-anchor');
    expect(nextAnchor).not.toBe(firstAnchor);
    expect(nextAnchor.style.top).toBe('170px');
  });
});

it('clears stale tooltip and menu state when the rail hides or the targeted machine is removed', async () => {
  render(MachineRailPopups);

  pushPopup({ kind: 'tooltip', label: 'Build box', y: 100 });
  await screen.findByTestId('machine-rail-tooltip');

  // Hide rail (1 machine left), then show it again: stale tooltip must not reappear.
  mocks.state = {
    ...mocks.state,
    machineRail: { ...(mocks.state.machineRail as Record<string, unknown>), machineIds: ['local'] },
  };
  mocks.notify?.();
  await waitFor(() => expect(screen.queryByTestId('machine-rail-tooltip')).toBeNull());

  mocks.state = {
    ...mocks.state,
    machineRail: {
      ...(mocks.state.machineRail as Record<string, unknown>),
      machineIds: ['local', 'b'],
    },
  };
  mocks.notify?.();
  await waitFor(() => expect(screen.queryByTestId('machine-rail-tooltip')).toBeNull());

  // Removing machine b while its item menu is open closes the menu.
  pushPopup({ kind: 'item-menu', id: 'b', y: 90 });
  await screen.findByTestId('machine-rail-item-menu');
  mocks.state = {
    ...mocks.state,
    machineRail: {
      ...(mocks.state.machineRail as Record<string, unknown>),
      machineIds: ['local', 'c'],
    },
  };
  mocks.notify?.();
  await waitFor(() => expect(screen.queryByTestId('machine-rail-item-menu')).toBeNull());
});
