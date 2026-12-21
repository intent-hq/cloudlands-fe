import { expect, test } from '../../test/ct-test';
import Preview from './home.preview.svelte';

const nativePlatform =
  process.platform === 'darwin'
    ? 'MacIntel'
    : process.platform === 'win32'
      ? 'Win32'
      : 'Linux x86_64';
const nativeModifier = process.platform === 'darwin' ? 'Meta' : 'Control';

test(`Home ${nativeModifier}-click toggles selection instead of opening, while normal clicks keep the preview`, async ({
  mount,
  page,
}, testInfo) => {
  // Match native mouse semantics: a platform override cannot turn macOS
  // Control-click into a Linux primary-modifier click.
  await page.addInitScript((value) => {
    Object.defineProperty(navigator, 'platform', { get: () => value });
  }, nativePlatform);
  await page.reload();
  await page.setViewportSize({ width: 1440, height: 900 });
  const component = await mount(Preview);
  const row = component.locator('[data-home-workspace="home-review"]');
  const before = await page.evaluate(() => window.__homeWorkspacePreview?.navigation());
  await row.click();
  await expect(component.locator('[data-home-detail]')).toBeVisible();
  expect(await page.evaluate(() => window.__homeWorkspacePreview?.navigation())).toEqual(before);
  // The primary-modifier click is multi-select: on the previewed row it deselects it.
  await row.click({ modifiers: [nativeModifier] });
  await expect(row.locator('..')).toHaveAttribute('aria-selected', 'false');
  await expect(component.locator('[data-home-detail]')).toHaveCount(0);
  await row.click({ modifiers: [nativeModifier] });
  await expect(row.locator('..')).toHaveAttribute('aria-selected', 'true');
  await expect(component.locator('[data-home-detail]')).toBeVisible();
  expect(await page.evaluate(() => window.__homeWorkspacePreview?.navigation())).toEqual(before);
  await testInfo.attach(`home-select-${nativeModifier}`, {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
});

for (const platform of ['MacIntel', 'Linux x86_64']) {
  const modifier = platform === 'MacIntel' ? 'Meta' : 'Control';

  test(`Home supports ${modifier}-Enter without selecting the preview`, async ({ mount, page }) => {
    await page.addInitScript((value) => {
      Object.defineProperty(navigator, 'platform', { get: () => value });
    }, platform);
    await page.reload();
    const component = await mount(Preview);
    const option = component.locator('[data-home-workspace="home-review"]').locator('..');
    await option.focus();
    await page.keyboard.press(`${modifier}+Enter`);
    await expect
      .poll(() => page.evaluate(() => window.__homeWorkspacePreview?.navigation().currentTabId))
      .toBe('home-review');
    await expect(component.locator('[data-home-detail]')).toHaveCount(0);
  });
}

test('Home menu controls keep their own actions and can open an archived workspace', async ({
  mount,
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const component = await mount(Preview);
  const row = component.locator('[data-home-workspace="home-review"]');
  const before = await page.evaluate(() => window.__homeWorkspacePreview?.navigation());
  const modifier = await page.evaluate(() =>
    navigator.platform.toUpperCase().includes('MAC') ? 'Meta' : 'Control',
  );
  await row
    .getByRole('button', { name: 'Workspace actions', exact: true })
    .click({ modifiers: [modifier] });
  expect(await page.evaluate(() => window.__homeWorkspacePreview?.navigation())).toEqual(before);
  await page.keyboard.press('Escape');
  await row.getByRole('button', { name: 'Workspace actions', exact: true }).focus();
  await page.keyboard.press(`${modifier}+Enter`);
  await expect(page.getByRole('menu')).toBeVisible();
  expect(await page.evaluate(() => window.__homeWorkspacePreview?.navigation())).toEqual(before);
  await page.getByRole('menuitem', { name: /^Pin/ }).click();
  await expect(component.locator('[data-home-group="pinned"]')).toBeVisible();
  await expect(component.locator('[data-home-detail]')).toHaveCount(0);
  await component.getByRole('button', { name: /^Archived/ }).click();
  const archived = component.locator('[data-home-workspace="home-archived"]');
  await archived.getByRole('button', { name: 'Workspace actions', exact: true }).click();
  await testInfo.attach('home-open-menu', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await page.getByRole('menuitem', { name: /^Open workspace/ }).click();
  await expect
    .poll(() => page.evaluate(() => window.__homeWorkspacePreview?.navigation().currentTabId))
    .toBe('home-archived');
});

test('Home title remains operable with a long title in a narrow preview', async ({
  mount,
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 900, height: 900 });
  const component = await mount(Preview);
  await component.locator('[data-home-workspace="home-ready"]').click();
  const open = component
    .locator('[data-home-detail]')
    .getByRole('button', { name: 'Open workspace' });
  await expect(open).toBeInViewport();
  await open.focus();
  await page.keyboard.press('Enter');
  await expect
    .poll(() => page.evaluate(() => window.__homeWorkspacePreview?.navigation().currentTabId))
    .toBe('home-ready');
  await testInfo.attach('home-long-title-open', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
});

test('Home board selects on modifier click and opens from the keyboard', async ({
  mount,
  page,
}) => {
  const component = await mount(Preview, { props: { scenario: 'board' } });
  const modifier = await page.evaluate(() =>
    navigator.platform.toUpperCase().includes('MAC') ? 'Meta' : 'Control',
  );
  const before = await page.evaluate(() => window.__homeWorkspacePreview?.navigation());
  const card = component.locator('[data-home-workspace="home-review"]');
  await card.click({ modifiers: [modifier] });
  await expect(card).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => window.__homeWorkspacePreview?.navigation())).toEqual(before);
  await card.click({ modifiers: [modifier] });
  await expect(card).toHaveAttribute('aria-pressed', 'false');
  await expect(component.locator('[data-home-detail]')).toHaveCount(0);
  await component.locator('[data-home-workspace="home-running"]').focus();
  await page.keyboard.press(`${modifier}+Enter`);
  await expect
    .poll(() => page.evaluate(() => window.__homeWorkspacePreview?.navigation().currentTabId))
    .toBe('home-running');
  await expect(component.locator('[data-home-detail]')).toHaveCount(0);
});

test('Home opens a list row on double-click and keeps it selected', async ({ mount, page }) => {
  const component = await mount(Preview);
  const row = component.locator('[data-home-workspace="home-review"]');
  await row.dblclick();
  await expect
    .poll(() => page.evaluate(() => window.__homeWorkspacePreview?.navigation().currentTabId))
    .toBe('home-review');
  await expect(row.locator('..')).toHaveAttribute('aria-selected', 'true');
  const tabs = await page.evaluate(() => window.__homeWorkspacePreview?.navigation().tabOrder);
  expect(tabs?.filter((id) => id === 'home-review')).toHaveLength(1);
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('');
});

test('Home double-click on an already selected row opens it without deselecting', async ({
  mount,
  page,
}) => {
  const component = await mount(Preview);
  const row = component.locator('[data-home-workspace="home-review"]');
  await row.click();
  await expect(row.locator('..')).toHaveAttribute('aria-selected', 'true');
  await row.dblclick();
  await expect
    .poll(() => page.evaluate(() => window.__homeWorkspacePreview?.navigation().currentTabId))
    .toBe('home-review');
  await expect(row.locator('..')).toHaveAttribute('aria-selected', 'true');
});

test('Home double-click on a row menu button does not open the workspace', async ({
  mount,
  page,
}) => {
  const component = await mount(Preview);
  const row = component.locator('[data-home-workspace="home-review"]');
  const menuButton = row.getByRole('button', { name: 'Workspace actions', exact: true });
  const before = await page.evaluate(() => window.__homeWorkspacePreview?.navigation());
  await menuButton.dblclick();
  // Double-clicking a menu trigger toggles it open then closed without opening the workspace.
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(row.locator('..')).toHaveAttribute('aria-selected', 'false');
  expect(await page.evaluate(() => window.__homeWorkspacePreview?.navigation())).toEqual(before);
  await menuButton.click();
  await expect(page.getByRole('menu')).toBeVisible();
  expect(await page.evaluate(() => window.__homeWorkspacePreview?.navigation())).toEqual(before);
});

test('Home Cmd/Ctrl double-click selects once and does not open the workspace', async ({
  mount,
  page,
}) => {
  const component = await mount(Preview);
  const modifier = await page.evaluate(() =>
    navigator.platform.toUpperCase().includes('MAC') ? 'Meta' : 'Control',
  );
  const before = await page.evaluate(() => window.__homeWorkspacePreview?.navigation());
  const row = component.locator('[data-home-workspace="home-review"]');
  await row.dblclick({ modifiers: [modifier] });
  await expect(row.locator('..')).toHaveAttribute('aria-selected', 'true');
  expect(await page.evaluate(() => window.__homeWorkspacePreview?.navigation())).toEqual(before);
});

test('Home board opens a card on double-click', async ({ mount, page }) => {
  const component = await mount(Preview, { props: { scenario: 'board' } });
  const card = component.locator('[data-home-workspace="home-review"]');
  await card.dblclick();
  await expect
    .poll(() => page.evaluate(() => window.__homeWorkspacePreview?.navigation().currentTabId))
    .toBe('home-review');
  await expect(card).toHaveAttribute('aria-pressed', 'true');
  const tabs = await page.evaluate(() => window.__homeWorkspacePreview?.navigation().tabOrder);
  expect(tabs?.filter((id) => id === 'home-review')).toHaveLength(1);
});

test('Home board double-click on an already selected card keeps it selected', async ({
  mount,
  page,
}) => {
  const component = await mount(Preview, { props: { scenario: 'board' } });
  const card = component.locator('[data-home-workspace="home-review"]');
  await card.click();
  await expect(card).toHaveAttribute('aria-pressed', 'true');
  await card.dblclick();
  await expect
    .poll(() => page.evaluate(() => window.__homeWorkspacePreview?.navigation().currentTabId))
    .toBe('home-review');
  await expect(card).toHaveAttribute('aria-pressed', 'true');
});

for (const scenario of ['list', 'board'] as const) {
  test(`Home ${scenario} preview replaces the list in a narrow window and Escape returns to it`, async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 900 });
    const component = await mount(Preview, {
      props: scenario === 'board' ? { scenario: 'board' } : {},
    });
    const target = component.locator('[data-home-workspace="home-review"]');
    const before = await page.evaluate(() => window.__homeWorkspacePreview?.navigation());
    await target.click();
    await expect(component.locator('[data-home-detail]')).toBeVisible();
    await expect(target).toBeHidden();
    expect(await page.evaluate(() => window.__homeWorkspacePreview?.navigation())).toEqual(before);
    await page.keyboard.press('Escape');
    await expect(target).toBeVisible();
  });
}
