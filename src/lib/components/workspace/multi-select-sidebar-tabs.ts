import type { IconDefinition } from '@fortawesome/fontawesome-common-types';
import {
  faCodeBranch,
  faFolder,
  faRobot,
  faSitemap,
  faTerminal,
  faUsers,
  faWindowMaximize,
} from '@fortawesome/free-solid-svg-icons';
import { m } from '$shared/paraglide/messages.js';
import { RESOURCE_ICON_BY_KIND } from '$lib/components/shared/resource-icon';

export interface TabDefinition {
  id: string;
  label: string;
  icon: IconDefinition;
  description: string;
  hideLabel?: boolean;
  hideHeader?: boolean;
}

export const TAB_DEFINITIONS: TabDefinition[] = [
  {
    id: 'people',
    get label() {
      return m.workspace_peopleTile_title();
    },
    icon: faUsers,
    description: '',
  },
  {
    id: 'agents',
    get label() {
      return m.workspace_multiSelectSidebar_agentsTab_label();
    },
    icon: faRobot,
    get description() {
      return m.workspace_multiSelectSidebar_agentsTab_description();
    },
  },
  {
    id: 'context',
    get label() {
      return m.workspace_multiSelectSidebar_contextTab_label();
    },
    icon: RESOURCE_ICON_BY_KIND.note,
    get description() {
      return m.workspace_multiSelectSidebar_contextTab_description();
    },
  },
  {
    id: 'changes',
    get label() {
      return m.workspace_multiSelectSidebar_changesTab_label();
    },
    icon: faCodeBranch,
    get description() {
      return m.workspace_multiSelectSidebar_changesTab_description();
    },
  },
  {
    id: 'files',
    get label() {
      return m.workspace_multiSelectSidebar_filesTab_label();
    },
    icon: faFolder,
    get description() {
      return m.workspace_multiSelectSidebar_filesTab_description();
    },
  },
  {
    id: 'browser',
    get label() {
      return m.workspace_multiSelectSidebar_browserTab_label();
    },
    icon: faWindowMaximize,
    get description() {
      return m.workspace_multiSelectSidebar_browserTab_description();
    },
  },
  {
    id: 'shell',
    get label() {
      return m.workspace_multiSelectSidebar_shellTab_label();
    },
    icon: faTerminal,
    get description() {
      return m.workspace_multiSelectSidebar_shellTab_description();
    },
  },
  {
    // Workspace lineage: shown only for a workspace with a parent or children.
    id: 'related',
    get label() {
      return m.workspace_lineage_related_label();
    },
    icon: faSitemap,
    description: '',
  },
];

export type TabId = (typeof TAB_DEFINITIONS)[number]['id'];
function isValidTabId(value: string): value is TabId {
  return TAB_DEFINITIONS.some((tab) => tab.id === value);
}

// Managers can use Shells for saved scripts; raw terminals stay owner-only.
// Guests get Browsers on daemons with `guestBrowserTabs: 1`.
export const OWNER_ONLY_TAB_IDS: ReadonlySet<TabId> = new Set<TabId>(['browser', 'shell']);

// Sections the user can hide from the rail. Agents always stays; People shows only with people.
export const HIDEABLE_TAB_IDS: ReadonlySet<TabId> = new Set<TabId>([
  'context',
  'changes',
  'files',
  'browser',
  'shell',
  'related',
]);

// Git-only sections never show in plain-folder workspaces (no git, checkout or forge).
const GIT_ONLY_TAB_IDS: ReadonlySet<TabId> = new Set<TabId>(['changes']);

/**
 * What the workspace has to show. People and Related show only with content,
 * like Changes only outside plain folders and owner-only sections only for owners.
 */
export interface SidebarTabAvailability {
  collaborator?: boolean;
  canOperateScripts?: boolean;
  /** The daemon advertises `guestBrowserTabs: 1`: collaborators get Browsers. */
  guestBrowserTabs?: boolean;
  plainFolder?: boolean;
  people?: boolean;
  related?: boolean;
}

const CONTENT_GATES: Partial<Record<TabId, keyof SidebarTabAvailability>> = {
  people: 'people',
  related: 'related',
};

export function isSidebarTabAvailable(tabId: TabId, availability: SidebarTabAvailability): boolean {
  const gate = CONTENT_GATES[tabId];
  if (gate && !availability[gate]) return false;
  if (availability.plainFolder && GIT_ONLY_TAB_IDS.has(tabId)) return false;
  return !(
    availability.collaborator &&
    OWNER_ONLY_TAB_IDS.has(tabId) &&
    !(tabId === 'shell' && availability.canOperateScripts) &&
    !(tabId === 'browser' && availability.guestBrowserTabs)
  );
}

export function normalizeSelectedTabs(
  tabIds: string[],
  availability: SidebarTabAvailability = {},
): Set<TabId> {
  const normalized = tabIds.filter(
    (tabId) => isValidTabId(tabId) && isSidebarTabAvailable(tabId, availability),
  );
  return new Set(normalized.length > 0 ? (normalized as TabId[]) : ['agents']);
}

/** Without a saved choice, People opens above Agents; it drops out when there are no people. */
export const DEFAULT_SELECTED_TAB_IDS: readonly TabId[] = ['people', 'agents'];

/** Shown whatever the workspace holds: no content gate, not git-only, not owner-only. */
function isAlwaysShownTab(tabId: TabId): boolean {
  return !CONTENT_GATES[tabId] && !GIT_ONLY_TAB_IDS.has(tabId) && !OWNER_ONLY_TAB_IDS.has(tabId);
}

/**
 * A saved tab list with `tabId` added, for a workspace that has not rendered yet (so its
 * availability is unknown). Unknown ids are dropped, and when nothing left is always shown
 * the default group is kept too, so the revealed tab never ends up as the only pane.
 */
export function withRevealedTab(
  saved: readonly string[],
  tabId: TabId,
  defaultGroup: readonly TabId[] = DEFAULT_SELECTED_TAB_IDS,
): TabId[] {
  const next = [...new Set(saved.filter(isValidTabId))];
  if (!next.some(isAlwaysShownTab)) {
    next.push(...defaultGroup.filter((id) => !next.includes(id)));
  }
  if (!next.includes(tabId)) next.push(tabId);
  return next;
}

/** Selected tab ids in sidebar order. */
export function orderSelectedTabs(selected: Iterable<TabId>): TabId[] {
  const ids = new Set(selected);
  return TAB_DEFINITIONS.flatMap(({ id }) => (ids.has(id) ? [id] : []));
}

/** Shift-click: add a pane, or remove it unless it is the last one. */
export function toggleSelectedTab(selected: Iterable<TabId>, tabId: TabId): TabId[] {
  const ids = new Set(selected);
  if (!ids.has(tabId)) ids.add(tabId);
  else if (ids.size > 1) ids.delete(tabId);
  return orderSelectedTabs(ids);
}
