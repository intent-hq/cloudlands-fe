import { globalShortcut, ipcMain } from 'electron';
import { z } from 'zod';
import { IPC_CHANNELS } from '../shared/ipc-registry';
import type { MovedVoicePanel } from '../shared/types/assistant-voice';
import { createValidatedHandler } from './ipc-validation-middleware';
import {
  getShownRendererWebContents,
  getStrictBackendBindingForWebContents,
  getWindowForWebContents,
  isShownRenderer,
} from './window-backend';

const MovedVoicePanelSchema: z.ZodType<MovedVoicePanel> = z
  .object({
    text: z.string().max(200_000),
    cleared: z.boolean(),
    listen: z.boolean(),
    place: z.object({ right: z.number().finite(), bottom: z.number().finite() }).strict(),
  })
  .strict();

function requireAppDocument(event: Electron.IpcMainInvokeEvent) {
  if (
    event.senderFrame !== event.sender.mainFrame ||
    !getStrictBackendBindingForWebContents(event.sender)
  )
    throw new Error('Assistant voice requires a live app document');
}

function registerAssistantGlobalShortcut(options: {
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
        requireAppDocument(event);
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
  ipcMain.handle(
    IPC_CHANNELS.ASSISTANT_VOICE.MOVE,
    createValidatedHandler(
      MovedVoicePanelSchema,
      async (event, panel) => {
        requireAppDocument(event);
        const window = getWindowForWebContents(event.sender);
        if (!window || isShownRenderer(window, event.sender)) return { moved: false };
        const shown = getShownRendererWebContents(window);
        if (!getStrictBackendBindingForWebContents(shown)) return { moved: false };
        shown.send(IPC_CHANNELS.ASSISTANT_VOICE.START, panel);
        return { moved: true };
      },
      IPC_CHANNELS.ASSISTANT_VOICE.MOVE,
    ),
  );
  return () => {
    ipcMain.removeHandler(IPC_CHANNELS.ASSISTANT_VOICE.MOVE);
    ipcMain.removeHandler(IPC_CHANNELS.ASSISTANT_VOICE.SETTINGS);
    if (accelerator) globalShortcut.unregister(accelerator);
  };
}

/** Register after app readiness. Track Intent frames, never inspect other apps. */
export async function initializeAssistantGlobalShortcut() {
  const { app } = await import('electron');
  const { mostRecentFrame } = await import('./frames');
  const { getLocalPref, setLocalPref } = await import('./local-prefs');
  const saved = await getLocalPref<unknown>('assistantVoiceShortcut');
  const cleanup = registerAssistantGlobalShortcut({
    initial: typeof saved === 'string' ? saved : null,
    persist: (key) => setLocalPref('assistantVoiceShortcut', key),
    activate() {
      const target = mostRecentFrame();
      if (!target || target.isDestroyed()) return;
      const renderer = getShownRendererWebContents(target);
      if (renderer.isDestroyed()) return;
      renderer.send(IPC_CHANNELS.ASSISTANT_VOICE.START);
      if (target.isMinimized()) target.restore();
      target.show();
      target.focus();
    },
  });
  app.once('will-quit', cleanup);
}
