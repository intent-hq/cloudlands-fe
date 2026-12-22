/**
 * Leading token count of a daemon `tokenImpact` annotation (PROTOCOL §5.12),
 * e.g. `"~620 tokens/session"` → 620, `"~1.2k tokens/session"` → 1200.
 * Returns null when the annotation is absent or does not start with a count.
 */
export function parseTokenImpact(impact: string | undefined): number | null {
  const match = impact?.match(/^\s*~?\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?\b/i);
  if (!match) return null;
  const count = Number(match[1].replaceAll(',', '')) * (match[2] ? 1000 : 1);
  return Number.isFinite(count) ? Math.round(count) : null;
}
