import { electronAPI } from '$lib/client/live/backend-transport';
import { invoke } from '$shared/generated/ipc-client';
import { IPC_CHANNELS } from '$shared/ipc-registry';
import type { MovedVoicePanel } from '$shared/types/assistant-voice';

export type { MovedVoicePanel };

export function saveAssistantShortcut(accelerator: string | null) {
  return invoke<{ available: boolean; error?: string }>(IPC_CHANNELS.ASSISTANT_VOICE.SETTINGS, {
    accelerator,
  });
}
/** Open the panel, with its text, in the machine that this window shows, also if it still loads. */
export async function moveToShownMachine(panel: MovedVoicePanel): Promise<boolean> {
  const { moved } = await invoke<{ moved: boolean }>(IPC_CHANNELS.ASSISTANT_VOICE.MOVE, panel);
  return moved;
}
async function takeMovedPanel(): Promise<MovedVoicePanel | undefined> {
  const moved = await invoke<MovedVoicePanel | null>(IPC_CHANNELS.ASSISTANT_VOICE.TAKE, {}).catch(
    () => null,
  );
  return moved ?? undefined;
}
export function installAssistantVoiceShortcut(
  start: (moved?: MovedVoicePanel) => void,
  initial: (key: string, unavailable: boolean) => void,
) {
  const api = electronAPI();
  if (!api) return () => {};
  let live = true;
  void invoke<{ accelerator?: string | null; unavailable?: boolean }>(
    IPC_CHANNELS.ASSISTANT_VOICE.SETTINGS,
    {},
  )
    .then((result) => {
      if (live && result?.accelerator) initial(result.accelerator, !!result.unavailable);
    })
    .catch(() => {});
  const id = api.on(IPC_CHANNELS.ASSISTANT_VOICE.START, () => {
    void takeMovedPanel().then((moved) => {
      if (live) start(moved);
    });
  });
  // The panel may have moved here before this page could listen.
  void takeMovedPanel().then((moved) => {
    if (live && moved) start(moved);
  });
  return () => {
    live = false;
    api.offById(IPC_CHANNELS.ASSISTANT_VOICE.START, id);
  };
}
