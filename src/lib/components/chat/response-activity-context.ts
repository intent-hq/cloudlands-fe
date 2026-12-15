import { getContext, setContext } from 'svelte';

export interface ResponseActivityContext {
  readonly enabled: boolean;
  readonly flushProse?: boolean;
  /** The same provider rendering mode used to select the response's public answer. */
  readonly reasoningAsText?: boolean;
  readonly expanded: boolean;
  readonly answerMessageId: string | null;
  readonly latestToolMessageId: string | null;
  isMessageVisible(messageId: string): boolean;
  isExpanded?(messageId?: string): boolean;
  isAnswerMessage?(messageId?: string): boolean;
}

const RESPONSE_ACTIVITY = Symbol('response-activity');

export function provideResponseActivity(context: ResponseActivityContext) {
  setContext(RESPONSE_ACTIVITY, context);
}

export function getResponseActivityContext(): ResponseActivityContext | undefined {
  return getContext<ResponseActivityContext | undefined>(RESPONSE_ACTIVITY);
}
