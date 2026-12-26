import type { BrowserWindowConstructorOptions } from 'electron';
import { isIntentOs } from '../intent-os';

const TRANSPARENT_WINDOW_BACKGROUND = '#00000000';
const DARK_WINDOW_BACKGROUND = '#0a0a0a';
const LIGHT_WINDOW_BACKGROUND = '#ffffff';
const MAC_WINDOW_VIBRANCY = 'under-window' as const;

/**
 * Main-process mirror of the renderer's "Translucent window" preference. The
 * preference itself lives in renderer storage; the renderer reports it over
 * `window:set-translucency` so windows created afterwards start in the right
 * state instead of flashing the native blur on.
 */
let windowTranslucencyEnabled = true;

export function isWindowTranslucencyEnabled(): boolean {
  return windowTranslucencyEnabled;
}

export function setWindowTranslucencyEnabled(enabled: boolean): void {
  windowTranslucencyEnabled = enabled;
}

/**
 * Main-process mirror of the "Auto-hide menu bar" preference (Linux). Seeded
 * from local prefs before the first window opens and kept current by
 * `window:set-menu-bar-auto-hide`. Unsaved, it is on for Intent OS (the
 * renderer has the same default), so its first window opens without one.
 */
let menuBarAutoHideEnabled = menuBarHiddenByEnvironment() || isIntentOs();

/**
 * `INTENT_HIDE_MENU_BAR=1` keeps the menu bar auto-hidden regardless of the
 * preference, for kiosk-style hosts such as Intent OS. Alt still shows it.
 */
function menuBarHiddenByEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.INTENT_HIDE_MENU_BAR === '1';
}

export function setMenuBarAutoHideEnabled(enabled: boolean): void {
  menuBarAutoHideEnabled = enabled || menuBarHiddenByEnvironment();
}

type MenuBarCapableWindow = {
  setAutoHideMenuBar(hide: boolean): void;
  setMenuBarVisibility(visible: boolean): void;
};

/** Applies the auto-hide preference to an open window; the menu bar returns with Alt. */
export function applyMenuBarAutoHide(
  window: MenuBarCapableWindow,
  enabled: boolean,
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform !== 'linux') return;
  const hide = enabled || menuBarHiddenByEnvironment();
  window.setAutoHideMenuBar(hide);
  window.setMenuBarVisibility(!hide);
}

function opaqueBackground(isDarkMode: boolean): string {
  return isDarkMode ? DARK_WINDOW_BACKGROUND : LIGHT_WINDOW_BACKGROUND;
}

export function getWindowBackgroundColor(
  isDarkMode: boolean,
  platform: NodeJS.Platform = process.platform,
  translucent: boolean = windowTranslucencyEnabled,
): string {
  if (platform === 'darwin' && translucent) return TRANSPARENT_WINDOW_BACKGROUND;
  return opaqueBackground(isDarkMode);
}

/**
 * macOS windows stay `transparent` because that cannot change after creation,
 * which keeps the translucency toggle live. The costly part is the native
 * blur (NSVisualEffectView): WindowServer re-blends the desktop behind it on
 * every frame. It is omitted when translucency is off, and it follows the
 * window's focus (macOS's default) so background windows stop blurring.
 */
export function getWindowAppearanceOptions(
  isDarkMode: boolean,
  platform: NodeJS.Platform = process.platform,
  translucent: boolean = windowTranslucencyEnabled,
): BrowserWindowConstructorOptions {
  if (platform !== 'darwin') return { backgroundColor: opaqueBackground(isDarkMode) };
  if (!translucent) {
    return { backgroundColor: opaqueBackground(isDarkMode), transparent: true };
  }
  return {
    backgroundColor: TRANSPARENT_WINDOW_BACKGROUND,
    transparent: true,
    vibrancy: MAC_WINDOW_VIBRANCY,
    visualEffectState: 'followWindow',
  };
}

type VibrancyCapableWindow = {
  setVibrancy(type: typeof MAC_WINDOW_VIBRANCY | null): void;
  setBackgroundColor(color: string): void;
};

/** Applies the translucency preference to an already-open window. */
export function applyWindowTranslucency(
  window: VibrancyCapableWindow,
  isDarkMode: boolean,
  translucent: boolean,
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform !== 'darwin') return;
  window.setVibrancy(translucent ? MAC_WINDOW_VIBRANCY : null);
  window.setBackgroundColor(getWindowBackgroundColor(isDarkMode, platform, translucent));
}

export function getWindowTitleBarOptions(
  platform: NodeJS.Platform = process.platform,
): BrowserWindowConstructorOptions {
  if (platform !== 'darwin') {
    return {
      titleBarStyle: 'default',
      frame: true,
      ...(platform === 'linux' && menuBarAutoHideEnabled && { autoHideMenuBar: true }),
    };
  }

  return {
    titleBarStyle: 'hiddenInset',
    frame: false,
    trafficLightPosition: { x: 12, y: 13 },
    tabbingIdentifier: 'intent',
  };
}
