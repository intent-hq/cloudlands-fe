export const BENCH_VIEW_NOTE =
  '\n\n[Desktop view for this message: Experimental Intent Bench. The sidebar groups active workspaces by label across machines. The Assistant host is independent of the sidebar. Matching labels appear together without switching machines or transferring workspaces. Pinned is separate. Groups can be reordered. Remote updates can lag.]';

/**
 * The references that Bench adds to a spoken Assistant request; model-facing
 * only. A server-side preview can cut the line short.
 */
export const TRAILING_VOICE_CONTEXT =
  /(?:\r?\n){2,}Intent context: \{"connectionId":[^\r\n]*(?:\r?\n)?$/u;

const VOICE_CONTEXT_RULE =
  ' (Only for you: it names what the user was looking at, to find what the request is about. Never put this line in a message to another agent; send only what the user said.)';

/** Tell the Assistant not to pass the references on to the agent it messages. */
export function withVoiceContextRule(text: string): string {
  return TRAILING_VOICE_CONTEXT.test(text) ? text.trimEnd() + VOICE_CONTEXT_RULE : text;
}
