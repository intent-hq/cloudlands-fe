import { electronAPI } from '$lib/client/live/backend-transport';
import { invoke } from '$shared/generated/ipc-client';
import { IPC_CHANNELS } from '$shared/ipc-registry';
export function saveAssistantShortcut(accelerator: string | null) {
  return invoke<{ available: boolean; error?: string }>(IPC_CHANNELS.ASSISTANT_VOICE.SETTINGS, {
    accelerator,
  });
}
export function installAssistantVoiceShortcut(
  start: (lastActive: boolean) => void,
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
  const id = api.on(IPC_CHANNELS.ASSISTANT_VOICE.START, (payload: unknown) => {
    start((payload as { lastActive?: boolean })?.lastActive === true);
  });
  return () => {
    live = false;
    api.offById(IPC_CHANNELS.ASSISTANT_VOICE.START, id);
  };
}
