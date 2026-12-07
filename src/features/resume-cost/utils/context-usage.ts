import type { AgentContextUsage } from '$shared/types/agent-session';

const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;
const timestamp = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value));

/**
 * Read `AgentLite.contextUsage` (PROTOCOL `methods/agents.md`). The field is
 * omitted until the provider reports usage, so an absent or malformed value
 * reads as `undefined` and clears a stale one on the next row.
 */
export function parseContextUsage(raw: unknown): AgentContextUsage | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  if (!count(value.used) || !count(value.size) || !timestamp(value.updatedAt)) return undefined;
  return {
    used: value.used,
    size: value.size,
    updatedAt: value.updatedAt,
    ...(timestamp(value.cacheExpiresAt) ? { cacheExpiresAt: value.cacheExpiresAt } : {}),
    ...(count(value.cacheLifetimeMs) ? { cacheLifetimeMs: value.cacheLifetimeMs } : {}),
  };
}
