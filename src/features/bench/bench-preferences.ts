import type { BenchSectionsState } from './bench-sections-slice';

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
