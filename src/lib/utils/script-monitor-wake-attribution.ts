export interface ScriptMonitorWakeResult {
  outcome: 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
  exitCode?: number;
}

/** Structured daemon attribution only: script output never supplies an attribution prefix. */
export interface ScriptMonitorWakeAttribution {
  scriptName: string;
  scriptId: string;
  runId: string;
  monitorId: string;
  workspaceId: string;
  /** Set when a remote agent's run on its own machine woke it. */
  remoteAgentId?: string;
  reason: 'finished' | 'ttl-expired' | 'output-match' | 'line-count';
  matchedLine?: string;
  /** Only an attributable, well-formed terminal result; never inferred from output. */
  result?: ScriptMonitorWakeResult;
}

function terminalResult(value: unknown, runId: string): ScriptMonitorWakeResult | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const result = value as Record<string, unknown>;
  const { outcome, exitCode, stoppedAt } = result;
  if (
    outcome !== 'succeeded' &&
    outcome !== 'failed' &&
    outcome !== 'cancelled' &&
    outcome !== 'interrupted'
  )
    return undefined;
  // complete_monitor checks the durable run identity before removing the
  // nested runId from canonical wake results. An explicit id must still match.
  if (result.runId !== undefined && result.runId !== runId) return undefined;
  if (typeof stoppedAt !== 'string' || !Number.isFinite(Date.parse(stoppedAt))) return undefined;
  if (exitCode !== undefined && (typeof exitCode !== 'number' || !Number.isSafeInteger(exitCode)))
    return undefined;
  if (result.error !== undefined && typeof result.error !== 'string') return undefined;
  if (
    result.startedAt !== undefined &&
    (typeof result.startedAt !== 'string' || !Number.isFinite(Date.parse(result.startedAt)))
  )
    return undefined;
  return { outcome, ...(typeof exitCode === 'number' ? { exitCode } : {}) };
}
export function getScriptMonitorWakeAttribution(
  metadata: unknown,
): ScriptMonitorWakeAttribution | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const value = metadata as Record<string, unknown>;
  if (value.type !== 'script_monitor_wake' || value.source !== 'system') return null;
  const { scriptName, scriptId, runId, monitorId, workspaceId, reason } = value;
  if (
    typeof scriptName !== 'string' ||
    typeof scriptId !== 'string' ||
    !scriptId ||
    typeof runId !== 'string' ||
    !runId ||
    typeof monitorId !== 'string' ||
    !monitorId ||
    typeof workspaceId !== 'string' ||
    !workspaceId
  )
    return null;
  if (
    reason !== 'finished' &&
    reason !== 'ttl-expired' &&
    reason !== 'output-match' &&
    reason !== 'line-count'
  )
    return null;
  const trigger = value.trigger as { matchedLine?: unknown } | undefined;
  const result = reason === 'finished' ? terminalResult(value.result, runId) : undefined;
  return {
    scriptName,
    scriptId,
    runId,
    monitorId,
    workspaceId,
    ...(typeof value.remoteAgentId === 'string' && value.remoteAgentId
      ? { remoteAgentId: value.remoteAgentId }
      : {}),
    reason,
    ...(result ? { result } : {}),
    ...(reason === 'output-match' && typeof trigger?.matchedLine === 'string'
      ? { matchedLine: trigger.matchedLine }
      : {}),
  };
}

/**
 * A home-run monitor wake, delivered from a stored notification. A remote
 * agent's machine-run wake carries the same card metadata plus
 * `remoteAgentId`, but the daemon queues and sends it as an ordinary message.
 */
export function isDurableScriptMonitorWake(metadata: Record<string, unknown> | undefined): boolean {
  return metadata?.type === 'script_monitor_wake' && !('remoteAgentId' in metadata);
}
