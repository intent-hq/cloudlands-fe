import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '../../../test/ct-test';
import Harness from './LinkActionMenuHarness.svelte';

const PR_URL = 'https://github.com/intent-hq/cloudlands-fe/pull/5328';
const ISSUE_URL = 'https://github.com/intent-hq/cloudlands-fe/issues/42';
const LINEAR_URL = 'https://linear.app/acme/issue/ENG-123/remember-link-choice';
const TERMINAL_URL = 'https://example.com/docs/getting-started';

const artifactDir = resolve(process.cwd(), '.demo-artifacts/link-action-menu');

interface HarnessSnapshot {
  githubLinkDefaultAction: string;
  linearLinkDefaultAction: string;
  terminalLinkDefaultAction: string;
  external: Array<{ url: string }>;
  copied: string[];
  showCreateModal: boolean;
  pendingGitHubPrefill: {
    owner: string;
    repo: string;
    number: number;
    kind: 'issue' | 'pr';
    url: string;
  } | null;
  pendingLinearPrefill: {
    workspace?: string;
    identifier: string;
    url: string;
  } | null;
  browserUrls: string[];
  pathname: string;
}

async function snapshot(page: Page): Promise<HarnessSnapshot> {
  return await page.evaluate(() =>
    (
      window as unknown as {
        __linkActionMenuCt: { snapshot(): HarnessSnapshot };
      }
    ).__linkActionMenuCt.snapshot(),
  );
}

test('remembers chosen default for GitHub links and skips the menu on subsequent clicks', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
  await page.setViewportSize({ width: 520, height: 420 });
  const component = await mount(Harness);
  await expect(component).toHaveAttribute('data-ready', 'true');

  // Plain click opens menu with "Remember my choice" unchecked by default.
  await component.getByTestId('github-pr-link').click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: /open in original workspace/i })).toBeVisible();

  const rememberCheckbox = menu.getByRole('menuitemcheckbox', { name: /remember my choice/i });
  await expect(rememberCheckbox).toBeVisible();
  await expect(rememberCheckbox).toHaveAttribute('aria-checked', 'false');

  await mkdir(artifactDir, { recursive: true });
  await page.screenshot({ path: resolve(artifactDir, 'github-pr-light-unchecked.png') });

  // Clicking the checkbox checks it without closing the menu.
  await rememberCheckbox.click();
  await expect(menu).toBeVisible();
  await expect(rememberCheckbox).toHaveAttribute('aria-checked', 'true');
  await page.screenshot({ path: resolve(artifactDir, 'github-pr-light-checked.png') });

  // Choosing "Open in browser" runs the action and saves it as the GitHub default.
  await menu.getByRole('menuitem', { name: /open in browser/i }).click();
  await expect(menu).toBeHidden();
  await expect
    .poll(async () => (await snapshot(page)).githubLinkDefaultAction)
    .toBe('open-in-browser');
  await expect.poll(async () => (await snapshot(page)).external).toEqual([{ url: PR_URL }]);

  // Next plain click opens directly in browser with no menu.
  await component.getByTestId('github-issue-link').click();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect
    .poll(async () => (await snapshot(page)).external)
    .toEqual([{ url: PR_URL }, { url: ISSUE_URL }]);
});

test('remembers chosen default for Linear issue links', async ({ mount, page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await page.setViewportSize({ width: 520, height: 420 });
  const component = await mount(Harness);
  await expect(component).toHaveAttribute('data-ready', 'true');

  await component.getByTestId('linear-issue-link').click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();

  const rememberCheckbox = menu.getByRole('menuitemcheckbox', { name: /remember my choice/i });
  await expect(rememberCheckbox).toHaveAttribute('aria-checked', 'false');
  await rememberCheckbox.click();
  await expect(rememberCheckbox).toHaveAttribute('aria-checked', 'true');

  await mkdir(artifactDir, { recursive: true });
  await page.screenshot({ path: resolve(artifactDir, 'linear-dark-checked.png') });

  await menu.getByRole('menuitem', { name: /ENG-123/i }).click();
  await expect(menu).toBeHidden();
  await expect
    .poll(async () => (await snapshot(page)).linearLinkDefaultAction)
    .toBe('start-workspace');
  await expect.poll(async () => (await snapshot(page)).showCreateModal).toBe(true);
  await expect
    .poll(async () => (await snapshot(page)).pendingLinearPrefill)
    .toEqual({
      workspace: 'acme',
      identifier: 'ENG-123',
      url: LINEAR_URL,
    });
});

test('remembers chosen default for terminal web links on plain click and right-click override', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await page.setViewportSize({ width: 520, height: 420 });
  const component = await mount(Harness, {
    props: { terminalLinkDefaultAction: 'show-choices' },
  });
  await expect(component).toHaveAttribute('data-ready', 'true');

  // Plain click opens menu; remember "Copy link".
  await component.getByTestId('terminal-web-link').click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  const rememberCheckbox = menu.getByRole('menuitemcheckbox', { name: /remember my choice/i });
  await expect(rememberCheckbox).toHaveAttribute('aria-checked', 'false');

  await mkdir(artifactDir, { recursive: true });
  await page.screenshot({ path: resolve(artifactDir, 'terminal-dark-unchecked.png') });

  await rememberCheckbox.click();
  await expect(rememberCheckbox).toHaveAttribute('aria-checked', 'true');
  const darkCheckStroke = await rememberCheckbox
    .locator('[data-slot="menu-checkbox-box"] svg path')
    .evaluate((path) => getComputedStyle(path).stroke);
  expect(darkCheckStroke).not.toBe('rgb(215, 213, 211)');
  await page.screenshot({ path: resolve(artifactDir, 'terminal-dark-checked.png') });

  await menu.getByRole('menuitem', { name: /copy link/i }).click();
  await expect(menu).toBeHidden();
  await expect.poll(async () => (await snapshot(page)).terminalLinkDefaultAction).toBe('copy-link');
  await expect.poll(async () => (await snapshot(page)).copied).toEqual([TERMINAL_URL]);

  // Next plain click copies directly without opening the menu.
  await component.getByTestId('terminal-web-link').click();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect
    .poll(async () => (await snapshot(page)).copied)
    .toEqual([TERMINAL_URL, TERMINAL_URL]);

  // Right-click re-opens menu with checkbox reset to unchecked; user can switch default to Open in app.
  await component.getByTestId('terminal-web-link').click({ button: 'right' });
  await expect(menu).toBeVisible();
  const nextCheckbox = menu.getByRole('menuitemcheckbox', { name: /remember my choice/i });
  await expect(nextCheckbox).toHaveAttribute('aria-checked', 'false');
  await nextCheckbox.click();
  await menu.getByRole('menuitem', { name: /open in app/i }).click();
  await expect(menu).toBeHidden();
  await expect
    .poll(async () => (await snapshot(page)).terminalLinkDefaultAction)
    .toBe('open-in-app');
  await expect.poll(async () => (await snapshot(page)).browserUrls).toContain(TERMINAL_URL);
});

test('does not save when unchecked, on Escape, or on Open in original workspace, and supports keyboard toggling', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
  await page.setViewportSize({ width: 520, height: 420 });
  const component = await mount(Harness);
  await expect(component).toHaveAttribute('data-ready', 'true');

  // 1. Clicking an action without checking leaves default as show-choices.
  await component.getByTestId('github-issue-link').click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  await menu.getByRole('menuitem', { name: /copy link/i }).click();
  await expect(menu).toBeHidden();
  expect((await snapshot(page)).githubLinkDefaultAction).toBe('show-choices');

  // 2. Checking and dismissing with Escape leaves default unchanged and resets next opening.
  await component.getByTestId('github-issue-link').click();
  await expect(menu).toBeVisible();
  await menu.getByRole('menuitemcheckbox', { name: /remember my choice/i }).click();
  await expect(menu.getByRole('menuitemcheckbox', { name: /remember my choice/i })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  expect((await snapshot(page)).githubLinkDefaultAction).toBe('show-choices');

  // 3. Checking and choosing "Open in original workspace" navigates without changing default.
  await component.getByTestId('github-pr-link').click();
  await expect(menu).toBeVisible();
  const prCheckbox = menu.getByRole('menuitemcheckbox', { name: /remember my choice/i });
  await expect(prCheckbox).toHaveAttribute('aria-checked', 'false');
  await prCheckbox.click();
  await menu.getByRole('menuitem', { name: /open in original workspace/i }).click();
  await expect(menu).toBeHidden();
  await expect.poll(async () => (await snapshot(page)).pathname).toBe('/workspace/ws-origin-ct');
  expect((await snapshot(page)).githubLinkDefaultAction).toBe('show-choices');

  // 4. Keyboard flow: navigate with ArrowDown to the checkbox, toggle with Space, ArrowUp to Open in app, Enter.
  await component.getByTestId('github-issue-link').click();
  await expect(menu).toBeVisible();
  const checkbox = menu.getByRole('menuitemcheckbox', { name: /remember my choice/i });
  for (let step = 0; step < 4; step += 1) {
    await page.keyboard.press('ArrowDown');
  }
  await expect(checkbox).toBeFocused();
  await page.keyboard.press('Space');
  await expect(menu).toBeVisible();
  await expect(checkbox).toHaveAttribute('aria-checked', 'true');

  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  const openInApp = menu.getByRole('menuitem', { name: /open in app/i });
  await expect(openInApp).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(menu).toBeHidden();
  await expect.poll(async () => (await snapshot(page)).githubLinkDefaultAction).toBe('open-in-app');
  await expect.poll(async () => (await snapshot(page)).browserUrls).toContain(ISSUE_URL);
});
