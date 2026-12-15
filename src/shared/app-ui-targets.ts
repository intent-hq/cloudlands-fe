import { parseIntentLink } from './utils/intent-link-parser';

type AppUiTargetCategory = 'navigation' | 'settings' | 'workspace' | 'specialist';

export interface AppUiTarget {
  id: string;
  tab: string;
  hashAliases?: string[];
  scrollSelector?: string;
  highlightSelector?: string;
  label?: string;
  route?: string;
  category?: AppUiTargetCategory;
  description?: string;
  dynamic?: boolean;
  idPattern?: string;
}

function settingsTarget(target: AppUiTarget): AppUiTarget {
  return { category: 'settings', ...target };
}

const APP_UI_TARGETS: AppUiTarget[] = [
  {
    id: 'new-workspace',
    tab: '',
    label: 'New workspace',
    route: '/workspace/new',
    category: 'navigation',
    description: 'Create-workspace flow.',
  },
  settingsTarget({
    id: 'utility-default-model',
    tab: 'providers',
    // The hash is UI-only, so the pre-rename aliases stay resolvable for chat
    // NavLinks and bookmarks minted before monorepo#1729.
    hashAliases: [
      'utility-default-model',
      'default-model',
      'quickActions.defaultModel',
      'backgroundAgents.defaultModel',
    ],
    scrollSelector: '#utility-default-model',
    highlightSelector: '[data-highlight-id="utility-default-model"]',
    label: 'Settings: Default model',
    route: '/settings?tab=providers#utility-default-model',
    description: 'Default AI behavior model selection.',
  }),
  settingsTarget({
    id: 'global-instructions',
    tab: 'agent-behavior',
    hashAliases: ['global-instructions', 'agents', 'specialists', 'all-agents'],
    scrollSelector: '#global-instructions',
    highlightSelector: '[data-highlight-id="global-instructions"]',
    label: 'Settings: Agent Behavior',
    route: '/settings?tab=agent-behavior#global-instructions',
    description: 'Global agent instructions and defaults.',
  }),
  settingsTarget({
    id: 'create-specialist',
    tab: 'specialists',
    hashAliases: ['create-specialist'],
    scrollSelector: '#create-specialist',
    highlightSelector: '[data-highlight-id="create-specialist"]',
    label: 'Settings: Create specialist',
    route: '/settings?tab=specialists&view=create-specialist#create-specialist',
    description: 'Create-specialist entry point.',
  }),
  settingsTarget({
    id: 'providers',
    tab: 'providers',
    hashAliases: ['providers'],
    scrollSelector: '#providers',
    highlightSelector: '[data-highlight-id="providers"]',
    label: 'Settings: AI coding CLIs',
    route: '/settings?tab=providers#providers',
    description: 'Provider/account selector settings.',
  }),
  settingsTarget({
    id: 'integrations',
    tab: 'connections',
    hashAliases: ['integrations'],
    scrollSelector: '#integrations',
    highlightSelector: '[data-highlight-id="integrations"]',
    label: 'Settings: Connections',
    route: '/settings?tab=connections#integrations',
    description: 'Connected integrations settings.',
  }),
  settingsTarget({
    id: 'devices',
    tab: 'devices',
    hashAliases: ['devices', 'machines'],
    scrollSelector: '#devices',
    highlightSelector: '#devices',
    label: 'Settings: Machines',
    route: '/settings?tab=devices#devices',
    description: 'Saved remote machine settings.',
  }),
  settingsTarget({
    id: 'mobile',
    tab: 'mobile',
    hashAliases: ['mobile'],
    scrollSelector: '#mobile',
    highlightSelector: '[data-highlight-id="mobile"]',
    label: 'Settings: Mobile',
    route: '/settings?tab=mobile#mobile',
    description: 'Remote access and Intent Mobile pairing.',
  }),
  settingsTarget({
    id: 'storage',
    tab: 'storage',
    hashAliases: ['storage', 'disk-cleanup'],
    scrollSelector: '#storage',
    highlightSelector: '[data-highlight-id="storage"]',
    label: 'Settings: Storage',
    route: '/settings?tab=storage#storage',
    description: 'Disk usage monitoring, consumption rate, and prioritized cleanup.',
  }),
  settingsTarget({
    id: 'guest-sessions',
    tab: 'collaboration',
    hashAliases: ['collaboration', 'guest-sessions', 'sharing'],
    scrollSelector: '#collaboration',
    highlightSelector: '#collaboration',
    label: 'Settings: Collaboration',
    route: '/settings?tab=collaboration#collaboration',
    description: 'Host membership, workspace guests and joined hosts.',
  }),
  settingsTarget({
    id: 'websocket-api',
    tab: 'mobile',
    hashAliases: ['websocket-api', 'remote-access'],
    scrollSelector: '#websocket-api',
    highlightSelector: '[data-highlight-id="websocket-api"]',
    label: 'Settings: Remote Access',
    route: '/settings?tab=mobile#websocket-api',
    description: 'Remote access (WebSocket API) settings.',
  }),
  // workspace-api keeps tab 'advanced': intentd's app-ui-targets.json must match each row
  // exactly, and settings-hash-tab.ts sends #workspace-api to Token Savings either way.
  ...[
    ['voice', 'Voice Dictation', 'Voice dictation settings.', 'input'],
    ['chat', 'Chat', 'Steering and queueing messages during a response.', 'input'],
    ['keyboard-shortcuts', 'Keyboard Shortcuts', 'Keyboard shortcuts reference.', 'input'],
    ['autocomplete', 'Autocomplete', 'Suggest as you type: service, model and API keys.', 'input'],
    ['mcp-servers', 'MCP Servers', 'MCP server configuration.', 'connections'],
    ['plugins', 'Plugins', 'App-wide Agent Plugins.', 'connections'],
    ['git-workspace', 'Git & Workspace', 'Git and workspace defaults.', 'setup'],
    ['git', 'Git', 'Git defaults.', 'setup'],
    ['shell', 'Shell', 'Shell settings.', 'setup'],
    ['workspace', 'Workspace', 'Workspace defaults.', 'setup'],
    ['cli-optimization', 'CLI Optimization', 'RTK/CLI optimization settings.', 'token-savings'],
    [
      'workspace-api',
      'Tool Output & Retention',
      'Tool output size and retention settings.',
      'advanced',
    ],
    ['notifications', 'Notifications', 'Notification preferences.', 'app-behavior'],
    ['updates', 'Updates', 'Application update preferences.', 'app-behavior'],
    ['open-in', 'Open In', 'External editor/app launch preferences.', 'app-behavior'],
    ['github-link-action', 'Links', 'Terminal and GitHub link click behavior.', 'app-behavior'],
    ['agent-features', 'Agent Features', 'Agent feature settings.', 'token-savings'],
    ['font-style', 'Font style', 'Font style settings.', 'display'],
    ['language', 'Language', 'Application language settings.', 'display'],
    ['labs', 'Labs', 'Experimental feature switches.', 'advanced'],
    ['agent-backend', 'Agent Backend', 'Agent backend settings.', 'performance'],
    ['connection', 'Connection', 'Daemon connection details.', 'advanced'],
    ['hardware', 'Hardware', 'Hardware integration settings.', 'input'],
    ['developer', 'Developer', 'Development-only settings.', 'advanced'],
  ].map(([id, label, description, tab]) =>
    settingsTarget({
      id,
      tab,
      hashAliases: [id],
      scrollSelector: `#${id}`,
      highlightSelector: `[data-highlight-id="${id}"]`,
      label: `Settings: ${label}`,
      route: `/settings?tab=${tab}#${id}`,
      description,
    }),
  ),
  settingsTarget({
    id: 'appearance',
    tab: 'display',
    hashAliases: ['appearance', 'theme'],
    scrollSelector: '#theme',
    highlightSelector: '[data-highlight-id="appearance"]',
    label: 'Settings: Appearance',
    route: '/settings?tab=display#theme',
    description: 'Theme mode controls.',
  }),
  ...[
    ['color-theme', 'Color theme', 'Color theme selection.'],
    ['note-font', 'Notes font', 'Notes/spec font style.'],
    ['agent-chat-font', 'Agent chat font', 'Agent chat font style.'],
    ['code-font', 'Code font', 'Code editor and diff font.'],
  ].map(([id, label, description]) =>
    settingsTarget({
      id,
      tab: 'display',
      hashAliases: [id],
      scrollSelector: `#${id}`,
      highlightSelector: `[data-highlight-id="${id}"]`,
      label: `Settings: ${label}`,
      route: `/settings?tab=display#${id}`,
      description,
    }),
  ),
  settingsTarget({
    id: 'general',
    tab: 'advanced',
    hashAliases: ['general', 'reset'],
    scrollSelector: '#reset',
    highlightSelector: '[data-highlight-id="general"]',
    label: 'Settings: Advanced',
    route: '/settings?tab=advanced#reset',
    description: 'Advanced settings and reset controls.',
  }),
  {
    id: 'workspace-card',
    tab: '',
    hashAliases: ['workspace-card'],
    highlightSelector: '[data-highlight-id^="workspace-"]',
    label: 'Workspace card',
    category: 'workspace',
    description: 'A workspace card on workspace list surfaces.',
    dynamic: true,
    idPattern: 'workspace-{workspaceId}',
  },
  {
    id: 'specialist-entry',
    tab: 'specialists',
    highlightSelector: '[data-highlight-id^="specialist-"]',
    label: 'Specialist entry',
    route: '/settings?tab=specialists&specialist={specialistId}#specialist-{specialistId}',
    category: 'specialist',
    description: 'A specific specialist row in settings.',
    dynamic: true,
    idPattern: 'specialist-{specialistId}',
  },
];

function normalizeHash(hash: string): string {
  const hashIndex = hash.indexOf('#');
  const rawHash = hashIndex >= 0 ? hash.slice(hashIndex + 1) : hash;
  return decodeURIComponent(rawHash.replace(/^#/, '')).trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesIdPattern(value: string, pattern: string): boolean {
  const placeholders = pattern.match(/\{[^}]+\}/g);
  if (!placeholders?.length) return value === pattern;
  const source = pattern
    .split(/\{[^}]+\}/g)
    .map(escapeRegExp)
    .join('[^/]+');
  return new RegExp(`^${source}$`).test(value);
}

function getRouteHash(route: string): string | null {
  try {
    const url = new URL(route, 'app://intent');
    return normalizeHash(url.hash) || null;
  } catch {
    const hashIndex = route.indexOf('#');
    return hashIndex >= 0 ? normalizeHash(route.slice(hashIndex + 1)) || null : null;
  }
}

export function resolveHashToTarget(hash: string): AppUiTarget | undefined {
  const normalized = normalizeHash(hash);
  if (!normalized) return undefined;
  const exactTarget = APP_UI_TARGETS.find(
    (target) => target.id === normalized || target.hashAliases?.includes(normalized),
  );
  if (exactTarget) return exactTarget;

  const dynamicTarget = APP_UI_TARGETS.find(
    (target) =>
      target.route &&
      target.dynamic &&
      target.idPattern &&
      matchesIdPattern(normalized, target.idPattern),
  );
  return dynamicTarget ? { ...dynamicTarget, id: normalized } : undefined;
}

export function getAppUiTargets(): AppUiTarget[] {
  return APP_UI_TARGETS.map((target) => ({
    ...target,
    hashAliases: target.hashAliases ? [...target.hashAliases] : undefined,
  }));
}

export function getHighlightIdFromRoute(route: string): string | null {
  const hash = getRouteHash(route);
  if (!hash) return null;
  const target = resolveHashToTarget(hash);
  return target?.dynamic ? hash : (target?.id ?? hash);
}

function getRoutePathname(route: string): string {
  try {
    return new URL(route, 'app://intent').pathname || '/';
  } catch {
    const queryIdx = route.indexOf('?');
    const hashIdx = route.indexOf('#');
    let end = route.length;
    if (queryIdx >= 0) end = Math.min(end, queryIdx);
    if (hashIdx >= 0) end = Math.min(end, hashIdx);
    return route.slice(0, end) || '/';
  }
}

const KNOWN_ROUTE_PATHS: ReadonlySet<string> = new Set(
  APP_UI_TARGETS.flatMap((t) => (t.route ? [getRoutePathname(t.route)] : [])),
);

// SvelteKit dynamic routes that accept an arbitrary id segment.
const DYNAMIC_PATH_PATTERNS: readonly RegExp[] = [/^\/workspace\/[^/]+$/, /^\/agent\/[^/]+$/];

/**
 * Returns true when a NavLink target points at a real app surface.
 *
 * Used by chat NavLink rendering to drop dead links the assistant
 * hallucinated (e.g. /specialists, /workspaces/x) before they reach
 * the user as broken click targets. A target is considered resolvable
 * if any of the following holds:
 *   - it is an intent:// URL (handled by the workspaces link handler),
 *   - its pathname matches a registered APP_UI_TARGETS route, and any
 *     hash present resolves via resolveHashToTarget,
 *   - its pathname matches a known SvelteKit dynamic route pattern.
 *
 * Absolute http(s)/file/etc. URLs are not nav-links and return false.
 */
export function isResolvableNavTarget(target: unknown): boolean {
  if (typeof target !== 'string') return false;
  const trimmed = target.trim();
  if (!trimmed) return false;

  if (trimmed.startsWith('intent://')) return parseIntentLink(trimmed).valid;

  let pathname: string;
  let hash: string;
  try {
    const url = new URL(trimmed, 'app://intent');
    // Reject absolute URLs with foreign schemes (http, https, file, etc.).
    if (url.protocol !== 'app:') return false;
    pathname = url.pathname || '/';
    hash = normalizeHash(url.hash);
  } catch {
    return false;
  }

  if (KNOWN_ROUTE_PATHS.has(pathname)) {
    if (!hash) return true;
    return !!resolveHashToTarget(hash);
  }

  return DYNAMIC_PATH_PATTERNS.some((re) => re.test(pathname));
}
