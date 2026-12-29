import { store as appStore } from '$store/renderer/store';
import { openAgentTabRequested } from '$store/renderer/slices/app-layout/app-layout-slice';
import { selectMostRecentAgentTab } from '$store/renderer/slices/panel-layout/panel-layout-selectors';
import { composerImageRequested } from '$store/renderer/slices/transient-ui/transient-ui-slice';
import {
  selectAllWorkspaceAgents,
  selectForegroundWorkspaceAgents,
} from '$store/renderer/slices/workspace-agents/workspace-agents-selectors';
import { arrayBufferToBase64 } from '$features/voice/utils/wav-encoder';
import { readImageBlob } from '$features/file/services/read-image';
import { base64ToBlob, convertToPngBlob, parseBase64DataUrl } from '$lib/utils/image-actions';
import type { ChatScreenshotPixels } from '$shared/dock-evidence';
import type { AgentSession } from '$shared/types';
import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
import { INLINE_IMAGE_MAX_BYTES, REFERENCE_IMAGE_MAX_BYTES } from './input/image-context-items';
import { editableImageMimeType } from './input/image-attachment-format';

export interface ImageAnnotationTarget {
  workspaceId: string;
  agentId: string;
  /** The image is outside the receiving chat, so bring that chat forward. */
  reveal: boolean;
}

interface ImageAnnotationHost {
  workspaceId: string;
  /** Set when the image is inside a chat. */
  agentId?: string;
}

/**
 * Where an annotated copy of the image behind `opener` goes: its own chat, else its
 * workspace. Read from the DOM because note images mount outside the Svelte context tree.
 */
export function imageAnnotationHost(opener: HTMLElement | null): ImageAnnotationHost | null {
  const host = opener?.closest<HTMLElement>('[data-annotation-agent], [data-workspace-surface]');
  if (!host) return null;
  const { annotationAgent, annotationWorkspace, workspaceSurface } = host.dataset;
  if (annotationAgent && annotationWorkspace)
    return { workspaceId: annotationWorkspace, agentId: annotationAgent };
  return workspaceSurface && workspaceSurface !== 'new' ? { workspaceId: workspaceSurface } : null;
}

const lastActive = (agent: AgentSession) =>
  new Date(agent.lastActivity ?? agent.updatedAt).getTime();

/** The image's own chat, else the last chat used here, else the most recently active agent. */
export function imageAnnotationTarget(opener: HTMLElement | null): ImageAnnotationTarget | null {
  const host = imageAnnotationHost(opener);
  if (!host) return null;
  const { workspaceId } = host;
  if (host.agentId) return { workspaceId, agentId: host.agentId, reveal: false };
  const agents = selectForegroundWorkspaceAgents
    .select(appStore.state, workspaceId)
    .filter((agent) => !agent.retiredAt);
  const recentId = selectMostRecentAgentTab.select(appStore.state, workspaceId)?.agentId;
  const agent =
    selectAllWorkspaceAgents
      .select(appStore.state, workspaceId)
      .find((candidate) => candidate.id === recentId && !candidate.retiredAt) ??
    agents.sort((a, b) => lastActive(b) - lastActive(a))[0];
  return agent ? { workspaceId, agentId: agent.id, reveal: true } : null;
}

export function annotationMaxBytes({ workspaceId }: ImageAnnotationTarget): number {
  return workspaceId === CHIEF_WORKSPACE_ID ? INLINE_IMAGE_MAX_BYTES : REFERENCE_IMAGE_MAX_BYTES;
}

export async function readAnnotationPixels(
  source: string,
  readImage: (source: string) => Promise<Blob> = readImageBlob,
): Promise<ChatScreenshotPixels> {
  // The renderer CSP blocks fetching data: URLs.
  const data = parseBase64DataUrl(source);
  let blob = data ? base64ToBlob(data.base64, data.mimeType) : await readImage(source);
  if (!editableImageMimeType(blob.type)) blob = await convertToPngBlob(blob);
  const mimeType = editableImageMimeType(blob.type);
  if (!mimeType) throw new Error('Unsupported image format');
  const bitmap = await createImageBitmap(blob);
  const { width, height } = bitmap;
  bitmap.close();
  return { base64: arrayBufferToBase64(await blob.arrayBuffer()), mimeType, width, height };
}

/** Stage `file` in the target chat's draft. Never sends. */
export async function attachAnnotatedImage(
  { workspaceId, agentId, reveal }: ImageAnnotationTarget,
  file: File,
): Promise<void> {
  const data = arrayBufferToBase64(await file.arrayBuffer());
  appStore.dispatch(
    composerImageRequested(workspaceId, {
      id: crypto.randomUUID(),
      agentId,
      name: file.name,
      data,
      mimeType: file.type,
    }),
  );
  if (reveal) appStore.dispatch(openAgentTabRequested(workspaceId, { agentId }));
}
