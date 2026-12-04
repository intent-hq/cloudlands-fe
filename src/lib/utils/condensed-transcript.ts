/** Present on the chat transcript while Collapse intermediate output is on. */
export const CONDENSED_TRANSCRIPT_ATTRIBUTE = 'data-condensed-transcript';

/** Whether a node renders inside the condensed conversation. */
export function isInCondensedTranscript(node: Element): boolean {
  return node.closest(`[${CONDENSED_TRANSCRIPT_ATTRIBUTE}]`) !== null;
}
