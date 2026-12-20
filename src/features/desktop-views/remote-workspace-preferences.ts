import type { RemoteRow } from './remote-workspace-data';
import { benchActivity, benchMembershipKey } from './sdk/preferences';
import { safeLocalStorage } from '$features/desktop-views/sdk/platform';
import {
  initialBenchSectionsState,
  type BenchSectionsState,
} from '$features/desktop-views/sdk/preferences';

// The sidebar spans machines. Only mutes follow the desktop profile across
// daemon principals. Each membership key already identifies host and workspace.
const muteStorageKey = 'bench.workspaceMutes';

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

export function readWorkspacePreferences(key: string | null): BenchSectionsState | null {
  if (!key) return null;
  const saved = safeLocalStorage.getJSON<BenchSectionsState>(key);
  const sections =
    saved && Array.isArray(saved.sections) && saved.memberships ? saved : initialBenchSectionsState;
  return { ...sections, muted: readMutes() };
}

// Match remote attention priority: failures, blockers and questions are not unread badges.
export function remoteWorkspaceUnread(row: RemoteRow, preferences: BenchSectionsState): boolean {
  const activity = benchActivity(
    preferences,
    benchMembershipKey(row.connection, row.id),
    row.waiting,
  );
  return (
    !activity.muted &&
    activity.waiting &&
    !['failed', 'blocked', 'needs_attention'].includes(row.status.displayStatus ?? '')
  );
}
