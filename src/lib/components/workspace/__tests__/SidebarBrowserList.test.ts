/**
 * @vitest-environment jsdom
 *
 * SidebarBrowserList behavior: flat browser list with agent icons for
 * agent-controlled tabs, deduplicated running-script target launcher, and
 * hidden-tab restore avoiding the currently-viewed conversation (monorepo#3113).
 */
import { render, fireEvent, cleanup } from '@testing-library/svelte';
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ScriptWithState } from '$features/scripts/types';

const { dispatchMock, layoutState, managerMock, scripts } = vi.hoisted(() => ({
  dispatchMock: vi.fn(),
  layoutState: {
    panels: {} as Record<string, unknown>,
    hiddenTabs: [] as unknown[],
    focusedPanelId: null as string | null,
  },
  managerMock: {
    setActiveTab: vi.fn(),
    focusPanel: vi.fn(),
    openResolvedBrowserPanel: vi.fn(),
  },
  scripts: [] as ScriptWithState[],
}));

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  return createAppStoreMockModule({
    state: () => ({ theme: { name: 'dark' } }),
    dispatch: dispatchMock,
  });
});

vi.mock('$store/renderer/slices/panel-layout/panel-layout-selectors', async (importOriginal) => {
  const readable = (getter: () => unknown) => ({
    subscribe: (run: (value: unknown) => void) => {
      run(getter());
      return () => {};
    },
  });
  const selectPanels = () => readable(() => layoutState.panels);
  selectPanels.select = () => layoutState.panels;
  const selectHiddenTabs = () => readable(() => layoutState.hiddenTabs);
  selectHiddenTabs.select = () => layoutState.hiddenTabs;
  const selectFocusedPanelId = () => readable(() => layoutState.focusedPanelId);
  selectFocusedPanelId.select = () => layoutState.focusedPanelId;
  return {
    ...(await importOriginal<
      typeof import('$store/renderer/slices/panel-layout/panel-layout-selectors')
    >()),
    selectPanels,
    selectHiddenTabs,
    selectFocusedPanelId,
  };
});

vi.mock(
  '$store/renderer/slices/workspace-agents/workspace-agents-selectors',
  async (importOriginal) => {
    const readable = { subscribe: (run: (value: unknown) => void) => (run([]), () => {}) };
    const selectAllWorkspaceAgents = () => readable;
    return {
      ...(await importOriginal<
        typeof import('$store/renderer/slices/workspace-agents/workspace-agents-selectors')
      >()),
      selectAllWorkspaceAgents,
    };
  },
);

vi.mock('$store/renderer/slices/scripts/scripts-selectors', async (importOriginal) => {
  const readable = { subscribe: (run: (value: unknown) => void) => (run(scripts), () => {}) };
  const selectWorkspaceScriptEntries = () => readable;
  return {
    ...(await importOriginal<typeof import('$store/renderer/slices/scripts/scripts-selectors')>()),
    selectWorkspaceScriptEntries,
  };
});

vi.mock('$features/layout/panel-layout-adapter', () => ({
  getPanelLayoutManager: () => managerMock,
}));

import SidebarBrowserList from '../SidebarBrowserList.svelte';
import { revealHiddenTabAvoidingPanel } from '$store/renderer/slices/panel-layout/panel-layout-slice';

const agentTab = (id: string, agentId: string) => ({ id, type: 'agent', title: 'Chat', agentId });
const ownedTab = (id: string, title: string, url = `http://example.test/${id}`) => ({
  id,
  type: 'browser',
  title,
  browserUrl: url, // i18n-ignore (test fixture URL)
  ownerAgentId: 'agent-1',
});

const devScript = (detectedUrl = 'http://localhost:5173'): ScriptWithState => ({
  id: 'dev-server',
  workspaceId: 'ws-1',
  name: 'Dev server',
  command: 'pnpm dev',
  mode: 'service',
  source: 'user',
  createdAt: '2026-09-01T00:00:00.000Z',
  runtime: {
    status: 'running',
    restartCount: 0,
    detectedUrl,
  },
});

function seedLayout() {
  layoutState.panels = {
    chat: { id: 'chat', activeTabId: 'agent-tab', tabs: [agentTab('agent-tab', 'agent-1')] },
    p1: { id: 'p1', activeTabId: 'visible-1', tabs: [ownedTab('visible-1', 'Docs')] },
  };
  layoutState.hiddenTabs = [ownedTab('hidden-1', 'Preview')];
  layoutState.focusedPanelId = 'chat';
}

afterEach(() => {
  cleanup();
  dispatchMock.mockClear();
  layoutState.panels = {};
  layoutState.hiddenTabs = [];
  layoutState.focusedPanelId = null;
  scripts.length = 0;
  vi.clearAllMocks();
});

function renderList() {
  return render(SidebarBrowserList, { workspaceId: 'ws-1', panelLayoutId: 'ws-1' });
}

async function clickRestore() {
  const hiddenRow = document.querySelector('[data-sidebar-browser-hidden-tab="hidden-1"]');
  expect(hiddenRow).not.toBeNull();
  expect((hiddenRow as HTMLElement).tagName).toBe('BUTTON');
  await fireEvent.click(hiddenRow as HTMLElement);
}

function findRevealAction() {
  const dispatched = dispatchMock.mock.calls.map(([action]) => action);
  return dispatched.find((a) => a.type === revealHiddenTabAvoidingPanel('ws-1', 'x', null).type);
}

describe('SidebarBrowserList', () => {
  it('opens a running target through the resolved browser panel helper with its script name', async () => {
    scripts.push(devScript('http://localhost:5173'));
    renderList();

    const targetRow = document.querySelector<HTMLElement>('[data-browser-running-url]');
    expect(targetRow).not.toBeNull();
    expect(targetRow?.textContent).toContain('Dev server');
    expect(targetRow?.textContent).toContain('localhost:5173');

    await fireEvent.click(targetRow!);
    expect(managerMock.openResolvedBrowserPanel).toHaveBeenCalledWith('http://localhost:5173', {
      workspaceId: 'ws-1',
      title: 'Dev server',
      scriptId: 'dev-server',
    });
  });

  it('permanently closes local visible and hidden tabs from the sidebar row action', async () => {
    seedLayout();
    renderList();

    await fireEvent.click(
      document.querySelector('[data-sidebar-browser-close-tab="hidden-1"]') as HTMLElement,
    );
    await fireEvent.click(
      document.querySelector('[data-sidebar-browser-close-tab="visible-1"]') as HTMLElement,
    );

    const closeActions = dispatchMock.mock.calls
      .map(([action]) => action)
      .filter((action) => action.type === 'panelLayout/closeTab');
    expect(closeActions).toHaveLength(2);
    expect(closeActions[0].payload).toMatchObject({
      wsId: 'ws-1',
      tabId: 'hidden-1',
      destroy: true,
    });
    expect(closeActions[1].payload).toMatchObject({
      wsId: 'ws-1',
      tabId: 'visible-1',
      panelId: 'p1',
      destroy: true,
    });
  });

  it('hides the running target shortcut when a matching visible or tunneled tab is already listed', () => {
    scripts.push(devScript('http://localhost:4321'));
    layoutState.panels = {
      p1: {
        id: 'p1',
        activeTabId: 'b1',
        tabs: [
          {
            id: 'b1',
            type: 'browser',
            title: 'Local app',
            browserUrl: 'http://127.0.0.1:59865/about',
            browserRequestedUrl: 'http://localhost:4321',
          },
        ],
      },
    };
    renderList();

    expect(document.querySelector('[data-browser-running-url]')).toBeNull();
    expect(document.querySelector('[data-sidebar-browser-tab="b1"]')).not.toBeNull();
    expect(document.body.textContent).not.toContain('Unclaimed');
  });

  it('reveals a hidden tab avoiding the focused panel hosting the current conversation', async () => {
    seedLayout();
    renderList();
    await clickRestore();

    expect(dispatchMock.mock.calls.every(([a]) => a.type !== 'panelLayout/restoreHiddenTab')).toBe(
      true,
    );
    expect(findRevealAction()?.payload).toMatchObject({
      wsId: 'ws-1',
      tabId: 'hidden-1',
      avoidPanelId: 'chat',
    });
  });

  it('falls back to any panel actively showing a conversation when the focused panel is not one', async () => {
    seedLayout();
    layoutState.focusedPanelId = 'p1';
    renderList();
    await clickRestore();

    expect(findRevealAction()?.payload).toMatchObject({
      wsId: 'ws-1',
      tabId: 'hidden-1',
      avoidPanelId: 'chat',
    });
  });

  it('passes a null avoided panel when no panel is actively showing a conversation', async () => {
    seedLayout();
    delete (layoutState.panels as Record<string, unknown>).chat;
    layoutState.focusedPanelId = 'p1';
    renderList();
    await clickRestore();

    expect(findRevealAction()?.payload).toMatchObject({
      wsId: 'ws-1',
      tabId: 'hidden-1',
      avoidPanelId: null,
    });
  });
});
