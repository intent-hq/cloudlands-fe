import type { ContextItem } from '$lib/components/chat/input/context-api';

/** Browser File handles stay with the composer, outside Redux. */
export type ComposerContextItem = Omit<ContextItem, 'file'>;

/** An image waiting for `agentId`'s composer to restore its draft and take it. */
export type PendingComposerImage = {
  id: string;
  agentId: string;
  name: string;
  data: string;
  mimeType: string;
};
