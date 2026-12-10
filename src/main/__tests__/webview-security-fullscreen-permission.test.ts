/**
 * Regression: the app shell's video Full screen button (HTMLVideoElement /
 * Element.requestFullscreen) goes through the default session's 'fullscreen'
 * permission. It must be granted to trusted app-shell URLs and stay denied for
 * untrusted origins and for webview contents.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const electronMocks = vi.hoisted(() => ({
  appOn: vi.fn(),
  getAllWindows: vi.fn((): unknown[] => []),
  defaultSession: {
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
  },
  browserPanelSession: {
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    getUserAgent: vi.fn(() => 'Mozilla/5.0 Chrome/142.0.0.0 Electron/44.0.0'),
    setUserAgent: vi.fn(),
    webRequest: { onBeforeSendHeaders: vi.fn() },
  },
  systemPreferences: {
    getMediaAccessStatus: vi.fn((): string => 'not-determined'),
    askForMediaAccess: vi.fn(async (): Promise<boolean> => true),
  },
}));

vi.mock('electron', () => ({
  app: { on: electronMocks.appOn, getName: () => 'intent-cloudlands' },
  BrowserWindow: { getAllWindows: electronMocks.getAllWindows },
  session: {
    defaultSession: electronMocks.defaultSession,
    fromPartition: vi.fn(() => electronMocks.browserPanelSession),
  },
  shell: { openExternal: vi.fn(async () => undefined) },
  systemPreferences: electronMocks.systemPreferences,
}));

import { setupWebviewSecurity } from '../webview-security';

type RequestHandler = (
  webContents: unknown,
  permission: string,
  callback: (granted: boolean) => void,
  details: Record<string, unknown>,
) => void;
type CheckHandler = (
  webContents: unknown,
  permission: string,
  requestingOrigin: string,
  details: Record<string, unknown>,
) => boolean;

const appWindowContents = { getType: () => 'window', getURL: () => 'app://workspaces/hud' };
const webviewContents = { getType: () => 'webview', getURL: () => 'https://example.com/' };

function getHandlers(): { request: RequestHandler; check: CheckHandler } {
  const request = electronMocks.defaultSession.setPermissionRequestHandler.mock.calls[0]?.[0];
  const check = electronMocks.defaultSession.setPermissionCheckHandler.mock.calls[0]?.[0];
  if (!request || !check) throw new Error('permission handlers not registered');
  return { request, check };
}

function requestFullscreen(webContents: unknown, requestingUrl: string): boolean | undefined {
  const { request } = getHandlers();
  let granted: boolean | undefined;
  request(webContents, 'fullscreen', (g) => (granted = g), { requestingUrl });
  return granted;
}

describe('default-session fullscreen permission gate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupWebviewSecurity();
  });

  it('grants full screen to the trusted app shell', () => {
    expect(requestFullscreen(appWindowContents, 'app://workspaces/index.html')).toBe(true);
    const { check } = getHandlers();
    expect(check(appWindowContents, 'fullscreen', 'app://workspaces', {})).toBe(true);
  });

  it('denies full screen to untrusted origins', () => {
    expect(requestFullscreen(appWindowContents, 'https://example.com/')).toBe(false);
    const { check } = getHandlers();
    expect(check(appWindowContents, 'fullscreen', 'https://example.com', {})).toBe(false);
  });

  it('denies full screen to webview contents, even on a trusted URL', () => {
    expect(requestFullscreen(webviewContents, 'https://example.com/')).toBe(false);
    expect(requestFullscreen(webviewContents, 'app://workspaces/index.html')).toBe(false);
    const { check } = getHandlers();
    expect(check(webviewContents, 'fullscreen', 'app://workspaces', {})).toBe(false);
  });
});
