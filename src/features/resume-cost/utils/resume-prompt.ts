/**
 * The resume prompt rule (PROTOCOL `methods/agents.md` "Resume cost"). A
 * client asks before a user send from a composer when the daemon advertises
 * `agentCompact: 1`, the agent is idle, `contextUsage` is present, its cache
 * has expired (`now >= cacheExpiresAt`), `used` is at or above the threshold
 * and the setting is on. Automated sends never call this.
 *
 * Dependency-light: pure functions over the inputs the caller reads.
 */
import type { AgentContextUsage } from '$shared/types/agent-session';
import { classifyAgentScope, type AgentScopeInputs } from '$shared/utils/agent-scope';
import type { ResumePromptInfo } from '../resume-cost-types';

interface ResumePromptSession extends AgentScopeInputs {
  id: string;
  contextUsage?: AgentContextUsage | null;
  compactable?: boolean | null;
  retiredAt?: string | null;
  turnInFlight?: boolean | null;
}

export interface ResumePromptInputs {
  session: ResumePromptSession | null | undefined;
  /** `agentCompact: 1` on the connected daemon. */
  compactSupported: boolean;
  /** `agentHandOff: 1` on the connected daemon. */
  handOffSupported: boolean;
  /** `agents.resumePromptEnabled`. */
  enabled: boolean;
  /** `agents.resumePromptThresholdTokens`. */
  thresholdTokens: number;
  /** The agent has a turn running (the client's responding state). */
  responding: boolean;
  now: number;
}

/**
 * The cache of this usage report has expired at `now`; false when the daemon gave no expiry.
 * @internal
 */
export function isCacheExpired(usage: AgentContextUsage | null | undefined, now: number): boolean {
  if (!usage?.cacheExpiresAt) return false;
  const expiresAt = Date.parse(usage.cacheExpiresAt);
  return Number.isFinite(expiresAt) && now >= expiresAt;
}

/**
 * The context is at or above the threshold and its cache has expired: the
 * next message re-sends it in full. The header chip and the prompt share it.
 */
export function isExpiredAboveThreshold(
  usage: AgentContextUsage | null | undefined,
  thresholdTokens: number,
  now: number,
): boolean {
  return !!usage && usage.used >= thresholdTokens && isCacheExpired(usage, now);
}

/** What to show before this send, or `null` to send without asking. */
export function resumePromptFor(inputs: ResumePromptInputs): ResumePromptInfo | null {
  const { session, now } = inputs;
  if (!inputs.compactSupported || !inputs.enabled || !session) return null;
  if (session.retiredAt || inputs.responding || session.turnInFlight === true) return null;
  const usage = session.contextUsage;
  if (!usage || !isExpiredAboveThreshold(usage, inputs.thresholdTokens, now)) return null;
  const updatedAt = Date.parse(usage.updatedAt);
  return {
    agentId: session.id,
    usedTokens: usage.used,
    sizeTokens: usage.size,
    idleMs: Number.isFinite(updatedAt) ? Math.max(0, now - updatedAt) : 0,
    canCompact: session.compactable === true,
    // Hand-off retires the old agent, so like Replace Agent it is top-level only.
    canHandOff: inputs.handOffSupported && classifyAgentScope(session) === 'topLevel',
  };
}
