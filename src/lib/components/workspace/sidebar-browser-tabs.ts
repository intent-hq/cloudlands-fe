import type { ScriptListEntry } from '$features/scripts/types';
import type { AgentSession } from '$shared/types';
import type { PanelTab } from '$store/renderer/slices/panel-layout/panel-layout-types';

export interface SidebarBrowserEntry {
  tab: PanelTab;
  panelId?: string;
  active: boolean;
  hidden: boolean;
  ownerAgentId: string | null;
  ownerName: string | null;
  ownerSpecialist?: string | null;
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

function resolveOwnerSpecialist(ownerAgentId: string, agents: AgentSession[]): string | null {
  const session = agents.find((agent) => String(agent.id) === ownerAgentId);
  return session?.metadata?.specialist ?? session?.agentMetadata?.specialist ?? null;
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
      ownerSpecialist: ownerAgentId ? resolveOwnerSpecialist(ownerAgentId, agents) : null,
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
      ownerSpecialist: ownerAgentId ? resolveOwnerSpecialist(ownerAgentId, agents) : null,
    });
  }
  return entries;
}

function isDaemonLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower === '[::1]' ||
    lower === 'daemon.localhost'
  );
}

function isClientLoopbackUrl(raw: string | undefined): boolean {
  if (!raw) return false;
  try {
    return new URL(raw.trim()).hostname.toLowerCase() === 'client.localhost';
  } catch {
    return false;
  }
}

function normalizeLoopbackHost(hostname: string): string {
  const lower = hostname.toLowerCase();
  return lower === '127.0.0.1' ||
    lower === '::1' ||
    lower === '[::1]' ||
    lower === 'daemon.localhost'
    ? 'localhost'
    : lower;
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

function extractDaemonLoopbackPorts(
  tab: Pick<PanelTab, 'browserUrl' | 'browserRequestedUrl'>,
): number[] {
  const ports: number[] = [];
  const candidates = tab.browserRequestedUrl
    ? [tab.browserRequestedUrl, tab.browserUrl]
    : [tab.browserUrl];
  for (const raw of candidates) {
    if (!raw) continue;
    try {
      const parsed = new URL(raw.trim());
      if (!isDaemonLoopbackHost(parsed.hostname)) continue;
      const port = Number(effectivePort(parsed));
      if (Number.isInteger(port) && port >= 1 && port <= 65535 && !ports.includes(port)) {
        ports.push(port);
      }
    } catch {
      // Ignore invalid URLs.
    }
  }
  return ports;
}

function isDevServiceScript(script: ScriptListEntry): boolean {
  return script.mode === 'service' || script.category === 'dev';
}

function commandMentionsPort(command: string | undefined, port: number): boolean {
  if (!command) return false;
  const escaped = String(port);
  const pattern = new RegExp(`(?:--port[=\\s]+|-p[=\\s]+|PORT=|:)${escaped}(?:\\b|$)`);
  return pattern.test(command);
}

function urlMatchesDaemonOrigin(
  tab: Pick<PanelTab, 'browserUrl' | 'browserRequestedUrl'>,
  targetRaw: string,
): boolean {
  let target: URL;
  try {
    target = new URL(targetRaw.trim());
  } catch {
    return false;
  }
  if (!isDaemonLoopbackHost(target.hostname)) return false;
  const targetPort = effectivePort(target);
  for (const raw of [tab.browserRequestedUrl, tab.browserUrl]) {
    if (!raw) continue;
    try {
      const candidate = new URL(raw.trim());
      if (
        candidate.protocol === target.protocol &&
        isDaemonLoopbackHost(candidate.hostname) &&
        effectivePort(candidate) === targetPort
      ) {
        return true;
      }
    } catch {
      // Ignore invalid URLs.
    }
  }
  return false;
}

/**
 * Identify the workspace script backing a browser tab so a load failure can
 * offer restarting it directly in the tab. Requires an explicit script link or
 * a matching URL/port in the daemon loopback namespace so unrelated services
 * and `client.localhost` tabs are never mismatched.
 */
export function findScriptForBrowserTab(
  tab: Pick<PanelTab, 'browserScriptId' | 'browserUrl' | 'browserRequestedUrl'>,
  scripts: ScriptListEntry[],
): ScriptListEntry | null {
  if (scripts.length === 0) return null;

  if (tab.browserScriptId) {
    const direct = scripts.find((script) => script.id === tab.browserScriptId);
    if (direct) return direct;
  }

  // `client.localhost` explicitly targets the local client machine, never a
  // workspace script running on the daemon.
  if (
    isClientLoopbackUrl(tab.browserRequestedUrl) ||
    (!tab.browserRequestedUrl && isClientLoopbackUrl(tab.browserUrl))
  ) {
    return null;
  }

  for (const script of scripts) {
    const detected = script.runtime.detectedUrl?.trim();
    if (detected && browserTabMatchesTargetUrl(tab, detected)) return script;
  }

  for (const script of scripts) {
    const health = script.healthUrl?.trim();
    if (health && urlMatchesDaemonOrigin(tab, health)) return script;
  }

  const ports = extractDaemonLoopbackPorts(tab);
  if (ports.length > 0) {
    for (const script of scripts) {
      const served = script.runtime.servedPorts ?? [];
      if (served.some((port) => ports.includes(port))) return script;
    }
    const byCommandPort = scripts.find(
      (script) =>
        isDevServiceScript(script) &&
        ports.some((port) => commandMentionsPort(script.command, port)),
    );
    if (byCommandPort) return byCommandPort;
  }

  return null;
}
