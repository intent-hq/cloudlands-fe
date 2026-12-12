import { globalShortcut, ipcMain } from 'electron';
import { z } from 'zod';
import { IPC_CHANNELS } from '../shared/ipc-registry';
import { createValidatedHandler } from './ipc-validation-middleware';
import { getStrictBackendBindingForWebContents } from './window-backend';

/** The owner snapshots the last active Intent context before showing its voice UI. */
export function registerAssistantGlobalShortcut(options: {
  initial: string | null;
  activate: () => void;
  persist: (accelerator: string | null) => Promise<void>;
}) {
  let accelerator: string | null = null;
  let saved = options.initial;
  let busy = false;
  function reserve(key: string) {
    try {
      return globalShortcut.register(key, options.activate);
    } catch {
      return false;
    }
  }
  if (options.initial && reserve(options.initial)) accelerator = options.initial;
  const schema = z
    .object({ accelerator: z.string().min(1).max(100).nullable().optional() })
    .strict();
  ipcMain.handle(
    IPC_CHANNELS.ASSISTANT_VOICE.SETTINGS,
    createValidatedHandler(
      schema,
      async (event, request) => {
        if (
          event.senderFrame !== event.sender.mainFrame ||
          !getStrictBackendBindingForWebContents(event.sender)
        ) {
          throw new Error('Assistant voice requires a live app document');
        }
        if (request.accelerator === undefined)
          return { available: true, accelerator: saved, unavailable: saved !== accelerator };
        if (busy) throw new Error('Shortcut settings are being saved');
        const next = request.accelerator;
        if (next === accelerator && next === saved) return { available: true, accelerator };
        busy = true;
        try {
          if (next && !reserve(next))
            return { available: true, accelerator, error: 'Shortcut is unavailable' };
          try {
            await options.persist(next);
          } catch (error) {
            if (next) globalShortcut.unregister(next);
            throw error;
          }
          if (accelerator) globalShortcut.unregister(accelerator);
          saved = next;
          accelerator = next;
          return { available: true, accelerator };
        } finally {
          busy = false;
        }
      },
      IPC_CHANNELS.ASSISTANT_VOICE.SETTINGS,
    ),
  );
  return () => {
    ipcMain.removeHandler(IPC_CHANNELS.ASSISTANT_VOICE.SETTINGS);
    if (accelerator) globalShortcut.unregister(accelerator);
  };
}

/** Register after app readiness. Track Intent frames, never inspect other apps. */
export async function initializeAssistantGlobalShortcut() {
  const { app, BrowserWindow } = await import('electron');
  const { mostRecentFrame } = await import('./frames');
  const { getShownRendererWebContents } = await import('./window-backend');
  const { getLocalPref, setLocalPref } = await import('./local-prefs');
  const saved = await getLocalPref<unknown>('assistantVoiceShortcut');
  const cleanup = registerAssistantGlobalShortcut({
    initial: typeof saved === 'string' ? saved : null,
    persist: (key) => setLocalPref('assistantVoiceShortcut', key),
    activate() {
      const current = BrowserWindow.getFocusedWindow();
      const target = mostRecentFrame();
      if (!target || target.isDestroyed()) return;
      const renderer = getShownRendererWebContents(target);
      if (renderer.isDestroyed()) return;
      // On X11 Electron can still report the minimized frame as focused.
      const minimized = target.isMinimized();
      renderer.send(IPC_CHANNELS.ASSISTANT_VOICE.START, {
        lastActive: minimized || target !== current,
      });
      if (minimized) target.restore();
      target.show();
      target.focus();
    },
  });
  app.once('will-quit', cleanup);
}
