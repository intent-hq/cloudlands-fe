/**
 * What a hand-off carries from a composer draft, built with the same
 * projection an ordinary send uses: attachment blocks from the context items
 * and the context text (chips, checked panels and selections) that an
 * ordinary send passes as `stdinContext`.
 *
 * Dependency-light: pure functions.
 */
import {
  buildWorkspaceContextString,
  extractAttachmentBlocks,
} from '$lib/components/chat/composer-submission';
import type { ContextItem } from '$lib/components/chat/input/context-api';
import type {
  PanelContextItem,
  SelectionContextItem,
} from '$store/renderer/slices/multi-panel-context/multi-panel-context-slice';
import type { SendMessagePayload } from '$store/renderer/slices/chat-state/chat-state-types';
import type { HandOffCarry } from './hand-off';

export function handOffCarryFrom(
  items: ContextItem[],
  checkedPanels: PanelContextItem[] = [],
  checkedSelections: SelectionContextItem[] = [],
): HandOffCarry {
  const { imageBlocks, fileBlocks } = extractAttachmentBlocks(items);
  const contextText = buildWorkspaceContextString(items, checkedPanels, checkedSelections);
  return {
    ...(imageBlocks.length ? { imageBlocks } : {}),
    ...(fileBlocks.length ? { fileBlocks } : {}),
    ...(contextText.trim() ? { contextText } : {}),
  };
}

/** Project a prepared evidence send payload into the carry fields `agent.handOff` accepts. */
export function handOffCarryFromPrepared(
  payload: Pick<
    SendMessagePayload,
    'imageBlocks' | 'fileBlocks' | 'noteIds' | 'workspaceContextStr'
  >,
): HandOffCarry {
  const contextText = payload.workspaceContextStr?.trim();
  return {
    ...(payload.imageBlocks?.length ? { imageBlocks: payload.imageBlocks } : {}),
    ...(payload.fileBlocks?.length ? { fileBlocks: payload.fileBlocks } : {}),
    ...(payload.noteIds?.length ? { noteIds: payload.noteIds } : {}),
    ...(contextText ? { contextText } : {}),
  };
}
