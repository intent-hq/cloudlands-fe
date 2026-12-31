// @verify-changed-triggers: tests/fixtures/hello-capabilities.json
/**
 * Daemon request budget for a startup with a large restored session.
 *
 * The everyday-flow budgets (daemon-request-budgets.test.ts) boot on Home with
 * five workspaces and no open tabs, and only limit the methods they name, so a
 * read sent once per workspace or once per open tab passes there. This boot
 * seeds many workspaces and the workspace-tab strip a previous run left (some
 * tabs shared, the focused one shared) before the app starts. Every method it
 * sends needs a budget, and no budget grows with the number of workspaces: a
 * new per-workspace read fails here before merge, as one browser.listTabs per
 * workspace and one presence.snapshot per open tab would have (cloudlands-fe
 * #5217, #5218).
 *
 * When a change legitimately adds a startup read, add it to STARTUP_BUDGETS
 * with a fixed count. To see every method's count, set REQUEST_BUDGETS_REPORT=<file>.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('$app/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$app/navigation')>()),
  goto: vi.fn(() => Promise.resolve()),
  beforeNavigate: () => {},
  afterNavigate: () => {},
  onNavigate: () => {},
}));
vi.mock('$app/stores', async () => ({
  page: (await import('../../test/fake-sveltekit-page')).page,
}));
// Browser-only workers and the boot splash have no jsdom equivalent and send no requests.
vi.mock('$lib/utils/monaco-workers', () => ({ configureMonacoWorkers: async () => {} }));
vi.mock('$lib/utils/diff-highlighter-preloader', () => ({ preloadDiffHighlighter: () => {} }));
vi.mock('$features/backend/splash-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$features/backend/splash-gate')>()),
  dismissSplashElement: () => {},
  wireSplashGate: () => () => {},
}));

import { writeFileSync } from 'node:fs';
import { render } from '@testing-library/svelte';
import type { Component } from 'svelte';
import type { DaemonRequestBudgets } from '$lib/client/live/daemon-request-counter';
import {
  bootApp,
  disposeBootedApp,
  FULL_APP_WARM_IMPORT_TIMEOUT_MS,
  settle,
  stubWebBuild,
  unbudgeted,
  WEB_BUILD_BACKEND_ID,
  type BootedApp,
} from '../../test/daemon-request-budget-harness';
import { createFakeDaemon } from '../../test/fake-daemon-socket';
import { warmImport } from '../../test/warm-import';

const WORKSPACES = 50;
const PAGE_SIZE = 10;
const LIST_PAGES = WORKSPACES / PAGE_SIZE;
/** The restored workspace tabs; the shared ones have a second member. */
const OPEN_TABS = [3, 7, 12, 21, 34, 48];
const SHARED_TABS = [7, 21, 34];
const FOCUSED_TAB = 21;

/**
 * Every method the restored-session startup may send, with a fixed count. A
 * per-open-tab read is budgeted per tab; nothing is budgeted per workspace.
 * browser.listTabs is checked against the restored layouts instead.
 */
const STARTUP_BUDGETS: DaemonRequestBudgets = {
  // Admission: one hello, one principal read, one full paged list.
  'client.hello': 1,
  'principal.me': 1,
  'workspace.list': LIST_PAGES,
  'agent.pendingPermissions': 1,
  // Presence: the focused shared tab's roster only; members of each open shared tab.
  'presence.snapshot': 1,
  'workspace.members.list': SHARED_TABS.length,
  // Sharing: open invites of each open tab.
  'workspace.invite.list': OPEN_TABS.length,
  // Browser registry: one connect snapshot.
  'browser.syncTabs': 1,
  // The focused workspace's load and panels.
  'workspace.get': 1,
  'workspace.getAutoCommit': 1,
  'workspace.getContext': 1,
  'agent.list': 1,
  'agent.listActive': 1,
  'agent.listInterrupted': 2,
  'event.query': 1,
  'file-tracking.getChanges': 1,
  'file-tracking.loadCommits': 1,
  'file.tree': 1,
  'git.status': 2,
  'note.get': 1,
  'note.list': 1,
  'pr.refresh': 1,
  'script.list': 1,
  'skill.list': 1,
  'task.listAgentLinks': 1,
  'terminal.list': 1,
  // Host-wide reads and subscriptions.
  'events.subscribe': 11,
  'hook.list': 4,
  'mcp.events.list': 4,
  'mcp.elicitation.list': 4,
  // One host-wide read plus one per workspace catalog read (its enabled
  // providers are read alongside workspace settings).
  'host.executionContext': 3,
  'host.providerAuthStatus': 2,
  'host.providerDiscovery': 3,
  'mcp.servers.list': 2,
  'prMonitor.list': 4,
  'providers.catalog': 3,
  'scriptMonitor.list': 2,
  'settings.get': 19, // Includes the fal.ai model and redacted key presence.
  'settings.list': 4,
  'settings.update': 1,
  // Global catalog + projectOnly per workspace catalog read (shared with specialistsSaga).
  'specialist.list': 4,
  'system.capabilities': 2,
  // Runners and cloud entries: one snapshot per connection (New Workspace's Runner row).
  'remoteMachines.list': 1,
  'remoteMachines.order': 1,
  'executor.list': 1,
  'cloudMachines.list': 1,
  // One local Whisper model read once the daemon advertises localWhisper.
  'voice.whisperModels.list': 1,
};

const SETTLED_LAYOUT = new Set(['restored', 'empty', 'invalid']);

const workspaceId = (n: number) => `amber-forest-${n}`;
const workspaceRow = (n: number) => ({
  id: workspaceId(n),
  title: `Workspace ${n}`,
  myRole: 'owner',
  canManage: true,
  memberCount: SHARED_TABS.includes(n) ? 2 : 1,
  status: 'active',
  repositoryPath: `/repos/project-${n}`,
  updatedAt: '2026-11-01T00:00:00Z',
});

const daemon = createFakeDaemon();
daemon.handle('workspace.list', (params) => {
  const page = Number(params?.nextToken ?? 0);
  return {
    workspaces: Array.from({ length: PAGE_SIZE }, (_, i) => workspaceRow(page * PAGE_SIZE + i + 1)),
    nextToken: page + 1 < LIST_PAGES ? String(page + 1) : null,
  };
});
daemon.handle('workspace.get', (params) => ({
  workspace: workspaceRow(Number(String(params?.workspaceId).split('-').pop())),
}));
daemon.handle('agent.pendingPermissions', () => ({ requests: [] }));
daemon.handle('scriptMonitor.list', () => ({ view: 'summary', monitors: [] }));
daemon.handle('browser.listTabs', () => ({ tabs: [] }));
daemon.handle('browser.syncTabs', () => ({ drop: [] }));
daemon.handle('presence.snapshot', (params) => ({ workspaceId: params?.workspaceId, members: [] }));

stubWebBuild(daemon);
// The workspace-tab strip the previous run left, under the web build's backend namespace.
const openTabs = OPEN_TABS.map(workspaceId);
localStorage.setItem(
  `backend:${WEB_BUILD_BACKEND_ID}:workspace-tabs`,
  JSON.stringify({
    openTabs,
    currentTabId: workspaceId(FOCUSED_TAB),
    pinnedTabs: [],
    unsavedTabs: [],
    optimisticTabs: [],
    tabOrder: openTabs,
  }),
);

const layout = () => import('../(app)/+layout.svelte') as Promise<{ default: Component }>;
const home = () => import('../(app)/+page.svelte') as Promise<{ default: Component }>;
warmImport(() => import('../(app)/+layout.svelte'), FULL_APP_WARM_IMPORT_TIMEOUT_MS);
warmImport(() => import('../(app)/+page.svelte'), FULL_APP_WARM_IMPORT_TIMEOUT_MS);

let app: BootedApp | undefined;
let counts: Record<string, number> = {};

beforeAll(async () => {
  app = await bootApp(layout);
  render((await home()).default);
}, 120_000);

afterAll(() => {
  if (process.env.REQUEST_BUDGETS_REPORT)
    writeFileSync(
      process.env.REQUEST_BUDGETS_REPORT,
      JSON.stringify({ 'restored session startup': counts }, null, 2),
    );
  disposeBootedApp(app);
});

describe('daemon request budget for a restored session', () => {
  it('startup with many workspaces and restored tabs sends a fixed number of requests', async () => {
    if (!app) throw new Error('bootApp did not complete');
    await settle(daemon, 60_000);
    counts = app.counter.counts();
    const { tabState, panelLayout, workspace } = app.store.state;
    // The session really was restored, or every budget below passes trivially.
    expect(Object.keys(tabState.openTabs).sort()).toEqual([...openTabs].sort());
    expect(tabState.currentTabId).toBe(workspaceId(FOCUSED_TAB));
    expect(workspace.workspaces.ids).toHaveLength(WORKSPACES);

    const restoredLayouts = Object.keys(panelLayout.byWorkspaceId).filter((id) =>
      SETTLED_LAYOUT.has(panelLayout.byWorkspaceId[id].restoreStatus),
    );
    expect
      .soft(
        restoredLayouts.filter((id) => !openTabs.includes(id)),
        'only open tabs restore a layout',
      )
      .toEqual([]);
    expect
      .soft(
        app.counter.count('browser.listTabs'),
        'one hosted listing plus one per restored layout',
      )
      .toBeLessThanOrEqual(1 + restoredLayouts.length);
    expect
      .soft(
        unbudgeted(counts, { ...STARTUP_BUDGETS, 'browser.listTabs': 0 }),
        'methods sent without a budget',
      )
      .toEqual({});
    expect.soft(app.counter.overBudget(STARTUP_BUDGETS), JSON.stringify(counts)).toEqual([]);
  }, 180_000);
});
