/**
 * `agent.compact` refused because a turn is in flight or the queue is draining
 * (`-32602`, `error.data.code: "agent_busy"`; PROTOCOL `methods/agents.md`
 * "Resume cost"). Nothing was queued, so the client sends the draft as an
 * ordinary `agent.sendMessage` instead.
 */
export function isAgentBusyError(error: unknown): boolean {
  for (let current = error, depth = 0; current && depth < 4; depth++) {
    const data = (current as { data?: unknown }).data;
    if (data && typeof data === 'object' && (data as { code?: unknown }).code === 'agent_busy')
      return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}
