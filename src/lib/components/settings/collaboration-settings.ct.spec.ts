import { test, expect } from '../../../test/ct-test';
import Preview from './collaboration-settings.preview.svelte';
import { m } from '$shared/paraglide/messages.js';

for (const state of ['member', 'unknown', 'disabled']) {
  test(`${state} cannot invite members from Collaboration settings`, async ({ mount, page }) => {
    await mount(Preview, {
      hooksConfig: { previewScene: { scene: 'collaboration-settings', state } },
    });
    await expect(page.getByRole('button', { name: 'Invite user', exact: true })).toHaveCount(0);
    await expect(
      page.getByRole('region', { name: m.settings_collaboration_sharing_title(), exact: true }),
    ).toHaveCount(0);
    if (state === 'member') {
      await expect(page.getByTestId('guest-sessions-instances')).toContainText('Studio host');
    }
  });
}

test('unlinked owner opens and cancels invitation using the keyboard without losing the page', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await mount(Preview, {
    hooksConfig: { previewScene: { scene: 'collaboration-settings', state: 'owner-empty' } },
  });
  const invite = page.getByRole('button', { name: 'Invite user', exact: true });
  const account = page.getByRole('textbox', { name: 'Account username' });
  await expect(account).toHaveCount(0);
  await invite.focus();
  await page.keyboard.press('Enter');
  await expect(account).toBeVisible();
  await expect(
    page.getByText('Access to all current and future workspaces', { exact: true }),
  ).toBeVisible();
  await expect(account).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(account).toHaveCount(0);
  await expect(invite).toBeFocused();
  await expect(page.getByTestId('guest-sessions-instances')).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(1);
});

test('host roster and joined host retain their own identities', async ({ mount, page }) => {
  await mount(Preview, {
    hooksConfig: {
      previewScene: { scene: 'collaboration-settings', state: 'owner-populated' },
    },
  });
  await expect(page.getByTestId('hosted-workspace-roster')).toContainText('Design system');
  await expect(page.getByTestId('hosted-workspace-roster')).toContainText('Jules Martin');
  await expect(page.getByTestId('guest-sessions-instances')).toContainText('taylor-work');
  await page.getByRole('button', { name: 'Actions for Design system', exact: true }).click();
  await expect(
    page.getByRole('menuitem', { name: 'Remove all guests', exact: true }),
  ).toBeVisible();
});

for (const width of [390, 1100]) {
  test(`separates real workspace sharing from joined instances at ${width}px`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await mount(Preview, {
      hooksConfig: {
        previewScene: { scene: 'collaboration-settings', state: 'mixed-sharing' },
      },
    });
    const users = page.getByRole('list', {
      name: m.collaboration_host_members_title(),
      exact: true,
    });
    await expect(users).toContainText('Casey Morgan');
    await expect(users.getByText('Online', { exact: true })).toBeVisible();
    await expect(users.getByText('Offline', { exact: true })).toBeVisible();
    await users
      .getByRole('listitem')
      .filter({ hasText: 'Invited' })
      .getByRole('button', { name: /^Actions for / })
      .click();
    await expect(page.getByRole('menuitem', { name: 'Copy link', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    const instances = page.getByRole('region', {
      name: m.collaboration_lists_joinedInstances_title(),
      exact: true,
    });
    await expect(instances.locator('[data-session-id]')).toHaveCount(1);
    await expect(instances).toContainText('Studio host');
    await expect(instances.getByTestId('guest-session-workspaces')).toHaveCount(0);
    await instances.getByRole('button', { name: /^Actions for / }).click();
    await expect(
      page.getByRole('menuitem', {
        name: m.collaboration_lists_leaveInstance_label(),
        exact: true,
      }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(page.getByText('Ordinary private work', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Pending workspace invitation', { exact: true })).toBeVisible();
    await expect(
      page.getByText(m.collaboration_lists_pending_label({ count: '1' }), { exact: true }),
    ).toBeVisible();
    await page
      .getByRole('button', { name: 'Actions for Pending workspace invitation', exact: true })
      .click();
    await expect(page.getByRole('menuitem', { name: 'Manage sharing', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByText('Guests 0/10', { exact: true })).toHaveCount(0);
    await expect(page.getByText('No items', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Direct shared project', { exact: true })).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBeLessThanOrEqual(1);
  });
}

test('machine name saves on Enter and resets when cleared on a narrow settings page', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await mount(Preview, {
    hooksConfig: { previewScene: { scene: 'collaboration-settings', state: 'owner-empty' } },
  });
  const input = page.getByRole('textbox', { name: 'Machine name', exact: true });
  await expect(input).toBeEnabled();
  await input.fill('  Design studio  ');
  await input.press('Enter');
  await expect(input).toHaveValue('Design studio');
  await input.fill('');
  await page.keyboard.press('Tab');
  await expect(input).not.toBeFocused();
  await expect(input).toHaveValue('');
  await expect(input).toHaveAttribute('placeholder', 'Studio');
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(1);
});
