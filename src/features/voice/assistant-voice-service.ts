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
/** Open the panel, with its text, in the machine that this window shows now. */
export async function moveToShownMachine(panel: MovedVoicePanel): Promise<boolean> {
  const { moved } = await invoke<{ moved: boolean }>(IPC_CHANNELS.ASSISTANT_VOICE.MOVE, panel);
  return moved;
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
  const id = api.on(IPC_CHANNELS.ASSISTANT_VOICE.START, (moved?: MovedVoicePanel) => start(moved));
  return () => {
    live = false;
    api.offById(IPC_CHANNELS.ASSISTANT_VOICE.START, id);
  };
}
