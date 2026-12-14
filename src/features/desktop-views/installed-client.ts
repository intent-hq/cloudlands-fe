import { invoke } from '$lib/electron-bridge';
import { IPC_CHANNELS } from '$shared/ipc-registry';
import type { ViewRequest, ViewResponse } from '$shared/installed-views';

export function requestInstalledView(request: ViewRequest): Promise<ViewResponse> {
  return invoke<ViewResponse>(IPC_CHANNELS.MACHINE_RAIL.INSTALLED_VIEWS, request);
}
