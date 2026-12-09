import { promises as fs } from 'node:fs';
import { expect, test } from '../../../../../test/ct-test';
import ContextRowsPreview from '../context-rows.preview.svelte';

test('note context menu supports keyboard invocation, Escape return and exact-target opening', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(ContextRowsPreview);
  const row = component.locator('[data-note-id="context-reference"] [data-slot="list-item"]');
  await row.focus();
  await row.press('Shift+F10');
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(row).toBeFocused();
  await row.press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Open', exact: true }).click();
  await expect(component.getByTestId('opened-note')).toHaveText('context-reference');
  await expect(menu).toHaveCount(0);
});

test('unread indicators remain inside clipped rows and disappear when notes are opened', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(ContextRowsPreview);
  await component
    .locator('[data-note-id="context-plan"]')
    .getByRole('button', { name: 'Expand', exact: true })
    .click();
  for (const id of ['context-plan', 'context-task', 'context-reference']) {
    const row = component.locator(`[data-note-id="${id}"]`);
    const indicator = row.locator('[title="Has unread changes"]');
    await expect(indicator).toBeVisible();
    const bounds = await indicator.evaluate((node) => {
      const badge = node.getBoundingClientRect();
      const list = node.closest('[data-slot="list-container"]')!.getBoundingClientRect();
      const row = node.closest('[data-note-id]')!.getBoundingClientRect();
      return {
        left: badge.left - list.left,
        top: badge.top - row.top,
        right: row.right - badge.right,
        bottom: row.bottom - badge.bottom,
      };
    });
    expect(bounds.left).toBeGreaterThanOrEqual(0);
    expect(bounds.top).toBeGreaterThanOrEqual(0);
    expect(bounds.right).toBeGreaterThanOrEqual(0);
    expect(bounds.bottom).toBeGreaterThanOrEqual(0);
    const button = row.locator('[data-slot="list-item"]');
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(component.getByTestId('opened-note')).toHaveText(id);
    await expect(indicator).toHaveCount(0);
  }
});

test('expanding skills groups global and provider skills into submenus', async ({
  mount,
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(ContextRowsPreview);
  const skills = component.getByTestId('context-skills');
  await skills.getByRole('button', { name: /Skills/ }).click();
  await expect(skills.getByRole('button', { name: 'docx', exact: true })).toHaveCount(0);
  await testInfo.attach('skills-collapsed-subgroups', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
  await skills.getByRole('button', { name: /Global/ }).click();
  await skills.getByRole('button', { name: /Provider/ }).click();
  await expect(skills.locator('[data-skill-group="global"]')).not.toContainText('intent-app');
  for (const name of ['docx', 'intent-app']) {
    await expect(
      skills.locator('[data-skill-group="provider"]').getByRole('button', { name, exact: true }),
    ).toBeVisible();
  }
  await expect(skills.getByRole('button', { name: 'Interface craft', exact: true })).toBeVisible();
  for (const name of [/^Project conventions$/, /^Global/, /^Provider/]) {
    const button = skills.getByRole('button', { name });
    await expect(button).toBeVisible();
    const glyph = await button.locator('svg').first().boundingBox();
    expect(glyph).not.toBeNull();
    const buttonBox = (await button.boundingBox())!;
    expect(glyph!.x).toBeGreaterThanOrEqual(buttonBox.x);
    expect(glyph!.x + glyph!.width).toBeLessThanOrEqual(buttonBox.x + buttonBox.width);
  }
  await testInfo.attach('skills-expanded-subgroups', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
  await skills.getByRole('button', { name: /Skills/ }).focus();
  await page.keyboard.press('Enter');
  await expect(skills.getByRole('button', { name: 'Interface craft', exact: true })).toHaveCount(0);
});

test('Spec and notes start collapsed and disclosure preserves note opening and workspace choices', async ({
  mount,
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(ContextRowsPreview, { props: { hierarchy: true } });
  const spec = component.locator('[data-note-id="spec"]');
  const expand = spec.getByRole('button', { name: 'Expand', exact: true });
  await expect(expand).toBeVisible();
  await expect(expand).toHaveAttribute('aria-expanded', 'false');
  await expect(component.locator('[data-note-id="spec-task-0"]')).toHaveCount(0);
  await expect(component.locator('[data-note-id="context-task"]')).toHaveCount(0);
  await expand.focus();
  await page.keyboard.press('Enter');
  await expect(component.locator('[data-note-id="spec-task-0"]')).toBeVisible();
  await expect(component.getByTestId('opened-note')).toHaveText('');
  await spec.locator('[data-slot="list-item"]').click();
  await expect(component.getByTestId('opened-note')).toHaveText('spec');
  await expect(spec.getByRole('button', { name: 'Collapse', exact: true })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  await component.update({ props: { hierarchy: true, workspaceId: 'context-other-workspace' } });
  await expect(component.locator('[data-note-id="spec-task-0"]')).toHaveCount(0);
  await component.update({ props: { hierarchy: true, workspaceId: 'context-rows-preview' } });
  await expect(component.locator('[data-note-id="spec-task-0"]')).toBeVisible();
  await spec.getByRole('button', { name: 'Collapse', exact: true }).click();
  await expect(component.locator('[data-note-id="spec-task-0"]')).toHaveCount(0);
  await testInfo.attach('context-default-disclosures', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('Context sidebar downloads Spec and Note as .md files from the context menu', async ({
  mount,
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(ContextRowsPreview, { props: { hierarchy: true } });

  const specRow = component.locator('[data-note-id="spec"] [data-slot="list-item"]');
  await specRow.focus();
  await specRow.press('Shift+F10');
  const specMenu = page.getByRole('menu');
  await expect(specMenu).toBeVisible();
  await testInfo.attach('context-spec-download-menu', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  const [specDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('menuitem', { name: 'Download as Markdown', exact: true }).click(),
  ]);
  expect(specDownload.suggestedFilename()).toBe('Spec.md');
  const specPath = await specDownload.path();
  expect(specPath).not.toBeNull();
  const specBody = await fs.readFile(specPath!, 'utf-8');
  expect(specBody).toContain('Implementation task 1');

  const planRow = component.locator('[data-note-id="context-plan"] [data-slot="list-item"]');
  await planRow.focus();
  await planRow.press('Shift+F10');
  const [planDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('menuitem', { name: 'Download as Markdown', exact: true }).click(),
  ]);
  expect(planDownload.suggestedFilename()).toBe('Implementation plan.md');
  const planPath = await planDownload.path();
  expect(planPath).not.toBeNull();
  const planBody = await fs.readFile(planPath!, 'utf-8');
  expect(planBody).toContain('Verify keyboard navigation');
});
