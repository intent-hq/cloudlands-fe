import type { BrowserWindow as BrowserWindowType } from 'electron';

const printWindows = new WeakSet<BrowserWindowType>();
let creatingPrintWindow = 0;

/** Whether `window` is a hidden temporary print window (excluded from app windows). */
export function isPrintWindow(window: BrowserWindowType): boolean {
  return printWindows.has(window);
}

/** True while `new BrowserWindow(...)` is synchronously constructing a hidden print window. */
export function isCreatingPrintWindow(): boolean {
  return creatingPrintWindow > 0;
}

/** Run synchronous `BrowserWindow` construction under the print-window creation guard. */
export function runWhileCreatingPrintWindow<T>(create: () => T): T {
  creatingPrintWindow += 1;
  try {
    return create();
  } finally {
    creatingPrintWindow -= 1;
  }
}

/** Mark `window` as a hidden temporary print window. */
export function markPrintWindow(window: BrowserWindowType): void {
  printWindows.add(window);
}
