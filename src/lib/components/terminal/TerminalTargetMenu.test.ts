/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TerminalTarget } from '$lib/client/app-client';
import { targetRequest } from '$store/renderer/slices/terminals/sagas/terminal-creation-saga';
import TerminalTargetMenu from './TerminalTargetMenu.svelte';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const home: TerminalTarget = { kind: 'home', nodeId: 'm-a', label: 'Machine A', available: true };
const sandbox: TerminalTarget = {
  kind: 'agent',
  nodeId: 'm-b',
  remoteAgentId: 'agent-1',
  label: 'Sandbox agent',
  machineName: 'Machine B',
  available: true,
};
const machine: TerminalTarget = {
  kind: 'machine',
  nodeId: 'm-b',
  label: 'Machine B',
  available: true,
};
const offline: TerminalTarget = {
  kind: 'machine',
  nodeId: 'm-c',
  label: 'Machine C',
  available: false,
  reason: 'offline',
};

async function openMenu() {
  const trigger = screen.getByRole('button', { name: /new terminal/i });
  trigger.focus();
  await fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  await screen.findByRole('menu');
}

describe('TerminalTargetMenu', () => {
  it('without targets is a plain button that opens a terminal on the home', async () => {
    const onCreate = vi.fn();
    const loadTargets = vi.fn();
    render(TerminalTargetMenu, { props: { enabled: false, loadTargets, onCreate } });
    await fireEvent.click(screen.getByRole('button', { name: /new terminal/i }));
    expect(onCreate).toHaveBeenCalledExactlyOnceWith();
    expect(loadTargets).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('lists targets on open and creates on the chosen one', async () => {
    const onCreate = vi.fn();
    const loadTargets = vi.fn().mockResolvedValue([home, sandbox, machine, offline]);
    render(TerminalTargetMenu, { props: { enabled: true, loadTargets, onCreate } });
    await openMenu();
    expect(loadTargets).toHaveBeenCalledOnce();
    const row = await screen.findByRole('menuitem', { name: /Sandbox agent · Machine B/ });
    await fireEvent.click(row);
    await waitFor(() => expect(onCreate).toHaveBeenCalledExactlyOnceWith(sandbox));
  });

  it('disables a target that cannot open a terminal and says why', async () => {
    const onCreate = vi.fn();
    render(TerminalTargetMenu, {
      props: { enabled: true, loadTargets: () => Promise.resolve([home, offline]), onCreate },
    });
    await openMenu();
    const row = await screen.findByRole('menuitem', { name: /Machine C/ });
    expect(row.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText('Offline')).toBeTruthy();
    await fireEvent.click(row);
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('shows a failure instead of rows when the targets cannot be read', async () => {
    render(TerminalTargetMenu, {
      props: {
        enabled: true,
        loadTargets: () => Promise.reject(new Error('down')),
        onCreate: vi.fn(),
      },
    });
    await openMenu();
    expect(await screen.findByText("Couldn't load machines")).toBeTruthy();
  });
});

describe('targetRequest', () => {
  it('maps a picker row to the terminal.create target', () => {
    expect(targetRequest(sandbox)).toEqual({ kind: 'agent', remoteAgentId: 'agent-1' });
    expect(targetRequest(machine)).toEqual({ kind: 'machine', nodeId: 'm-b' });
    expect(targetRequest(home)).toEqual({ kind: 'home' });
    expect(targetRequest({ ...sandbox, remoteAgentId: undefined })).toEqual({ kind: 'home' });
  });
});
