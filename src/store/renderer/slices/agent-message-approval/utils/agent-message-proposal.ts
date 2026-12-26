import type { Proposal } from '$shared/types/proposal';

const METHODS = new Set(['agent.sendMessage', 'agent.queueMessage']);
/** Any other field can do more than deliver text, such as change the agent's model. */
const FIELDS = new Set(['workspaceId', 'agentId', 'content', 'messageId', 'priority']);

/** True when every call on the card only sends text to an agent. */
export function isAgentMessageProposal(proposal: Proposal | undefined): boolean {
  if (proposal?.kind !== 'rpc-call') return false;
  const { calls } = proposal.payload;
  return (
    Array.isArray(calls) &&
    calls.length > 0 &&
    calls.every(({ method, params }) => {
      if (!METHODS.has(method) || !params || typeof params !== 'object') return false;
      return (
        typeof (params as { content?: unknown }).content === 'string' &&
        Object.keys(params).every((field) => FIELDS.has(field))
      );
    })
  );
}
