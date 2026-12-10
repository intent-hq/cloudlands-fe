import { contextBridge, ipcRenderer } from 'electron';
import type { CaptureRegionBridge } from '../shared/capture-region';

// Sandboxed: only `electron` can be required, so the channel names (CAPTURE_REGION_CHANNELS)
// are spelled out. No general app IPC, backend access, or credentials in the overlay.
const bridge: CaptureRegionBridge = {
  frame: () => ipcRenderer.invoke('capture-region:frame'),
  ready: () => ipcRenderer.send('capture-region:ready'),
  done: (selection) => ipcRenderer.send('capture-region:done', selection),
};
contextBridge.exposeInMainWorld('captureRegion', bridge);
