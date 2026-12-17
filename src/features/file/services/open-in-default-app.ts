import { invoke } from '$lib/electron-bridge';
import type { FileIpc, IpcResponse } from '$shared/ipc';

/** Open a workspace PDF/file or saved asset in the desktop OS's default app. */
export async function openWorkspaceFileInDefaultApp(params: {
  workspaceId: string;
  path?: string;
  assetId?: string;
  gitRootId?: string;
  fileName?: string;
}): Promise<IpcResponse<FileIpc.OpenInDefaultAppResponse>> {
  const rawName = params.fileName?.trim() || params.path || params.assetId || 'document.pdf';
  const fileName = rawName.slice(rawName.lastIndexOf('/') + 1) || 'document.pdf';
  return await invoke('file:open-in-default-app', {
    workspaceId: params.workspaceId,
    ...(params.path ? { path: params.path } : {}),
    ...(params.assetId ? { assetId: params.assetId } : {}),
    ...(params.gitRootId ? { gitRootId: params.gitRootId } : {}),
    fileName,
  });
}
