import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  handleLink,
  createGlobalLinkClickHandler,
  createLinkClickHandler,
  openLinkInApp,
} from './link-handler';
import { openWorkspaceFile } from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
import { CHIEF_WORKSPACE_ID, type WorkspaceId } from '$shared/types/branded-ids';
import type {
  GithubLinkDefaultAction,
  LinearLinkDefaultAction,
  LinkHandlerOptions,
} from '$shared/utils/link-helpers';
import type { ResolvedBrowserLinkTarget } from '$lib/utils/browser-link-open';
import type { Workspace } from '$shared/types';
import { setShowCreateModal } from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
import { openAgentTabRequested } from '$store/renderer/slices/app-layout/app-layout-slice';
import { openWorkspaceTab } from '$store/renderer/slices/tab-state/tab-state-slice';
import {
  setWorkspaceInitializerPendingGitHubPrefill,
  setWorkspaceInitializerPendingLinearPrefill,
} from '$store/renderer/slices/workspace-initializer/workspace-initializer-slice';

const TEST_WORKSPACE_ID = 'ws-1' as WorkspaceId;
const TEST_WORKTREE_ROOT = '/repo/root';

const preferences = vi.hoisted(() => ({
  githubLinkDefaultAction: 'show-choices' as GithubLinkDefaultAction,
  linearLinkDefaultAction: 'show-choices' as LinearLinkDefaultAction,
  terminalLinkDefaultAction: 'show-choices',
}));
const showAssistantContentMock = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock('$features/home/assistant-panels', () => ({
  showAssistantContent: showAssistantContentMock,
}));

const handleIntentLinkMock = vi.hoisted(() => vi.fn().mockResolvedValue(true));
// Mock the dynamic imports used by handleLink
vi.mock('$lib/utils/workspaces-link-handler', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/workspaces-link-handler')>()),
  handleIntentLink: handleIntentLinkMock,
}));

const openBrowserPanelMock = vi.hoisted(() => vi.fn());
const getPanelLayoutManagerMock = vi.hoisted(() =>
  vi.fn().mockReturnValue({ openBrowserPanel: openBrowserPanelMock }),
);
vi.mock('$features/layout/panel-layout-adapter', () => ({
  getPanelLayoutManager: getPanelLayoutManagerMock,
}));

const invokeIpcMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('../../shared/generated/ipc-client', () => ({
  invoke: invokeIpcMock,
}));

// Entry-point URL resolution (loopback rewrite/probe/tunnel); echoes by default
const resolveBrowserLinkForOpenMock = vi.hoisted(() =>
  vi.fn(async (url: string): Promise<ResolvedBrowserLinkTarget> => ({ url })),
);
vi.mock('$lib/utils/browser-link-open', () => ({
  resolveBrowserLinkForOpen: resolveBrowserLinkForOpenMock,
}));

const showLinkActionMenuMock = vi.hoisted(() => vi.fn());
vi.mock('./link-action-menu-state.svelte', () => ({
  showLinkActionMenu: showLinkActionMenuMock,
  hideLinkActionMenu: vi.fn(),
}));

const loadLinkedWorkspacesMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('./link-action-menu-linked-workspaces', () => ({
  loadLinkActionMenuLinkedWorkspaces: loadLinkedWorkspacesMock,
}));

const writeTextToClipboardMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('$lib/utils/clipboard', () => ({
  writeTextToClipboard: writeTextToClipboardMock,
}));

const gotoMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('$app/navigation', async (importOriginal) => {
  const { landingNavigation } =
    await import('$store/renderer/utils/test-helpers/landing-navigation');
  return {
    ...(await importOriginal<typeof import('$app/navigation')>()),
    goto: landingNavigation(gotoMock),
  };
});

// Workspace entity lookup used to relativize absolute paths
const workspaceRoots = vi.hoisted(() => ({
  worktreePath: '/repo/root' as string | undefined,
  repositoryPath: undefined as string | undefined,
  path: '/repo/clone' as string | undefined,
}));
vi.mock('$store/renderer/slices/workspace/workspace-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/workspace/workspace-selectors')
  >()),
  selectWorkspaceById: {
    select: (_state: unknown, wsId: string) =>
      wsId === 'ws-1' ? ({ id: 'ws-1', ...workspaceRoots } as unknown as Workspace) : undefined,
  },
}));

// Mock the tooltip handler so createGlobalLinkClickHandler doesn't fail
const linkTooltipMocks = vi.hoisted(() => ({
  showLinkTooltip: vi.fn(),
  hideLinkTooltip: vi.fn(),
  scheduleHideLinkTooltip: vi.fn(),
}));
vi.mock('$lib/components/ui/tooltip/link-tooltip-state.svelte', () => linkTooltipMocks);

const reduxDispatchMock = vi.hoisted(() => vi.fn());
vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');

  return createAppStoreMockModule({
    state: () => ({
      userPreferences: preferences,
      panelLayout: {
        byWorkspaceId: {
          'ws-1': { panels: { 'panel-chat': { tabs: [] } } },
        },
      },
    }),
    dispatch: reduxDispatchMock,
  });
});

// The navigation fakes land on their route (see landingNavigation); start
// every test from the same URL, since file links resolve against it.
const initialHref = window.location.href;
beforeEach(() => {
  window.history.replaceState({}, '', initialHref);
});

describe.each(['Assistant', 'workspace preview'] as const)('Home GitHub links in %s', (surface) => {
  const url = 'https://github.com/acme/widgets/pull/7#discussion_r42';
  let options: LinkHandlerOptions;

  beforeEach(() => {
    vi.clearAllMocks();
    preferences.githubLinkDefaultAction = 'show-choices';
    const container = document.createElement('div');
    if (surface === 'Assistant') container.dataset.assistantLayoutId = 'assistant-thread-1';
    else container.dataset.workspaceLinkTarget = TEST_WORKSPACE_ID;
    const anchor = document.createElement('a');
    container.append(anchor);
    const event = new MouseEvent('click', { clientX: 100, clientY: 200 });
    Object.defineProperty(event, 'target', { value: anchor });
    options = {
      workspaceId: surface === 'Assistant' ? CHIEF_WORKSPACE_ID : TEST_WORKSPACE_ID,
      event,
    };
  });

  afterEach(() => {
    preferences.githubLinkDefaultAction = 'show-choices';
  });

  it.each(['click', 'Enter'] as const)(
    'uses the saved external-browser preference on %s',
    async (activation) => {
      preferences.githubLinkDefaultAction = 'open-in-browser';
      if (activation === 'Enter') {
        const event = new KeyboardEvent('keydown', { key: 'Enter' });
        Object.defineProperty(event, 'target', { value: options.event!.target });
        options.event = event;
      }

      expect(await handleLink(url, options)).toBe(true);

      expect(invokeIpcMock).toHaveBeenCalledExactlyOnceWith('shell:openExternal', { url });
      expect(showAssistantContentMock).not.toHaveBeenCalled();
      expect(openBrowserPanelMock).not.toHaveBeenCalled();
      expect(showLinkActionMenuMock).not.toHaveBeenCalled();
      expect(gotoMock).not.toHaveBeenCalled();
    },
  );

  it('shows choices without opening a browser or leaving Home', async () => {
    expect(await handleLink(url, options)).toBe(true);

    expect(showLinkActionMenuMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url,
        workspaceId: options.workspaceId,
        gitHubRef: { owner: 'acme', repo: 'widgets', number: 7, kind: 'pr' },
        // Only a workspace preview has a workspace for Open in app to enter.
        openInWorkspace: surface === 'workspace preview',
        assistantLayoutId: surface === 'Assistant' ? 'assistant-thread-1' : undefined,
      }),
    );
    expect(showAssistantContentMock).not.toHaveBeenCalled();
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
    expect(invokeIpcMock).not.toHaveBeenCalled();
    expect(gotoMock).not.toHaveBeenCalled();
  });

  it('looks up the linked workspaces for that menu opening', async () => {
    showLinkActionMenuMock.mockReturnValueOnce(42);
    expect(await handleLink(url, options)).toBe(true);

    await vi.waitFor(() =>
      expect(loadLinkedWorkspacesMock).toHaveBeenCalledExactlyOnceWith(42, url),
    );
  });

  it('keeps the menu and opens no browser when the linked-workspace lookup fails', async () => {
    loadLinkedWorkspacesMock.mockRejectedValueOnce(new Error('chunk failed to load'));
    expect(await handleLink(url, options)).toBe(true);

    await vi.waitFor(() => expect(loadLinkedWorkspacesMock).toHaveBeenCalled());
    await Promise.resolve();
    expect(showLinkActionMenuMock).toHaveBeenCalledTimes(1);
    expect(invokeIpcMock).not.toHaveBeenCalled();
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
  });

  it('copies the link without opening a browser or leaving Home', async () => {
    preferences.githubLinkDefaultAction = 'copy-link';
    expect(await handleLink(url, options)).toBe(true);

    expect(writeTextToClipboardMock).toHaveBeenCalledExactlyOnceWith(url);
    expect(showAssistantContentMock).not.toHaveBeenCalled();
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
    expect(invokeIpcMock).not.toHaveBeenCalled();
    expect(gotoMock).not.toHaveBeenCalled();
  });

  it('starts a workspace with the clicked pull request', async () => {
    preferences.githubLinkDefaultAction = 'start-workspace';
    expect(await handleLink(url, options)).toBe(true);

    expect(reduxDispatchMock).toHaveBeenCalledWith(
      setWorkspaceInitializerPendingGitHubPrefill({
        owner: 'acme',
        repo: 'widgets',
        number: 7,
        kind: 'pr',
        url,
      }),
    );
    expect(reduxDispatchMock).toHaveBeenCalledWith(setShowCreateModal(true));
    expect(showAssistantContentMock).not.toHaveBeenCalled();
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
    expect(invokeIpcMock).not.toHaveBeenCalled();
    expect(gotoMock).not.toHaveBeenCalled();
  });

  it.each(['preference', 'modifier'] as const)(
    'opens in the owning app panel through the %s',
    async (trigger) => {
      preferences.githubLinkDefaultAction =
        trigger === 'preference' ? 'open-in-app' : 'open-in-browser';
      if (trigger === 'modifier') options.modifiers = { metaKey: true, ctrlKey: true };
      expect(await handleLink(url, options)).toBe(true);

      if (surface === 'Assistant') {
        expect(showAssistantContentMock).toHaveBeenCalledExactlyOnceWith(url, {
          layoutId: 'assistant-thread-1',
        });
        expect(openBrowserPanelMock).not.toHaveBeenCalled();
        expect(gotoMock).not.toHaveBeenCalled();
      } else {
        expect(gotoMock).toHaveBeenCalledWith('/workspace/ws-1');
        expect(openBrowserPanelMock).toHaveBeenCalledWith(url, undefined, undefined, undefined);
        expect(showAssistantContentMock).not.toHaveBeenCalled();
      }
      expect(invokeIpcMock).not.toHaveBeenCalled();
      expect(showLinkActionMenuMock).not.toHaveBeenCalled();
    },
  );

  it('keeps explicit external actions above the in-app preference', async () => {
    preferences.githubLinkDefaultAction = 'open-in-app';
    expect(await handleLink(url, { ...options, forceExternal: true })).toBe(true);
    expect(invokeIpcMock).toHaveBeenCalledExactlyOnceWith('shell:openExternal', { url });
    expect(showAssistantContentMock).not.toHaveBeenCalled();
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
    expect(gotoMock).not.toHaveBeenCalled();
  });
});

describe('handleLink – devspace://terminal routing', () => {
  beforeEach(() => {
    reduxDispatchMock.mockClear();
  });

  it('should dispatch panel-layout openTab for devspace://terminal/{id}', async () => {
    const result = await handleLink('devspace://terminal/term-123', {
      workspaceId: TEST_WORKSPACE_ID,
    });

    expect(result).toBe(true);
    expect(reduxDispatchMock).toHaveBeenCalledOnce();
    expect(reduxDispatchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'panelLayout/openTab',
        payload: expect.objectContaining({
          wsId: TEST_WORKSPACE_ID,
          tab: expect.objectContaining({
            type: 'terminal',
            terminalId: 'term-123',
            closable: true,
          }),
        }),
      }),
    );
  });

  it('should decode URI-encoded terminal IDs', async () => {
    const result = await handleLink('devspace://terminal/terminal%20with%20spaces', {
      workspaceId: TEST_WORKSPACE_ID,
    });

    expect(result).toBe(true);
    expect(reduxDispatchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'panelLayout/openTab',
        payload: expect.objectContaining({
          wsId: TEST_WORKSPACE_ID,
          tab: expect.objectContaining({
            type: 'terminal',
            terminalId: 'terminal with spaces',
          }),
        }),
      }),
    );
  });

  it('should open the terminal beside the source panel on Cmd/Ctrl+Click', async () => {
    const result = await handleLink('devspace://terminal/term-123', {
      workspaceId: TEST_WORKSPACE_ID,
      sourcePanelId: 'panel-chat',
      modifiers: { metaKey: true, ctrlKey: true },
    });

    expect(result).toBe(true);
    expect(reduxDispatchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'panelLayout/openTabInAdjacentOrSplit',
        payload: expect.objectContaining({
          wsId: TEST_WORKSPACE_ID,
          sourcePanelId: 'panel-chat',
          tab: expect.objectContaining({
            type: 'terminal',
            terminalId: 'term-123',
          }),
        }),
      }),
    );
  });

  it('should return false for unhandled devspace:// types', async () => {
    const result = await handleLink('devspace://unknown/some-id', {
      workspaceId: TEST_WORKSPACE_ID,
    });

    expect(result).toBe(false);
    expect(reduxDispatchMock).not.toHaveBeenCalled();
  });

  it('should not interfere with intent:// links', async () => {
    const result = await handleLink('intent://local/note/spec', { workspaceId: TEST_WORKSPACE_ID });

    // intent:// links are handled by handleIntentLink (mocked to return true)
    expect(result).toBe(true);
    // No terminal action should be dispatched
    expect(reduxDispatchMock).not.toHaveBeenCalled();
  });

  it('forwards an explicit adjacent-panel preference for note links', async () => {
    await handleLink('intent://local/note/spec', {
      workspaceId: TEST_WORKSPACE_ID,
      sourcePanelId: 'panel-note',
      openInAdjacentPanel: true,
      openInNewAdjacentPanel: true,
    });

    expect(handleIntentLinkMock).toHaveBeenCalledWith('intent://local/note/spec', {
      workspaceId: TEST_WORKSPACE_ID,
      sourcePanelId: 'panel-note',
      openInAdjacentPanel: true,
      openInNewAdjacentPanel: true,
    });
  });

  it.each([
    'intent://local/__chief__/agent/chief-1',
    'intent://local/__chief__/agent/chief-1/message/msg-1',
  ])(
    'skips workspace activation when opening a __chief__ link from a Home preview (%s)',
    async (url) => {
      gotoMock.mockClear();
      handleIntentLinkMock.mockClear();

      expect(
        await handleLink(url, {
          workspaceId: TEST_WORKSPACE_ID,
          openInWorkspace: true,
        }),
      ).toBe(true);

      expect(gotoMock).not.toHaveBeenCalled();
      expect(handleIntentLinkMock).toHaveBeenCalledWith(url, {
        workspaceId: CHIEF_WORKSPACE_ID,
        sourcePanelId: undefined,
        openInAdjacentPanel: false,
        openInNewAdjacentPanel: false,
      });
    },
  );

  it('dispatches openAgentTabRequested for devspace://agent/{id}', async () => {
    const result = await handleLink('devspace://agent/agent%20123', {
      workspaceId: TEST_WORKSPACE_ID,
      sourcePanelId: 'panel-chat',
    });

    expect(result).toBe(true);
    expect(reduxDispatchMock).toHaveBeenCalledWith(
      openAgentTabRequested(TEST_WORKSPACE_ID, {
        agentId: 'agent 123',
        openInAdjacentPanel: false,
        sourcePanelId: 'panel-chat',
      }),
    );
  });

  it('opens devspace://agent/{id} in an adjacent panel on Cmd/Ctrl+Click', async () => {
    const result = await handleLink('devspace://agent/agent-123', {
      workspaceId: TEST_WORKSPACE_ID,
      sourcePanelId: 'panel-chat',
      modifiers: { metaKey: true, ctrlKey: true },
    });

    expect(result).toBe(true);
    expect(reduxDispatchMock).toHaveBeenCalledWith(
      openAgentTabRequested(TEST_WORKSPACE_ID, {
        agentId: 'agent-123',
        openInAdjacentPanel: true,
        sourcePanelId: 'panel-chat',
      }),
    );
  });

  it.each(['devspace://agent/..', 'devspace://agent/a%2Fb'])(
    'rejects invalid devspace agent link %s',
    async (url) => {
      expect(await handleLink(url, { workspaceId: TEST_WORKSPACE_ID })).toBe(false);
      expect(reduxDispatchMock).not.toHaveBeenCalled();
    },
  );

  it('returns false for devspace://agent/{id} without a workspaceId', async () => {
    expect(await handleLink('devspace://agent/agent-123', {})).toBe(false);
    expect(reduxDispatchMock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Shared click-path regression tests
//
// These tests verify that the click wrappers (createGlobalLinkClickHandler,
// createLinkClickHandler) correctly extract the href from an <a> element and
// route it through handleLink.  A regression here would mean terminal links
// silently do nothing even though handleLink itself still supports them.
// ---------------------------------------------------------------------------

/** Helper: build a container with an <a> tag and simulate a click on it. */
function buildContainerWithLink(href: string): {
  container: HTMLDivElement;
  anchor: HTMLAnchorElement;
} {
  const container = document.createElement('div');
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.textContent = 'link';
  container.appendChild(anchor);
  document.body.appendChild(container);
  return { container, anchor };
}

/** Helper: create a MouseEvent that targets the given element. */
function clickOn(el: HTMLElement): MouseEvent {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'target', { value: el, writable: false });
  return event;
}

describe('createGlobalLinkClickHandler – click-path regression', () => {
  beforeEach(() => {
    reduxDispatchMock.mockClear();
  });

  afterEach(() => {
    // Clean up any containers appended to body
    document.body.innerHTML = '';
  });

  it('should route devspace://terminal links to a panel-layout openTab via click', async () => {
    const { container, anchor } = buildContainerWithLink('devspace://terminal/abc-456');
    const cleanup = createGlobalLinkClickHandler(container, { workspaceId: TEST_WORKSPACE_ID });

    // Simulate a click on the anchor
    anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

    // Allow the async handler to settle
    await vi.waitFor(() => {
      expect(reduxDispatchMock).toHaveBeenCalled();
    });

    expect(reduxDispatchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'panelLayout/openTab',
        payload: expect.objectContaining({
          wsId: TEST_WORKSPACE_ID,
          tab: expect.objectContaining({ type: 'terminal', terminalId: 'abc-456' }),
        }),
      }),
    );

    cleanup();
  });

  it('should still route intent:// links without dispatching terminal events', async () => {
    const { container, anchor } = buildContainerWithLink('intent://local/note/spec');
    const cleanup = createGlobalLinkClickHandler(container, { workspaceId: TEST_WORKSPACE_ID });

    anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

    // Give async handler a tick
    await new Promise((r) => setTimeout(r, 20));
    // handleIntentLink mock resolves — no terminal action should fire
    expect(reduxDispatchMock).not.toHaveBeenCalled();

    cleanup();
  });

  it('should ignore clicks that do not land on an <a> element', async () => {
    const container = document.createElement('div');
    const span = document.createElement('span');
    span.textContent = 'not a link';
    container.appendChild(span);
    document.body.appendChild(container);

    const cleanup = createGlobalLinkClickHandler(container, { workspaceId: TEST_WORKSPACE_ID });

    span.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

    // Give async handler a tick
    await new Promise((r) => setTimeout(r, 20));

    // Nothing should have been dispatched
    expect(reduxDispatchMock).not.toHaveBeenCalled();

    cleanup();
  });

  it('cleanup should remove the click listener', async () => {
    const { container, anchor } = buildContainerWithLink('devspace://terminal/cleanup-test');
    const cleanup = createGlobalLinkClickHandler(container, { workspaceId: TEST_WORKSPACE_ID });

    // Remove the handler
    cleanup();

    // Click after cleanup — should not route
    anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 20));

    expect(reduxDispatchMock).not.toHaveBeenCalled();
  });
});

describe('createLinkClickHandler (deprecated) – click-path regression', () => {
  beforeEach(() => {
    reduxDispatchMock.mockClear();
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('should route devspace://terminal links through handleLink', async () => {
    const handler = createLinkClickHandler({ workspaceId: TEST_WORKSPACE_ID });

    const { anchor } = buildContainerWithLink('devspace://terminal/legacy-term');

    // createLinkClickHandler returns a raw handler — call it directly
    const event = clickOn(anchor);
    await handler(event);

    expect(reduxDispatchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'panelLayout/openTab',
        payload: expect.objectContaining({
          wsId: TEST_WORKSPACE_ID,
          tab: expect.objectContaining({ type: 'terminal', terminalId: 'legacy-term' }),
        }),
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// Path-like link targets → workspace file viewer
// ---------------------------------------------------------------------------

describe('handleLink – path-like targets → workspace file viewer', () => {
  const resolvedUrl = (rawHref: string) => new URL(rawHref, window.location.href).href;

  beforeEach(() => {
    workspaceRoots.worktreePath = TEST_WORKTREE_ROOT;
    workspaceRoots.path = '/repo/clone';
    reduxDispatchMock.mockClear();
    openBrowserPanelMock.mockClear();
    invokeIpcMock.mockClear();
    getPanelLayoutManagerMock.mockClear();
    handleIntentLinkMock.mockClear();
    (window as unknown as { electronAPI?: object }).electronAPI = {};
  });

  it.each(['docs/design.md', './docs/design.md', `${TEST_WORKTREE_ROOT}/docs/design.md`])(
    'opens a direct file target without rawHref: %s',
    async (target) => {
      expect(await handleLink(target, { workspaceId: TEST_WORKSPACE_ID })).toBe(true);
      expect(reduxDispatchMock).toHaveBeenCalledWith(
        openWorkspaceFile(TEST_WORKSPACE_ID, 'docs/design.md', {
          filePathIsLiteral: true,
          line: undefined,
          openInAdjacentPanel: false,
          preferDiffIfChanged: true,
        }),
      );
      expect(invokeIpcMock).not.toHaveBeenCalled();
      expect(openBrowserPanelMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    'HTTPS://example.com/docs',
    'Https://example.com/docs',
    'MAILTO:user@example.com',
    'custom.scheme:resource',
    'CUSTOM.SCHEME:resource',
    'custom.scheme:resource.txt:17',
    'x://example.com/docs',
    'X://example.com/docs',
    '//example.com/docs',
    '#heading',
  ])('keeps non-file targets external with or without a workspace: %s', async (target) => {
    expect(await handleLink(target, { workspaceId: TEST_WORKSPACE_ID })).toBe(true);
    expect(await handleLink(target, {})).toBe(true);
    expect(reduxDispatchMock).not.toHaveBeenCalled();
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
    expect(invokeIpcMock).toHaveBeenCalledTimes(2);
    expect(invokeIpcMock).toHaveBeenNthCalledWith(1, 'shell:openExternal', { url: target });
    expect(invokeIpcMock).toHaveBeenNthCalledWith(2, 'shell:openExternal', { url: target });
  });

  it.each(['c:/repo/root', 'C:/repo/root', 'c:\\repo\\root', 'C:\\repo\\root'])(
    'recognizes drive-letter paths without confusing them with URL schemes: %s',
    async (root) => {
      workspaceRoots.worktreePath = root;
      const separator = root.includes('\\') ? '\\' : '/';
      const target = `${root}${separator}docs${separator}design.md`;
      expect(await handleLink(target, { workspaceId: TEST_WORKSPACE_ID })).toBe(true);
      expect(await handleLink(target, { workspaceId: TEST_WORKSPACE_ID, rawHref: target })).toBe(
        true,
      );
      expect(reduxDispatchMock).toHaveBeenCalledTimes(2);
      expect(reduxDispatchMock).toHaveBeenCalledWith(
        openWorkspaceFile(TEST_WORKSPACE_ID, 'docs/design.md', {
          filePathIsLiteral: true,
          line: undefined,
          openInAdjacentPanel: false,
          preferDiffIfChanged: true,
        }),
      );
      expect(invokeIpcMock).not.toHaveBeenCalled();
    },
  );

  it.each(['readme.md:17', 'readme.md:17:4', 'readme.md#L17'])(
    'recognizes a bare filename with a supported line suffix: %s',
    async (target) => {
      expect(await handleLink(target, { workspaceId: TEST_WORKSPACE_ID })).toBe(true);
      expect(reduxDispatchMock).toHaveBeenCalledWith(
        openWorkspaceFile(TEST_WORKSPACE_ID, 'readme.md', {
          filePathIsLiteral: true,
          line: 17,
          openInAdjacentPanel: false,
          preferDiffIfChanged: true,
        }),
      );
      expect(invokeIpcMock).not.toHaveBeenCalled();
    },
  );

  it.each(['raw href', 'direct target', 'resolved URL'])(
    'preserves encoded filenames and line locations from %s',
    async (source) => {
      const cases = [
        ['docs/a%20b%23c%3Fd.md', 'docs/a b#c?d.md', undefined],
        ['docs/100%25.md', 'docs/100%.md', undefined],
        ['docs/literal%2520.md', 'docs/literal%20.md', undefined],
        ['docs/design.md%23L42', 'docs/design.md#L42', undefined],
        ['docs/design.md%3A17', 'docs/design.md:17', undefined],
        ['docs/100%25.md#L42', 'docs/100%.md', 42],
        ['docs/100%25.md:17:4', 'docs/100%.md', 17],
      ] as const;
      for (const [target, path, line] of cases) {
        reduxDispatchMock.mockClear();
        expect(
          await handleLink(source === 'direct target' ? target : resolvedUrl(target), {
            workspaceId: TEST_WORKSPACE_ID,
            ...(source === 'raw href' ? { rawHref: target } : {}),
          }),
        ).toBe(true);
        expect(reduxDispatchMock).toHaveBeenCalledWith(
          openWorkspaceFile(TEST_WORKSPACE_ID, path, {
            filePathIsLiteral: true,
            line,
            openInAdjacentPanel: false,
            preferDiffIfChanged: true,
          }),
        );
      }
      expect(invokeIpcMock).not.toHaveBeenCalled();
    },
  );

  it.each([TEST_WORKTREE_ROOT, `${TEST_WORKTREE_ROOT}/`])(
    'uses the owning worktree root with optional trailing separator: %s',
    async (root) => {
      workspaceRoots.worktreePath = root;
      const rawHref = `${TEST_WORKTREE_ROOT}/packages/cloudlands-fe/src/app.html`;
      await handleLink('https://different.example/wrong/path', {
        workspaceId: TEST_WORKSPACE_ID,
        rawHref,
      });
      expect(reduxDispatchMock).toHaveBeenCalledWith(
        openWorkspaceFile(TEST_WORKSPACE_ID, 'packages/cloudlands-fe/src/app.html', {
          filePathIsLiteral: true,
          line: undefined,
          openInAdjacentPanel: false,
          preferDiffIfChanged: true,
        }),
      );
      expect(invokeIpcMock).not.toHaveBeenCalled();
    },
  );

  it('falls back to the repository root only when there is no worktree', async () => {
    workspaceRoots.worktreePath = undefined;
    await handleLink('/repo/clone/docs/design.md', { workspaceId: TEST_WORKSPACE_ID });
    expect(reduxDispatchMock).toHaveBeenCalledWith(
      openWorkspaceFile(TEST_WORKSPACE_ID, 'docs/design.md', {
        filePathIsLiteral: true,
        line: undefined,
        openInAdjacentPanel: false,
        preferDiffIfChanged: true,
      }),
    );
  });

  it.each(['/repo/root-other/docs/design.md', '/repo/clone/docs/design.md'])(
    'does not reinterpret an outside-worktree absolute target: %s',
    async (target) => {
      await handleLink(target, { workspaceId: TEST_WORKSPACE_ID });
      expect(reduxDispatchMock).not.toHaveBeenCalled();
      expect(invokeIpcMock).toHaveBeenCalledWith('shell:openExternal', {
        url: `vscode://file/${target}`,
      });
    },
  );

  it.each(['../outside.md', 'docs/%2e%2e/outside.md', 'docs/%00.md', 'docs/%ZZ.md', './'])(
    'rejects invalid direct file targets: %s',
    async (target) => {
      expect(await handleLink(target, { workspaceId: TEST_WORKSPACE_ID })).toBe(false);
      expect(reduxDispatchMock).not.toHaveBeenCalled();
      expect(invokeIpcMock).not.toHaveBeenCalled();
    },
  );

  it('should route a relative raw href to openWorkspaceFile', async () => {
    const rawHref = 'src/main.rs';
    const result = await handleLink(resolvedUrl(rawHref), {
      workspaceId: TEST_WORKSPACE_ID,
      rawHref,
    });

    expect(result).toBe(true);
    expect(reduxDispatchMock).toHaveBeenCalledWith(
      openWorkspaceFile(TEST_WORKSPACE_ID, 'src/main.rs', {
        filePathIsLiteral: true,
        line: undefined,
        openInAdjacentPanel: false,
        preferDiffIfChanged: true,
      }),
    );
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
  });

  it('should relativize an absolute raw href under the worktree root', async () => {
    const rawHref = `${TEST_WORKTREE_ROOT}/src/lib.rs`;
    const result = await handleLink(resolvedUrl(rawHref), {
      workspaceId: TEST_WORKSPACE_ID,
      rawHref,
    });

    expect(result).toBe(true);
    expect(reduxDispatchMock).toHaveBeenCalledWith(
      openWorkspaceFile(TEST_WORKSPACE_ID, 'src/lib.rs', {
        filePathIsLiteral: true,
        line: undefined,
        openInAdjacentPanel: false,
        preferDiffIfChanged: true,
      }),
    );
  });

  it('relativizes an absolute raw href under repositoryPath for plain-folder workspaces', async () => {
    const prev = { ...workspaceRoots };
    workspaceRoots.worktreePath = '';
    workspaceRoots.repositoryPath = '/Users/clement/Documents/grandma-memorial';
    workspaceRoots.path = undefined;
    try {
      const rawHref = '/Users/clement/Documents/grandma-memorial/hymn.mp3';
      const result = await handleLink(resolvedUrl(rawHref), {
        workspaceId: TEST_WORKSPACE_ID,
        rawHref,
      });

      expect(result).toBe(true);
      expect(reduxDispatchMock).toHaveBeenCalledWith(
        openWorkspaceFile(TEST_WORKSPACE_ID, 'hymn.mp3', {
          filePathIsLiteral: true,
          line: undefined,
          openInAdjacentPanel: false,
          preferDiffIfChanged: true,
        }),
      );
      expect(invokeIpcMock).not.toHaveBeenCalled();
    } finally {
      Object.assign(workspaceRoots, prev);
    }
  });

  it('keeps exact relative and absolute ignored artifact paths in the owning workspace', async () => {
    const relative = '.demo-artifacts/20260824T234627Z-frontend-preview/frontend-preview.webm';
    await handleLink(resolvedUrl(relative), { workspaceId: TEST_WORKSPACE_ID, rawHref: relative });
    await handleLink(`${TEST_WORKTREE_ROOT}/${relative}`, {
      workspaceId: TEST_WORKSPACE_ID,
      rawHref: `${TEST_WORKTREE_ROOT}/${relative}`,
    });

    expect(reduxDispatchMock).toHaveBeenNthCalledWith(
      1,
      openWorkspaceFile(TEST_WORKSPACE_ID, relative, {
        filePathIsLiteral: true,
        line: undefined,
        openInAdjacentPanel: false,
        preferDiffIfChanged: true,
      }),
    );
    expect(reduxDispatchMock).toHaveBeenNthCalledWith(
      2,
      openWorkspaceFile(TEST_WORKSPACE_ID, relative, {
        filePathIsLiteral: true,
        line: undefined,
        openInAdjacentPanel: false,
        preferDiffIfChanged: true,
      }),
    );
  });

  it('relativizes an absolute path inside the frontend submodule', async () => {
    const rawHref = `${TEST_WORKTREE_ROOT}/packages/cloudlands-fe/src/app.html`;
    await handleLink(resolvedUrl(rawHref), { workspaceId: TEST_WORKSPACE_ID, rawHref });

    expect(reduxDispatchMock).toHaveBeenCalledWith(
      openWorkspaceFile(TEST_WORKSPACE_ID, 'packages/cloudlands-fe/src/app.html', {
        filePathIsLiteral: true,
        line: undefined,
        openInAdjacentPanel: false,
        preferDiffIfChanged: true,
      }),
    );
  });

  it.each([
    '../outside.png',
    'src/../../outside.webm',
    `${TEST_WORKTREE_ROOT}/../outside.png`,
    `${TEST_WORKTREE_ROOT}/%2e%2e/outside.png`,
  ])('rejects traversal in workspace file links: %s', async (rawHref) => {
    const result = await handleLink(resolvedUrl(rawHref), {
      workspaceId: TEST_WORKSPACE_ID,
      rawHref,
    });

    expect(result).toBe(false);
    expect(reduxDispatchMock).not.toHaveBeenCalled();
    expect(invokeIpcMock).not.toHaveBeenCalled();
  });

  it('should open absolute paths outside the worktree root in the external editor', async () => {
    const rawHref = '/other/place/file.rs';
    const result = await handleLink(resolvedUrl(rawHref), {
      workspaceId: TEST_WORKSPACE_ID,
      rawHref,
    });

    expect(result).toBe(true);
    expect(reduxDispatchMock).not.toHaveBeenCalled();
    expect(invokeIpcMock).toHaveBeenCalledWith('shell:openExternal', {
      url: 'vscode://file//other/place/file.rs',
    });
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
  });

  it.each([
    ['/other/place/file.rs:17', 'vscode://file//other/place/file.rs:17'],
    ['/other/place/file.rs:17:4', 'vscode://file//other/place/file.rs:17:4'],
  ])('preserves locations on outside-worktree paths: %s', async (rawHref, expectedUrl) => {
    const result = await handleLink(resolvedUrl(rawHref), {
      workspaceId: TEST_WORKSPACE_ID,
      rawHref,
    });

    expect(result).toBe(true);
    expect(reduxDispatchMock).not.toHaveBeenCalled();
    expect(invokeIpcMock).toHaveBeenCalledWith('shell:openExternal', { url: expectedUrl });
  });

  it('should route self-origin resolved URLs without rawHref to the file viewer, not the browser panel', async () => {
    const result = await handleLink(`${window.location.origin}/src/main.rs`, {
      workspaceId: TEST_WORKSPACE_ID,
    });

    expect(result).toBe(true);
    expect(reduxDispatchMock).toHaveBeenCalledWith(
      openWorkspaceFile(TEST_WORKSPACE_ID, 'src/main.rs', {
        filePathIsLiteral: true,
        line: undefined,
        openInAdjacentPanel: false,
        preferDiffIfChanged: true,
      }),
    );
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
  });

  it('should map a trailing #L<n> fragment to the line option', async () => {
    const rawHref = 'src/main.rs#L42';
    const result = await handleLink(resolvedUrl(rawHref), {
      workspaceId: TEST_WORKSPACE_ID,
      rawHref,
    });

    expect(result).toBe(true);
    expect(reduxDispatchMock).toHaveBeenCalledWith(
      openWorkspaceFile(TEST_WORKSPACE_ID, 'src/main.rs', {
        filePathIsLiteral: true,
        line: 42,
        openInAdjacentPanel: false,
        preferDiffIfChanged: true,
      }),
    );
  });

  it('should map a trailing :<line> suffix to the line option', async () => {
    const rawHref = 'src/main.rs:17';
    const result = await handleLink(resolvedUrl(rawHref), {
      workspaceId: TEST_WORKSPACE_ID,
      rawHref,
    });

    expect(result).toBe(true);
    expect(reduxDispatchMock).toHaveBeenCalledWith(
      openWorkspaceFile(TEST_WORKSPACE_ID, 'src/main.rs', {
        filePathIsLiteral: true,
        line: 17,
        openInAdjacentPanel: false,
        preferDiffIfChanged: true,
      }),
    );
  });

  it('should map Cmd/Ctrl+Click to openInAdjacentPanel', async () => {
    const rawHref = 'src/main.rs';
    const result = await handleLink(resolvedUrl(rawHref), {
      workspaceId: TEST_WORKSPACE_ID,
      rawHref,
      modifiers: { metaKey: true, ctrlKey: true },
    });

    expect(result).toBe(true);
    expect(reduxDispatchMock).toHaveBeenCalledWith(
      openWorkspaceFile(TEST_WORKSPACE_ID, 'src/main.rs', {
        filePathIsLiteral: true,
        line: undefined,
        openInAdjacentPanel: true,
        preferDiffIfChanged: true,
      }),
    );
  });

  it('carries the source panel from the click into workspace file navigation', async () => {
    const panel = document.createElement('div');
    panel.dataset.panelId = 'panel-chat';
    const anchor = document.createElement('a');
    panel.appendChild(anchor);
    const event = new MouseEvent('click');
    Object.defineProperty(event, 'target', { value: anchor });

    await handleLink(resolvedUrl('src/scoped.ts'), {
      workspaceId: TEST_WORKSPACE_ID,
      rawHref: 'src/scoped.ts',
      event,
    });

    expect(reduxDispatchMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        type: 'panelLayout/focusPanel',
        payload: expect.objectContaining({ wsId: TEST_WORKSPACE_ID, panelId: 'panel-chat' }),
      }),
    );
    expect(reduxDispatchMock).toHaveBeenNthCalledWith(
      2,
      openWorkspaceFile(TEST_WORKSPACE_ID, 'src/scoped.ts', {
        filePathIsLiteral: true,
        line: undefined,
        openInAdjacentPanel: false,
        preferDiffIfChanged: true,
        sourcePanelId: 'panel-chat',
      }),
    );
  });

  it('opens browser links in the current workspace and source panel', async () => {
    const panel = document.createElement('div');
    panel.dataset.panelId = 'panel-chat';
    const anchor = document.createElement('a');
    panel.appendChild(anchor);
    const event = new MouseEvent('click', { metaKey: true, ctrlKey: true });
    Object.defineProperty(event, 'target', { value: anchor });

    await handleLink('https://example.com/docs', {
      workspaceId: TEST_WORKSPACE_ID,
      event,
    });

    expect(reduxDispatchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'panelLayout/focusPanel',
        payload: expect.objectContaining({ wsId: TEST_WORKSPACE_ID, panelId: 'panel-chat' }),
      }),
    );
    expect(getPanelLayoutManagerMock).toHaveBeenCalledWith('ws-1');
    expect(openBrowserPanelMock).toHaveBeenCalledWith(
      'https://example.com/docs',
      undefined,
      'panel-chat',
      undefined,
    );
  });

  it('passes the owning workspace and source panel to intent navigation', async () => {
    await handleLink('intent://local/note/spec', {
      workspaceId: TEST_WORKSPACE_ID,
      sourcePanelId: 'panel-chat',
    });

    expect(reduxDispatchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'panelLayout/focusPanel',
        payload: expect.objectContaining({ wsId: TEST_WORKSPACE_ID, panelId: 'panel-chat' }),
      }),
    );
    expect(handleIntentLinkMock).toHaveBeenCalledWith('intent://local/note/spec', {
      workspaceId: TEST_WORKSPACE_ID,
      sourcePanelId: 'panel-chat',
      openInAdjacentPanel: false,
      openInNewAdjacentPanel: false,
    });
  });

  it('should return false without a workspaceId and never open the browser panel', async () => {
    const rawHref = 'src/main.rs';
    const result = await handleLink(resolvedUrl(rawHref), { rawHref });

    expect(result).toBe(false);
    expect(reduxDispatchMock).not.toHaveBeenCalled();
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
  });

  it('should not capture in-page fragment-only hrefs', async () => {
    const result = await handleLink(`${window.location.href}#heading`, {
      workspaceId: TEST_WORKSPACE_ID,
      rawHref: '#heading',
    });

    // Current behavior preserved: self-origin http URL is treated as a plain
    // http(s) link (flipped default → external browser)
    expect(result).toBe(true);
    expect(reduxDispatchMock).not.toHaveBeenCalled();
    expect(invokeIpcMock).toHaveBeenCalledWith('shell:openExternal', {
      url: `${window.location.href}#heading`,
    });
  });

  it('should route plain-clicked external https links to the external browser', async () => {
    const url = 'https://example.com/docs';
    const result = await handleLink(url, {
      workspaceId: TEST_WORKSPACE_ID,
      rawHref: url,
    });

    expect(result).toBe(true);
    expect(invokeIpcMock).toHaveBeenCalledWith('shell:openExternal', { url });
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
    expect(reduxDispatchMock).not.toHaveBeenCalled();
  });

  it('should route relative hrefs through createGlobalLinkClickHandler clicks', async () => {
    const container = document.createElement('div');
    const anchor = document.createElement('a');
    anchor.setAttribute('href', 'src/main.rs');
    anchor.textContent = 'main.rs';
    container.appendChild(anchor);
    document.body.appendChild(container);

    const cleanup = createGlobalLinkClickHandler(container, { workspaceId: TEST_WORKSPACE_ID });
    anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

    await vi.waitFor(() => {
      expect(reduxDispatchMock).toHaveBeenCalled();
    });
    expect(reduxDispatchMock).toHaveBeenCalledWith(
      openWorkspaceFile(TEST_WORKSPACE_ID, 'src/main.rs', {
        filePathIsLiteral: true,
        line: undefined,
        openInAdjacentPanel: false,
        preferDiffIfChanged: true,
      }),
    );

    cleanup();
    document.body.innerHTML = '';
  });
});

// ---------------------------------------------------------------------------
// Flipped http(s) routing + GitHub issue/PR link action menu
// ---------------------------------------------------------------------------

describe('handleLink – flipped http(s) routing and link action menu', () => {
  beforeEach(() => {
    reduxDispatchMock.mockClear();
    openBrowserPanelMock.mockClear();
    invokeIpcMock.mockClear();
    showLinkActionMenuMock.mockClear();
    writeTextToClipboardMock.mockClear();
    gotoMock.mockClear();
    resolveBrowserLinkForOpenMock.mockClear();
  });

  it('Cmd+Click routes http(s) links to the embedded browser panel', async () => {
    const url = 'https://example.com/docs';
    const result = await handleLink(url, {
      workspaceId: TEST_WORKSPACE_ID,
      modifiers: { metaKey: true, ctrlKey: true },
    });

    expect(result).toBe(true);
    expect(openBrowserPanelMock).toHaveBeenCalledWith(url, undefined, undefined, undefined);
    expect(invokeIpcMock).not.toHaveBeenCalled();
  });

  it('resolves the URL BEFORE opening the browser panel and opens the resolved URL', async () => {
    const url = 'http://localhost:5173/app';
    const resolvedUrl = 'http://10.0.0.5:5173/app';
    resolveBrowserLinkForOpenMock.mockResolvedValueOnce({ url: resolvedUrl, requestedUrl: url });

    const result = await handleLink(url, {
      workspaceId: TEST_WORKSPACE_ID,
      modifiers: { metaKey: true, ctrlKey: true },
    });

    expect(result).toBe(true);
    expect(resolveBrowserLinkForOpenMock).toHaveBeenCalledWith(url, TEST_WORKSPACE_ID);
    expect(openBrowserPanelMock).toHaveBeenCalledWith(resolvedUrl, undefined, undefined, url);
  });

  it('opens the URL unresolved when entry-point resolution throws', async () => {
    const url = 'http://localhost:5173/app';
    resolveBrowserLinkForOpenMock.mockRejectedValueOnce(new Error('ipc unavailable'));

    const result = await handleLink(url, {
      workspaceId: TEST_WORKSPACE_ID,
      modifiers: { metaKey: true, ctrlKey: true },
    });

    expect(result).toBe(true);
    expect(openBrowserPanelMock).toHaveBeenCalledWith(url, undefined, undefined, undefined);
  });

  it('Cmd+Click without a workspaceId falls back to the external browser', async () => {
    const url = 'https://example.com/docs';
    const result = await handleLink(url, { modifiers: { metaKey: true, ctrlKey: true } });

    expect(result).toBe(true);
    expect(invokeIpcMock).toHaveBeenCalledWith('shell:openExternal', { url });
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
  });

  it('forceExternal routes to the external browser even with Cmd held', async () => {
    const url = 'https://example.com/docs';
    const result = await handleLink(url, {
      workspaceId: TEST_WORKSPACE_ID,
      forceExternal: true,
      modifiers: { metaKey: true, ctrlKey: true },
    });

    expect(result).toBe(true);
    expect(invokeIpcMock).toHaveBeenCalledWith('shell:openExternal', { url });
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
  });

  it('auth URLs always open in the external browser, even Cmd+Clicked', async () => {
    const url = 'https://example.com/oauth/authorize';
    const result = await handleLink(url, {
      workspaceId: TEST_WORKSPACE_ID,
      modifiers: { metaKey: true, ctrlKey: true },
    });

    expect(result).toBe(true);
    expect(invokeIpcMock).toHaveBeenCalledWith('shell:openExternal', { url });
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
  });

  it('plain click on a GitHub issue link with an event shows the action menu', async () => {
    const url = 'https://github.com/acme/widgets/issues/42';
    const event = new MouseEvent('click', { clientX: 100, clientY: 200 });
    const result = await handleLink(url, {
      workspaceId: TEST_WORKSPACE_ID,
      event,
      githubLinkDefaultAction: 'show-choices',
    });

    expect(result).toBe(true);
    expect(showLinkActionMenuMock).toHaveBeenCalledWith({
      url,
      gitHubRef: { owner: 'acme', repo: 'widgets', number: 42, kind: 'issue' },
      x: 100,
      y: 200,
      workspaceId: TEST_WORKSPACE_ID,
      anchorElement: null,
      openInWorkspace: false,
    });
    expect(invokeIpcMock).not.toHaveBeenCalled();
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
  });

  it('reads the source panel from the page when the caller passes an empty one', async () => {
    const url = 'https://github.com/acme/widgets/issues/42';
    const { container, anchor } = buildContainerWithLink(url);
    container.dataset.panelId = 'panel-chat';
    const event = new MouseEvent('click', { clientX: 5, clientY: 6 });
    Object.defineProperty(event, 'target', { value: anchor });

    await handleLink(url, { workspaceId: TEST_WORKSPACE_ID, event, sourcePanelId: '' });

    expect(showLinkActionMenuMock).toHaveBeenCalledWith(
      expect.objectContaining({ sourcePanelId: 'panel-chat' }),
    );
    container.remove();
  });

  it('passes the source panel to the menu for a click inside a workspace panel', async () => {
    const url = 'https://github.com/acme/widgets/issues/42';
    const { container, anchor } = buildContainerWithLink(url);
    container.dataset.panelId = 'panel-chat';
    const event = new MouseEvent('click', { clientX: 5, clientY: 6 });
    Object.defineProperty(event, 'target', { value: anchor });

    expect(await handleLink(url, { workspaceId: TEST_WORKSPACE_ID, event })).toBe(true);

    expect(showLinkActionMenuMock).toHaveBeenCalledWith(
      expect.objectContaining({ openInWorkspace: false, sourcePanelId: 'panel-chat' }),
    );
    container.remove();
  });

  it('keyboard activation (0,0 click) anchors the menu to the link element rect', async () => {
    const url = 'https://github.com/acme/widgets/issues/42';
    const { container, anchor } = buildContainerWithLink(url);
    anchor.getBoundingClientRect = () =>
      ({ left: 40, bottom: 90, top: 70, right: 120, width: 80, height: 20 }) as DOMRect;
    const event = new MouseEvent('click', { clientX: 0, clientY: 0 });
    Object.defineProperty(event, 'target', { value: anchor });

    const result = await handleLink(url, { workspaceId: TEST_WORKSPACE_ID, event });

    expect(result).toBe(true);
    expect(showLinkActionMenuMock).toHaveBeenCalledWith(
      expect.objectContaining({ x: 40, y: 90, anchorElement: anchor }),
    );
    container.remove();
  });

  it('uses returnFocusElement as the menu anchorElement while keeping click coordinates', async () => {
    const url = 'https://github.com/acme/widgets/pull/7';
    const canvas = document.createElement('canvas');
    const textarea = document.createElement('textarea');
    const event = new MouseEvent('mouseup', { clientX: 120, clientY: 210 });
    Object.defineProperty(event, 'target', { value: canvas });

    const result = await handleLink(url, {
      workspaceId: TEST_WORKSPACE_ID,
      event,
      returnFocusElement: textarea,
    });

    expect(result).toBe(true);
    expect(showLinkActionMenuMock).toHaveBeenCalledWith(
      expect.objectContaining({ x: 120, y: 210, anchorElement: textarea }),
    );
  });

  it('plain click on a GitHub PR link shows the menu with kind pr', async () => {
    const url = 'https://github.com/acme/widgets/pull/7';
    const event = new MouseEvent('click', { clientX: 10, clientY: 20 });
    const result = await handleLink(url, { event, githubLinkDefaultAction: 'show-choices' });

    expect(result).toBe(true);
    expect(showLinkActionMenuMock).toHaveBeenCalledWith(
      expect.objectContaining({
        gitHubRef: { owner: 'acme', repo: 'widgets', number: 7, kind: 'pr' },
        workspaceId: undefined,
      }),
    );
  });

  it('GitHub issue link without a MouseEvent falls back to the external browser', async () => {
    const url = 'https://github.com/acme/widgets/issues/42';
    const result = await handleLink(url, { workspaceId: TEST_WORKSPACE_ID });

    expect(result).toBe(true);
    expect(showLinkActionMenuMock).not.toHaveBeenCalled();
    expect(invokeIpcMock).toHaveBeenCalledWith('shell:openExternal', { url });
  });

  it.each([
    ['issue', 'https://github.com/acme/widgets/issues/42'],
    ['PR', 'https://github.com/acme/widgets/pull/7'],
  ])('opens a GitHub %s externally when configured', async (_kind, url) => {
    const event = new MouseEvent('click');

    const result = await handleLink(url, {
      workspaceId: TEST_WORKSPACE_ID,
      event,
      githubLinkDefaultAction: 'open-in-browser',
    });

    expect(result).toBe(true);
    expect(invokeIpcMock).toHaveBeenCalledWith('shell:openExternal', { url });
    expect(showLinkActionMenuMock).not.toHaveBeenCalled();
  });

  it.each([
    ['issue', 'https://github.com/acme/widgets/issues/42'],
    ['PR', 'https://github.com/acme/widgets/pull/7'],
  ])('opens a GitHub %s in the app when configured', async (_kind, url) => {
    const event = new MouseEvent('click');

    const result = await handleLink(url, {
      workspaceId: TEST_WORKSPACE_ID,
      event,
      githubLinkDefaultAction: 'open-in-app',
    });

    expect(result).toBe(true);
    expect(openBrowserPanelMock).toHaveBeenCalledWith(url, undefined, undefined, undefined);
    expect(showLinkActionMenuMock).not.toHaveBeenCalled();
  });

  it('open-in-app falls back to the external browser without a workspace', async () => {
    const url = 'https://github.com/acme/widgets/issues/42';

    const result = await handleLink(url, {
      event: new MouseEvent('click'),
      githubLinkDefaultAction: 'open-in-app',
    });

    expect(result).toBe(true);
    expect(invokeIpcMock).toHaveBeenCalledWith('shell:openExternal', { url });
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
  });

  it.each([
    ['issue', 'https://github.com/acme/widgets/issues/42'],
    ['PR', 'https://github.com/acme/widgets/pull/7'],
  ])('copies a GitHub %s link when configured', async (_kind, url) => {
    const result = await handleLink(url, {
      event: new MouseEvent('click'),
      githubLinkDefaultAction: 'copy-link',
    });

    expect(result).toBe(true);
    expect(writeTextToClipboardMock).toHaveBeenCalledWith(url);
    expect(showLinkActionMenuMock).not.toHaveBeenCalled();
  });

  it.each([
    [
      'issue',
      'https://github.com/acme/widgets/issues/42',
      { owner: 'acme', repo: 'widgets', number: 42, kind: 'issue' },
    ],
    [
      'PR',
      'https://github.com/acme/widgets/pull/7',
      { owner: 'acme', repo: 'widgets', number: 7, kind: 'pr' },
    ],
  ] as const)('starts a workspace from a GitHub %s when configured', async (_kind, url, ref) => {
    const result = await handleLink(url, {
      event: new MouseEvent('click'),
      githubLinkDefaultAction: 'start-workspace',
    });

    expect(result).toBe(true);
    expect(reduxDispatchMock).toHaveBeenCalledWith(
      setWorkspaceInitializerPendingGitHubPrefill({ ...ref, url }),
    );
    expect(reduxDispatchMock).toHaveBeenCalledWith(setShowCreateModal(true));
    expect(gotoMock).not.toHaveBeenCalled();
    expect(showLinkActionMenuMock).not.toHaveBeenCalled();
  });

  it('Cmd+Click on a GitHub issue link bypasses the menu → browser panel', async () => {
    const url = 'https://github.com/acme/widgets/issues/42';
    const event = new MouseEvent('click', { clientX: 5, clientY: 5, metaKey: true, ctrlKey: true });
    const result = await handleLink(url, { workspaceId: TEST_WORKSPACE_ID, event });

    expect(result).toBe(true);
    expect(showLinkActionMenuMock).not.toHaveBeenCalled();
    expect(openBrowserPanelMock).toHaveBeenCalledWith(url, undefined, undefined, undefined);
  });

  it('non-issue/PR GitHub links plain-click to the external browser (no menu)', async () => {
    const url = 'https://github.com/acme/widgets';
    const event = new MouseEvent('click', { clientX: 1, clientY: 1 });
    const result = await handleLink(url, { workspaceId: TEST_WORKSPACE_ID, event });

    expect(result).toBe(true);
    expect(showLinkActionMenuMock).not.toHaveBeenCalled();
    expect(invokeIpcMock).toHaveBeenCalledWith('shell:openExternal', { url });
  });
});

// The system browser cannot resolve Intent's loopback aliases to the daemon host.
describe('handleLink – loopback alias links open in the app', () => {
  const tunneledUrl = 'http://127.0.0.1:54321/';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    'http://daemon.localhost:8312/workspace/ws-1?note=spec',
    'https://daemon.localhost:8443/',
    'http://client.localhost:5173/',
    'http://daemon.localhost:3000/auth/callback',
  ])('plain click resolves %s and opens it in the browser panel', async (url) => {
    resolveBrowserLinkForOpenMock.mockResolvedValueOnce({ url: tunneledUrl, requestedUrl: url });

    const result = await handleLink(url, {
      workspaceId: TEST_WORKSPACE_ID,
      event: new MouseEvent('click'),
    });

    expect(result).toBe(true);
    expect(resolveBrowserLinkForOpenMock).toHaveBeenCalledWith(url, TEST_WORKSPACE_ID);
    expect(openBrowserPanelMock).toHaveBeenCalledWith(tunneledUrl, undefined, undefined, url);
    expect(invokeIpcMock).not.toHaveBeenCalled();
  });

  it('keeps Cmd+Click in the browser panel', async () => {
    const url = 'http://daemon.localhost:8312/';
    const event = new MouseEvent('click', { metaKey: true, ctrlKey: true });

    expect(await handleLink(url, { workspaceId: TEST_WORKSPACE_ID, event })).toBe(true);
    expect(openBrowserPanelMock).toHaveBeenCalledWith(url, undefined, undefined, undefined);
    expect(invokeIpcMock).not.toHaveBeenCalled();
  });

  it.each([
    'http://daemon.localhost.example.com/',
    'http://daemon.localhost@example.com/',
    'http://notdaemon.localhost:8312/',
    'http://localhost:8312/',
    'https://example.com/daemon.localhost',
  ])('plain click opens look-alike %s in the external browser', async (url) => {
    const result = await handleLink(url, {
      workspaceId: TEST_WORKSPACE_ID,
      event: new MouseEvent('click'),
    });

    expect(result).toBe(true);
    expect(invokeIpcMock).toHaveBeenCalledWith('shell:openExternal', { url });
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
  });

  it('opens in the external browser without a workspace', async () => {
    const url = 'http://daemon.localhost:8312/';

    expect(await handleLink(url, { event: new MouseEvent('click') })).toBe(true);
    expect(invokeIpcMock).toHaveBeenCalledWith('shell:openExternal', { url });
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
  });

  it('honors forceExternal', async () => {
    const url = 'http://daemon.localhost:8312/';

    expect(await handleLink(url, { workspaceId: TEST_WORKSPACE_ID, forceExternal: true })).toBe(
      true,
    );
    expect(invokeIpcMock).toHaveBeenCalledWith('shell:openExternal', { url });
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
  });

  it.each([
    'https://claude.ai/oauth/authorize?code=1',
    'https://example.com/docs',
    'http://localhost:5173/',
    'http://daemon.localhost:8312/',
  ])(
    'plain click opens LinkActionMenu with gitHubRef=null for %s when showActionMenuForWebLinks is set',
    async (url) => {
      const event = new MouseEvent('mouseup', { clientX: 64, clientY: 96 });

      expect(
        await handleLink(url, {
          workspaceId: TEST_WORKSPACE_ID,
          event,
          showActionMenuForWebLinks: true,
        }),
      ).toBe(true);

      expect(showLinkActionMenuMock).toHaveBeenCalledWith(
        expect.objectContaining({
          url,
          gitHubRef: null,
          x: 64,
          y: 96,
          workspaceId: TEST_WORKSPACE_ID,
        }),
      );
      expect(loadLinkedWorkspacesMock).not.toHaveBeenCalled();
      expect(invokeIpcMock).not.toHaveBeenCalled();
      expect(openBrowserPanelMock).not.toHaveBeenCalled();
    },
  );

  it('honors saved githubLinkDefaultAction for GitHub issue/PR links when showActionMenuForWebLinks is set', async () => {
    const url = 'https://github.com/acme/widgets/pull/7';

    expect(
      await handleLink(url, {
        workspaceId: TEST_WORKSPACE_ID,
        event: new MouseEvent('mouseup', { clientX: 10, clientY: 20 }),
        showActionMenuForWebLinks: true,
        githubLinkDefaultAction: 'copy-link',
      }),
    ).toBe(true);

    expect(writeTextToClipboardMock).toHaveBeenCalledWith(url);
    expect(showLinkActionMenuMock).not.toHaveBeenCalled();
  });

  it.each([
    'https://claude.ai/oauth/authorize?code=1',
    'http://localhost:5173/',
    'http://daemon.localhost:8312/',
    'https://example.com/docs',
  ])(
    'Cmd/Ctrl+Click opens %s directly in the workspace browser panel when showActionMenuForWebLinks is set',
    async (url) => {
      resolveBrowserLinkForOpenMock.mockResolvedValueOnce({ url: tunneledUrl, requestedUrl: url });

      expect(
        await handleLink(url, {
          workspaceId: TEST_WORKSPACE_ID,
          event: new MouseEvent('mouseup', { metaKey: true, ctrlKey: true }),
          showActionMenuForWebLinks: true,
        }),
      ).toBe(true);

      expect(resolveBrowserLinkForOpenMock).toHaveBeenCalledWith(url, TEST_WORKSPACE_ID);
      expect(openBrowserPanelMock).toHaveBeenCalledWith(tunneledUrl, undefined, undefined, url);
      expect(showLinkActionMenuMock).not.toHaveBeenCalled();
      expect(invokeIpcMock).not.toHaveBeenCalled();
    },
  );

  it('Cmd/Ctrl+Click falls back to external browser without a workspaceId, and forceExternal always opens externally', async () => {
    const url = 'https://claude.ai/oauth/authorize?code=1';

    expect(
      await handleLink(url, {
        event: new MouseEvent('mouseup', { metaKey: true, ctrlKey: true }),
        showActionMenuForWebLinks: true,
      }),
    ).toBe(true);
    expect(invokeIpcMock).toHaveBeenLastCalledWith('shell:openExternal', { url });

    expect(
      await handleLink(url, {
        workspaceId: TEST_WORKSPACE_ID,
        event: new MouseEvent('mouseup'),
        forceExternal: true,
        showActionMenuForWebLinks: true,
      }),
    ).toBe(true);
    expect(invokeIpcMock).toHaveBeenLastCalledWith('shell:openExternal', { url });
    expect(showLinkActionMenuMock).not.toHaveBeenCalled();
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
  });

  it('falls back to the external browser in a popped-out tab window where LinkActionMenu is not mounted', async () => {
    const previousPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    const url = 'https://claude.ai/oauth/authorize?code=tab-window';
    window.history.pushState({}, '', '/tab-window/tw-1');
    try {
      expect(
        await handleLink(url, {
          workspaceId: TEST_WORKSPACE_ID,
          event: new MouseEvent('mouseup', { clientX: 80, clientY: 60 }),
          showActionMenuForWebLinks: true,
        }),
      ).toBe(true);
    } finally {
      window.history.pushState({}, '', previousPath || '/');
    }

    expect(invokeIpcMock).toHaveBeenCalledExactlyOnceWith('shell:openExternal', { url });
    expect(showLinkActionMenuMock).not.toHaveBeenCalled();
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
  });
});

describe('openLinkInApp', () => {
  const url = 'https://github.com/acme/widgets/pull/7';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('enters the owning workspace before opening its browser panel', async () => {
    const order: string[] = [];
    gotoMock.mockImplementationOnce(async () => {
      order.push('goto');
    });
    openBrowserPanelMock.mockImplementationOnce(() => order.push('panel'));

    expect(await openLinkInApp(url, TEST_WORKSPACE_ID, { openInWorkspace: true })).toBe(true);

    expect(gotoMock).toHaveBeenCalledWith('/workspace/ws-1');
    expect(getPanelLayoutManagerMock).toHaveBeenCalledWith(TEST_WORKSPACE_ID);
    expect(openBrowserPanelMock).toHaveBeenCalledWith(url, undefined, undefined, undefined);
    expect(order).toEqual(['goto', 'panel']);
    expect(invokeIpcMock).not.toHaveBeenCalled();
  });

  it('opens the owning workspace tab once entering the workspace succeeds', async () => {
    expect(await openLinkInApp(url, TEST_WORKSPACE_ID, { openInWorkspace: true })).toBe(true);

    expect(gotoMock).toHaveBeenCalledWith('/workspace/ws-1');
    expect(reduxDispatchMock).toHaveBeenCalledWith(openWorkspaceTab(TEST_WORKSPACE_ID));
  });

  it('stays in the current workspace and opens beside the source panel', async () => {
    expect(
      await openLinkInApp(url, TEST_WORKSPACE_ID, {
        openInWorkspace: false,
        sourcePanelId: 'panel-chat',
      }),
    ).toBe(true);

    expect(gotoMock).not.toHaveBeenCalled();
    expect(openBrowserPanelMock).toHaveBeenCalledWith(url, undefined, 'panel-chat', undefined);
  });

  it('shows the link in the Assistant side panel it came from', async () => {
    expect(
      await openLinkInApp(url, CHIEF_WORKSPACE_ID, {
        openInWorkspace: false,
        assistantLayoutId: 'assistant-thread-1',
      }),
    ).toBe(true);

    expect(showAssistantContentMock).toHaveBeenCalledExactlyOnceWith(url, {
      layoutId: 'assistant-thread-1',
    });
    expect(gotoMock).not.toHaveBeenCalled();
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
    expect(invokeIpcMock).not.toHaveBeenCalled();
  });

  it('falls back to the external browser when the Assistant cannot show the link', async () => {
    showAssistantContentMock.mockResolvedValueOnce(false);

    expect(await openLinkInApp(url, CHIEF_WORKSPACE_ID)).toBe(true);

    expect(invokeIpcMock).toHaveBeenCalledExactlyOnceWith('shell:openExternal', { url });
    expect(openBrowserPanelMock).not.toHaveBeenCalled();
  });

  it('falls back to the external browser when the Assistant panel fails', async () => {
    showAssistantContentMock.mockRejectedValueOnce(new Error('chunk failed to load'));

    expect(await openLinkInApp(url, CHIEF_WORKSPACE_ID)).toBe(true);

    expect(invokeIpcMock).toHaveBeenCalledExactlyOnceWith('shell:openExternal', { url });
  });

  it('ignores the Home panel once it enters the workspace', async () => {
    expect(
      await openLinkInApp(url, TEST_WORKSPACE_ID, {
        openInWorkspace: true,
        sourcePanelId: 'home-panel',
      }),
    ).toBe(true);

    expect(gotoMock).toHaveBeenCalledWith('/workspace/ws-1');
    expect(openBrowserPanelMock).toHaveBeenCalledWith(url, undefined, undefined, undefined);
  });

  it('opens nothing when entering the workspace fails', async () => {
    gotoMock.mockRejectedValueOnce(new Error('route rejected'));

    expect(await openLinkInApp(url, TEST_WORKSPACE_ID, { openInWorkspace: true })).toBe(false);

    expect(openBrowserPanelMock).not.toHaveBeenCalled();
    expect(invokeIpcMock).not.toHaveBeenCalled();
  });
});

describe('Linear issue link handling', () => {
  const LINEAR_URL = 'https://linear.app/acme/issue/ENG-123/dark-mode-flicker';

  beforeEach(() => {
    vi.clearAllMocks();
    preferences.linearLinkDefaultAction = 'show-choices';
  });

  afterEach(() => {
    preferences.linearLinkDefaultAction = 'show-choices';
  });

  it('plain click on a Linear issue link shows LinkActionMenu with linearRef and does not load PR workspaces', async () => {
    const event = new MouseEvent('click', { clientX: 40, clientY: 80 });
    const result = await handleLink(LINEAR_URL, {
      workspaceId: TEST_WORKSPACE_ID,
      event,
      linearLinkDefaultAction: 'show-choices',
    });

    expect(result).toBe(true);
    expect(showLinkActionMenuMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: LINEAR_URL,
        gitHubRef: null,
        linearRef: { workspace: 'acme', identifier: 'ENG-123' },
        workspaceId: TEST_WORKSPACE_ID,
        x: 40,
        y: 80,
      }),
    );
  });

  it('supports open-in-browser, open-in-app, copy-link, and start-workspace default actions for Linear links', async () => {
    const event = new MouseEvent('click');

    expect(
      await handleLink(LINEAR_URL, {
        workspaceId: TEST_WORKSPACE_ID,
        event,
        linearLinkDefaultAction: 'open-in-browser',
      }),
    ).toBe(true);
    expect(invokeIpcMock).toHaveBeenCalledWith('shell:openExternal', { url: LINEAR_URL });

    vi.clearAllMocks();
    expect(
      await handleLink(LINEAR_URL, {
        workspaceId: TEST_WORKSPACE_ID,
        event,
        linearLinkDefaultAction: 'open-in-app',
      }),
    ).toBe(true);
    expect(openBrowserPanelMock).toHaveBeenCalledWith(LINEAR_URL, undefined, undefined, undefined);

    vi.clearAllMocks();
    expect(
      await handleLink(LINEAR_URL, {
        event,
        linearLinkDefaultAction: 'open-in-app',
      }),
    ).toBe(true);
    expect(invokeIpcMock).toHaveBeenCalledWith('shell:openExternal', { url: LINEAR_URL });

    vi.clearAllMocks();
    expect(
      await handleLink(LINEAR_URL, {
        event,
        linearLinkDefaultAction: 'copy-link',
      }),
    ).toBe(true);
    expect(writeTextToClipboardMock).toHaveBeenCalledWith(LINEAR_URL);

    vi.clearAllMocks();
    expect(
      await handleLink(LINEAR_URL, {
        event,
        linearLinkDefaultAction: 'start-workspace',
      }),
    ).toBe(true);
    expect(reduxDispatchMock).toHaveBeenCalledWith(
      setWorkspaceInitializerPendingLinearPrefill({
        workspace: 'acme',
        identifier: 'ENG-123',
        url: LINEAR_URL,
      }),
    );
    expect(reduxDispatchMock).toHaveBeenCalledWith(setShowCreateModal(true));
  });

  it('Cmd+Click on a Linear link bypasses the menu and opens in the app browser', async () => {
    const event = new MouseEvent('click', { clientX: 5, clientY: 5, metaKey: true, ctrlKey: true });
    const result = await handleLink(LINEAR_URL, { workspaceId: TEST_WORKSPACE_ID, event });

    expect(result).toBe(true);
    expect(showLinkActionMenuMock).not.toHaveBeenCalled();
    expect(openBrowserPanelMock).toHaveBeenCalledWith(LINEAR_URL, undefined, undefined, undefined);
  });

  it('respects Linear link choices on Home surfaces instead of overriding into Home browser', async () => {
    const container = document.createElement('div');
    container.dataset.assistantLayoutId = 'assistant-thread-1';
    const anchor = document.createElement('a');
    container.append(anchor);
    const event = new MouseEvent('click', { clientX: 100, clientY: 200 });
    Object.defineProperty(event, 'target', { value: anchor });

    expect(
      await handleLink(LINEAR_URL, {
        workspaceId: CHIEF_WORKSPACE_ID,
        event,
        linearLinkDefaultAction: 'show-choices',
      }),
    ).toBe(true);
    expect(showAssistantContentMock).not.toHaveBeenCalled();
    expect(showLinkActionMenuMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: LINEAR_URL,
        linearRef: { workspace: 'acme', identifier: 'ENG-123' },
        workspaceId: CHIEF_WORKSPACE_ID,
        assistantLayoutId: 'assistant-thread-1',
      }),
    );
  });

  it('honors saved linearLinkDefaultAction and right-click menu in terminals', async () => {
    const event = new MouseEvent('click', { clientX: 25, clientY: 35 });

    expect(
      await handleLink(LINEAR_URL, {
        workspaceId: TEST_WORKSPACE_ID,
        event,
        showActionMenuForWebLinks: true,
        linearLinkDefaultAction: 'copy-link',
      }),
    ).toBe(true);
    expect(writeTextToClipboardMock).toHaveBeenCalledWith(LINEAR_URL);

    vi.clearAllMocks();
    expect(
      await handleLink(LINEAR_URL, {
        workspaceId: TEST_WORKSPACE_ID,
        event,
        showActionMenuForWebLinks: true,
        showLinkChoices: true,
        linearLinkDefaultAction: 'copy-link',
      }),
    ).toBe(true);
    expect(showLinkActionMenuMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: LINEAR_URL,
        linearRef: { workspace: 'acme', identifier: 'ENG-123' },
      }),
    );
  });

  it('Linear issue link without an event falls back to the external browser', async () => {
    expect(await handleLink(LINEAR_URL, { workspaceId: TEST_WORKSPACE_ID })).toBe(true);
    expect(showLinkActionMenuMock).not.toHaveBeenCalled();
    expect(invokeIpcMock).toHaveBeenCalledWith('shell:openExternal', { url: LINEAR_URL });
  });

  it('does not treat Linear issue title slugs containing oauth/authorize as auth URLs', async () => {
    const oauthSlugUrl = 'https://linear.app/acme/issue/ENG-123/oauth-token-refresh';
    const event = new MouseEvent('click', { clientX: 30, clientY: 60 });

    expect(
      await handleLink(oauthSlugUrl, {
        workspaceId: TEST_WORKSPACE_ID,
        event,
        linearLinkDefaultAction: 'show-choices',
      }),
    ).toBe(true);
    expect(showLinkActionMenuMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: oauthSlugUrl,
        linearRef: { workspace: 'acme', identifier: 'ENG-123' },
      }),
    );
    expect(invokeIpcMock).not.toHaveBeenCalled();

    vi.clearAllMocks();
    const cmdEvent = new MouseEvent('click', {
      clientX: 5,
      clientY: 5,
      metaKey: true,
      ctrlKey: true,
    });
    expect(
      await handleLink(oauthSlugUrl, { workspaceId: TEST_WORKSPACE_ID, event: cmdEvent }),
    ).toBe(true);
    expect(openBrowserPanelMock).toHaveBeenCalledWith(
      oauthSlugUrl,
      undefined,
      undefined,
      undefined,
    );
  });

  it('ignores portaled hover-card action anchors in body-level link handlers', async () => {
    const cleanup = createGlobalLinkClickHandler(document.body, {
      workspaceId: TEST_WORKSPACE_ID,
    });
    const issueLink = document.createElement('a');
    issueLink.href = LINEAR_URL;
    const portalCard = document.createElement('div');
    portalCard.setAttribute('data-link-tooltip', '');
    const connectLink = document.createElement('a');
    connectLink.href = '/settings?tab=connections';
    const onConnectClick = vi.fn((event: MouseEvent) => {
      event.preventDefault();
    });
    connectLink.addEventListener('click', onConnectClick);
    portalCard.append(connectLink);
    document.body.append(issueLink, portalCard);

    try {
      issueLink.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      await vi.dynamicImportSettled();
      await Promise.resolve();
      expect(linkTooltipMocks.showLinkTooltip).toHaveBeenCalledTimes(1);
      expect(linkTooltipMocks.showLinkTooltip).toHaveBeenCalledWith(
        issueLink,
        LINEAR_URL,
        TEST_WORKSPACE_ID,
      );

      issueLink.dispatchEvent(
        new MouseEvent('mouseout', { bubbles: true, relatedTarget: connectLink }),
      );
      expect(linkTooltipMocks.scheduleHideLinkTooltip).toHaveBeenCalledTimes(1);

      connectLink.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      await Promise.resolve();
      expect(linkTooltipMocks.showLinkTooltip).toHaveBeenCalledTimes(1);

      connectLink.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      expect(onConnectClick).toHaveBeenCalledTimes(1);
      expect(invokeIpcMock).not.toHaveBeenCalled();
      expect(openBrowserPanelMock).not.toHaveBeenCalled();
      expect(showLinkActionMenuMock).not.toHaveBeenCalled();
    } finally {
      cleanup();
      issueLink.remove();
      portalCard.remove();
    }
  });
});
