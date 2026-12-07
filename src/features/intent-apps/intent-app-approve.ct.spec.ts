/**
 * M3 install approval and window chrome (`docs/protocol/methods/apps.md` →
 * "Install approval dialog (host contract)"): the user narrows scopes, picks a
 * folder for `$USER_PICK`, must acknowledge critical access before Approve
 * works, and the host-owned window chrome revokes and closes in one click.
 *
 * Set INTENT_APPS_EVIDENCE_DIR to save screenshots.
 */
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '../../test/ct-test';
import Harness from './__tests__/IntentAppApproveHarness.svelte';
import Preview from './intent-apps-settings.preview.svelte';
import { appChromePageHtml, type AppChromeState } from './main/app-chrome-page';

async function capture(page: Page, name: string): Promise<void> {
  const dir = process.env.INTENT_APPS_EVIDENCE_DIR;
  if (!dir) return;
  await mkdir(resolve(dir), { recursive: true });
  await page.screenshot({ path: resolve(dir, `${name}.png`) });
}

type Recorded = Array<{ type: string; payload: unknown }>;

async function approveRequest(page: Page): Promise<Record<string, unknown>> {
  const recorded = await page.evaluate(
    () => (window as unknown as { __intentAppsDispatched: Recorded }).__intentAppsDispatched,
  );
  const approve = recorded.filter((action) => action.type === 'intentApps/approveRequested');
  expect(approve).toHaveLength(1);
  return (approve[0].payload as [Record<string, unknown>])[0];
}

test.describe('install approval dialog', () => {
  test('narrowing scopes leaves the declined items out of the approval', async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 1000 });
    await mount(Harness, { props: { scene: 'scoped' } });
    const dialog = page.getByRole('dialog');
    await expect(dialog.locator('[data-intent-app-tier="scoped"]')).toBeVisible();
    await expect(dialog.locator('[data-intent-app-tier="critical"]')).toHaveCount(0);
    await expect(dialog.locator('[data-intent-app-unverified]')).toBeVisible();

    await dialog.getByRole('checkbox', { name: 'https://*.example.org' }).click();
    await dialog.getByRole('checkbox', { name: /Read the clipboard/ }).click();
    // $USER_PICK: the native picker (answered by the harness) adds the folder.
    await dialog.locator('[data-intent-app-choose-folder="write"]').click();
    await expect(dialog.locator('[data-intent-app-picked="/Users/me/Articles"]')).toBeVisible();
    await capture(page, 'approve-scoped-narrowed');

    // No critical flag: no acknowledgement and Approve works at once.
    await expect(dialog.locator('[data-intent-app-risk-ack]')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Approve' }).click();
    const request = await approveRequest(page);
    expect(request).toEqual({
      appId: 'feed-reader',
      bundleHash: 'sha256:2b3c',
      level: 3,
      features: ['notifications', 'network', 'fsWrite'],
      grantedScopes: {
        network: { origins: ['https://feeds.example.com'], methods: ['GET', 'HEAD'] },
        fs: { write: ['/Users/me/Articles'] },
      },
    });
  });

  test('workspaceRead appears as a standard-tier toggle with no risk friction', async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 800 });
    await mount(Harness, { props: { scene: 'workspaceRead' } });
    const dialog = page.getByRole('dialog');
    await expect(dialog.locator('[data-intent-app-tier="standard"]')).toBeVisible();
    await expect(dialog.locator('[data-intent-app-tier="scoped"]')).toHaveCount(0);
    await expect(dialog.locator('[data-intent-app-tier="critical"]')).toHaveCount(0);
    await expect(dialog.locator('[data-intent-app-risk-ack]')).toHaveCount(0);
    await expect(
      dialog.getByRole('checkbox', { name: 'Read your workspaces list and metadata' }),
    ).toBeChecked();

    await dialog.getByRole('checkbox', { name: 'Show notifications' }).click();
    await dialog.getByRole('button', { name: 'Approve' }).click();
    const request = await approveRequest(page);
    expect(request).toEqual({
      appId: 'workspace-glance',
      bundleHash: 'sha256:9d8e',
      level: 2,
      features: ['workspaceRead'],
    });
  });

  test('critical access needs the risk acknowledgement before Approve', async ({ mount, page }) => {
    await page.setViewportSize({ width: 900, height: 1200 });
    await mount(Harness, { props: { scene: 'critical' } });
    const dialog = page.getByRole('dialog');
    const approve = dialog.getByRole('button', { name: 'Approve' });
    await expect(dialog.locator('[data-intent-app-tier="critical"]')).toBeVisible();
    await expect(dialog.locator('[data-intent-app-flags] [data-flag]')).toHaveText([
      'Can run any command',
      'Can run commands in any folder',
      'Can run shell scripts',
      'Can change files in your whole home folder or more',
      'Can reach any website',
    ]);
    // Ask before each command defaults on for unrestricted exec.
    await expect(dialog.getByRole('checkbox', { name: 'Ask before each command' })).toBeChecked();
    await expect(approve).toBeDisabled();
    await capture(page, 'approve-critical-friction');

    await dialog.getByRole('checkbox', { name: /I understand the risks/ }).click();
    await expect(approve).toBeEnabled();
    await capture(page, 'approve-critical-acknowledged');
    await approve.click();
    const request = await approveRequest(page);
    expect(request).toMatchObject({
      appId: 'repo-tools',
      level: 3,
      features: ['network', 'exec', 'fsRead', 'fsWrite', 'secrets'],
      executionPolicy: { exec: 'prompt-each-time' },
      riskAcknowledged: true,
      grantedScopes: {
        exec: { commands: ['git', '*'], allowShell: true, cwdMode: 'any' },
        fs: { read: ['~/Notes'], write: ['~/'] },
      },
    });
  });

  test('narrowing away every critical item removes the friction', async ({ mount, page }) => {
    await page.setViewportSize({ width: 900, height: 1200 });
    await mount(Harness, { props: { scene: 'critical' } });
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('checkbox', { name: 'Any website' }).click();
    await dialog.getByRole('checkbox', { name: 'Run these commands' }).click();
    await dialog.getByRole('checkbox', { name: 'Change files in these folders' }).click();
    await expect(dialog.locator('[data-intent-app-flags]')).toHaveCount(0);
    await expect(dialog.locator('[data-intent-app-risk-ack]')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Approve' }).click();
    const request = await approveRequest(page);
    expect(request).toEqual({
      appId: 'repo-tools',
      bundleHash: expect.stringMatching(/^sha256:/),
      level: 3,
      features: ['network', 'fsRead', 'secrets'],
      grantedScopes: {
        network: { origins: ['https://api.github.com'], methods: ['GET', 'POST'] },
        fs: { read: ['~/Notes'] },
        secrets: { names: ['GITHUB_TOKEN'] },
      },
    });
  });

  test('a flag only the daemon sees (dry run) still needs the acknowledgement', async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 1000 });
    // The picked folder is a sensitive path on the daemon host; only intentd knows.
    await mount(Harness, {
      props: { scene: 'scoped', pickedFolder: '/data/keys', daemonFlags: ['fs-sensitive'] },
    });
    const dialog = page.getByRole('dialog');
    await dialog.locator('[data-intent-app-choose-folder="write"]').click();
    await expect(
      dialog.locator('[data-intent-app-flags] [data-flag="fs-sensitive"]'),
    ).toBeVisible();
    const approve = dialog.getByRole('button', { name: 'Approve' });
    await expect(approve).toBeDisabled();
    await dialog.getByRole('checkbox', { name: /I understand the risks/ }).click();
    await expect(approve).toBeEnabled();
    // The dry run went with the proposed grant.
    const recorded = await page.evaluate(
      () => (window as unknown as { __intentAppsDispatched: Recorded }).__intentAppsDispatched,
    );
    const previews = recorded.filter((a) => a.type === 'intentApps/riskPreviewRequested');
    expect((previews.at(-1)?.payload as [string, Record<string, unknown>])[1]).toMatchObject({
      appId: 'feed-reader',
      grantedScopes: { fs: { write: ['/data/keys'] } },
    });
  });

  test('another machine: no folder picker; ~ entries are sent as written', async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 1200 });
    await mount(Harness, { props: { scene: 'remote' } });
    const dialog = page.getByRole('dialog');
    await expect(dialog.locator('[data-intent-app-choose-folder]')).toHaveCount(0);
    await expect(dialog.getByRole('checkbox', { name: /~\/Notes/ })).toBeChecked();
    await expect(
      dialog.getByText('You can choose folders only for apps on this computer.'),
    ).toHaveCount(1);
    await capture(page, 'approve-remote');
  });
});

/** The chrome page with a stub of its preload API that records each action. */
function chromePageWithStub(): string {
  const stub = `<script>
    window.__chromeActions = [];
    window.__pushChromeState = null;
    window.intentAppChrome = {
      invoke: (action, payload) => { window.__chromeActions.push({ action, payload }); return Promise.resolve({ ok: true }); },
      onState: (listener) => { window.__pushChromeState = listener; },
    };
  </script>`;
  return appChromePageHtml().replace('<script>', `${stub}<script>`);
}

const labels: AppChromeState['labels'] = {
  pillLabel: 'Granted access',
  revokeAndClose: 'Revoke & Close',
  revoking: 'Revoking…',
  revokeConfirmHeading: 'Revoke permissions and close?',
  revokeConfirmDetail:
    'This revokes the app’s approval, clears its saved secrets, and closes the window. You will need to approve the app again to reopen it.',
  promptHeading: 'This app asks to run a command',
  secretHeading: 'This app asks for a secret',
  secretReason: 'Reason:',
  secretPlaceholder: 'Secret value',
  secretSubmit: 'Save secret',
  secretDismiss: 'Not now',
  confirmHeading: 'Give this app access to this folder?',
  confirmAllow: 'Give access',
  confirmCancel: 'Cancel',
};

function chromeState(overrides: Partial<AppChromeState> = {}): AppChromeState {
  return {
    appName: 'Repo Tools',
    classes: ['NET', 'CLI', 'FS'],
    labels,
    revokeConfirm: false,
    confirm: null,
    prompt: null,
    secret: null,
    busy: false,
    error: null,
    notice: null,
    ...overrides,
  };
}

async function pushState(page: Page, state: AppChromeState): Promise<void> {
  await page.evaluate((next) => {
    (window as unknown as { __pushChromeState: (s: unknown) => void }).__pushChromeState(next);
  }, state);
}

const actions = (page: Page) =>
  page.evaluate(() => (window as unknown as { __chromeActions: unknown[] }).__chromeActions);

test.describe('level 3 window chrome (host-owned)', () => {
  test('shows the permission pill and confirms before revoking and closing', async ({ page }) => {
    await page.setViewportSize({ width: 720, height: 360 });
    await page.setContent(chromePageWithStub());
    await pushState(page, chromeState());
    await expect(page.locator('[data-intent-app-permission-pill] .class')).toHaveText([
      'NET',
      'CLI',
      'FS',
    ]);
    await capture(page, 'chrome-pill');
    await page.locator('[data-intent-app-revoke-close]').click();
    expect(await actions(page)).toEqual([{ action: 'request-revoke-and-close' }]);

    await pushState(page, chromeState({ revokeConfirm: true }));
    await expect(page.locator('[data-revoke-confirm-detail]')).toBeVisible();
    await page.locator('[data-revoke-cancel]').click();
    expect(await actions(page)).toEqual([
      { action: 'request-revoke-and-close' },
      { action: 'cancel-revoke-and-close' },
    ]);

    await page.locator('[data-revoke-confirm]').click();
    expect(await actions(page)).toEqual([
      { action: 'request-revoke-and-close' },
      { action: 'cancel-revoke-and-close' },
      { action: 'revoke-and-close' },
    ]);

    await pushState(
      page,
      chromeState({
        revokeConfirm: true,
        busy: true,
        secret: { requestId: 'sec_1', name: 'API_KEY', reason: null },
      }),
    );
    await expect(page.locator('[data-revoke-cancel]')).toBeDisabled();
    await expect(page.locator('[data-revoke-confirm]')).toBeDisabled();
    await expect(page.locator('[data-revoke-confirm]')).toHaveText('Revoking…');
    await page.keyboard.press('Escape');
    expect(await actions(page)).toEqual([
      { action: 'request-revoke-and-close' },
      { action: 'cancel-revoke-and-close' },
      { action: 'revoke-and-close' },
    ]);
  });

  test('answers an exec prompt and provides a secret from host-owned UI', async ({ page }) => {
    await page.setViewportSize({ width: 720, height: 480 });
    await page.setContent(chromePageWithStub());
    await pushState(
      page,
      chromeState({
        prompt: {
          requestId: 'aperm_1',
          appId: 'repo-tools',
          sessionId: 'as_1',
          title: 'Run command',
          description: 'git status --short (cwd /Users/me/src/app)',
          options: [
            {
              id: 'allow_once',
              label: 'Allow',
              description: null,
              destructive: false,
              kind: 'allow_once',
            },
            {
              id: 'reject_once',
              label: 'Deny',
              description: null,
              destructive: true,
              kind: 'reject_once',
            },
          ],
          agentName: null,
          riskLevel: 'high',
          timestamp: 1,
        },
      }),
    );
    await expect(page.locator('[data-prompt-description]')).toHaveText(
      'git status --short (cwd /Users/me/src/app)',
    );
    await capture(page, 'chrome-exec-prompt');
    await page.getByRole('button', { name: 'Allow' }).click();
    await pushState(
      page,
      chromeState({ secret: { requestId: 'sr_1', name: 'GITHUB_TOKEN', reason: 'Sync issues' } }),
    );
    const input = page.locator('#secret-value');
    await expect(input).toHaveAttribute('type', 'password');
    await input.fill('ghp_example');
    await capture(page, 'chrome-secret-input');
    await page.getByRole('button', { name: 'Save secret' }).click();
    await expect(input).toHaveValue('');
    // Main reports where the value is kept in the strip.
    await pushState(
      page,
      chromeState({ notice: 'GITHUB_TOKEN: saved in the system credential store' }),
    );
    await expect(page.locator('[data-intent-app-chrome-notice]')).toHaveText(
      'GITHUB_TOKEN: saved in the system credential store',
    );
    await capture(page, 'chrome-secret-saved');
    expect(await actions(page)).toEqual([
      { action: 'respond-permission', payload: { requestId: 'aperm_1', optionId: 'allow_once' } },
      { action: 'provide-secret', payload: { requestId: 'sr_1', value: 'ghp_example' } },
    ]);
  });

  test('asks before a risky folder grant, in host-owned UI', async ({ page }) => {
    await page.setViewportSize({ width: 720, height: 480 });
    await page.setContent(chromePageWithStub());
    const confirm = {
      requestId: 'grant-1',
      path: '/Users/me/.ssh',
      detail: 'The app can read the files in this folder.',
      flags: ['Can reach keys and credentials, such as ~/.ssh'],
    };
    await pushState(page, chromeState({ confirm }));
    await expect(page.locator('[data-confirm-path]')).toHaveText('/Users/me/.ssh');
    await expect(page.locator('[data-confirm-flag]')).toHaveText([confirm.flags[0]]);
    // Cancel has the focus: Enter never gives access by accident.
    await expect(page.locator('[data-confirm-cancel]')).toBeFocused();
    await capture(page, 'chrome-grant-confirm');
    await page.getByRole('button', { name: 'Give access' }).click();
    await pushState(page, chromeState({ confirm: { ...confirm, requestId: 'grant-2' } }));
    await page.keyboard.press('Escape');
    expect(await actions(page)).toEqual([
      { action: 'confirm-grant', payload: { requestId: 'grant-1', accept: true } },
      { action: 'confirm-grant', payload: { requestId: 'grant-2', accept: false } },
    ]);
  });

  test('renders daemon text as text, never as markup', async ({ page }) => {
    await page.setContent(chromePageWithStub());
    await pushState(page, chromeState({ appName: '<img src=x onerror="window.__xss=1">' }));
    await expect(page.locator('#title')).toHaveText('<img src=x onerror="window.__xss=1">');
    expect(
      await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
    ).toBeUndefined();
  });
});

test.describe('app library (sandbox preview states)', () => {
  const mountState = (mount: Parameters<Parameters<typeof test>[2]>[0]['mount'], state: string) =>
    mount(Preview, { hooksConfig: { previewScene: { scene: 'intent-apps-settings', state } } });

  test('an agent install shows a pending badge and Review & Approve, without a dialog', async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await mountState(mount, 'library-pending');
    await expect(page.locator('[data-intent-app-pending-badge]').first()).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Review & Approve' }).first()).toBeVisible();
    await capture(page, 'library-pending');
    await page.getByRole('button', { name: 'Review & Approve' }).first().click();
    await expect(
      page.getByRole('dialog').locator('[data-intent-app-tier="critical"]'),
    ).toBeVisible();
  });

  test('a privileged package install asks to Approve & Install after the risk check', async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 1200 });
    await mountState(mount, 'install-privileged');
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('From a package')).toBeVisible();
    const submit = dialog.getByRole('button', { name: 'Approve & Install' });
    await expect(submit).toBeDisabled();
    await dialog.getByRole('checkbox', { name: /I understand the risks/ }).click();
    await expect(submit).toBeEnabled();
    await capture(page, 'install-privileged');
  });

  test('the audit log lists the entries of an app, newest first', async ({ mount, page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await mountState(mount, 'audit');
    const audit = page.locator('[data-intent-app-audit]');
    await expect(audit.locator('[data-intent-app-audit-entry]')).toHaveCount(4);
    await expect(audit.locator('[data-intent-app-audit-entry="aud_3"]')).toContainText(
      'scope-denied',
    );
    await expect(audit.getByRole('button', { name: 'Load more' })).toBeVisible();
    await capture(page, 'audit-log');
  });

  test('the critical review fits a narrow window', async ({ mount, page }) => {
    await page.setViewportSize({ width: 390, height: 760 });
    await mountState(mount, 'approve-critical');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    await capture(page, 'approve-critical-narrow');
  });
});
