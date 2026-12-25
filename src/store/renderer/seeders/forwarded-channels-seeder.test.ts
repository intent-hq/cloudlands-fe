import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// test-setup stubs the bridge globally; the probe needs seeders to see the
// real bridge (e.g. `isElectron()` reads `window.electronAPI`).
vi.mock('$lib/electron-bridge', async (importOriginal) => importOriginal());
// Record every seeder registration: the router keeps only the last one per channel.
vi.mock('$shared/ipc-mock-router', async (importOriginal) => {
  const router = await importOriginal<typeof import('$shared/ipc-mock-router')>();
  return { ...router, registerMockIpcHandler: vi.fn(router.registerMockIpcHandler) };
});

import './index';
import { mockInvoke, registerMockIpcHandler } from '$shared/ipc-mock-router';
import { FORWARDED_IPC_CHANNELS, IPC_CHANNELS } from '$shared/ipc-registry';
import {
  probeSeederForwarding,
  withElectronUserAgent,
} from '../../../test/ipc-seeder-forward-probe';

const { CONNECTIONS, MACHINE_SETUP } = IPC_CHANNELS;
type BridgeWindow = { electronAPI?: unknown };

describe('channels marked forwarded in the IPC registry', () => {
  it('marks the main-owned channels', () => {
    expect(FORWARDED_IPC_CHANNELS.has(CONNECTIONS.WORKSPACE_CARDS)).toBe(true);
    expect(FORWARDED_IPC_CHANNELS.has(MACHINE_SETUP.SSH_START)).toBe(true);
  });

  it('are registered by the shared seeder only', () => {
    const registrations = new Map<string, number>();
    for (const [channel] of vi.mocked(registerMockIpcHandler).mock.calls) {
      registrations.set(channel, (registrations.get(channel) ?? 0) + 1);
    }
    const shared = [...FORWARDED_IPC_CHANNELS.keys()].filter(
      (channel) => registrations.get(channel) !== 1,
    );
    expect(
      shared,
      'A channel marked `forwarded(...)` in src/shared/ipc-registry.ts must not also be ' +
        'registered by a hand-written seeder: drop the custom handler, or drop the mark.',
    ).toEqual([]);
  });

  it('forward verbatim to main', async () => {
    const notVerbatim = await withElectronUserAgent(async () => {
      const failed: string[] = [];
      for (const channel of FORWARDED_IPC_CHANNELS.keys()) {
        if (!(await probeSeederForwarding(channel)).verbatim) failed.push(channel);
      }
      return failed;
    });
    expect(notVerbatim).toEqual([]);
  });

  describe('without a desktop bridge', () => {
    let saved: unknown;
    beforeEach(() => {
      saved = (window as unknown as BridgeWindow).electronAPI;
      delete (window as unknown as BridgeWindow).electronAPI;
    });
    afterEach(() => {
      (window as unknown as BridgeWindow).electronAPI = saved;
    });

    it('every marked channel resolves instead of rejecting', async () => {
      const rejected: string[] = [];
      for (const channel of FORWARDED_IPC_CHANNELS.keys()) {
        await mockInvoke(channel, {}).catch(() => rejected.push(channel));
      }
      expect(rejected).toEqual([]);
    });

    it.each([
      [CONNECTIONS.OPEN, { id: 'm1' }, { status: 'opened', id: 'm1' }],
      [CONNECTIONS.WORKSPACE_CARDS, { id: 'm1' }, { status: 'unknown-backend' }],
      [CONNECTIONS.PAIR_LINK_INSPECT, { uri: 'x' }, { ok: false, code: 'failed' }],
      [CONNECTIONS.PAIR_LINK_COMMIT, { pendingId: 'p' }, { ok: false, code: 'failed' }],
      [CONNECTIONS.PAIR_LINK_DISCARD, { pendingId: 'p' }, { ok: true }],
      [MACHINE_SETUP.SSH_DEFAULTS, undefined, { agent: false }],
      [MACHINE_SETUP.SSH_START, {}, { ok: false, code: 'busy' }],
      [IPC_CHANNELS.RECENT_AGENTS.LIST, undefined, []],
    ])('%s answers the browser fallback', async (channel, arg, expected) => {
      await expect(mockInvoke(channel, arg)).resolves.toEqual(expected);
    });

    // The answers the hand-written bridge seeders gave before these channels moved here.
    const autoUpdateUnavailable = {
      success: false,
      error: { message: 'Auto-update is not available in this build' },
    };
    const releaseNotesUnavailable = {
      success: false,
      error: { message: 'Release notes are not available in this build' },
    };
    const userActivityUnavailable = {
      success: false,
      error: 'User-activity read tracking is not available in this build',
    };
    const { AUTO_UPDATE, BROWSER, BROWSER_VIEW, RELEASE_NOTES, TAB_WINDOW, USER_ACTIVITY, WINDOW } =
      IPC_CHANNELS;
    it.each<[string, unknown]>([
      ...[
        AUTO_UPDATE.CHECK_MANUAL,
        AUTO_UPDATE.DOWNLOAD,
        AUTO_UPDATE.INSTALL,
        AUTO_UPDATE.DISMISS_DOWNLOADED_TOAST,
        AUTO_UPDATE.GET_STATE,
        AUTO_UPDATE.SET_CHANNEL,
        AUTO_UPDATE.SET_SHARE_STATISTICS,
      ].map((channel): [string, unknown] => [channel, autoUpdateUnavailable]),
      ...[RELEASE_NOTES.GET, RELEASE_NOTES.GET_PENDING, RELEASE_NOTES.DISMISS].map(
        (channel): [string, unknown] => [channel, releaseNotesUnavailable],
      ),
      ...[USER_ACTIVITY.MARK_NOTE_READ, USER_ACTIVITY.GET_UNREAD_NOTE_IDS].map(
        (channel): [string, unknown] => [channel, userActivityUnavailable],
      ),
      [IPC_CHANNELS.DEEP_LINK.CONSUME_PENDING, { actions: [] }],
      [WINDOW.SET_DOCK_POINTER_REGION, { success: false, supported: false }],
      [WINDOW.DOCK_RENDERER_READY, { shown: false }],
      ...[
        BROWSER.LIST_TABS_RESPONSE,
        BROWSER.REGISTER_TAB,
        BROWSER.REPORT_TAB_BOUNDS,
        BROWSER.SET_TAB_VIEWPORT,
        BROWSER.OPEN_DEVTOOLS_PANEL,
        BROWSER.CLEAR_AGENT_TABS,
        BROWSER.BACKGROUND_HOSTED_WORKSPACES,
        BROWSER_VIEW.GET_LAB,
        BROWSER_VIEW.SET_LAB,
        BROWSER_VIEW.CREATE,
        BROWSER_VIEW.DESTROY,
        BROWSER_VIEW.STATE,
        BROWSER_VIEW.DESTROY_WORKSPACE,
        BROWSER_VIEW.SET_PLACEMENT,
        BROWSER_VIEW.DETACH,
        BROWSER_VIEW.COMMAND,
        TAB_WINDOW.OPEN,
        TAB_WINDOW.GET,
        TAB_WINDOW.UPDATE,
        TAB_WINDOW.MOVE_BACK,
        TAB_WINDOW.CLOSE_TAB,
        TAB_WINDOW.IS_OPEN,
        TAB_WINDOW.FOCUS,
        IPC_CHANNELS.QUIT_CONFIRMATION.ACK,
        IPC_CHANNELS.QUIT_CONFIRMATION.RESPONSE,
        IPC_CHANNELS.INVITE_CONSENT.ACK,
        IPC_CHANNELS.INVITE_CONSENT.RESPONSE,
        IPC_CHANNELS.INVITE_NOTICE.ACK,
        IPC_CHANNELS.INVITE_NOTICE.RESPONSE,
        IPC_CHANNELS.INVITE_PROGRESS.ACK,
        IPC_CHANNELS.INVITE_PROGRESS.RESPONSE,
        IPC_CHANNELS.APP.SET_LANGUAGE_PREFERENCE,
        IPC_CHANNELS.LOG.PERSIST_RENDERER_LOGS,
        WINDOW.SET_IN_WORKSPACE,
        WINDOW.SET_OPEN_WORKSPACE_TABS,
        WINDOW.SET_THEME,
        WINDOW.SET_TITLE,
        WINDOW.SET_BROWSER_FOCUSED,
        WINDOW.SWITCH_DOCK_BACKEND,
        WINDOW.SET_TRANSLUCENCY,
        WINDOW.SET_MENU_BAR_AUTO_HIDE,
        WINDOW.SHOW_APPLICATION_MENU,
        WINDOW.CYCLE_FOCUS,
        WINDOW.CLOSE,
        IPC_CHANNELS.APP.GET_VERSION,
      ].map((channel): [string, unknown] => [channel, undefined]),
    ])('former bridge channel %s keeps its browser fallback', async (channel, expected) => {
      expect(FORWARDED_IPC_CHANNELS.has(channel)).toBe(true);
      await expect(mockInvoke(channel, { probe: true })).resolves.toEqual(expected);
    });

    it('reads full-screen state from the document', async () => {
      await expect(mockInvoke(WINDOW.GET_FULL_SCREEN, {})).resolves.toEqual({
        success: true,
        fullScreen: false,
      });
      Object.defineProperty(document, 'fullscreenElement', {
        configurable: true,
        get: () => document.documentElement,
      });
      try {
        await expect(mockInvoke(WINDOW.GET_FULL_SCREEN, {})).resolves.toEqual({
          success: true,
          fullScreen: true,
        });
      } finally {
        delete (document as { fullscreenElement?: unknown }).fullscreenElement;
      }
    });

    it('returns a fresh fallback each call', async () => {
      const first = await mockInvoke(IPC_CHANNELS.MACHINE_RAIL.GET_STATE);
      (first as { machineIds: string[] }).machineIds.push('mutated');
      const second = await mockInvoke(IPC_CHANNELS.MACHINE_RAIL.GET_STATE);
      expect((second as { machineIds: string[] }).machineIds).not.toContain('mutated');
    });
  });

  describe('with the browser-mock bridge (0.0.0-browser)', () => {
    let saved: unknown;

    beforeEach(() => {
      saved = (window as unknown as BridgeWindow).electronAPI;
    });

    afterEach(() => {
      (window as unknown as BridgeWindow).electronAPI = saved;
    });

    it('returns every forwarded channel browser fallback without recursing', async () => {
      let depth = 0;
      const invokeSpy = vi.fn((channel: string, payload?: unknown) => {
        if (++depth > 2) {
          throw new Error(`Recursive mock bridge invoke on '${channel}'`);
        }
        return mockInvoke(channel, payload).finally(() => {
          depth -= 1;
        });
      });
      (window as unknown as BridgeWindow).electronAPI = {
        versions: { electron: '0.0.0-browser' },
        invoke: invokeSpy,
      };

      const arg = { id: 'm1' };
      for (const [channel, browserFallback] of FORWARDED_IPC_CHANNELS.entries()) {
        await expect(mockInvoke(channel, arg)).resolves.toEqual(browserFallback(arg));
      }
      expect(invokeSpy).not.toHaveBeenCalled();
    });
  });
});
