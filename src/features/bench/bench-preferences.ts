import { sharedPreference } from '$lib/utils/shared-preference';
import {
  BENCH_SIDEBAR_DEFAULT_WIDTH,
  BENCH_SIDEBAR_MAX_WIDTH,
  BENCH_SIDEBAR_MIN_WIDTH,
  clampBenchSidebarWidth,
} from '$shared/types/bench';
import type { BenchSectionsState } from './bench-sections-slice';

export {
  BENCH_SIDEBAR_DEFAULT_WIDTH,
  BENCH_SIDEBAR_MAX_WIDTH,
  BENCH_SIDEBAR_MIN_WIDTH,
  clampBenchSidebarWidth,
};

export const benchSidebarWidthPreference = sharedPreference<number>({
  key: 'bench.sidebarWidth',
  scope: 'app',
  parse: (stored) =>
    typeof stored === 'number' && Number.isFinite(stored)
      ? clampBenchSidebarWidth(stored)
      : undefined,
});

export const benchGroupByRepoPreference = sharedPreference<boolean>({
  key: 'bench.groupByRepo',
  scope: 'app',
  format: 'text',
  serialize: (value) => String(value),
  parse: (stored) => (stored === 'true' ? true : stored === 'false' ? false : undefined),
});

function groupPreference(key: string) {
  return sharedPreference<string[]>({
    key,
    scope: 'app',
    parse: (stored) =>
      Array.isArray(stored) && stored.every((entry) => typeof entry === 'string')
        ? stored
        : undefined,
  });
}

export const benchCollapsedPreference = groupPreference('bench.collapsed');
export const benchGroupOrderPreference = groupPreference('bench.groupOrder');

export function toggleBenchPreference(
  state: BenchSectionsState,
  field: 'following' | 'muted',
  keys: string[],
): BenchSectionsState {
  if (!keys.length) return state;
  const preferences = { ...state[field] };
  const clear = keys.every((key) => preferences[key]);
  for (const key of keys) {
    if (clear) delete preferences[key];
    else preferences[key] = true;
  }
  return { ...state, [field]: preferences };
}
