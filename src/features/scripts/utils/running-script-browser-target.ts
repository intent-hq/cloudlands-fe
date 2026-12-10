import type { ScriptListEntry, ScriptRuntimeState } from '../types';

export interface RunningScriptBrowserTarget {
  scriptId: string;
  name: string;
  url: string;
}

function urlPort(url: URL): number {
  if (url.port) return Number(url.port);
  return url.protocol === 'https:' ? 443 : 80;
}

/**
 * The URL to open for a running service. `servedPorts` (daemon-verified
 * loopback listeners, guest service preview) wins over `detectedUrl`, which
 * is only text parsed from output: a detected URL is kept when its port is
 * served (or the daemon sent no served ports), and otherwise the first served
 * port is opened on the detected URL's scheme and path. Workspace guests can
 * reach only served ports, so this keeps their links openable.
 */
export function scriptBrowserUrl(runtime: ScriptRuntimeState): string | null {
  const detected = runtime.detectedUrl?.trim() || null;
  const served = (runtime.servedPorts ?? []).filter(
    (port) => Number.isInteger(port) && port >= 1 && port <= 65535,
  );
  if (served.length === 0) return detected;
  let parsed: URL | null = null;
  try {
    parsed = detected ? new URL(detected) : null;
  } catch {
    parsed = null;
  }
  if (parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
    if (served.includes(urlPort(parsed))) return detected;
    parsed.port = String(served[0]);
    return parsed.toString();
  }
  return `http://localhost:${served[0]}/`;
}

export function getRunningScriptBrowserTarget(
  scripts: ScriptListEntry[],
): RunningScriptBrowserTarget | null {
  const candidates = scripts
    .filter((script) => script.runtime.status === 'running')
    .map((script) => ({ script, url: scriptBrowserUrl(script.runtime) }))
    .filter((entry): entry is { script: ScriptListEntry; url: string } => !!entry.url);
  const best = candidates.sort((a, b) =>
    (b.script.runtime.startedAt ?? '').localeCompare(a.script.runtime.startedAt ?? ''),
  )[0];
  if (!best) return null;
  return {
    scriptId: best.script.id,
    name: best.script.name,
    url: best.url,
  };
}
