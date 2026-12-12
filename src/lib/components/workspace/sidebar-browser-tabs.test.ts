import { describe, expect, it } from 'vitest';

import type { ScriptListEntry } from '$features/scripts/types';
import type { AgentSession } from '$shared/types';
import type { PanelTab } from '$store/renderer/slices/panel-layout/panel-layout-types';
import {
  browserTabMatchesTargetUrl,
  findScriptForBrowserTab,
  formatRunningTargetHost,
  listSidebarBrowserTabs,
  resolveOwnerName,
} from './sidebar-browser-tabs';

function browserTab(
  id: string,
  ownerAgentId?: string,
  ownerAgentName?: string,
  extra: Partial<PanelTab> = {},
): PanelTab {
  return {
    id,
    type: 'browser',
    title: `Tab ${id}`,
    closable: true,
    browserUrl: `https://example.com/${id}`,
    ...(ownerAgentId === undefined ? {} : { ownerAgentId }),
    ...(ownerAgentName === undefined ? {} : { ownerAgentName }),
    ...extra,
  };
}

function agent(id: string, name: string): AgentSession {
  return { id, name } as unknown as AgentSession;
}

describe('resolveOwnerName', () => {
  it('resolves the agent display name from sessions', () => {
    expect(resolveOwnerName('agent-1', [agent('agent-1', 'Docs Writer')])).toBe('Docs Writer');
  });

  it('falls back to a shortened id when the session is unknown', () => {
    expect(resolveOwnerName('agent-0123456789abcdef', [])).toBe('agent-01234567…');
  });

  it('falls back to the full id when it is short', () => {
    expect(resolveOwnerName('agent-1', [])).toBe('agent-1');
  });

  it('falls back when the session name is blank', () => {
    expect(resolveOwnerName('agent-1', [agent('agent-1', '  ')])).toBe('agent-1');
  });

  it('falls back to the persisted tab name when the session is unknown', () => {
    expect(resolveOwnerName('agent-0123456789abcdef', [], 'Fix screenshot timeout')).toBe(
      'Fix screenshot timeout',
    );
  });

  it('prefers the live session name over the persisted tab name', () => {
    expect(resolveOwnerName('agent-1', [agent('agent-1', 'Renamed Agent')], 'Stale Name')).toBe(
      'Renamed Agent',
    );
  });

  it('shortens the id when the persisted name is blank and the session is unknown', () => {
    expect(resolveOwnerName('agent-0123456789abcdef', [], '  ')).toBe('agent-01234567…');
  });
});

describe('listSidebarBrowserTabs', () => {
  it('returns visible tabs in order followed by hidden browser tabs with resolved owner metadata', () => {
    const entries = listSidebarBrowserTabs(
      [
        { tab: browserTab('t1'), panelId: 'p1', active: false },
        { tab: browserTab('t2', 'agent-a'), panelId: 'p1', active: true },
        { tab: browserTab('t3', 'agent-b', 'Persisted B'), panelId: 'p2', active: false },
      ],
      [browserTab('t4', 'agent-a'), { ...browserTab('t5'), type: 'note' } as PanelTab],
      [agent('agent-a', 'Agent A')],
    );

    expect(
      entries.map((entry) => ({
        id: entry.tab.id,
        hidden: entry.hidden,
        active: entry.active,
        panelId: entry.panelId,
        ownerAgentId: entry.ownerAgentId,
        ownerName: entry.ownerName,
      })),
    ).toEqual([
      {
        id: 't1',
        hidden: false,
        active: false,
        panelId: 'p1',
        ownerAgentId: null,
        ownerName: null,
      },
      {
        id: 't2',
        hidden: false,
        active: true,
        panelId: 'p1',
        ownerAgentId: 'agent-a',
        ownerName: 'Agent A',
      },
      {
        id: 't3',
        hidden: false,
        active: false,
        panelId: 'p2',
        ownerAgentId: 'agent-b',
        ownerName: 'Persisted B',
      },
      {
        id: 't4',
        hidden: true,
        active: false,
        panelId: undefined,
        ownerAgentId: 'agent-a',
        ownerName: 'Agent A',
      },
    ]);
  });

  it('returns an empty array when there are no tabs', () => {
    expect(listSidebarBrowserTabs([], [], [])).toEqual([]);
  });
});

describe('browserTabMatchesTargetUrl', () => {
  it('matches normalized loopback URLs and subpaths for root targets', () => {
    expect(
      browserTabMatchesTargetUrl({ browserUrl: 'http://localhost:4321/' }, 'http://localhost:4321'),
    ).toBe(true);
    expect(
      browserTabMatchesTargetUrl(
        { browserUrl: 'http://127.0.0.1:4321/settings' },
        'http://localhost:4321/',
      ),
    ).toBe(true);
  });

  it('matches against browserRequestedUrl for tunneled remote tabs', () => {
    expect(
      browserTabMatchesTargetUrl(
        {
          browserUrl: 'http://127.0.0.1:59865/',
          browserRequestedUrl: 'http://localhost:4321',
        },
        'http://localhost:4321/',
      ),
    ).toBe(true);
  });

  it('respects non-root target paths and rejects different ports', () => {
    expect(
      browserTabMatchesTargetUrl(
        { browserUrl: 'http://localhost:4321/app/page' },
        'http://localhost:4321/app',
      ),
    ).toBe(true);
    expect(
      browserTabMatchesTargetUrl(
        { browserUrl: 'http://localhost:4321/other' },
        'http://localhost:4321/app',
      ),
    ).toBe(false);
    expect(
      browserTabMatchesTargetUrl(
        { browserUrl: 'http://localhost:59865/' },
        'http://localhost:4321',
      ),
    ).toBe(false);
  });
});

describe('formatRunningTargetHost', () => {
  it('formats host and optional non-root path', () => {
    expect(formatRunningTargetHost('http://localhost:4321/')).toBe('localhost:4321');
    expect(formatRunningTargetHost('http://localhost:5173/app/')).toBe('localhost:5173/app');
    expect(formatRunningTargetHost('not-a-url')).toBeNull();
  });
});

function scriptEntry(
  id: string,
  name: string,
  overrides: Partial<ScriptListEntry> = {},
): ScriptListEntry {
  return {
    id,
    workspaceId: 'ws-1',
    name,
    command: 'pnpm dev',
    mode: 'service',
    source: 'user',
    createdAt: '2026-09-01T00:00:00.000Z',
    runtime: { status: 'exited', restartCount: 0 },
    ...overrides,
  };
}

describe('findScriptForBrowserTab', () => {
  it('matches by explicit browserScriptId first', () => {
    const dev = scriptEntry('dev-1', 'dev');
    const docs = scriptEntry('docs-1', 'docs');
    expect(
      findScriptForBrowserTab({ browserScriptId: 'docs-1', browserUrl: 'http://localhost:4321/' }, [
        dev,
        docs,
      ]),
    ).toBe(docs);
  });

  it('matches by detectedUrl or servedPorts for agent-opened and tunneled tabs', () => {
    const web = scriptEntry('web', 'web', {
      runtime: { status: 'exited', restartCount: 0, detectedUrl: 'http://localhost:4321' },
    });
    const api = scriptEntry('api', 'api', {
      runtime: { status: 'running', restartCount: 0, servedPorts: [8080] },
    });
    expect(
      findScriptForBrowserTab(
        {
          browserUrl: 'http://127.0.0.1:53980/wiki',
          browserRequestedUrl: 'http://localhost:4321/wiki',
        },
        [web, api],
      ),
    ).toBe(web);
    expect(
      findScriptForBrowserTab({ browserUrl: 'http://localhost:8080/health' }, [web, api]),
    ).toBe(api);
  });

  it('matches by explicit command port or healthUrl, including daemon.localhost tabs', () => {
    const dev = scriptEntry('dev', 'dev', { command: 'astro dev --port 4321' });
    const api = scriptEntry('api', 'api', {
      command: 'pnpm start',
      healthUrl: 'http://localhost:8080/health',
    });
    expect(
      findScriptForBrowserTab({ browserUrl: 'http://daemon.localhost:4321/wiki' }, [dev, api]),
    ).toBe(dev);
    expect(findScriptForBrowserTab({ browserUrl: 'http://localhost:8080/docs' }, [dev, api])).toBe(
      api,
    );
  });

  it('returns null for an unmatched loopback tab even when only one service exists', () => {
    const dev = scriptEntry('dev', 'dev', {
      command: 'astro dev --port 4321',
      runtime: {
        status: 'running',
        restartCount: 0,
        detectedUrl: 'http://localhost:4321/',
        servedPorts: [4321],
      },
    });
    const build = scriptEntry('build', 'build', { mode: 'command', command: 'pnpm build' });

    expect(
      findScriptForBrowserTab({ browserUrl: 'http://localhost:8080/app' }, [dev, build]),
    ).toBeNull();
    expect(
      findScriptForBrowserTab({ browserUrl: 'http://127.0.0.1:53980/wiki' }, [dev, build]),
    ).toBeNull();
    expect(
      findScriptForBrowserTab({ browserUrl: 'https://example.com/wiki' }, [dev, build]),
    ).toBeNull();
  });

  it('never matches explicit client.localhost tabs to daemon workspace scripts', () => {
    const dev = scriptEntry('dev', 'dev', {
      command: 'astro dev --port 4321',
      runtime: {
        status: 'running',
        restartCount: 0,
        detectedUrl: 'http://localhost:4321/',
        servedPorts: [4321],
      },
    });

    expect(
      findScriptForBrowserTab({ browserUrl: 'http://client.localhost:4321/' }, [dev]),
    ).toBeNull();
    expect(
      findScriptForBrowserTab(
        {
          browserUrl: 'http://127.0.0.1:4321/',
          browserRequestedUrl: 'http://client.localhost:4321/',
        },
        [dev],
      ),
    ).toBeNull();
  });

  it('ignores ephemeral client tunnel ports when browserRequestedUrl is set', () => {
    const collidingService = scriptEntry('other', 'other', {
      command: 'pnpm other --port 53980',
      healthUrl: 'http://localhost:53980/health',
      runtime: {
        status: 'running',
        restartCount: 0,
        detectedUrl: 'http://localhost:53980/',
        servedPorts: [53980],
      },
    });
    const intendedService = scriptEntry('dev', 'dev', {
      command: 'astro dev --port 4321',
      runtime: { status: 'exited', restartCount: 0 },
    });
    const tunneledTab = {
      browserUrl: 'http://127.0.0.1:53980/wiki',
      browserRequestedUrl: 'http://daemon.localhost:4321/wiki',
    };

    expect(findScriptForBrowserTab(tunneledTab, [collidingService, intendedService])).toBe(
      intendedService,
    );
    expect(findScriptForBrowserTab(tunneledTab, [collidingService])).toBeNull();
    expect(browserTabMatchesTargetUrl(tunneledTab, 'http://localhost:53980/')).toBe(false);
    expect(browserTabMatchesTargetUrl(tunneledTab, 'http://localhost:4321/')).toBe(true);
  });
});
