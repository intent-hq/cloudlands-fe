import { Menu } from 'electron';
import { getAppWindows } from './offscreen-window';
import { IPC_CHANNELS } from '../shared/ipc-registry';
import {
  dockShortcutBindings,
  dockShortcutAccelerator,
  DOCK_SHORTCUT_IDS,
  dockShortcutAction,
  type DockShortcutSettingsSnapshot,
  type DockShortcutIssue,
} from '../shared/dock-shortcut-settings';
import { createDockShortcutPreferences } from './dock-shortcut-preferences';
import {
  getDockShortcutOverridesLocalPref,
  setDockShortcutOverridesLocalPref,
} from './local-prefs';
import { registerDockShortcutSettingsHandlers } from './dock-shortcut-settings-ipc';
import { readDockForegroundObservation } from './dock-foreground-observation';
import { admitDockForegroundSample } from './dock-context-ipc';
import { createDockShortcutRegistration } from './dock-shortcut-registration';
import { app, globalShortcut } from 'electron';
import { randomUUID } from 'node:crypto';
import { getDockWindow, focusDockWindow } from './dock-window';
import { mainEvents } from './main-events';
import { getStrictBackendBindingForWebContents } from './window-backend';
import { Logger } from '../shared/logger';
import type { DockShortcutContext } from '../shared/dock-shortcuts';

const logger = new Logger('DockGlobalShortcuts');
let generation = 0;
let enabled = false;
let admissionSettings = '';
const registration = createDockShortcutRegistration(
  globalShortcut,
  (action) => void requestDockShortcut(action),
  (key) => logger.warn('Global shortcut unavailable', { key }),
);

const preferences = createDockShortcutPreferences({
  registrar: registration,
  read: getDockShortcutOverridesLocalPref,
  write: setDockShortcutOverridesLocalPref,
  platform: process.platform,
  additionalIssues(bindings) {
    const accelerators: string[] = [];
    const visit = (items: Electron.MenuItem[]) => {
      for (const item of items) {
        if (item.accelerator) accelerators.push(item.accelerator);
        if (item.submenu) visit(item.submenu.items);
      }
    };
    visit(Menu.getApplicationMenu()?.items ?? []);
    const canonical = (value: string) =>
      dockShortcutAccelerator(
        value.replace(/CommandOrControl|CmdOrCtrl/gi, 'mod').replace(/Command|Cmd/gi, 'mod'),
        process.platform,
      );
    const issues: DockShortcutIssue[] = [];
    for (const id of DOCK_SHORTCUT_IDS) {
      const key = bindings[dockShortcutAction(id)];
      const accelerator = dockShortcutAccelerator(key, process.platform);
      if (accelerator && accelerators.some((value) => canonical(value) === accelerator))
        issues.push({ code: 'app-conflict', id, key });
    }
    return issues;
  },
  changed(snapshot: DockShortcutSettingsSnapshot) {
    // A foreground read admitted under older bindings/capture ownership cannot act later.
    const admission = JSON.stringify([
      snapshot.revision,
      snapshot.enabled,
      snapshot.capturing,
      snapshot.registered,
    ]);
    if (admission !== admissionSettings) {
      admissionSettings = admission;
      generation++;
    }
    for (const window of getAppWindows())
      if (!window.isDestroyed() && !window.webContents.isDestroyed())
        window.webContents.send(IPC_CHANNELS.DOCK_SHORTCUTS.CHANGED, snapshot);
    mainEvents.emit('dock-window-state-changed');
  },
});
export async function initializeDockShortcutSettings(): Promise<void> {
  await preferences.load();
  registerDockShortcutSettingsHandlers(preferences);
}
/** The menu hint for an action's global key; null when the action has none. */
export function dockShortcutMenuKey(action: DockShortcutContext['action']): string | null {
  if (action === 'dictate') return null;
  const key = dockShortcutBindings(preferences.snapshot().overrides)[action];
  return dockShortcutAccelerator(key, process.platform) ?? key;
}

export async function requestDockShortcut(action: DockShortcutContext['action']): Promise<void> {
  const window = getDockWindow();
  if (!enabled || !window || preferences.snapshot().capturing) return;
  const binding = getStrictBackendBindingForWebContents(window.webContents);
  if (!binding) return;
  // Pressed again while the dock has the keyboard: ask the dock to close as Escape would.
  // No foreground sample or destination: the dock decides, and keeps anything live.
  if (action === 'focus' && window.isFocused()) {
    generation++;
    focusDockWindow({ id: randomUUID(), backendId: binding.backendId, action, toggleClose: true });
    return;
  }
  const request = ++generation;
  const observed = await readDockForegroundObservation(binding.backendId, true).catch(() => null);
  if (
    !observed ||
    !enabled ||
    generation !== request ||
    getDockWindow() !== window ||
    getStrictBackendBindingForWebContents(window.webContents) !== binding
  )
    return;
  // The open shortcut follows a link only on a context the feed itself admitted and published
  // (the version the dock's linked snapshot carries). Without one the dock shows its index.
  const admitted = action === 'focus' ? admitDockForegroundSample(binding, observed) : null;
  const context: DockShortcutContext = {
    id: randomUUID(),
    backendId: binding.backendId,
    action,
    ...(observed.appId ? { appId: observed.appId } : {}),
    ...(observed.appName ? { appName: observed.appName } : {}),
    ...(observed.url ? { url: observed.url } : {}),
    ...(observed.workspaceId ? { workspaceId: observed.workspaceId } : {}),
    ...(observed.serviceAddress ? { serviceAddress: observed.serviceAddress } : {}),
    ...(admitted
      ? { identityKey: admitted.identityKey, contextVersion: admitted.contextVersion }
      : {}),
  };
  focusDockWindow(context);
}

/** Register only our bindings; a collision stays unavailable and is named in the menu. */
export function syncDockGlobalShortcuts(next: boolean): void {
  if (enabled === next) return;
  enabled = next;
  generation++;
  preferences.enable(enabled);
}
export function dockShortcutAvailable(action: DockShortcutContext['action']): boolean {
  return registration.available(action);
}
app.on('will-quit', () => syncDockGlobalShortcuts(false));
