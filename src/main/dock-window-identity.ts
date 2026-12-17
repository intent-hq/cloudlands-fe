import type { BrowserWindow } from 'electron';

const DOCK_ROUTE_PREFIX = '/dock';
// Exact main-owned identity of the dock window; keeps identity checks free of dock controller imports.
const windows = new WeakSet<BrowserWindow>();

export function registerDockWindow(window: BrowserWindow): void {
  windows.add(window);
}

export function unregisterDockWindow(window: BrowserWindow): void {
  windows.delete(window);
}

export function isDockRoute(route: string): boolean {
  return route === DOCK_ROUTE_PREFIX || route.startsWith(`${DOCK_ROUTE_PREFIX}/`);
}

export function isDockWindow(window: BrowserWindow | null | undefined): boolean {
  if (!window) return false;
  if (windows.has(window)) return true;
  try {
    if (window.isDestroyed() || window.webContents.isDestroyed?.()) return false;
    const url = window.webContents.getURL();
    return url ? isDockRoute(new URL(url).pathname) : false;
  } catch {
    return false;
  }
}
