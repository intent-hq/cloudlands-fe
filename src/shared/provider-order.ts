/**
 * Pure helpers for parsing and applying `providers.order` (PROTOCOL §5.12).
 *
 * Lives under `$shared` with zero store dependencies so selectors, sagas, and
 * UI components share one ordering rule without circular imports.
 */

export const NO_PROVIDER_ORDER: readonly string[] = [];

/** Validate and normalize a wire `providers.order` value into unique base provider ids. */
export function parseProviderOrder(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    if (item.length === 0 || item.trim() !== item || item.includes('@')) continue;
    if (seen.has(item)) continue;
    seen.add(item);
    result.push(item);
  }
  return result;
}

/**
 * Order provider ids by `providerOrder`, keeping any unlisted ids afterward
 * in their original relative order. Empty `providerOrder` preserves input order.
 */
export function orderProviderIds(
  ids: readonly string[],
  providerOrder: readonly string[] | undefined,
): string[] {
  if (!providerOrder || providerOrder.length === 0) return [...ids];
  const rank = new Map<string, number>();
  for (const id of providerOrder) {
    if (!rank.has(id)) rank.set(id, rank.size);
  }
  if (rank.size === 0) return [...ids];
  return ids
    .map((id, index) => ({ id, index, order: rank.get(id) ?? Number.POSITIVE_INFINITY }))
    .sort((a, b) => a.order - b.order || a.index - b.index)
    .map((entry) => entry.id);
}

/**
 * Merge a reordered subset of visible/enabled provider ids back into the saved
 * `providers.order` list so disabled or unknown provider ids keep their slots.
 */
export function mergeReorderedProviderIds(
  existingOrder: readonly string[],
  reorderedVisibleIds: readonly string[],
): string[] {
  const uniqueVisible = parseProviderOrder(reorderedVisibleIds);
  const visibleSet = new Set(uniqueVisible);
  const merged: string[] = [];
  const emitted = new Set<string>();
  let nextVisibleIndex = 0;

  for (const id of parseProviderOrder(existingOrder)) {
    if (visibleSet.has(id)) {
      if (nextVisibleIndex < uniqueVisible.length) {
        const nextId = uniqueVisible[nextVisibleIndex++];
        merged.push(nextId);
        emitted.add(nextId);
      }
    } else if (!emitted.has(id)) {
      merged.push(id);
      emitted.add(id);
    }
  }

  while (nextVisibleIndex < uniqueVisible.length) {
    const nextId = uniqueVisible[nextVisibleIndex++];
    if (!emitted.has(nextId)) {
      merged.push(nextId);
      emitted.add(nextId);
    }
  }

  return merged;
}
