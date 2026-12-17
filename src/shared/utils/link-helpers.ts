import type { WorkspaceId } from '$shared/types/branded-ids';

export const GITHUB_LINK_DEFAULT_ACTIONS = [
  'show-choices',
  'open-in-browser',
  'open-in-app',
  'copy-link',
  'start-workspace',
] as const;

export type GithubLinkDefaultAction = (typeof GITHUB_LINK_DEFAULT_ACTIONS)[number];

export function isGithubLinkDefaultAction(value: unknown): value is GithubLinkDefaultAction {
  return GITHUB_LINK_DEFAULT_ACTIONS.includes(value as GithubLinkDefaultAction);
}

export const LINEAR_LINK_DEFAULT_ACTIONS = [
  'show-choices',
  'open-in-browser',
  'open-in-app',
  'copy-link',
  'start-workspace',
] as const;

export type LinearLinkDefaultAction = (typeof LINEAR_LINK_DEFAULT_ACTIONS)[number];

export function isLinearLinkDefaultAction(value: unknown): value is LinearLinkDefaultAction {
  return LINEAR_LINK_DEFAULT_ACTIONS.includes(value as LinearLinkDefaultAction);
}

export const TERMINAL_LINK_DEFAULT_ACTIONS = [
  'show-choices',
  'open-in-browser',
  'open-in-app',
  'copy-link',
] as const;

export type TerminalLinkDefaultAction = (typeof TERMINAL_LINK_DEFAULT_ACTIONS)[number];

export function isTerminalLinkDefaultAction(value: unknown): value is TerminalLinkDefaultAction {
  return TERMINAL_LINK_DEFAULT_ACTIONS.includes(value as TerminalLinkDefaultAction);
}

/** Modifier key flags extracted from a mouse or keyboard event. */
interface ModifierFlags {
  metaKey?: boolean;
  ctrlKey?: boolean;
}

export interface LinkHandlerOptions {
  /** Workspace ID for panel layout manager lookup. When undefined, HTTP/HTTPS links fall back to the external browser. */
  workspaceId?: WorkspaceId;
  /** Panel where the navigation originated. Used to resolve stacked panel layouts. */
  sourcePanelId?: string;
  /** The raw (unresolved) `href` attribute of the clicked anchor, e.g. `src/main.rs`.
   *  Used to detect schemeless path-like targets that the DOM resolves against the app's own origin. */
  rawHref?: string;
  /** Recheck originating content provenance before opening a file path. */
  canOpenFile?: () => boolean;
  /** The original activation event (used to detect Mod-click and Mod+Enter). */
  event?: MouseEvent | KeyboardEvent;
  /** Explicitly open internal note/task links beside the source panel. */
  openInAdjacentPanel?: boolean;
  /** Create a new adjacent panel instead of reusing an existing neighbor. */
  openInNewAdjacentPanel?: boolean;
  /** Extracted modifier flags — alternative to passing the full event */
  modifiers?: ModifierFlags;
  /** Force external browser even for HTTP/HTTPS links */
  forceExternal?: boolean;
  /** Terminal and script output web links: plain click runs the terminal link default action (the menu by default); Cmd/Ctrl+Click opens in app. */
  showActionMenuForWebLinks?: boolean;
  /** Always show LinkActionMenu for web links (terminal right-click). */
  showLinkChoices?: boolean;
  /** Override the persisted plain-click action for terminal web links. */
  terminalLinkDefaultAction?: TerminalLinkDefaultAction;
  /** Enter the target workspace and show links in its file, note, or browser panel. */
  openInWorkspace?: boolean;
  /** Override the persisted plain-click action for GitHub issue and PR links. */
  githubLinkDefaultAction?: GithubLinkDefaultAction;
  /** Override the persisted plain-click action for Linear issue links. */
  linearLinkDefaultAction?: LinearLinkDefaultAction;
  /** Element to restore focus to when a link action menu closes (overrides `event.target`). */
  returnFocusElement?: HTMLElement | null;
  /** Custom handler for specific link types */
  customHandler?: (url: string) => Promise<boolean> | boolean;
}

export interface ParsedFilePathLineSuffix {
  path: string;
  line?: number;
  column?: number;
}

/** Strip a supported trailing line reference from a file path. */
export function parseFilePathLineSuffix(path: string): ParsedFilePathLineSuffix {
  const hashMatch = path.match(/^(.+?)#L(\d+)(?:-L?\d+|C(\d+))?$/);
  if (hashMatch) {
    return {
      path: hashMatch[1],
      line: Number.parseInt(hashMatch[2], 10),
      ...(hashMatch[3] ? { column: Number.parseInt(hashMatch[3], 10) } : {}),
    };
  }

  // `:L<a>-<b>` is the range form mention tokens are saved with.
  const rangeMatch = path.match(/^(.+?):L(\d+)(?:-\d+)?$/);
  if (rangeMatch && (rangeMatch[1].includes('.') || rangeMatch[1].includes('/'))) {
    return { path: rangeMatch[1], line: Number.parseInt(rangeMatch[2], 10) };
  }

  const colonMatch = path.match(/^(.+?):(\d+)(?::(\d+))?$/);
  if (
    colonMatch &&
    !/:\d+$/.test(colonMatch[1]) &&
    (colonMatch[1].includes('.') || colonMatch[1].includes('/'))
  ) {
    return {
      path: colonMatch[1],
      line: Number.parseInt(colonMatch[2], 10),
      ...(colonMatch[3] ? { column: Number.parseInt(colonMatch[3], 10) } : {}),
    };
  }

  return { path };
}

/** Path segments that indicate an OAuth / authentication flow */
const AUTH_PATH_PATTERNS = ['/oauth', '/authorize', '/login/oauth', '/auth/'];

/** Detect whether a URL is an OAuth / authentication URL. */
export function isAuthUrl(url: string): boolean {
  if (parseLinearIssueUrl(url) !== null) return false;
  try {
    const { pathname } = new URL(url);
    const lower = pathname.toLowerCase();
    return AUTH_PATH_PATTERNS.some((pattern) => lower.includes(pattern));
  } catch {
    return false;
  }
}

/**
 * True when `url` targets one of the explicit loopback aliases the main-process
 * resolver rewrites (`daemon.localhost` → daemon host, `client.localhost` →
 * this machine); mirrors the alias branch of `classifyLoopbackHost` in
 * `features/browser/main/loopback-rewrite.ts`, which renderer code cannot
 * import. Bare `127.0.0.1` / `localhost` / `[::1]` are NOT aliases: resolving
 * them from the address bar re-tunnels an already-tunneled URL
 * (intent-hq/monorepo#2404).
 */
export function isExplicitLoopbackAliasUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === 'daemon.localhost' || host === 'client.localhost';
  } catch {
    return false;
  }
}

/** Kind of a parsed GitHub issue/PR reference. */
type GitHubIssueOrPrKind = 'issue' | 'pr';

/** A GitHub issue or pull-request reference parsed from a github.com URL. */
export interface GitHubIssueOrPrRef {
  owner: string;
  repo: string;
  number: number;
  kind: GitHubIssueOrPrKind;
}

/**
 * Parse a GitHub issue or pull-request URL.
 *
 * Matches `github.com/{owner}/{repo}/issues/{n}` and
 * `github.com/{owner}/{repo}/pull/{n}` (plus `www.github.com`), tolerating
 * trailing path segments (e.g. `/pull/1/files`), query strings, and anchors.
 * Returns null for any other GitHub or non-GitHub URL.
 */
export function parseGitHubIssueOrPrUrl(url: string): GitHubIssueOrPrRef | null {
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== 'github.com' && parsed.hostname !== 'www.github.com') return null;
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length < 4) return null;
    const [owner, repo, kindSegment, numberSegment] = segments;
    const kind = kindSegment === 'issues' ? 'issue' : kindSegment === 'pull' ? 'pr' : null;
    if (!kind) return null;
    if (!/^\d+$/.test(numberSegment)) return null;
    return { owner, repo, number: Number.parseInt(numberSegment, 10), kind };
  } catch {
    return null;
  }
}

/** A Linear issue reference parsed from a linear.app URL. */
export interface LinearIssueRef {
  /** Workspace slug from the URL when present (e.g. `acme` in `linear.app/acme/issue/ENG-123`). */
  workspace?: string;
  /** Normalized uppercase team key + issue number (e.g. `ENG-123`). */
  identifier: string;
}

const LINEAR_ISSUE_IDENTIFIER_PATTERN = /^[A-Za-z0-9]+-\d+$/;

/**
 * Parse a Linear issue URL.
 *
 * Matches `linear.app/{workspace}/issue/{IDENTIFIER}` and
 * `linear.app/issue/{IDENTIFIER}` (plus `www.linear.app`), tolerating trailing
 * title slugs, query strings, and anchors. Normalizes the identifier to
 * uppercase to match `linear.getIssue`. Returns null for non-issue Linear URLs
 * (teams, projects, settings, OAuth, UUIDs) and any other host.
 */
export function parseLinearIssueUrl(url: string): LinearIssueRef | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.hostname !== 'linear.app' && parsed.hostname !== 'www.linear.app') return null;
    const segments = parsed.pathname.split('/').filter(Boolean);
    let workspace: string | undefined;
    let identifierSegment: string | undefined;
    if (segments.length >= 2 && segments[0] === 'issue') {
      identifierSegment = segments[1];
    } else if (segments.length >= 3 && segments[1] === 'issue') {
      workspace = segments[0];
      identifierSegment = segments[2];
    } else {
      return null;
    }
    if (!identifierSegment || !LINEAR_ISSUE_IDENTIFIER_PATTERN.test(identifierSegment)) return null;
    return {
      ...(workspace ? { workspace } : {}),
      identifier: identifierSegment.toUpperCase(),
    };
  } catch {
    return null;
  }
}

/** Detect whether the platform-appropriate "Cmd" modifier is held. */
export function isCmdClickModifier(
  options: Pick<LinkHandlerOptions, 'event' | 'modifiers'>,
  platform = typeof navigator !== 'undefined' ? navigator.platform : undefined,
): boolean {
  const flags: ModifierFlags = options.modifiers ?? options.event ?? {};
  const isMac = typeof platform === 'string' && platform.toUpperCase().includes('MAC');
  return isMac ? !!flags.metaKey : !!flags.ctrlKey;
}
