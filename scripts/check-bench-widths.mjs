// Run with headless-electron.mjs --socket <mock stack socket> --route /workspace/<id>.
import assert from 'node:assert/strict';
import { openMockBench } from './check-bench-drafts.mjs';

export default async function checkBenchWidths({ app, page }) {
  await openMockBench(page);
  const bench = page.locator('[data-retained-workspace-active="true"] [data-bench]');
  const chat = bench.getByRole('tab', { name: /Coordinator/ }).first();
  await chat.click({ timeout: 15000 });
  const rail = bench.locator('[data-workspace-sidebar-rail-shell]');
  const sidebar = bench.locator('aside').first();
  const editor = bench
    .locator('.tab-content-wrapper[aria-hidden=false] .tiptap[contenteditable=true]:visible')
    .first();
  await editor.waitFor({ timeout: 10000 });
  const footer = sidebar.locator('footer');
  const zoom = async (label) => {
    await app.evaluate(({ Menu }, label) => {
      const action = Menu.getApplicationMenu()
        ?.items.flatMap((item) => item.submenu?.items ?? [])
        .find((item) => item.label === label);
      if (!action?.enabled) throw new Error('Unavailable menu action ' + label);
      action.click();
    }, label);
  };
  for (const [width, zoomed] of [
    [800, false],
    [1100, false],
    [1100, true],
    [1440, false],
  ]) {
    await app.evaluate(
      ({ BrowserWindow }, { url, width }) => {
        const frame = BrowserWindow.getAllWindows().find((window) =>
          window.contentView.children.some(
            (child) => child.webContents?.getURL() === url && child.getVisible(),
          ),
        );
        frame.setContentSize(width, width === 800 ? 600 : 800);
      },
      { url: page.url(), width },
    );
    await page.waitForFunction((target) => window.innerWidth === target, width, { timeout: 5000 });
    if (zoomed) {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await editor.click();
      await zoom('Zoom In');
      await zoom('Zoom In');
      await page.waitForFunction(
        () =>
          window.innerWidth < 930 && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
        undefined,
        { timeout: 5000 },
      );
    }
    const viewport = await page.evaluate(() => window.innerWidth);
    await page.screenshot({
      path: process.env.BENCH_WIDTH_PREFIX
        ? process.env.BENCH_WIDTH_PREFIX + width + (zoomed ? '-zoom-reduce' : '') + '.png'
        : undefined,
      animations: 'disabled',
    });
    const [nav, composer, tools] = await Promise.all(
      [sidebar, editor, rail].map((item) => item.boundingBox()),
    );
    console.log(JSON.stringify({ width, viewport, nav, composer, tools }));
    assert(nav.x + nav.width <= composer.x);
    assert(composer.x + composer.width <= tools.x + 1);
    assert(tools.x + tools.width <= viewport + 1);
    assert(composer.y + composer.height <= (await page.evaluate(() => window.innerHeight)));
    const warning = page.locator('[data-sonner-toast][data-visible=true]').first();
    if (await warning.isVisible()) {
      const toast = await warning.boundingBox();
      const controls = await footer.boundingBox();
      assert(
        toast && controls && toast.y + toast.height <= controls.y,
        JSON.stringify({ toast, controls }),
      );
      assert(toast.x + toast.width <= nav.x + nav.width, JSON.stringify({ toast, nav }));
      console.log('Notification cleared the footer and composer at', width);
    }
    for (const name of ['Talk to Assistant', 'Settings']) {
      await footer.getByRole('button', { name, exact: true }).click({ trial: true, timeout: 3000 });
    }
    await chat.click({ trial: true, timeout: 3000 });
    await editor.click({ trial: true, timeout: 3000 });
    if (zoomed) {
      assert(await editor.evaluate((node) => node.contains(document.activeElement)));
      await zoom('Zoom Out');
      await zoom('Zoom Out');
      await page.waitForFunction((target) => window.innerWidth === target, width, {
        timeout: 5000,
      });
      await page.emulateMedia({ reducedMotion: null });
    }
  }
  for (const [id, name] of [
    ['browser', 'New Browser'],
    ['shell', 'New terminal'],
  ]) {
    const icon = rail.locator(`[data-sidebar-section-tab="${id}"]`);
    const shortcut = footer.getByRole('button', { name, exact: true });
    await shortcut.waitFor({ timeout: 5000 });
    await icon.click({ button: 'right', timeout: 5000 });
    await page.getByText('Hide from sidebar', { exact: true }).click({ timeout: 5000 });
    await icon.waitFor({ state: 'detached', timeout: 5000 });
    await shortcut.waitFor({ state: 'detached', timeout: 5000 });
  }
  await page.reload();
  await chat.waitFor({ timeout: 15000 });
  await rail.locator('[data-sidebar-section-tab="agents"]').waitFor({ timeout: 5000 });
  assert.equal(
    await rail
      .locator('[data-sidebar-section-tab="browser"], [data-sidebar-section-tab="shell"]')
      .count(),
    0,
  );
  assert.equal(await footer.getByRole('button', { name: /^New (Browser|terminal)$/ }).count(), 0);
  console.log('Hidden browser and shell icons stayed hidden in the rail and footer after reload');
}
