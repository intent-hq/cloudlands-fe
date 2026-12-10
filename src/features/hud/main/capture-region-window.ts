/**
 * Region screenshots where the OS has no selection UI Intent can drive (Windows, Linux).
 *
 * The display under the cursor is frozen first, so the overlay, the dock and any menu
 * closing animation can never appear in the image. An isolated overlay then shows that
 * frame edge to edge; the dragged area is cropped from the frozen pixels in physical
 * pixels. Every way out (Escape, right click, closing the overlay, a display change, the
 * caller aborting, a forgotten selection) settles exactly once and destroys the overlay.
 */
import {
  BrowserWindow,
  desktopCapturer,
  ipcMain,
  screen,
  type Display,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type NativeImage,
} from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DockMediaCapture } from '../../../shared/dock-media-edit';
import type { DockNativeResult } from '../../../shared/dock-evidence';
import {
  CAPTURE_REGION_CHANNELS,
  CAPTURE_REGION_ROUTE,
  captureRegionPixels,
  type CaptureRegionSelection,
} from '../../../shared/capture-region';
import { registerDesktopOverlayWindow } from '../../../shared/main/desktop-overlay-window';
import { fixWebContentsZoom } from '../../../main/fixed-zoom';

export interface CaptureRegionImage {
  png: Buffer;
  width: number;
  height: number;
  displayScale: number;
  capture: DockMediaCapture;
}

/** A closing menu or tooltip must be gone before the display is frozen. */
const FREEZE_SETTLE_MS = 120;
const READY_TIMEOUT_MS = 10_000;
/** Long enough to choose calmly; a forgotten selection must not hold the capture lease. */
const SELECTION_TIMEOUT_MS = 5 * 60_000;

const cancelled = (): { ok: false; error: 'unavailable'; detail: 'cancelled' } => ({
  ok: false,
  error: 'unavailable',
  detail: 'cancelled',
});

function overlayUrl(): string {
  return process.env.NODE_ENV === 'development'
    ? `http://127.0.0.1:${process.env.DEV_PORT || '5190'}${CAPTURE_REGION_ROUTE}`
    : `app://workspaces${CAPTURE_REGION_ROUTE}`;
}

function preloadPath(): string {
  return path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../preload-build/preload/capture-region.js',
  );
}

/** One display's pixels at its physical size. Linux portals may omit display ids. */
async function freeze(display: Display): Promise<NativeImage | null> {
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    fetchWindowIcons: false,
    thumbnailSize: {
      width: Math.round(display.bounds.width * display.scaleFactor),
      height: Math.round(display.bounds.height * display.scaleFactor),
    },
  });
  const source =
    sources.find((row) => row.display_id === String(display.id)) ??
    (sources.length === 1 && screen.getAllDisplays().length === 1 ? sources[0] : undefined);
  return source && !source.thumbnail.isEmpty() ? source.thumbnail : null;
}

function sameDisplay(a: Display, b: Display | undefined): boolean {
  return (
    !!b &&
    a.id === b.id &&
    a.scaleFactor === b.scaleFactor &&
    a.bounds.x === b.bounds.x &&
    a.bounds.y === b.bounds.y &&
    a.bounds.width === b.bounds.width &&
    a.bounds.height === b.bounds.height
  );
}

let active = false;

/** The person drags an area on the display under the cursor; dismissing it is `cancelled`. */
export async function selectCaptureRegion(
  signal?: AbortSignal,
): Promise<DockNativeResult<CaptureRegionImage>> {
  if (active) return { ok: false, error: 'unavailable' };
  active = true;
  try {
    await new Promise((resolve) => setTimeout(resolve, FREEZE_SETTLE_MS));
    if (signal?.aborted) return cancelled();
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const frozen = await freeze(display);
    if (!frozen) return { ok: false, error: 'failed', detail: 'selection' };
    if (signal?.aborted) return cancelled();
    const selection = await select(display, frozen, signal);
    if (!selection.ok) return selection;
    const size = frozen.getSize();
    const crop = captureRegionPixels(selection.value, size);
    if (!crop) return cancelled();
    const png = frozen.crop(crop).toPNG();
    // Screen points of the kept area, so retake and the editor know what was captured.
    const points = {
      x: display.bounds.x + Math.round((crop.x * display.bounds.width) / size.width),
      y: display.bounds.y + Math.round((crop.y * display.bounds.height) / size.height),
      w: Math.max(1, Math.round((crop.width * display.bounds.width) / size.width)),
      h: Math.max(1, Math.round((crop.height * display.bounds.height) / size.height)),
    };
    return {
      ok: true,
      value: {
        png,
        width: crop.width,
        height: crop.height,
        displayScale: crop.width / points.w,
        capture: {
          mode: 'region',
          frame: {
            displayId: display.id,
            rect: points,
            coordinateSpace: 'screen-points-top-left',
          },
        },
      },
    };
  } catch {
    return { ok: false, error: 'failed', detail: 'selection' };
  } finally {
    active = false;
  }
}

function select(
  display: Display,
  frozen: NativeImage,
  signal?: AbortSignal,
): Promise<DockNativeResult<CaptureRegionSelection>> {
  const returnFocus = BrowserWindow.getFocusedWindow();
  const url = overlayUrl();
  const window = new BrowserWindow({
    ...display.bounds,
    show: false,
    frame: false,
    backgroundColor: '#000000',
    hasShadow: false,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    enableLargerThanScreen: true,
    roundedCorners: false,
    webPreferences: {
      preload: preloadPath(),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  // Native identity before any document loads: no app theme, translucency or menu bar.
  registerDesktopOverlayWindow(window);
  fixWebContentsZoom(window.webContents);
  // Above the taskbar and every app window.
  window.setAlwaysOnTop(true, 'screen-saver');
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());

  return new Promise((resolve) => {
    let settled = false;
    const cleanup: (() => void)[] = [];
    const finish = (result: DockNativeResult<CaptureRegionSelection>) => {
      if (settled) return;
      settled = true;
      for (const step of cleanup) step();
      if (!window.isDestroyed()) window.destroy();
      // The dock restores itself; a chat window gets its keyboard focus back.
      if (returnFocus && !returnFocus.isDestroyed() && returnFocus.isVisible()) returnFocus.focus();
      resolve(result);
    };
    const authorized = (event: IpcMainEvent | IpcMainInvokeEvent) =>
      !settled &&
      !window.isDestroyed() &&
      event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame &&
      event.sender.getURL() === url;

    let dataUrl: string | null = null;
    const onFrame = (event: IpcMainInvokeEvent) => {
      if (!authorized(event)) return null;
      const { width, height } = frozen.getSize();
      // JPEG paints a large display quickly; the kept pixels come from the frozen image.
      dataUrl ??= `data:image/jpeg;base64,${frozen.toJPEG(92).toString('base64')}`;
      return { dataUrl, width, height };
    };
    const onReady = (event: IpcMainEvent) => {
      if (!authorized(event) || window.isVisible()) return;
      clearTimeout(readyTimer);
      // Re-applied once shown: Windows can scale a new window's size by the wrong display.
      window.setBounds(display.bounds);
      window.show();
      window.setBounds(display.bounds);
      window.moveTop();
      window.focus();
      window.webContents.focus();
    };
    const onDone = (event: IpcMainEvent, selection: unknown) => {
      if (!authorized(event)) return;
      finish(
        selection && typeof selection === 'object'
          ? { ok: true, value: selection as CaptureRegionSelection }
          : cancelled(),
      );
    };
    ipcMain.handle(CAPTURE_REGION_CHANNELS.FRAME, onFrame);
    ipcMain.on(CAPTURE_REGION_CHANNELS.READY, onReady);
    ipcMain.on(CAPTURE_REGION_CHANNELS.DONE, onDone);
    cleanup.push(() => {
      ipcMain.removeHandler(CAPTURE_REGION_CHANNELS.FRAME);
      ipcMain.removeListener(CAPTURE_REGION_CHANNELS.READY, onReady);
      ipcMain.removeListener(CAPTURE_REGION_CHANNELS.DONE, onDone);
    });

    // The frozen frame no longer matches a changed display.
    const displaysChanged = () => {
      const now = screen.getAllDisplays().find((row) => row.id === display.id);
      if (!sameDisplay(display, now)) finish(cancelled());
    };
    for (const name of ['display-removed', 'display-metrics-changed'] as const) {
      screen.on(name as 'display-removed', displaysChanged);
      cleanup.push(() => screen.removeListener(name as 'display-removed', displaysChanged));
    }
    const abort = () => finish(cancelled());
    signal?.addEventListener('abort', abort, { once: true });
    cleanup.push(() => signal?.removeEventListener('abort', abort));
    const readyTimer = setTimeout(
      () => finish({ ok: false, error: 'failed', detail: 'selection' }),
      READY_TIMEOUT_MS,
    );
    const selectionTimer = setTimeout(abort, SELECTION_TIMEOUT_MS);
    cleanup.push(() => {
      clearTimeout(readyTimer);
      clearTimeout(selectionTimer);
    });
    // Alt+F4, a crash or a reload ends the selection.
    window.on('closed', abort);
    window.webContents.on('render-process-gone', abort);
    window.webContents.on('did-start-loading', () => {
      if (window.isVisible()) abort();
    });
    if (signal?.aborted) return abort();
    window.loadURL(url).catch(() => finish({ ok: false, error: 'failed', detail: 'selection' }));
  });
}
