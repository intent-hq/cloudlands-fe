import { expect, test } from '../../../../../test/ct-test';
import type { Locator, Page } from '@playwright/test';
import IntentOsBrowserTabHost from './mocks/IntentOsBrowserTabHost.svelte';

const TAB_ID = 'intent-os-browser-tab';
const WORKSPACE_ID = 'intent-os-browser-workspace';
const LAYOUT_ID = 'intent-os-browser-layout';

/**
 * On Intent OS the preload exposes `window.electronAPI` before any renderer
 * module runs, so the browser pages mode waits for the Labs read. Reproduce
 * that; the host swaps in the routed mock bridge (with `intentOs`) before its
 * sagas start. Nothing calls the stand-in's `invoke` before the swap: if that
 * changed, the Labs read would fail and the mode test below would catch it.
 */
async function bootOnIntentOs(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { electronAPI: unknown }).electronAPI = {
      versions: { electron: '0.0.0-browser' },
      invoke: () => Promise.reject(new Error('CT preload stand-in: no bridge yet')),
      send: () => {},
      on: () => 'ct-preload-stand-in',
      off: () => {},
      offById: () => {},
      removeAllListeners: () => {},
    };
  });
  await page.reload();
}

async function openTabMenu(component: Locator, page: Page) {
  await component.locator(`[data-tab-id="${TAB_ID}"]`).click({ button: 'right' });
  const copyUrl = page.getByRole('menuitem', { name: 'Copy URL' });
  const menu = page.getByRole('menu').filter({ has: copyUrl });
  await expect(copyUrl).toBeVisible();
  return menu;
}

test('off Intent OS the tab menu opens the page in the external browser', async ({
  mount,
  page,
}) => {
  const component = await mount(IntentOsBrowserTabHost);
  const menu = await openTabMenu(component, page);
  await expect(menu.getByRole('menuitem', { name: 'Full screen' })).toHaveCount(0);
  await menu.getByRole('menuitem', { name: 'Open in Browser', exact: true }).click();
  await expect(component).toHaveAttribute(
    'data-opened-external-url',
    'https://example.com/intent-os',
  );
  await expect(menu).toBeHidden();
});

test('on Intent OS with tab windows Full screen moves the tab to its own window', async ({
  mount,
  page,
}, testInfo) => {
  await bootOnIntentOs(page);
  const component = await mount(IntentOsBrowserTabHost, {
    props: { intentOs: true, tabWindows: true },
  });
  await expect(component).toHaveAttribute('data-pages-mode', 'main');
  const menu = await openTabMenu(component, page);
  await expect(menu.getByRole('menuitem', { name: 'Open in Browser' })).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: 'Open in Own Window' })).toBeVisible();
  const fullScreen = menu.getByRole('menuitem', { name: 'Full screen', exact: true });
  await expect(fullScreen).toBeEnabled();
  await testInfo.attach('intent-os-tab-menu-full-screen', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await fullScreen.click();
  await expect(component).toHaveAttribute(
    'data-opened-tab-window',
    `${WORKSPACE_ID} ${LAYOUT_ID} ${TAB_ID}`,
  );
  await expect(component).toHaveAttribute('data-page-full-screen-count', '0');
  await expect(component).toHaveAttribute('data-opened-external-url', '');
  await expect(menu).toBeHidden();
});

test('on Intent OS without tab windows Full screen fills the screen with the page', async ({
  mount,
  page,
}) => {
  await bootOnIntentOs(page);
  const component = await mount(IntentOsBrowserTabHost, {
    props: { intentOs: true, pageFullScreen: true },
  });
  await expect(component).toHaveAttribute('data-pages-mode', 'webview');
  const menu = await openTabMenu(component, page);
  await expect(menu.getByRole('menuitem', { name: 'Open in Browser' })).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: 'Open in Own Window' })).toHaveCount(0);
  const fullScreen = menu.getByRole('menuitem', { name: 'Full screen', exact: true });
  await expect(fullScreen).toBeEnabled();
  await fullScreen.click();
  await expect(component).toHaveAttribute('data-page-full-screen-count', '1');
  await expect(component).toHaveAttribute('data-opened-tab-window', '');
  await expect(component).toHaveAttribute('data-opened-external-url', '');
  await expect(menu).toBeHidden();
});

test('on Intent OS a page that cannot fill the screen offers neither item', async ({
  mount,
  page,
}) => {
  await bootOnIntentOs(page);
  const component = await mount(IntentOsBrowserTabHost, { props: { intentOs: true } });
  await expect(component).toHaveAttribute('data-pages-mode', 'webview');
  const menu = await openTabMenu(component, page);
  await expect(menu.getByRole('menuitem', { name: 'Full screen' })).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: 'Open in Browser' })).toHaveCount(0);
});

for (const intentOs of [false, true]) {
  test(`the header menu of a mirrored page ${intentOs ? 'hides' : 'offers'} Open in Browser ${intentOs ? 'on' : 'off'} Intent OS`, async ({
    mount,
    page,
  }) => {
    if (intentOs) await bootOnIntentOs(page);
    const component = await mount(IntentOsBrowserTabHost, { props: { intentOs, mirrored: true } });
    await component.locator('[data-panel-tab-bar] [data-testid="panel-actions-trigger"]').click();
    const menu = page.locator('[data-slot="menu-content"]');
    await expect(menu.getByRole('menuitem', { name: 'Content command action' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Open in Browser' })).toHaveCount(
      intentOs ? 0 : 1,
    );
  });
}
