import { safeLocalStorage } from '$lib/utils/safe-storage';
import { store } from '$store/renderer/store';
import { setBenchInboxTriage, type InboxTriage } from './bench-inbox-slice';

export function readInboxTriage(scope: string): InboxTriage {
  try {
    const value: unknown = JSON.parse(safeLocalStorage.getItem(`bench-inbox:${scope}`) ?? '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value)
        .filter(
          ([, at]) =>
            typeof at === 'number' && Number.isFinite(at) && (at === 0 || at > Date.now()),
        )
        .slice(-2000),
    );
  } catch {
    return {};
  }
}

export function changeInboxTriage(scope: string, id: string, until: number | null): void {
  const records = readInboxTriage(scope);
  if (until === null) delete records[id];
  else records[id] = until;
  const bounded = Object.fromEntries(Object.entries(records).slice(-2000));
  safeLocalStorage.setItem(`bench-inbox:${scope}`, JSON.stringify(bounded));
  store.dispatch(setBenchInboxTriage(scope, bounded));
}
