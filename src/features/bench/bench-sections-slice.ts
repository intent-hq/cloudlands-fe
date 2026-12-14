import { createAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';

export interface BenchSectionsState {
  following?: Record<string, boolean>;
  muted?: Record<string, boolean>;
  sections: { id: string; name: string; match?: string; order?: string[] }[];
  memberships: Record<string, string>;
}
export const initialBenchSectionsState: BenchSectionsState = { sections: [], memberships: {} };
export const setBenchSections = createAction<[value: BenchSectionsState]>('benchSections/set');
export const benchSectionsReducer = createReducer<BenchSectionsState>(initialBenchSectionsState);
benchSectionsReducer.with(setBenchSections, (_state, { payload: [value] }) => value);

export function benchActivity(
  preferences: Pick<BenchSectionsState, 'following' | 'muted'>,
  key: string,
  unread = false,
) {
  const muted = !!preferences.muted?.[key];
  return { muted, waiting: unread && !muted, updates: !!preferences.following?.[key] && !muted };
}

/** @internal Legacy section model retained for compatibility tests. */
export function resolveBenchSection(
  state: BenchSectionsState,
  key: string,
  row: { title: string; pinned: boolean },
) {
  const manual = state.memberships[key];
  if (manual) return manual;
  if (row.pinned) return undefined;
  const title = row.title.toLowerCase();
  return state.sections.find(
    (section) => section.match && title.includes(section.match.toLowerCase()),
  )?.id;
}

export function benchMembershipKey(connection: string, workspaceId: string): string {
  return JSON.stringify([connection, workspaceId]);
}

/** @internal Legacy section model retained for compatibility tests. */
export function removeBenchSection(state: BenchSectionsState, id: string): BenchSectionsState {
  return {
    ...state,
    sections: state.sections.filter((section) => section.id !== id),
    memberships: Object.fromEntries(
      Object.entries(state.memberships).filter(([, value]) => value !== id),
    ),
  };
}

/** @internal Legacy section model retained for compatibility tests. */
export function moveBenchSection(
  state: BenchSectionsState,
  id: string,
  offset: number,
): BenchSectionsState {
  const sections = [...state.sections];
  const index = sections.findIndex((section) => section.id === id);
  const target = index + offset;
  if (index < 0 || target < 0 || target >= sections.length) return state;
  [sections[index], sections[target]] = [sections[target], sections[index]];
  return { ...state, sections };
}
