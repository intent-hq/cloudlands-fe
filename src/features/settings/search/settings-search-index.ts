import { m } from '$shared/paraglide/messages.js';
import { getLocale } from '$shared/paraglide/runtime.js';
import { matchesSettingsSearchText } from '$lib/components/patterns/settings';
import type { SettingsTab } from '$lib/components/patterns/settings';
import { SETTINGS_NAV_GROUPS } from '$lib/components/settings/settings-nav-items';

/** Search text for each row lives in `SETTINGS_SEARCH_TERMS` under the row id. */
interface SettingsSearchRow {
  id: string;
}

export interface SettingsSearchSection {
  /** Anchor id of the rendered section; also its render key on the settings page. */
  id: string;
  tab: SettingsTab;
  title: () => string;
  /** Rows the settings page can show on their own inside this section. */
  rows?: readonly SettingsSearchRow[];
  /** Collapsed under the tab's Advanced disclosure; search results still show it directly. */
  advanced?: boolean;
}

/** In tab order, then in page order within each tab. */
export const SETTINGS_SEARCH_SECTIONS: readonly SettingsSearchSection[] = [
  {
    id: 'providers',
    tab: 'providers',
    title: () => m.settings_sidebar_providers_label(),
  },
  {
    id: 'utility-default-model',
    tab: 'providers',
    title: () => m.settings_section_defaults(),
  },
  {
    id: 'global-instructions',
    tab: 'agent-behavior',
    title: () => m.settings_section_globalInstructions(),
  },
  {
    id: 'tool-approvals',
    tab: 'agent-behavior',
    title: () => m.settings_section_toolApprovals(),
  },
  {
    id: 'integrations',
    tab: 'connections',
    title: () => m.settings_tab_accounts(),
  },
  {
    id: 'mcp-servers',
    tab: 'connections',
    title: () => m.settings_section_mcpServers(),
  },
  {
    id: 'plugins',
    tab: 'connections',
    title: () => m.settings_section_plugins(),
  },
  {
    id: 'agent-features',
    tab: 'token-savings',
    title: () => m.settings_section_agentFeatures(),
  },
  {
    id: 'cli-optimization',
    tab: 'token-savings',
    title: () => m.settings_section_cliOptimization(),
    advanced: true,
  },
  {
    id: 'workspace-api',
    tab: 'token-savings',
    title: () => m.settings_section_workspaceApi(),
    advanced: true,
  },
  {
    id: 'agent-limits',
    tab: 'token-savings',
    title: () => m.settings_section_agentLimits(),
    advanced: true,
  },
  {
    id: 'resume-cost',
    tab: 'token-savings',
    title: () => m.settings_section_resumeCost(),
    advanced: true,
  },
  {
    id: 'devices',
    tab: 'devices',
    title: () => m.settings_sidebar_devices_label(),
  },
  {
    id: 'mobile',
    tab: 'mobile',
    title: () => m.settings_sidebar_mobile_label(),
  },
  {
    id: 'collaboration',
    tab: 'collaboration',
    title: () => m.settings_sidebar_guestSessions_label(),
  },
  {
    id: 'updates',
    tab: 'app-behavior',
    title: () => m.settings_section_updates(),
    rows: [{ id: 'update-channel' }],
  },
  {
    id: 'open-in',
    tab: 'app-behavior',
    title: () => m.settings_section_openIn(),
  },
  {
    id: 'github-link-action',
    tab: 'app-behavior',
    title: () => m.settings_links_section_title(),
  },
  {
    id: 'notifications',
    tab: 'app-behavior',
    title: () => m.settings_section_notifications(),
  },
  {
    id: 'share-update-statistics',
    tab: 'app-behavior',
    title: () => m.settings_section_privacy(),
  },
  {
    id: 'licenses',
    tab: 'app-behavior',
    title: () => m.settings_licenses_title_label(),
  },
  {
    id: 'reset',
    tab: 'app-behavior',
    title: () => m.settings_section_reset(),
  },
  {
    id: 'theme',
    tab: 'display',
    title: () => m.settings_section_appearance(),
    rows: [
      {
        id: 'theme-preference',
      },
      { id: 'color-theme' },
      {
        id: 'chat-appearance',
      },
      { id: 'menu-bar-auto-hide' },
    ],
  },
  {
    id: 'sidebar-icons',
    tab: 'display',
    title: () => m.settings_sidebarIcons_label(),
  },
  {
    id: 'font-style',
    tab: 'display',
    title: () => m.settings_section_fontStyle(),
    rows: [{ id: 'note-font' }, { id: 'agent-chat-font' }, { id: 'code-font' }],
  },
  {
    id: 'language',
    tab: 'display',
    title: () => m.settings_language_section_title(),
  },
  {
    id: 'performance',
    tab: 'performance',
    title: () => m.settings_section_animationsAndEffects(),
    rows: [
      { id: 'chat-aurora' },
      { id: 'translucent-window' },
      { id: 'reduce-motion-on-battery' },
      {
        id: 'pause-animations-when-unfocused',
      },
    ],
  },
  {
    id: 'dock-lab',
    tab: 'input',
    title: () => m.settings_dockLab_label(),
  },
  {
    id: 'voice',
    tab: 'input',
    title: () => m.settings_section_voice(),
  },
  {
    id: 'autocomplete',
    tab: 'input',
    title: () => m.settings_section_autocomplete(),
  },
  {
    id: 'keyboard-shortcuts',
    tab: 'input',
    title: () => m.settings_section_keyboardShortcuts(),
  },
  {
    id: 'hardware',
    tab: 'input',
    title: () => m.settings_section_hardware(),
  },
  {
    id: 'passkeys',
    tab: 'passkeys',
    title: () => m.settings_sidebar_passkeys_label(),
  },
  {
    id: 'workspace-storage',
    tab: 'storage',
    title: () => m.settings_sidebar_setup_label(),
  },
  {
    id: 'storage',
    tab: 'storage',
    title: () => m.settings_sidebar_storage_label(),
  },
  {
    id: 'git-workspace',
    tab: 'advanced',
    title: () => m.settings_section_gitAndShell(),
  },
  {
    id: 'cloud-account',
    tab: 'advanced',
    title: () => m.cloudAccount_settings_title(),
  },
  {
    id: 'labs',
    tab: 'advanced',
    title: () => m.settings_section_labs(),
  },
  {
    id: 'intent-apps',
    tab: 'advanced',
    title: () => m.settings_section_intentApps(),
  },
  {
    id: 'tunnel-relay',
    tab: 'advanced',
    title: () => m.settings_tunnel_relay_label(),
  },
  {
    id: 'agent-backend',
    tab: 'advanced',
    title: () => m.settings_section_agentBackend(),
  },
  {
    id: 'connection',
    tab: 'advanced',
    title: () => m.settings_section_connection(),
  },
];

export interface SettingsSearchHit {
  section: SettingsSearchSection;
  /** Rows to show; `null` shows the whole section. */
  rows: readonly string[] | null;
  /** Query for nested settings forms; empty when the section itself matched. */
  rowQuery: string;
}

export interface SettingsSearchGroup {
  tab: SettingsTab;
  label: string;
  hits: SettingsSearchHit[];
}

function tabLabels(): Map<SettingsTab, string> {
  return new Map(
    SETTINGS_NAV_GROUPS.flatMap((group) => group.items.map((item) => [item.id, item.label])),
  );
}

/** Build a complete snapshot before exposing a search function to the page. */
export type SettingsSearch = (
  query: string,
  isAvailable: (id: string) => boolean,
) => SettingsSearchGroup[];

export async function buildSettingsSearchIndex(
  sections: readonly SettingsSearchSection[] = SETTINGS_SEARCH_SECTIONS,
): Promise<SettingsSearch> {
  const { SETTINGS_SEARCH_TERMS } = await import('./settings-search-terms');
  const locale = getLocale();
  const labels = tabLabels();
  const entries: {
    section: SettingsSearchSection;
    tabLabel: string;
    heading: string;
    text: string;
    rows: { id: string; text: string }[];
  }[] = [];
  const terms = (id: string) => SETTINGS_SEARCH_TERMS[id]?.().join('\n') ?? '';
  for (const section of sections) {
    // Yield between batches so opening Settings and typing remain responsive.
    if (entries.length && entries.length % 8 === 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    const tabLabel = labels.get(section.tab) ?? section.tab;
    entries.push({
      section,
      tabLabel,
      heading: tabLabel + '\n' + section.title(),
      text: terms(section.id),
      rows: (section.rows ?? []).map(({ id }) => ({ id, text: terms(id) })),
    });
  }
  if (locale !== getLocale()) return buildSettingsSearchIndex(sections);
  return (query: string, isAvailable: (id: string) => boolean): SettingsSearchGroup[] => {
    if (!query.trim()) return [];
    const groups: SettingsSearchGroup[] = [];

    for (const { section, tabLabel, heading, text, rows } of entries) {
      if (!isAvailable(section.id)) continue;
      let hit: SettingsSearchHit | undefined;

      if (matchesSettingsSearchText(heading, query)) {
        hit = { section, rows: null, rowQuery: '' };
      } else {
        const matchedRows = rows
          .filter((row) => isAvailable(row.id) && matchesSettingsSearchText(row.text, query))
          .map((row) => row.id);
        if (matchedRows.length > 0) {
          hit = { section, rows: matchedRows, rowQuery: query };
        } else if (matchesSettingsSearchText(text, query)) {
          hit = { section, rows: null, rowQuery: query };
        }
      }
      if (!hit) continue;

      const group = groups.at(-1);
      if (group?.tab === section.tab) group.hits.push(hit);
      else groups.push({ tab: section.tab, label: tabLabel, hits: [hit] });
    }
    return groups;
  };
}
