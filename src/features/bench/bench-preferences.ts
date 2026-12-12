import type { BenchSectionsState } from './bench-sections-slice';

export function toggleWorkspaceSnooze(state: BenchSectionsState, key: string, now: number) {
  const snoozedUntil = { ...state.snoozedUntil };
  if (snoozedUntil[key] > now) delete snoozedUntil[key];
  else snoozedUntil[key] = now + 3600000;
  return { ...state, snoozedUntil };
}

export function expireWorkspaceSnoozes(state: BenchSectionsState, now: number): BenchSectionsState {
  const entries = Object.entries(state.snoozedUntil ?? {});
  const live = entries.filter(([, until]) => Number.isFinite(until) && until > now);
  return entries.length === live.length
    ? state
    : { ...state, snoozedUntil: Object.fromEntries(live) };
}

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
