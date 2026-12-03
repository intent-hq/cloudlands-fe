import { isCloudTarget } from '$shared/types/agent-node';
import type { AgentSession } from '$shared/types/agent-session';

export interface ReplaceAgentHandoffParams {
  /** Exact current name of the agent being replaced. */
  agentName: string;
  /** Specialist id from the session metadata, when known. */
  specialist?: string | null;
  /** Model the user picked for the replacement; absent keeps the agent's default. */
  model?: ReplaceAgentModel | null;
  /** Where the replacement starts; absent lets the backend place it. */
  placement?: ReplaceAgentPlacement | null;
}

export type ReplaceAgentPlacement =
  { target: 'remote'; nodeId: string } | { target: 'cloud'; cloudMachineId: string };

/**
 * Keeps a remote agent's replacement where its models were listed: the same
 * machine, or a new sandbox from the same cloud entry. Null for a local agent.
 */
export function replaceAgentPlacement(
  agent: AgentSession | null | undefined,
): ReplaceAgentPlacement | null {
  const placement = agent?.placement;
  if (placement?.target === 'remote') {
    const nodeId = agent?.nodeId || placement.nodeId;
    return nodeId ? { target: 'remote', nodeId } : null;
  }
  if (isCloudTarget(placement?.target) && placement?.cloudMachineId)
    return { target: 'cloud', cloudMachineId: placement.cloudMachineId };
  return null;
}

export interface ReplaceAgentModel {
  providerId: string;
  /** Bare model id; `ws.agent.create` rejects compound `provider:model` ids. */
  modelId: string;
}

function createOptionsLiteral({
  specialist,
  model,
  placement,
}: Pick<ReplaceAgentHandoffParams, 'specialist' | 'model' | 'placement'>): string {
  const parts = ['topLevel: true'];
  if (specialist) parts.push(`specialist: ${JSON.stringify(specialist)}`);
  if (model) {
    parts.push(`provider: ${JSON.stringify(model.providerId)}`);
    parts.push(`model: ${JSON.stringify(model.modelId)}`);
  }
  if (placement?.target === 'remote')
    parts.push(`placement: { target: "remote", nodeId: ${JSON.stringify(placement.nodeId)} }`);
  if (placement?.target === 'cloud')
    parts.push(
      `placement: { target: "cloud", cloudMachineId: ${JSON.stringify(placement.cloudMachineId)} }`,
    );
  return `{ ${parts.join(', ')} }`;
}

/**
 * Builds the default "Replace Agent" hand-off instruction sent to the old
 * agent as a normal chat message. The prompt is deliberately English-only
 * (agent-facing, not localized); the modal UI copy around it is localized.
 *
 * The instruction directs the agent through the full peer hand-off protocol:
 * spawn a same-name (and same-specialist when known) top-level replacement
 * via `ws.agent.create(..., { topLevel: true })`, run a gradual Q&A hand-off
 * dialog, keep monitoring its own child agents (children are not
 * transferred), have the replacement re-arm hooks/PR monitors/subscriptions/
 * watches, and only retire via `ws.agent.retire` once both agents mutually
 * agree the hand-off is complete.
 */
export function buildReplaceAgentHandoffMessage({
  agentName,
  specialist,
  model,
  placement,
}: ReplaceAgentHandoffParams): string {
  const createOptions = createOptionsLiteral({ specialist, model, placement });
  const specialistClause = specialist
    ? `and keep the same specialist (${JSON.stringify(specialist)})`
    : `and, if you were created with a specialist, pass that exact same \`specialist\` value in the options`;

  return `Please replace yourself with a fresh top-level agent and run a gradual, coordinated hand-off:

1. Create your replacement now: call \`ws.agent.create(${JSON.stringify(agentName)}, kickoffMessage, ${createOptions})\`. The first argument must be your EXACT current name (${JSON.stringify(agentName)}) ${specialistClause}. Write the kickoff message as a thorough context hand-off: the overall goal, the current state of the work, key notes and files, decisions already made, and open threads.

2. Run a hand-off dialog: invite the replacement to ask questions about that initial context and answer them via \`ws.agent.send\`, transferring new work and remaining context gradually instead of all at once.

3. Keep monitoring your own in-flight child agents until their work completes — child agents are NOT transferred to the replacement.

4. Have the replacement re-arm equivalents of your background state — hooks (\`ws.hook.*\`), PR monitors (\`ws.pr.monitor\`), event subscriptions, and agent watches — telling it exactly what each one watches and why. Once the replacement confirms its versions are active, cancel your own (anything left over is auto-cancelled when you retire).

5. Only after you and the replacement MUTUALLY agree the hand-off is complete — and your children and hooks are settled — call \`ws.agent.retire(reason)\` with a short reason to retire yourself.`;
}

function modelLine(model: ReplaceAgentModel): string {
  return `Create the replacement on this model: pass \`provider: ${JSON.stringify(model.providerId)}, model: ${JSON.stringify(model.modelId)}\` in the \`ws.agent.create\` options.`;
}

/**
 * Re-targets the hand-off text at a new model pick. Unedited text is rebuilt.
 * Edited text keeps the user's wording: the create options are swapped, or,
 * when the user rewrote them, a model line is appended, swapped or dropped.
 */
export function applyReplaceAgentModel(
  text: string,
  params: Omit<ReplaceAgentHandoffParams, 'model'>,
  from: ReplaceAgentModel | null,
  to: ReplaceAgentModel | null,
): string {
  if (text === buildReplaceAgentHandoffMessage({ ...params, model: from })) {
    return buildReplaceAgentHandoffMessage({ ...params, model: to });
  }
  const { specialist, placement } = params;
  const fromOptions = createOptionsLiteral({ specialist, placement, model: from });
  if (text.includes(fromOptions)) {
    return text.split(fromOptions).join(createOptionsLiteral({ specialist, placement, model: to }));
  }
  const fromLine = from ? `\n\n${modelLine(from)}` : null;
  const toLine = to ? `\n\n${modelLine(to)}` : '';
  if (fromLine && text.includes(fromLine)) return text.split(fromLine).join(toLine);
  return `${text}${toLine}`;
}
