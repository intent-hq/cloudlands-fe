import { safeLocalStorage } from '$features/desktop-views/sdk/platform';
import { store } from '$features/desktop-views/sdk/state';
import { setBenchInboxTriage, type InboxTriage } from '$features/desktop-views/sdk/preferences';

export function readInboxTriage(scope: string): InboxTriage {
  try {
    const value: unknown = JSON.parse(safeLocalStorage.getItem(`bench-inbox:${scope}`) ?? '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, at]) => at === 0)
        .slice(-2000),
    );
  } catch {
    return {};
  }
}

export function changeInboxTriage(
  scope: string,
  id: string,
  value: 0 | null,
): (currentScope: string | null) => void {
  const records = readInboxTriage(scope);
  const previous = records[id] === 0 ? 0 : null;
  if (value === null) delete records[id];
  else records[id] = value;
  const bounded = Object.fromEntries(Object.entries(records).slice(-2000));
  safeLocalStorage.setItem(`bench-inbox:${scope}`, JSON.stringify(bounded));
  store.dispatch(setBenchInboxTriage(scope, bounded));
  return (currentScope) => {
    if (scope !== currentScope || (readInboxTriage(scope)[id] ?? null) !== value) return;
    changeInboxTriage(scope, id, previous);
  };
}
