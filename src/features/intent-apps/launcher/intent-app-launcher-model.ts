/**
 * The Apps launcher's list: the apps that can open, filtered by the search
 * text, and the arrow-key moves through its grid. No Svelte or Electron
 * imports, so tests can load it.
 */
import { isIntentAppOpenable, type IntentApp } from '$shared/intent-apps/intent-apps-types';

/** Tiles per row of the launcher grid. */
export const LAUNCHER_COLUMNS = 4;

/**
 * The apps the launcher shows for `query`: openable apps whose name (or id)
 * contains it, case-insensitively. Names that start with it come first; the
 * rest keep alphabetical order.
 */
export function launcherApps(apps: readonly IntentApp[], query: string): IntentApp[] {
  const needle = query.trim().toLocaleLowerCase();
  const byName = apps
    .filter(isIntentAppOpenable)
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  if (!needle) return byName;
  const rank = (app: IntentApp): number => {
    const name = app.name.toLocaleLowerCase();
    if (name.startsWith(needle)) return 0;
    if (name.includes(needle) || app.id.toLocaleLowerCase().includes(needle)) return 1;
    return -1;
  };
  return byName
    .map((app) => ({ app, rank: rank(app) }))
    .filter(({ rank }) => rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map(({ app }) => app);
}

export type LauncherKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown' | 'Home' | 'End';

export function isLauncherKey(key: string): key is LauncherKey {
  return ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key);
}

/** The selected tile after `key`, in a grid of `count` tiles; stays inside the grid. */
export function moveLauncherSelection(
  index: number,
  count: number,
  key: LauncherKey,
  columns = LAUNCHER_COLUMNS,
): number {
  if (count <= 0) return 0;
  const current = Math.min(Math.max(index, 0), count - 1);
  switch (key) {
    case 'ArrowLeft':
      return Math.max(current - 1, 0);
    case 'ArrowRight':
      return Math.min(current + 1, count - 1);
    case 'ArrowUp':
      return current - columns >= 0 ? current - columns : current;
    case 'ArrowDown':
      return current + columns < count ? current + columns : current;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
  }
}
