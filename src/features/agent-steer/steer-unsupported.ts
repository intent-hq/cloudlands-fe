/**
 * The daemon refused a steer because the agent is busy but cannot take one
 * (`-32602`, `error.data.code: "steer-unsupported"`; PROTOCOL `methods/agents.md`
 * "Steering a running turn"). Nothing was persisted or queued, so the caller
 * may retry once as an interrupt.
 */
export function isSteerUnsupportedError(error: unknown): boolean {
  for (let current = error, depth = 0; current && depth < 4; depth++) {
    const data = (current as { data?: unknown }).data;
    if (
      data &&
      typeof data === 'object' &&
      (data as { code?: unknown }).code === 'steer-unsupported'
    )
      return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}
