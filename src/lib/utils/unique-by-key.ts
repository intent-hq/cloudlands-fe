/**
 * Drops items whose key was already seen, keeping the first and the order.
 * Use it on store or daemon data before a keyed `{#each}`: a duplicate key
 * throws `each_key_duplicate` and takes down the whole view.
 * Returns `items` itself when no key repeats.
 */
export function uniqueByKey<T>(
  items: readonly T[],
  getKey: (item: T, index: number) => unknown,
): T[] {
  const seen = new Set<unknown>();
  let out: T[] | null = null;
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const key = getKey(item, index);
    if (seen.has(key)) {
      out ??= items.slice(0, index);
      continue;
    }
    seen.add(key);
    out?.push(item);
  }
  return out ?? (items as T[]);
}
