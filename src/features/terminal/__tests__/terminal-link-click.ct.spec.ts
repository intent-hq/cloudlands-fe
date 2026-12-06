import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '../../../test/ct-test';
import { ROOT_WORKSPACE_ID } from '$shared/types/branded-ids';
import TerminalLinkClickHarness from './TerminalLinkClickHarness.svelte';

const PR_URL = 'https://github.com/intent-hq/cloudlands-fe/pull/5328';
const DAEMON_URL = 'http://daemon.localhost:5988/';
const LOCALHOST_URL = 'http://localhost:5173/';
const OAUTH_URL = 'https://claude.ai/oauth/authorize?code=test-token';

const TERMINAL_BUFFER = [
  `PR: ${PR_URL}`,
  `App: ${DAEMON_URL}`,
  `Auth: ${OAUTH_URL}`,
  `Local: ${LOCALHOST_URL}`,
].join('\r\n');

const artifactDir = resolve(process.cwd(), '.demo-artifacts/terminal-link-click');

interface HarnessSnapshot {
  external: Array<{ url: string }>;
  resolvedUrls: Array<{ url: string }>;
  layout: {
    focusedPanelId: string | null;
    panels: Record<
      string,
      {
        activeTabId: string | null;
        tabs: Array<{
          id: string;
          type: string;
          browserUrl?: string;
          browserRequestedUrl?: string;
        }>;
      }
    >;
  };
  pendingGitHubPrefill: {
    owner: string;
    repo: string;
    number: number;
    kind: 'issue' | 'pr';
    url: string;
  } | null;
  showCreateModal: boolean;
  pathname: string;
  openWorkspaceTabs: Record<string, boolean>;
  isTextareaFocused: boolean;
}

async function cellPoint(page: Page, row: number, col: number): Promise<{ x: number; y: number }> {
  return page.evaluate(
    ([r, c]) =>
      (
        window as unknown as {
          __terminalLinkClickTest: {
            cellPoint(row: number, col: number): { x: number; y: number };
          };
        }
      ).__terminalLinkClickTest.cellPoint(r, c),
    [row, col] as const,
  );
}

async function snapshot(page: Page): Promise<HarnessSnapshot> {
  return page.evaluate(() =>
    (
      window as unknown as {
        __terminalLinkClickTest: { snapshot(): HarnessSnapshot };
      }
    ).__terminalLinkClickTest.snapshot(),
  );
}

async function hoverTerminalLink(
  page: Page,
  row: number,
  col: number,
): Promise<{ x: number; y: number }> {
  const pt = await cellPoint(page, row, col);
  // Move in 2 steps so xterm's _lastBufferCell cache refreshes when returning from a portalled menu.
  await page.mouse.move(pt.x, pt.y, { steps: 2 });
  await expect(page.locator('.xterm-screen')).toHaveClass(/xterm-cursor-pointer/);
  return pt;
}

test('clicking a GitHub PR link in a workspace terminal opens LinkActionMenu with all actions and restores focus on Escape', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(TerminalLinkClickHarness, {
    props: { workspaceId: 'ws-terminal', panelId: 'panel-terminal', buffer: TERMINAL_BUFFER },
  });
  await expect(component).toHaveAttribute('data-ready', 'true');

  const pt = await hoverTerminalLink(page, 0, 12);
  await page.mouse.click(pt.x, pt.y);

  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /PR #5328/i })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /open in browser/i })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /open in app/i })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /copy link/i })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /open in original workspace/i })).toBeVisible();

  await mkdir(artifactDir, { recursive: true });
  await page.screenshot({ path: resolve(artifactDir, 'github-pr-menu.png') });

  // Escape dismisses the menu and restores focus to the terminal textarea.
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect.poll(async () => (await snapshot(page)).isTextareaFocused).toBe(true);
});

test('Open in app, Open in browser, Start new workspace, and Open in original workspace work from terminal LinkActionMenu', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(TerminalLinkClickHarness, {
    props: { workspaceId: 'ws-terminal', panelId: 'panel-terminal', buffer: TERMINAL_BUFFER },
  });
  await expect(component).toHaveAttribute('data-ready', 'true');

  // 1. Open in app
  let pt = await hoverTerminalLink(page, 0, 12);
  await page.mouse.click(pt.x, pt.y);
  await page.getByRole('menuitem', { name: /open in app/i }).click();
  await expect(page.getByRole('menu')).toBeHidden();
  await expect
    .poll(async () => {
      const snap = await snapshot(page);
      return Object.values(snap.layout.panels).some((panel) =>
        panel.tabs.some((tab) => tab.type === 'browser' && tab.browserUrl === PR_URL),
      );
    })
    .toBe(true);

  // 2. Open in browser
  pt = await hoverTerminalLink(page, 0, 14);
  await page.mouse.click(pt.x, pt.y);
  await page.getByRole('menuitem', { name: /open in browser/i }).click();
  await expect(page.getByRole('menu')).toBeHidden();
  await expect.poll(async () => (await snapshot(page)).external).toContainEqual({ url: PR_URL });

  // 3. Start new workspace
  pt = await hoverTerminalLink(page, 0, 16);
  await page.mouse.click(pt.x, pt.y);
  await page.getByRole('menuitem', { name: /PR #5328/i }).click();
  await expect(page.getByRole('menu')).toBeHidden();
  await expect
    .poll(async () => {
      const snap = await snapshot(page);
      return { show: snap.showCreateModal, prefill: snap.pendingGitHubPrefill };
    })
    .toEqual({
      show: true,
      prefill: {
        owner: 'intent-hq',
        repo: 'cloudlands-fe',
        number: 5328,
        kind: 'pr',
        url: PR_URL,
      },
    });

  // 4. Open in original workspace
  pt = await hoverTerminalLink(page, 0, 18);
  await page.mouse.click(pt.x, pt.y);
  await page.getByRole('menuitem', { name: /open in original workspace/i }).click();
  await expect(page.getByRole('menu')).toBeHidden();
  await expect.poll(async () => (await snapshot(page)).pathname).toBe('/workspace/ws-origin');
});

test('shows LinkActionMenu for OAuth, localhost, and daemon.localhost links and on right-click, and opens in app on Cmd/Ctrl+Click', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(TerminalLinkClickHarness, {
    props: { workspaceId: 'ws-terminal', panelId: 'panel-terminal', buffer: TERMINAL_BUFFER },
  });
  await expect(component).toHaveAttribute('data-ready', 'true');

  // Right-click on PR link opens LinkActionMenu without opening anything.
  const prPt = await hoverTerminalLink(page, 0, 12);
  // eslint-disable-next-line intent/no-unarmed-outside-click-in-ct -- no menu is open; this right-click opens LinkActionMenu
  await page.mouse.click(prPt.x, prPt.y, { button: 'right' });
  await expect(page.getByRole('menuitem', { name: /PR #5328/i })).toBeVisible();
  expect((await snapshot(page)).external).toHaveLength(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();

  // Plain click on an OAuth link opens LinkActionMenu with Open in browser, Open in app, Copy link.
  const authPt = await hoverTerminalLink(page, 2, 12);
  await page.mouse.click(authPt.x, authPt.y);
  await expect(page.getByRole('menu')).toBeVisible();
  await expect(page.getByRole('menuitem')).toHaveCount(3);
  await expect(page.getByRole('menuitem', { name: /open in browser/i })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /open in app/i })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /copy link/i })).toBeVisible();

  await mkdir(artifactDir, { recursive: true });
  await page.screenshot({ path: resolve(artifactDir, 'oauth-web-link-menu.png') });

  // Choosing Open in browser sends the OAuth URL to shell:openExternal.
  await page.getByRole('menuitem', { name: /open in browser/i }).click();
  await expect(page.getByRole('menu')).toBeHidden();
  await expect.poll(async () => (await snapshot(page)).external).toContainEqual({ url: OAUTH_URL });

  // Plain click on daemon.localhost opens LinkActionMenu; Open in app resolves into browser panel.
  const daemonPt = await hoverTerminalLink(page, 1, 12);
  await page.mouse.click(daemonPt.x, daemonPt.y);
  await page.getByRole('menuitem', { name: /open in app/i }).click();
  await expect(page.getByRole('menu')).toBeHidden();
  await expect
    .poll(async () => {
      const snap = await snapshot(page);
      return Object.values(snap.layout.panels).some((panel) =>
        panel.tabs.some(
          (tab) =>
            tab.type === 'browser' &&
            tab.browserUrl === 'http://127.0.0.1:5988/' &&
            tab.browserRequestedUrl === DAEMON_URL,
        ),
      );
    })
    .toBe(true);

  // Cmd/Ctrl+Click on bare localhost opens resolved/tunneled URL directly in workspace browser panel.
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  const localPt = await hoverTerminalLink(page, 3, 12);
  await page.keyboard.down(modifier);
  await page.mouse.click(localPt.x, localPt.y);
  await page.keyboard.up(modifier);
  await expect
    .poll(async () => {
      const snap = await snapshot(page);
      return Object.values(snap.layout.panels).some((panel) =>
        panel.tabs.some(
          (tab) =>
            tab.type === 'browser' &&
            tab.browserUrl === 'http://127.0.0.1:45173/' &&
            tab.browserRequestedUrl === LOCALHOST_URL,
        ),
      );
    })
    .toBe(true);

  // Cmd/Ctrl+Click on an OAuth URL opens it directly in the workspace browser panel.
  const authPt2 = await hoverTerminalLink(page, 2, 16);
  await page.keyboard.down(modifier);
  await page.mouse.click(authPt2.x, authPt2.y);
  await page.keyboard.up(modifier);
  await expect
    .poll(async () => {
      const snap = await snapshot(page);
      return Object.values(snap.layout.panels).some((panel) =>
        panel.tabs.some((tab) => tab.type === 'browser' && tab.browserUrl === OAUTH_URL),
      );
    })
    .toBe(true);
});

test('root terminal shows LinkActionMenu without Open in app for both GitHub and non-GitHub web links', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(TerminalLinkClickHarness, {
    props: { workspaceId: ROOT_WORKSPACE_ID, panelId: '', buffer: TERMINAL_BUFFER },
  });
  await expect(component).toHaveAttribute('data-ready', 'true');

  const pt = await hoverTerminalLink(page, 0, 12);
  // eslint-disable-next-line intent/no-unarmed-outside-click-in-ct -- no menu is open; this click opens LinkActionMenu
  await page.mouse.click(pt.x, pt.y);

  await expect(page.getByRole('menu')).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /PR #5328/i })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /open in browser/i })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /copy link/i })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /open in original workspace/i })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /open in app/i })).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();

  const authPt = await hoverTerminalLink(page, 2, 12);
  // eslint-disable-next-line intent/no-unarmed-outside-click-in-ct -- previous menu is hidden; this click opens LinkActionMenu
  await page.mouse.click(authPt.x, authPt.y);

  await expect(page.getByRole('menu')).toBeVisible();
  await expect(page.getByRole('menuitem')).toHaveCount(2);
  await expect(page.getByRole('menuitem', { name: /open in browser/i })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /copy link/i })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /open in app/i })).toHaveCount(0);
});

test('terminal link default action runs on plain click; right-click and Cmd/Ctrl+Click show LinkActionMenu', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(TerminalLinkClickHarness, {
    props: {
      workspaceId: 'ws-terminal',
      panelId: 'panel-terminal',
      buffer: TERMINAL_BUFFER,
      terminalLinkDefaultAction: 'open-in-browser',
    },
  });
  await expect(component).toHaveAttribute('data-ready', 'true');

  // Plain click opens the PR in the system browser with no menu.
  let pt = await hoverTerminalLink(page, 0, 12);
  // eslint-disable-next-line intent/no-unarmed-outside-click-in-ct -- no menu is open; asserting plain click skips the menu
  await page.mouse.click(pt.x, pt.y);
  await expect.poll(async () => (await snapshot(page)).external).toContainEqual({ url: PR_URL });
  await expect(page.getByRole('menu')).toHaveCount(0);

  // daemon.localhost resolves only in the app, so "Open in browser" opens it in the browser panel.
  pt = await hoverTerminalLink(page, 1, 12);
  // eslint-disable-next-line intent/no-unarmed-outside-click-in-ct -- no menu is open; asserting plain click skips the menu
  await page.mouse.click(pt.x, pt.y);
  await expect
    .poll(async () => {
      const snap = await snapshot(page);
      return Object.values(snap.layout.panels).some((panel) =>
        panel.tabs.some((tab) => tab.type === 'browser' && tab.browserRequestedUrl === DAEMON_URL),
      );
    })
    .toBe(true);
  await expect(page.getByRole('menu')).toHaveCount(0);

  // Cmd/Ctrl+Click shows every choice.
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  pt = await hoverTerminalLink(page, 0, 14);
  await page.keyboard.down(modifier);
  await page.mouse.click(pt.x, pt.y);
  await page.keyboard.up(modifier);
  await expect(page.getByRole('menuitem', { name: /open in app/i })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();

  // Right-click shows every choice.
  pt = await hoverTerminalLink(page, 2, 12);
  await page.mouse.click(pt.x, pt.y, { button: 'right' });
  await expect(page.getByRole('menuitem', { name: /open in browser/i })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /copy link/i })).toBeVisible();
  await mkdir(artifactDir, { recursive: true });
  await page.screenshot({ path: resolve(artifactDir, 'right-click-menu-with-default.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();
  expect((await snapshot(page)).external).toEqual([{ url: PR_URL }]);
});
