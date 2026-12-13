/**
 * Provider list ordering for the settings provider panel.
 *
 * Single source of the row order shared by ProviderSelector's loading
 * skeleton and loaded states: filter hidden providers, then sort by display
 * name. Grouped lists additionally pin the active provider first in Enabled.
 */

import { isProviderListed } from '$shared/provider-visibility';

interface OrderableProviderEntry {
  id: string;
  displayName: string;
  /** Daemon's env-var / feature-code visibility verdict (PROTOCOL §5.38). */
  visible?: boolean;
}

export interface ProviderEntryGroups<T> {
  enabled: T[];
  discovered: T[];
  supported: T[];
}

export interface GroupProviderEntriesOptions {
  isProviderEnabled: (providerId: string) => boolean;
  availabilityByProviderId: Readonly<
    Record<string, { readonly available: boolean; readonly viaNpx?: boolean } | undefined>
  >;
  hiddenProviderIds?: readonly string[];
  activeProviderId?: string | null;
  /** Explicit display order for Enabled providers (`providers.order`, §5.12). */
  providerOrder?: readonly string[];
}

/** Strict alphabetical comparator by display name. */
export function compareProvidersByDisplayName(
  a: Pick<OrderableProviderEntry, 'displayName'>,
  b: Pick<OrderableProviderEntry, 'displayName'>,
): number {
  return a.displayName.localeCompare(b.displayName);
}

/**
 * Filter and order catalog entries for display.
 *
 * When `hiddenProviderIds` is known (provider availability has loaded), rows
 * on that list are dropped — matching the loaded state's existing behavior.
 * Before availability loads (`hiddenProviderIds === undefined`), the
 * catalog's own `visible` flag stands in so gated providers (e.g. mock) do
 * not flash in the skeleton.
 */
export function orderProviderEntries<T extends OrderableProviderEntry>(
  entries: readonly T[],
  hiddenProviderIds: readonly string[] | undefined,
): T[] {
  return entries
    .filter((entry) =>
      hiddenProviderIds ? !hiddenProviderIds.includes(entry.id) : entry.visible !== false,
    )
    .sort(compareProvidersByDisplayName);
}

/**
 * Partition settings providers by state. Enabled uses `providerOrder` when
 * configured (unlisted providers follow alphabetically); otherwise pins the
 * active provider first followed by alphabetical display name.
 */
export function groupProviderEntries<T extends OrderableProviderEntry>(
  entries: readonly T[],
  {
    isProviderEnabled,
    availabilityByProviderId,
    hiddenProviderIds,
    activeProviderId,
    providerOrder,
  }: GroupProviderEntriesOptions,
): ProviderEntryGroups<T> {
  const groups: ProviderEntryGroups<T> = {
    enabled: [],
    discovered: [],
    supported: [],
  };

  for (const entry of orderProviderEntries(entries, hiddenProviderIds)) {
    const enabled = isProviderEnabled(entry.id);
    if (!isProviderListed(entry.id, availabilityByProviderId[entry.id], enabled)) continue;
    if (enabled) {
      groups.enabled.push(entry);
    } else if (availabilityByProviderId[entry.id]?.available === true) {
      groups.discovered.push(entry);
    } else {
      groups.supported.push(entry);
    }
  }

  if (providerOrder && providerOrder.length > 0) {
    const rank = new Map<string, number>();
    for (const id of providerOrder) {
      if (!rank.has(id)) rank.set(id, rank.size);
    }
    groups.enabled.sort(
      (a, b) =>
        (rank.get(a.id) ?? Number.POSITIVE_INFINITY) -
          (rank.get(b.id) ?? Number.POSITIVE_INFINITY) || compareProvidersByDisplayName(a, b),
    );
  } else if (activeProviderId) {
    const activeIndex = groups.enabled.findIndex((entry) => entry.id === activeProviderId);
    if (activeIndex > 0) {
      groups.enabled.unshift(...groups.enabled.splice(activeIndex, 1));
    }
  }

  return groups;
}
