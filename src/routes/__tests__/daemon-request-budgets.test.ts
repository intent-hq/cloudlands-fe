// @verify-changed-triggers: tests/fixtures/hello-capabilities.json
/**
 * Daemon request budgets for everyday flows (intent-hq/cloudlands-fe#5063).
 *
 * Boots the real renderer — root layout, store, every app saga, IPC seeders and
 * the browser WebSocket transport — against a scripted daemon, then counts the
 * requests each flow puts on the wire with the dev-only request counter. A flow
 * fails when a method goes over its budget, so a change that brings back a
 * redundant read (a second full workspace list at startup, a list read on every
 * page change, a per-workspace permission read, a repeat origin lookup) fails
 * here instead of in a Dev Console after release.
 *
 * The flows share one boot and run in order; each resets the counter first.
 * To see every method's count for a flow, set REQUEST_BUDGETS_REPORT=<file>.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({
  beforeNavigate: vi.fn<(callback: (navigation: unknown) => void) => void>(),
  afterNavigate: vi.fn<(callback: (navigation: unknown) => void) => void>(),
}));
vi.mock('$app/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$app/navigation')>()),
  goto: vi.fn(() => Promise.resolve()),
  beforeNavigate: nav.beforeNavigate,
  afterNavigate: nav.afterNavigate,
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
import type {
  DaemonRequestBudgets,
  DaemonRequestCounter,
} from '$lib/client/live/daemon-request-counter';
import {
  bootApp,
  disposeBootedApp,
  FULL_APP_WARM_IMPORT_TIMEOUT_MS,
  settle as settleDaemon,
  stubWebBuild,
  type BootedApp,
} from '../../test/daemon-request-budget-harness';
import { createFakeDaemon } from '../../test/fake-daemon-socket';
import { setPage } from '../../test/fake-sveltekit-page';
import { warmImport } from '../../test/warm-import';
import helloCapabilities from '../../../tests/fixtures/hello-capabilities.json';
import { CURRENT_PROTOCOL_VERSION } from '../../test/current-protocol-version';

function regularCapabilities(): Record<string, unknown> {
  const profile = helloCapabilities.profiles.find((entry) => entry.id === 'regular');
  if (!profile) throw new Error('hello-capabilities.json has no regular profile');
  return { ...profile.capabilities };
}

/** Pages in one full `workspace.list` read; one admission reads the list once. */
const LIST_PAGES = 5;
const ONE_FULL_LIST = { 'workspace.list': LIST_PAGES };

const daemon = createFakeDaemon();
// Workspace lineage: workspace 2 starts from workspace 1; workspace 3 from a purged workspace
// that only a `workspace.list { includeRetired }` read returns.
const PURGED_PARENT = 'purged-parent';
daemon.handle('client.hello', () => ({
  clientId: 'request-budget-client',
  protocolVersion: CURRENT_PROTOCOL_VERSION,
  server: {
    protocolVersion: CURRENT_PROTOCOL_VERSION,
    daemonMode: 'regular',
    capabilities: { ...regularCapabilities(), workspaceLineage: 1 },
  },
}));
/** Workspaces whose management the caller has been granted since boot. */
const granted = new Set<string>();
const workspaceId = (n: number) => `amber-forest-${n}`;
const workspaceRow = (n: number) => ({
  id: workspaceId(n),
  title: `Workspace ${n}`,
  myRole: 'collaborator',
  canManage: granted.has(workspaceId(n)),
  status: 'active',
  repositoryPath: `/repos/project-${n}`,
  updatedAt: `2026-11-0${n}T00:00:00Z`,
  ...(n === 2 ? { parentWorkspaceId: workspaceId(1) } : {}),
  ...(n === 3 ? { parentWorkspaceId: PURGED_PARENT } : {}),
});
const purgedParentRow = {
  id: PURGED_PARENT,
  title: 'Purged parent',
  myRole: 'owner',
  status: 'retired',
  repositoryPath: '/repos/purged',
  updatedAt: '2026-10-01T00:00:00Z',
};
daemon.handle('workspace.list', (params) => {
  const page = Number(params?.nextToken ?? 0);
  const retired = params?.includeRetired === true && page === 0 ? [purgedParentRow] : [];
  return {
    workspaces: [workspaceRow(page + 1), ...retired],
    nextToken: page + 1 < LIST_PAGES ? String(page + 1) : null,
  };
});
daemon.handle('workspace.get', (params) => ({
  workspace: workspaceRow(Number(String(params?.workspaceId).split('-').pop())),
}));
/** While set, pending-permission reads stay in flight until it resolves. */
let permissionsHeld: Promise<void> | null = null;
daemon.handle('agent.pendingPermissions', async () => {
  await permissionsHeld;
  return { requests: [] };
});
daemon.handle('scriptMonitor.list', () => ({ view: 'summary', monitors: [] }));
daemon.handle('git.getRemoteUrl', (params) => ({
  url: `https://github.com/owner/${String(params?.path ?? params?.repoPath ?? 'repo')
    .split('/')
    .pop()}.git`,
}));

let app: BootedApp | undefined;
let counter: DaemonRequestCounter;
let store: BootedApp['store'];
let unmountPage: () => void = () => {};
const report: Record<string, Record<string, number>> = {};

const settle = () => settleDaemon(daemon);

function expectWithinBudget(flow: string, budgets: DaemonRequestBudgets) {
  report[flow] = counter.counts();
  expect.soft(counter.overBudget(budgets), `${flow}: ${JSON.stringify(report[flow])}`).toEqual([]);
}

async function showPage(load: () => Promise<{ default: Component }>) {
  unmountPage();
  const { unmount } = render((await load()).default);
  unmountPage = unmount;
}

/** One client-side navigation: route hooks fire, the page store moves, the page swaps. */
async function navigate(pathname: string, load: () => Promise<{ default: Component }>) {
  const from = { url: new URL(window.location.href) };
  const to = { url: new URL(pathname, window.location.origin) };
  for (const [callback] of nav.beforeNavigate.mock.calls)
    callback({ from, to, type: 'goto', cancel: () => {} });
  setPage(pathname);
  await showPage(load);
  for (const [callback] of nav.afterNavigate.mock.calls) callback({ from, to, type: 'goto' });
}

stubWebBuild(daemon);

const layout = () => import('../(app)/+layout.svelte') as Promise<{ default: Component }>;
const home = () => import('../(app)/+page.svelte') as Promise<{ default: Component }>;
const settings = () => import('../(app)/settings/+page.svelte') as Promise<{ default: Component }>;
warmImport(() => import('../(app)/+layout.svelte'), FULL_APP_WARM_IMPORT_TIMEOUT_MS);
warmImport(() => import('../(app)/+page.svelte'), FULL_APP_WARM_IMPORT_TIMEOUT_MS);
warmImport(() => import('../(app)/settings/+page.svelte'), FULL_APP_WARM_IMPORT_TIMEOUT_MS);
warmImport(
  () => import('$lib/components/workspace/MultiSelectTabbedSidebar.svelte'),
  FULL_APP_WARM_IMPORT_TIMEOUT_MS,
);

beforeAll(async () => {
  app = await bootApp(layout);
  ({ counter, store } = app);
  await showPage(home);
}, 120_000);

afterAll(() => {
  if (process.env.REQUEST_BUDGETS_REPORT)
    writeFileSync(process.env.REQUEST_BUDGETS_REPORT, JSON.stringify(report, null, 2));
  unmountPage();
  disposeBootedApp(app);
});

describe('daemon request budgets', () => {
  // One test, four flows: the shared test setup clears timers and the DOM after
  // every test, which would tear down the booted app between separate tests.
  // Soft assertions report every flow that goes over budget, not just the first.
  it('startup, page changes, New workspace and reconnect stay within budget', async () => {
    // Startup: one full workspace list and one pending-permissions read.
    await settle();
    expect.soft(counter.count('principal.me'), 'startup admits the caller once').toBe(1);
    for (const method of ['hook.list', 'prMonitor.list', 'scriptMonitor.list'])
      expect
        .soft(counter.count(method), `Home leases read ${method} at startup`)
        .toBeGreaterThan(0);
    expectWithinBudget('startup', {
      ...ONE_FULL_LIST,
      'agent.pendingPermissions': 1,
      'client.hello': 1,
      'host.providerDiscovery': 1,
      'prMonitor.list': 2,
    });

    // Home -> Settings -> Home: no list or permission reads on page changes.
    counter.reset();
    await navigate('/settings', settings);
    await settle();
    await navigate('/', home);
    await settle();
    // Home keeps the Assistant's hook, PR monitor and script monitor leases
    // through a short page change, and the capability probe is not repeated on
    // the same connection. Settings reads provider paths once when it opens.
    expectWithinBudget('page changes', {
      'workspace.list': 0,
      'agent.pendingPermissions': 0,
      'client.hello': 0,
      'events.subscribe': 0,
      'events.unsubscribe': 0,
      'hook.list': 0,
      'mcp.events.list': 0,
      'mcp.elicitation.list': 0,
      'prMonitor.list': 0,
      'scriptMonitor.list': 0,
      'host.executionContext': 0,
      'host.providerDiscovery': 0,
      'settings.get': 1,
    });

    // New workspace opened twice: the second open within 30 s reuses every origin.
    const { setShowCreateModal } =
      await import('$store/renderer/slices/sidebar-nav/sidebar-nav-slice');
    // The origin cache lasts 30 s; a slower run would turn the second open
    // into a legitimate miss, so report that instead of a budget failure.
    const firstOpenAt = performance.now();
    counter.reset();
    store.dispatch(setShowCreateModal(true));
    await settle();
    expect
      .soft(counter.count('git.getRemoteUrl'), 'the first open looks up repository origins')
      .toBeGreaterThan(0);
    store.dispatch(setShowCreateModal(false));
    await settle();
    counter.reset();
    store.dispatch(setShowCreateModal(true));
    await settle();
    store.dispatch(setShowCreateModal(false));
    await settle();
    expect
      .soft(performance.now() - firstOpenAt, 'both opens fit in the 30 s origin cache window')
      .toBeLessThan(30_000);
    expectWithinBudget('second New workspace open', {
      'git.getRemoteUrl': 0,
      'workspace.list': 0,
      'agent.pendingPermissions': 0,
    });

    // Forced reconnect: the new admission reads the list and permissions once.
    counter.reset();
    const before = daemon.connections();
    daemon.dropConnections();
    await vi.waitFor(() => expect(daemon.connections()).toBeGreaterThan(before), {
      interval: 100,
    });
    await settle();
    expect.soft(counter.count('principal.me'), 'the reconnect re-admits the caller').toBe(1);
    // Only the connect handshake says hello: capability reads use the acknowledged
    // hello, so they never retire the PR monitor session it re-registers once
    // (one prMonitor.list each for the monitors and their subscription epoch).
    expectWithinBudget('reconnect', {
      ...ONE_FULL_LIST,
      'agent.pendingPermissions': 1,
      'client.hello': 1,
      'prMonitor.list': 2,
    });

    // Management granted on every workspace, one row at a time, while a
    // pending-permission read is in flight (the read is slow on a large host):
    // the grants coalesce into one trailing read, never one read per workspace.
    const { selectWorkspaceById } =
      await import('$store/renderer/slices/workspace/workspace-selectors');
    counter.reset();
    let release: () => void = () => {};
    permissionsHeld = new Promise((resolve) => (release = resolve));
    for (let n = 1; n <= LIST_PAGES; n++) {
      granted.add(workspaceId(n));
      daemon.notify('events.event', {
        event: {
          type: 'workspace:updated',
          workspaceId: workspaceId(n),
          data: { changes: { members: true } },
        },
      });
      await vi.waitFor(
        () => expect(selectWorkspaceById.select(store.state, workspaceId(n))?.canManage).toBe(true),
        { interval: 20 },
      );
    }
    permissionsHeld = null;
    release();
    await settle();
    expect.soft(counter.count('workspace.get'), 'each grant re-reads its row').toBe(LIST_PAGES);
    expectWithinBudget('management grants during recovery', {
      'agent.pendingPermissions': 2,
      'workspace.list': 0,
    });

    // Workspace lineage: purged (retired) relatives are left out of the live list, so a
    // workspace surface may read them. Retained, inactive surfaces never do, even with a live
    // relative or a parent that is not loaded.
    const { default: Sidebar } =
      await import('$lib/components/workspace/MultiSelectTabbedSidebar.svelte');
    const { selectWorkspaceLineageRows } =
      await import('$features/workspace-lineage/workspace-lineage-selectors');
    const { setLabsRelatedWorkspacesEnabled } =
      await import('$store/renderer/slices/user-preferences/user-preferences-slice');
    store.dispatch(setLabsRelatedWorkspacesEnabled(true));
    counter.reset();
    const retained = [2, 3].map(
      (n) => render(Sidebar, { props: { workspaceId: workspaceId(n), active: false } }).unmount,
    );
    await settle();
    expectWithinBudget('inactive workspace surfaces with relatives', { 'workspace.list': 0 });

    // The active surface of a workspace whose only relative is a purged parent reads the
    // retired rows once, and Related then shows that parent.
    counter.reset();
    const shown = render(Sidebar, { props: { workspaceId: workspaceId(3), active: true } });
    await settle();
    expectWithinBudget('active surface with a purged parent', ONE_FULL_LIST);
    expect
      .soft(
        selectWorkspaceLineageRows
          .select(store.state, workspaceId(3))
          .map((row) => [row.workspace.id, row.role]),
        'Related shows the purged parent',
      )
      .toEqual([
        [PURGED_PARENT, 'parent'],
        [workspaceId(3), 'current'],
      ]);
    shown.unmount();
    retained.forEach((unmount) => unmount());
  }, 180_000);
});
