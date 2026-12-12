// BENCH_HOST="Saved name" pnpm run electron:headless -- --check scripts/check-bench-host.mjs
import assert from 'node:assert/strict';

export default async function checkBenchHost({ app, page: initial }) {
  const host = process.env.BENCH_HOST;
  assert(host, 'Set BENCH_HOST to a saved host with at least one workspace');
  const timeout = 45000;
  const waitForPanel = (view) =>
    view
      .locator('[data-retained-workspace-active="true"] [data-bench] [data-panel-id]:visible')
      .first()
      .waitFor({ timeout });
  // Use the palette's native window path. Navigating the initial page only changes its renderer.
  const opened = app.context().waitForEvent('page', {
    timeout,
    predicate: async (candidate) => {
      await candidate
        .waitForURL((url) => url.searchParams.get('bench') === '1', { timeout })
        .catch(() => {});
      return new URL(candidate.url()).searchParams.get('bench') === '1';
    },
  });
  await initial.evaluate(() =>
    window.electronAPI.invoke('window:open-new', { route: '/?bench=1' }),
  );
  const page = await opened;
  await page.locator('[data-bench]').first().waitFor({ timeout });
  const frameId = async (view) =>
    app.evaluate(
      ({ BrowserWindow }, url) =>
        BrowserWindow.getAllWindows().find((frame) =>
          frame.contentView.children.some(
            (child) => child.webContents?.getURL() === url && child.getVisible(),
          ),
        )?.id,
      view.url(),
    );
  const original = await frameId(page);
  assert(original, 'Bench needs a visible frame');
  const sourceRows = page.locator(
    '[data-bench] aside nav button[data-host=' + JSON.stringify(host) + ']',
  );
  const row = sourceRows.first();
  await row.waitFor({ timeout });
  const target = process.env.BENCH_RULE_TITLE;
  if (target) {
    const sidebar = page.locator('[data-bench] aside').first();
    const input = page.locator('[role=dialog] input');
    await sidebar.getByText('New section', { exact: true }).click({ timeout });
    await input.fill('Rule check');
    await input.press('Enter');
    const header = sidebar.locator('nav > div').filter({
      has: page.getByText('Rule check', { exact: true }),
    });
    await header.getByRole('button', { name: 'Section options' }).click({ timeout });
    assert.equal(await sidebar.locator('nav').evaluate((nav) => nav.scrollLeft), 0);
    await page.getByText('Title rule', { exact: true }).click({ timeout });
    await input.fill(target.toLowerCase());
    await input.press('Enter');
    await page
      .locator('[role=dialog], [role=alertdialog]')
      .getByText(target, { exact: true })
      .first()
      .waitFor({ timeout });
    if (process.env.BENCH_RULE_SCREENSHOT)
      await page.screenshot({ path: process.env.BENCH_RULE_SCREENSHOT });
    await page.getByRole('button', { name: 'Apply', exact: true }).click({ timeout });
    const member = header
      .locator('xpath=following-sibling::div[1]')
      .getByText(target, { exact: true });
    await member.waitFor({ timeout });
    await page.reload();
    await member.waitFor({ timeout });
    console.log('Matched workspace survived reload');
  }
  const followed = process.env.BENCH_FOLLOW_TITLE;
  if (followed) {
    const sidebar = page.locator('[data-bench] aside').first();
    const workspace = sidebar.getByText(followed, { exact: true });
    await workspace.hover({ timeout });
    await workspace
      .locator('xpath=ancestor::div[contains(@class,"group/row")]')
      .getByRole('button', { name: 'Section options' })
      .click({ timeout });
    await page.getByText('Follow updates', { exact: true }).click({ timeout });
    await page.keyboard.press('Escape');
    await sidebar.getByRole('button', { name: /^Inbox/ }).click({ timeout });
    const inbox = page.locator('[data-bench-inbox]');
    await inbox.getByText(followed, { exact: true }).waitFor({ timeout });
    console.log('Followed workspace appeared in Inbox');
    if (process.env.BENCH_INBOX_SCREENSHOT) {
      await page.screenshot({ path: process.env.BENCH_INBOX_SCREENSHOT });
    }
  }
  const title = await row.locator('span.text-left').innerText();
  assert.equal(await row.locator('.workspace-status-icon').count(), 1);
  await row.click();
  const deadline = Date.now() + timeout;
  let remote;
  while (!remote && Date.now() < deadline) {
    for (const view of app.context().pages()) {
      if (
        view !== page &&
        (await view
          .locator('[data-bench] nav button[aria-current="page"]')
          .getByText(title, { exact: true })
          .isVisible())
      ) {
        remote = view;
        break;
      }
    }
    if (!remote) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert(remote, 'The remote workspace did not open');
  await waitForPanel(remote);
  const rows = remote.locator(
    '[data-bench] aside nav button:not([data-host]) .workspace-status-icon',
  );
  await rows.first().waitFor({ timeout });
  assert.equal(await frameId(remote), original, 'Remote workspace opened outside the source frame');
  assert(!page.isClosed(), 'The original machine view closed');
  console.log('Remote workspace count in combined list:', await sourceRows.count());
  if (process.env.BENCH_SCREENSHOT) {
    await remote.locator('[data-bench] aside').screenshot({ path: process.env.BENCH_SCREENSHOT });
  }
  if (process.env.BENCH_RETURN_TITLE) {
    const back = remote
      .locator('[data-bench] aside nav button[data-host]')
      .filter({ hasText: process.env.BENCH_RETURN_TITLE });
    await back.first().click({ timeout });
    await page
      .locator('[data-bench] nav button[aria-current="page"]')
      .filter({ hasText: process.env.BENCH_RETURN_TITLE })
      .first()
      .waitFor({ timeout });
    await waitForPanel(page);
    const activeSurface = page.locator('[data-retained-workspace-active="true"]');
    await activeSurface
      .locator('[data-panel-tab-bar]:visible [role=tab][aria-selected=true]')
      .first()
      .waitFor({ timeout });
    assert.equal(
      await activeSurface.locator('[data-pane-stack-selector-trigger]:visible').count(),
      0,
    );
    const agentTitle = process.env.BENCH_AGENT_TITLE;
    if (agentTitle) {
      const agent = activeSurface
        .locator('[data-panel-tab-bar]:visible [role=tab]')
        .filter({ hasText: agentTitle });
      await agent.click({ button: 'right', timeout });
      const menuAction = page
        .getByText('Retire Agent', { exact: true })
        .and(page.locator(':not(dialog *, [role=dialog] *, [role=alertdialog] *)'));
      await menuAction.click({ timeout });
      const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
      await cancel.click({ timeout });
      await cancel.waitFor({ state: 'hidden', timeout });
      await agent.waitFor({ timeout });
      console.log('Retirement cancelled and agent tab retained');
    }
    if (process.env.BENCH_TABS_SCREENSHOT)
      await page.screenshot({
        path: process.env.BENCH_TABS_SCREENSHOT,
        clip: { x: 0, y: 0, width: 1100, height: 135 },
      });
    assert.equal(await frameId(page), original);
  }
}
