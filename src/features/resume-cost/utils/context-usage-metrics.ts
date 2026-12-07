/**
 * Pure derivations for the composer context usage ring and popover.
 * Dependency-light: no stores, services, or side effects.
 */
import type { AgentContextUsage } from '$shared/types/agent-session';
import { classifyAgentScope, type AgentScopeInputs } from '$shared/utils/agent-scope';
import { isCacheExpired, isExpiredAboveThreshold } from './resume-prompt';

export const CONTEXT_WARNING_RATIO = 0.75;
export const CONTEXT_DANGER_RATIO = 0.9;

export type ContextUsageTone = 'neutral' | 'warning' | 'danger';

export interface ContextUsageMetrics {
  used: number;
  size: number;
  remaining: number;
  /** Clamped 0..1 fraction of the context window in use. */
  ratio: number;
  /** True when the daemon reports an expiry timestamp and `now >= cacheExpiresAt`. */
  cacheExpired: boolean;
  /** True when cache is expired AND `used >= thresholdTokens` (the resume-cost trigger). */
  expiredAboveThreshold: boolean;
  /**
   * Milliseconds until `cacheExpiresAt` when supported and known;
   * `0` when expired, `null` when the daemon gave no cache expiry.
   */
  cacheRemainingMs: number | null;
  tone: ContextUsageTone;
}

export interface ContextUsageMetricInputs {
  thresholdTokens: number;
  cacheStateSupported: boolean;
  now: number;
}

export function computeContextUsageMetrics(
  usage: AgentContextUsage,
  inputs: ContextUsageMetricInputs,
): ContextUsageMetrics {
  const used = Math.max(0, usage.used);
  const size = Math.max(0, usage.size);
  const remaining = Math.max(0, size - used);
  const ratio = size > 0 ? Math.min(1, used / size) : 0;
  const cacheExpired = inputs.cacheStateSupported && isCacheExpired(usage, inputs.now);
  const expiredAboveThreshold =
    inputs.cacheStateSupported &&
    isExpiredAboveThreshold(usage, inputs.thresholdTokens, inputs.now);

  let cacheRemainingMs: number | null = null;
  if (inputs.cacheStateSupported && usage.cacheExpiresAt) {
    const expiresAt = Date.parse(usage.cacheExpiresAt);
    if (Number.isFinite(expiresAt)) {
      cacheRemainingMs = Math.max(0, expiresAt - inputs.now);
    }
  }

  const tone: ContextUsageTone =
    ratio >= CONTEXT_DANGER_RATIO
      ? 'danger'
      : ratio >= CONTEXT_WARNING_RATIO || expiredAboveThreshold
        ? 'warning'
        : 'neutral';

  return {
    used,
    size,
    remaining,
    ratio,
    cacheExpired,
    expiredAboveThreshold,
    cacheRemainingMs,
    tone,
  };
}

export interface ContextActionSession extends AgentScopeInputs {
  compactable?: boolean | null;
  retiredAt?: string | null;
  turnInFlight?: boolean | null;
}

export interface ContextActionAvailability {
  /** Whether to show the Compact button in the context popover. */
  canCompact: boolean;
  /** True when the agent supports compacting, but a turn is currently running. */
  compactDisabled: boolean;
  /** Whether to show the Hand off button in the context popover. */
  canHandOff: boolean;
}

export function contextActionAvailability(inputs: {
  session: ContextActionSession | null | undefined;
  compactSupported: boolean;
  handOffSupported: boolean;
  hidesAgentCreation: boolean;
  isResponding: boolean;
}): ContextActionAvailability {
  const { session } = inputs;
  if (!session || session.retiredAt) {
    return { canCompact: false, compactDisabled: false, canHandOff: false };
  }
  const canCompact = inputs.compactSupported && session.compactable === true;
  const compactDisabled = canCompact && (inputs.isResponding || session.turnInFlight === true);
  const canHandOff =
    inputs.handOffSupported &&
    !inputs.hidesAgentCreation &&
    classifyAgentScope(session) === 'topLevel';

  return { canCompact, compactDisabled, canHandOff };
}
