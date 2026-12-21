import { contextBridge, ipcRenderer } from 'electron';
import type { FrameBridge } from '../shared/frame-route';

// The frame page (an app window's own page under its machine views) paints the
// backdrop and hosts the standalone machine rail strip: no general app IPC,
// backend access or webviews. The channels are literal because a sandboxed
// preload cannot require app modules; a test checks them against
// IPC_CHANNELS.MACHINE_RAIL.
const GET_BACKDROP = 'machine-rail:get-backdrop';
const BACKDROP_CHANGED = 'machine-rail:backdrop-changed';
const GET_FRAME_RAIL = 'machine-rail:get-frame-rail';
const FRAME_RAIL_CHANGED = 'machine-rail:frame-rail-changed';
const SELECT = 'machine-rail:select';
const REORDER = 'machine-rail:reorder';
const OPEN_ADD_MENU = 'machine-rail:open-add-menu';
const OPEN_ITEM_MENU = 'machine-rail:open-item-menu';
const SET_TOOLTIP = 'machine-rail:set-tooltip';
const CLOSE_POPUPS = 'machine-rail:close-popups';
const FOCUS_SHOWN = 'machine-rail:focus-shown';
const MENU_VISIBLE = 'machine-rail:menu-visible';
const OPEN_APPLICATION_MENU = 'machine-rail:open-application-menu';
const GET_FRAME_BENCH = 'machine-rail:get-frame-bench';
const FRAME_BENCH_CHANGED = 'machine-rail:frame-bench-changed';
const BENCH_ACTION = 'machine-rail:bench-action';

const TRUSTED_SHELL = 'machine-rail:trusted-shell';

const bridge: FrameBridge = {
  onMenuVisible: (callback) => {
    const listener = (_event: unknown, visible: boolean) => callback(visible);
    ipcRenderer.on(MENU_VISIBLE, listener);
    return () => ipcRenderer.removeListener(MENU_VISIBLE, listener);
  },
  openApplicationMenu: async () => {
    await ipcRenderer.invoke(OPEN_APPLICATION_MENU, {});
  },
  trustedShell: (digest) => ipcRenderer.invoke(TRUSTED_SHELL, { digest }),
  getBackdrop: () => ipcRenderer.invoke(GET_BACKDROP, {}),
  onBackdrop: (callback) => {
    const listener = (_event: unknown, backdrop: Parameters<typeof callback>[0]) =>
      callback(backdrop);
    ipcRenderer.on(BACKDROP_CHANGED, listener);
    return () => ipcRenderer.removeListener(BACKDROP_CHANGED, listener);
  },
  getRail: () => ipcRenderer.invoke(GET_FRAME_RAIL, {}),
  onRail: (callback) => {
    const listener = (_event: unknown, rail: Parameters<typeof callback>[0]) => callback(rail);
    ipcRenderer.on(FRAME_RAIL_CHANGED, listener);
    return () => ipcRenderer.removeListener(FRAME_RAIL_CHANGED, listener);
  },
  selectMachine: async (id) => {
    await ipcRenderer.invoke(SELECT, { id });
  },
  reorderMachines: async (machineIds) => {
    await ipcRenderer.invoke(REORDER, { machineIds });
  },
  openAddMenu: async (y) => {
    await ipcRenderer.invoke(OPEN_ADD_MENU, { y });
  },
  openItemMenu: async (id, y) => {
    await ipcRenderer.invoke(OPEN_ITEM_MENU, { id, y });
  },
  setTooltip: async (tooltip) => {
    await ipcRenderer.invoke(SET_TOOLTIP, { tooltip });
  },
  closePopups: async () => {
    await ipcRenderer.invoke(CLOSE_POPUPS, {});
  },
  focusShown: async () => {
    await ipcRenderer.invoke(FOCUS_SHOWN, {});
  },
  getBench: () => ipcRenderer.invoke(GET_FRAME_BENCH, {}),
  onBench: (callback) => {
    const listener = (_event: unknown, bench: Parameters<typeof callback>[0]) => callback(bench);
    ipcRenderer.on(FRAME_BENCH_CHANGED, listener);
    return () => ipcRenderer.removeListener(FRAME_BENCH_CHANGED, listener);
  },
  benchAction: async (action) => {
    await ipcRenderer.invoke(BENCH_ACTION, action);
  },
};
contextBridge.exposeInMainWorld('frameBridge', bridge);
