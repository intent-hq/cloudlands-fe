import type { AgentSession } from '$shared/types';
import type { PanelTab } from '$store/renderer/slices/panel-layout/panel-layout-types';

export interface SidebarBrowserEntry {
  tab: PanelTab;
  panelId?: string;
  active: boolean;
  hidden: boolean;
  ownerAgentId: string | null;
  ownerName: string | null;
}

function shortenAgentId(ownerAgentId: string): string {
  return ownerAgentId.length > 14 ? `${ownerAgentId.slice(0, 14)}…` : ownerAgentId;
}

/**
 * Resolve an owner agent's display name: the live workspace agent session when
 * loaded (tracks renames), else the name persisted with the tab, else a
 * shortened agent id.
 */
export function resolveOwnerName(
  ownerAgentId: string,
  agents: AgentSession[],
  persistedName?: string,
): string {
  const session = agents.find((agent) => String(agent.id) === ownerAgentId);
  const name = session?.name?.trim();
  if (name) return name;
  const fallback = persistedName?.trim();
  if (fallback) return fallback;
  return shortenAgentId(ownerAgentId);
}

/**
 * Flatten visible and hidden browser tabs into sidebar display order: visible
 * tabs keep panel/tab order and hidden (background agent-controlled) tabs
 * follow them.
 */
export function listSidebarBrowserTabs(
  visible: Array<{ tab: PanelTab; panelId: string; active: boolean }>,
  hidden: PanelTab[],
  agents: AgentSession[],
): SidebarBrowserEntry[] {
  const entries: SidebarBrowserEntry[] = [];
  for (const { tab, panelId, active } of visible) {
    const ownerAgentId = tab.ownerAgentId ?? null;
    entries.push({
      tab,
      panelId,
      active,
      hidden: false,
      ownerAgentId,
      ownerName: ownerAgentId ? resolveOwnerName(ownerAgentId, agents, tab.ownerAgentName) : null,
    });
  }
  for (const tab of hidden) {
    if (tab.type !== 'browser') continue;
    const ownerAgentId = tab.ownerAgentId ?? null;
    entries.push({
      tab,
      active: false,
      hidden: true,
      ownerAgentId,
      ownerName: ownerAgentId ? resolveOwnerName(ownerAgentId, agents, tab.ownerAgentName) : null,
    });
  }
  return entries;
}

function normalizeLoopbackHost(hostname: string): string {
  const lower = hostname.toLowerCase();
  return lower === '127.0.0.1' || lower === '::1' || lower === '[::1]' ? 'localhost' : lower;
}

function effectivePort(url: URL): string {
  if (url.port) return url.port;
  if (url.protocol === 'https:') return '443';
  if (url.protocol === 'http:') return '80';
  return '';
}

function stripTrailingSlash(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
}

function urlsMatchTarget(candidateRaw: string, targetRaw: string): boolean {
  const candidateTrimmed = candidateRaw.trim();
  const targetTrimmed = targetRaw.trim();
  if (!candidateTrimmed || !targetTrimmed) return false;
  let candidate: URL;
  let target: URL;
  try {
    candidate = new URL(candidateTrimmed);
    target = new URL(targetTrimmed);
  } catch {
    return candidateTrimmed === targetTrimmed;
  }
  if (
    candidate.protocol !== target.protocol ||
    effectivePort(candidate) !== effectivePort(target) ||
    normalizeLoopbackHost(candidate.hostname) !== normalizeLoopbackHost(target.hostname)
  ) {
    return false;
  }
  const targetPath = stripTrailingSlash(target.pathname);
  if (targetPath === '/') return true;
  const candidatePath = stripTrailingSlash(candidate.pathname);
  return candidatePath === targetPath || candidatePath.startsWith(`${targetPath}/`);
}

export function browserTabMatchesTargetUrl(
  tab: Pick<PanelTab, 'browserUrl' | 'browserRequestedUrl'>,
  targetUrl: string,
): boolean {
  if (tab.browserUrl && urlsMatchTarget(tab.browserUrl, targetUrl)) return true;
  if (tab.browserRequestedUrl && urlsMatchTarget(tab.browserRequestedUrl, targetUrl)) return true;
  return false;
}

export function formatRunningTargetHost(url: string): string | null {
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const path = stripTrailingSlash(parsed.pathname);
    return path === '/' ? parsed.host : `${parsed.host}${path}`;
  } catch {
    return null;
  }
}
