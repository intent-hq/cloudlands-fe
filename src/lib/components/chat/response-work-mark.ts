/**
 * Marks a rendered leaf as work inside a shared response. Answer prose stays flush with the
 * reply; work rows (and, with `textOnly`, work prose) are styled as contents of Worked.
 */
export function responseWorkMark(
  block: { type: string },
  sharedResponse: boolean | undefined,
  answerLeaves: ReadonlySet<unknown> | undefined,
  textOnly = false,
): '' | undefined {
  return sharedResponse &&
    block.type !== 'content_group' &&
    (!textOnly || block.type === 'text') &&
    !answerLeaves?.has(block)
    ? ''
    : undefined;
}
