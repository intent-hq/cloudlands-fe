import { createLogger, type ClientLogger } from './client-logger';

const MAX_WARNED_KEYS = 100;
const warnedKeys = new Set<string>();
let logger: ClientLogger | null = null;

function warnDuplicate(label: string, key: unknown): void {
  const id = `${label}:${String(key)}`;
  if (warnedKeys.has(id) || warnedKeys.size >= MAX_WARNED_KEYS) return;
  warnedKeys.add(id);
  logger ??= createLogger('uniqueByKey');
  logger.warn(`Dropped duplicate list key in ${label}`, { key: String(key) });
}

/**
 * Drops items whose key was already seen, keeping the first and the order.
 * Use it on store or daemon data before a keyed `{#each}`: a duplicate key
 * throws `each_key_duplicate` and takes down the whole view. Each dropped key
 * is logged once with `label`, so the sender can be found and fixed.
 * Returns `items` itself when no key repeats.
 */
export function uniqueByKey<T>(
  label: string,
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
      warnDuplicate(label, key);
      continue;
    }
    seen.add(key);
    out?.push(item);
  }
  return out ?? (items as T[]);
}
