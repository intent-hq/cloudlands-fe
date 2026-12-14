import { safeLocalStorage } from '$features/desktop-views/sdk/platform';
import {
  initialBenchSectionsState,
  type BenchSectionsState,
} from '$features/desktop-views/sdk/preferences';

// The sidebar spans machines. Only mutes follow the desktop profile across
// daemon principals. Each membership key already identifies host and workspace.
export const muteStorageKey = 'bench.workspaceMutes';

function readMutes(): Record<string, boolean> {
  const current = safeLocalStorage.getJSON<Record<string, boolean>>(muteStorageKey);
  if (current && typeof current === 'object' && !Array.isArray(current)) return current;

  // Import once. An empty saved map is authoritative after an explicit unmute.
  const muted: Record<string, boolean> = {};
  for (const key of safeLocalStorage.keysWithPrefix('bench.sections:')) {
    const legacy = safeLocalStorage.getJSON<BenchSectionsState>(key);
    for (const [id, value] of Object.entries(legacy?.muted ?? {})) {
      if (value === true) muted[id] = true;
    }
  }
  safeLocalStorage.setJSON(muteStorageKey, muted);
  return muted;
}

export function readPersonal(key: string | null): BenchSectionsState | null {
  if (!key) return null;
  const saved = safeLocalStorage.getJSON<BenchSectionsState>(key);
  const sections =
    saved && Array.isArray(saved.sections) && saved.memberships ? saved : initialBenchSectionsState;
  return { ...sections, muted: readMutes() };
}

export function savePersonal(key: string, previous: BenchSectionsState, next: BenchSectionsState) {
  if (previous.muted !== next.muted) {
    const muted = readMutes();
    for (const id of new Set([
      ...Object.keys(previous.muted ?? {}),
      ...Object.keys(next.muted ?? {}),
    ])) {
      if (previous.muted?.[id] === next.muted?.[id]) continue;
      if (next.muted?.[id]) muted[id] = true;
      else delete muted[id];
    }
    safeLocalStorage.setJSON(muteStorageKey, muted);
  } else {
    safeLocalStorage.setJSON(key, { ...next, muted: undefined });
  }
}
