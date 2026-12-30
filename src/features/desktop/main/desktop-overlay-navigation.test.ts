import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  windows: [] as any[],
  create: vi.fn(),
  focus: vi.fn(),
  show: vi.fn(),
  showRailMachine: vi.fn((_backendId: string): any => null),
  overlayWindows: new WeakSet<object>(),
  dockWindows: new WeakSet<object>(),
  dockAnnotationWindows: new WeakSet<object>(),
  dockCaptureEditorWindows: new WeakSet<object>(),
  intentAppWindows: new WeakSet<object>(),
}));
vi.mock('electron', () => ({
  app: { focus: mocks.focus, show: mocks.show },
  BrowserWindow: { getAllWindows: () => mocks.windows },
  screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
}));
// A frame shows `backend`; its view of that machine is `webContents`. A HUD is no frame.
vi.mock('../../../main/frames', () => ({
  isFrame: (window: any) => !window.url.includes('/hud'),
  shownMachine: (window: any) => window.backend,
  rendererFor: (window: any, id: string) => (window.backend === id ? window.webContents : null),
}));
vi.mock('../../../main/window', () => ({ createWindowForSession: mocks.create }));
vi.mock('../../../main/machine-rail-state', () => ({ showRailMachine: mocks.showRailMachine }));
vi.mock('../../../shared/main/desktop-overlay-window', () => ({
  isDesktopOverlayWindow: (window: any) => mocks.overlayWindows.has(window),
}));
vi.mock('../../../main/dock-window-identity', () => ({
  isDockWindow: (window: any) => mocks.dockWindows.has(window),
}));
vi.mock('../../../main/dock-annotation-identity', () => ({
  isDockAnnotationWindow: (window: any) => mocks.dockAnnotationWindows.has(window),
}));
vi.mock('../../../main/dock-capture-editor-identity', () => ({
  isDockCaptureEditorWindow: (window: any) => mocks.dockCaptureEditorWindows.has(window),
}));
vi.mock('../../../main/intent-app-windows', () => ({
  isIntentAppWindow: (window: any) => mocks.intentAppWindows.has(window),
}));
import {
  __resetBackgroundBrowserHostForTesting,
  markBackgroundBrowserHostWindow,
} from '../../../main/background-browser-host';
import { markPrintWindow } from '../../../main/print-window';
import {
  focusDesktopOwningWindow,
  hideIntentWindowsForDesktopControl,
  openDesktopControllingAgent,
  unhideIntentWindows,
} from './desktop-overlay-navigation';

function window(
  backend: string,
  path: string,
  opts: {
    visible?: boolean;
    minimized?: boolean;
    fullScreen?: boolean;
    destroyed?: boolean;
    offscreen?: boolean;
  } = {},
) {
  let visible = opts.visible ?? true;
  let destroyed = opts.destroyed ?? false;
  return {
    backend,
    url: `app://workspaces${path}`,
    isDestroyed: () => destroyed,
    isVisible: () => visible,
    isMinimized: () => opts.minimized ?? true,
    isFullScreen: () => opts.fullScreen ?? false,
    once: vi.fn(),
    restore: vi.fn(),
    hide: vi.fn(() => {
      visible = false;
    }),
    show: vi.fn(() => {
      visible = true;
    }),
    showInactive: vi.fn(() => {
      visible = true;
    }),
    focus: vi.fn(),
    markDestroyed() {
      destroyed = true;
    },
    webContents: {
      getURL: () => `app://workspaces${path}`,
      isDestroyed: () => destroyed,
      isLoadingMainFrame: () => false,
      isOffscreen: () => opts.offscreen ?? false,
      send: vi.fn(),
    },
  };
}
const identity = { backendId: 'remote-a', workspaceId: 'space/#a', agentId: 'agent&a' };
beforeEach(() => {
  mocks.windows.length = 0;
  mocks.create.mockReset();
  mocks.focus.mockReset();
  mocks.show.mockReset();
  mocks.showRailMachine.mockReset().mockReturnValue(null);
});

/** A window that keeps the owning machine in its rail, as a hidden machine renderer. */
function railMachine(ready: Promise<boolean> = Promise.resolve(true)) {
  const rail = window('local', '/workspace/home');
  const contents = { isDestroyed: () => false, send: vi.fn() };
  mocks.windows.push(rail);
  mocks.showRailMachine.mockImplementation((backendId: string) =>
    backendId === identity.backendId ? { window: rail, contents, ready } : null,
  );
  return { rail, contents };
}
it('targets the owning backend/workspace and excludes overlay and diagnostic windows', async () => {
  const wrongBackend = window('remote-b', '/workspace/space%2F%23a');
  const overlay = window('remote-a', '/desktop-overlay?kind=controls');
  const hud = window('remote-a', '/hud');
  const console = window('remote-a', '/dev-console');
  const other = window('remote-a', '/workspace/other');
  const target = window('remote-a', '/workspace/space%2F%23a');
  mocks.windows.push(wrongBackend, overlay, hud, console, other, target);
  await openDesktopControllingAgent(identity);
  expect(target.restore).toHaveBeenCalledOnce();
  expect(target.focus).toHaveBeenCalledOnce();
  const [event, route] = target.webContents.send.mock.calls[0];
  expect(event).toBe('navigate');
  const parsed = new URL(route, 'https://example.test');
  expect(parsed.pathname).toBe('/desktop-control-agent');
  expect(parsed.searchParams.get('workspaceId')).toBe(identity.workspaceId);
  expect(parsed.searchParams.get('agentId')).toBe(identity.agentId);
  expect(
    mocks.windows.filter((w) => w !== target).every((w) => w.focus.mock.calls.length === 0),
  ).toBe(true);
});
it('opens a correctly bound window with the exact navigation target when only overlays survive', async () => {
  mocks.windows.push(
    window('remote-a', '/desktop-overlay?kind=controls'),
    window('remote-b', '/workspace/other'),
  );
  await openDesktopControllingAgent(identity);
  expect(mocks.create).toHaveBeenCalledWith(
    expect.objectContaining({
      route: '/desktop-control-agent?workspaceId=space%2F%23a&agentId=agent%26a',
    }),
    false,
    'remote-a',
  );
});
it('does not lose navigation to an uninitialized or loading renderer', async () => {
  const blank = window('remote-a', '/');
  blank.webContents.getURL = () => 'about:blank';
  const loading = window('remote-a', '/workspace/space%2F%23a');
  loading.webContents.isLoadingMainFrame = () => true;
  mocks.windows.push(blank, loading);
  await openDesktopControllingAgent(identity);
  expect(blank.webContents.send).not.toHaveBeenCalled();
  expect(loading.webContents.send).not.toHaveBeenCalled();
  expect(mocks.create).toHaveBeenCalledOnce();
});

it('refocuses the owning workspace window without navigating, stealing focus on macOS', () => {
  const other = window('remote-a', '/workspace/other');
  const target = window('remote-a', '/workspace/space%2F%23a');
  mocks.windows.push(window('remote-b', '/workspace/space%2F%23a'), other, target);
  expect(focusDesktopOwningWindow(identity, 'darwin')).toBe(true);
  expect(target.restore).toHaveBeenCalledOnce();
  expect(mocks.show).toHaveBeenCalledOnce();
  expect(mocks.focus).toHaveBeenCalledWith({ steal: true });
  expect(target.show).toHaveBeenCalledOnce();
  expect(target.focus).toHaveBeenCalledOnce();
  expect(target.webContents.send).not.toHaveBeenCalled();
  expect(other.focus).not.toHaveBeenCalled();
});
it('refocuses without app-level focus stealing on Windows', () => {
  const target = window('remote-a', '/workspace/space%2F%23a');
  mocks.windows.push(target);
  expect(focusDesktopOwningWindow(identity, 'win32')).toBe(true);
  expect(mocks.show).not.toHaveBeenCalled();
  expect(mocks.focus).not.toHaveBeenCalled();
  expect(target.focus).toHaveBeenCalledOnce();
});
it('never opens a window to refocus when the owning backend has none', () => {
  mocks.windows.push(
    window('remote-b', '/workspace/space%2F%23a'),
    window('remote-a', '/desktop-overlay?kind=glow'),
  );
  expect(focusDesktopOwningWindow(identity, 'darwin')).toBe(false);
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.focus).not.toHaveBeenCalled();
});

it('switches a rail to the owning machine and navigates it once ready, instead of opening a window', async () => {
  let markReady: (started: boolean) => void = () => {};
  const { rail, contents } = railMachine(new Promise<boolean>((resolve) => (markReady = resolve)));
  const opened = openDesktopControllingAgent(identity);
  await Promise.resolve();
  expect(mocks.showRailMachine).toHaveBeenCalledWith('remote-a');
  expect(rail.focus).toHaveBeenCalledOnce();
  expect(contents.send).not.toHaveBeenCalled();
  markReady(true);
  await opened;
  expect(contents.send).toHaveBeenCalledWith(
    'navigate',
    '/desktop-control-agent?workspaceId=space%2F%23a&agentId=agent%26a',
  );
  expect(rail.webContents.send).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
});
it('prefers a window of the owning machine over switching a rail', async () => {
  const { contents } = railMachine();
  const target = window('remote-a', '/workspace/space%2F%23a');
  mocks.windows.push(target);
  await openDesktopControllingAgent(identity);
  expect(target.webContents.send).toHaveBeenCalledOnce();
  expect(mocks.showRailMachine).not.toHaveBeenCalled();
  expect(contents.send).not.toHaveBeenCalled();
});
it('refocuses by switching a rail to the owning machine, without navigating', () => {
  const { rail, contents } = railMachine();
  expect(focusDesktopOwningWindow(identity, 'darwin')).toBe(true);
  expect(mocks.showRailMachine).toHaveBeenCalledWith('remote-a');
  expect(mocks.focus).toHaveBeenCalledWith({ steal: true });
  expect(rail.focus).toHaveBeenCalledOnce();
  expect(contents.send).not.toHaveBeenCalled();
});
it('opens a window of its own when the rail machine does not start in time', async () => {
  const { contents } = railMachine(Promise.resolve(false));
  await openDesktopControllingAgent(identity);
  expect(contents.send).not.toHaveBeenCalled();
  expect(mocks.create).toHaveBeenCalledWith(
    expect.objectContaining({
      route: '/desktop-control-agent?workspaceId=space%2F%23a&agentId=agent%26a',
    }),
    false,
    'remote-a',
  );
});

it('calls app.show and app.focus on macOS when opening the controlling agent (frame and rail)', async () => {
  const target = window('remote-a', '/workspace/space%2F%23a');
  mocks.windows.push(target);
  await openDesktopControllingAgent(identity, 'darwin');
  expect(mocks.show).toHaveBeenCalledOnce();
  expect(mocks.focus).toHaveBeenCalledWith({ steal: true });
  expect(target.show).toHaveBeenCalledOnce();
  expect(target.focus).toHaveBeenCalledOnce();

  mocks.windows.length = 0;
  mocks.show.mockReset();
  mocks.focus.mockReset();
  const { rail } = railMachine();
  await openDesktopControllingAgent(identity, 'darwin');
  expect(mocks.show).toHaveBeenCalledOnce();
  expect(mocks.focus).toHaveBeenCalledWith({ steal: true });
  expect(rail.show).toHaveBeenCalledOnce();

  mocks.show.mockReset();
  mocks.focus.mockReset();
  await openDesktopControllingAgent(identity, 'win32');
  expect(mocks.show).not.toHaveBeenCalled();
  expect(mocks.focus).not.toHaveBeenCalled();
});

it('hides only visible non-minimized non-fullscreen app windows and skips overlays, dock, intent apps, and offscreen windows', () => {
  const main = window('remote-a', '/workspace/a', { visible: true, minimized: false });
  const secondary = window('remote-b', '/workspace/b', { visible: true, minimized: false });
  const alreadyHidden = window('remote-a', '/workspace/c', { visible: false, minimized: false });
  const minimized = window('remote-a', '/workspace/d', { visible: true, minimized: true });
  const destroyed = window('remote-a', '/workspace/dead', {
    visible: true,
    minimized: false,
    destroyed: true,
  });
  const fullScreen = window('remote-a', '/workspace/e', {
    visible: true,
    minimized: false,
    fullScreen: true,
  });
  const overlay = window('remote-a', '/desktop-overlay?kind=controls', {
    visible: true,
    minimized: false,
  });
  const dock = window('remote-a', '/dock', { visible: true, minimized: false });
  const dockAnnotation = window('remote-a', '/dock-annotation', {
    visible: true,
    minimized: false,
  });
  const dockCapture = window('remote-a', '/dock-capture', { visible: true, minimized: false });
  const intentApp = window('remote-a', '/intent-app', { visible: true, minimized: false });
  const offscreen = window('remote-a', '/offscreen', {
    visible: true,
    minimized: false,
    offscreen: true,
  });
  const bgHost = window('remote-a', '/', { visible: true, minimized: false });
  const printWin = window('remote-a', '/', { visible: true, minimized: false });
  const throwing = window('remote-a', '/workspace/throws', { visible: true, minimized: false });
  throwing.hide.mockImplementation(() => {
    throw new Error('cannot hide');
  });
  mocks.overlayWindows.add(overlay);
  mocks.dockWindows.add(dock);
  mocks.dockAnnotationWindows.add(dockAnnotation);
  mocks.dockCaptureEditorWindows.add(dockCapture);
  mocks.intentAppWindows.add(intentApp);
  markBackgroundBrowserHostWindow(bgHost as never, 'remote-a');
  markPrintWindow(printWin as never);
  mocks.windows.push(
    main,
    throwing,
    secondary,
    alreadyHidden,
    minimized,
    destroyed,
    fullScreen,
    overlay,
    dock,
    dockAnnotation,
    dockCapture,
    intentApp,
    offscreen,
    bgHost,
    printWin,
  );

  try {
    const hidden = hideIntentWindowsForDesktopControl('darwin');
    expect(hidden).toEqual([main, secondary]);
    expect(main.hide).toHaveBeenCalledOnce();
    expect(secondary.hide).toHaveBeenCalledOnce();
    for (const skipped of [
      alreadyHidden,
      minimized,
      destroyed,
      fullScreen,
      overlay,
      dock,
      dockAnnotation,
      dockCapture,
      intentApp,
      offscreen,
      bgHost,
      printWin,
    ]) {
      expect(skipped.hide).not.toHaveBeenCalled();
    }

    // On Windows, borderless fullscreen windows are hidden as normal windows.
    const winHidden = hideIntentWindowsForDesktopControl('win32');
    expect(winHidden).toEqual([fullScreen]);
    expect(fullScreen.hide).toHaveBeenCalledOnce();
  } finally {
    __resetBackgroundBrowserHostForTesting();
  }
});

it('unhides still-hidden windows with showInactive, skips destroyed or already-visible ones, and tolerates per-window errors', () => {
  const stillHidden = window('remote-a', '/workspace/a', { visible: false, minimized: false });
  const throwing = window('remote-a', '/workspace/throws', { visible: false, minimized: false });
  throwing.showInactive.mockImplementation(() => {
    throw new Error('cannot show');
  });
  const afterThrowing = window('remote-a', '/workspace/after', {
    visible: false,
    minimized: false,
  });
  const alreadyVisible = window('remote-a', '/workspace/b', { visible: true, minimized: false });
  const destroyed = window('remote-a', '/workspace/c', { visible: false, minimized: false });
  destroyed.markDestroyed();

  unhideIntentWindows([stillHidden, throwing, afterThrowing, alreadyVisible, destroyed] as any);
  expect(stillHidden.showInactive).toHaveBeenCalledOnce();
  expect(stillHidden.focus).not.toHaveBeenCalled();
  expect(afterThrowing.showInactive).toHaveBeenCalledOnce();
  expect(alreadyVisible.showInactive).not.toHaveBeenCalled();
  expect(destroyed.showInactive).not.toHaveBeenCalled();
});
