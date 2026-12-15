// Run in a disposable mock workspace with a visible Coordinator conversation.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openMockBench } from './check-bench-drafts.mjs';

export default async function checkBenchTools({ app, page, userDataDir }) {
  await openMockBench(page);
  await withBrowserFixture(page, (url) => checkTools(app, page, userDataDir, url));
}

export async function withBrowserFixture(page, check) {
  const fixture = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    response.end(
      `<!doctype html><title>Bench session check ${fixture.address().port}</title><body style="height:3000px"><label>Draft <input autocomplete="off"></label></body>`,
    );
  });
  fixture.listen(0, '127.0.0.1');
  try {
    await once(fixture, 'listening');
    await check(`http://127.0.0.1:${fixture.address().port}/`);
  } catch (error) {
    if (process.env.BENCH_TOOLS_SCREENSHOT && !page.isClosed())
      await page.screenshot({ path: process.env.BENCH_TOOLS_SCREENSHOT + '.failure.png' });
    throw error;
  } finally {
    fixture.close();
    fixture.closeAllConnections();
  }
}

async function checkTools(app, page, userDataDir, url) {
  const workspace = page.locator('[data-retained-workspace-active="true"] [data-bench]');
  await workspace
    .getByRole('tab', { name: /Coordinator/ })
    .first()
    .click({ timeout: 45000 });
  const chat = workspace.getByRole('tab', { name: /Coordinator/, selected: true }).first();
  await chat.waitFor({ timeout: 45000 });
  const shell = workspace.locator('[data-workspace-sidebar-shell]');
  const open = async (section, label) => {
    if (process.env.BENCH_TOOLS_ENTRY === 'menu') {
      await app.evaluate(
        ({ BrowserWindow, Menu }, { url, label }) => {
          const frame = BrowserWindow.getFocusedWindow();
          if (
            !frame?.contentView.children.some(
              (view) => view.getVisible() && view.webContents?.getURL() === url,
            )
          )
            throw new Error('Bench must have focus before using the application menu');
          const command = Menu.getApplicationMenu()
            ?.items.flatMap((item) => item.submenu?.items ?? [])
            .find((item) => item.label === label);
          if (!command?.enabled || !command.visible)
            throw new Error('Unavailable menu command: ' + label);
          command.click(command, frame, {});
        },
        { url: page.url(), label },
      );
      return;
    }
    if (process.env.BENCH_TOOLS_ENTRY === 'keyboard') {
      await page.keyboard.press(
        section === 'browser' ? 'ControlOrMeta+Alt+b' : 'ControlOrMeta+Alt+t',
      );
      return;
    }
    if (process.env.BENCH_TOOLS_ENTRY === 'shortcut') {
      const warning = page
        .locator('[data-sonner-toast]')
        .filter({ hasText: 'Connected to an external intentd daemon' });
      if (await warning.isVisible())
        await warning.locator('[data-close-button]').click({ timeout: 3000 });
      await workspace
        .locator('aside')
        .first()
        .getByRole('button', {
          name: section === 'browser' ? 'New Browser' : 'New terminal',
          exact: true,
        })
        .click({ timeout: 5000 });
      return;
    }
    if (process.env.BENCH_TOOLS_ENTRY === 'palette') {
      await chat.click();
      const command = section === 'browser' ? 'Open URL in Browser' : label;
      await page.keyboard.press('ControlOrMeta+Shift+p');
      await page.locator('[data-palette-results]').waitFor({ timeout: 5000 });
      await page.keyboard.insertText(command);
      await page
        .locator('[data-palette-index]')
        .filter({ hasText: command })
        .first()
        .click({ timeout: 5000 });
      return;
    }
    await shell
      .locator(`[data-sidebar-section-tab="${section}"]:visible`)
      .first()
      .hover({ timeout: 8000 });
    await shell.getByRole('button', { name: label, exact: true }).first().click({ timeout: 8000 });
    await chat.hover();
  };
  const selected = workspace.locator('[data-panel-tab-bar] [role=tab][aria-selected=true]:visible');
  const chatPanel = workspace.locator('.panel[data-panel-id]').filter({
    has: page.getByRole('tab', { name: /Coordinator/, selected: true }),
  });
  const existingTabs = await workspace
    .locator('[data-panel-tab-bar] [role=tab][data-tab-id]')
    .evaluateAll((tabs) => tabs.map((tab) => globalThis.CSS.escape(tab.dataset.tabId)));
  const excludeExisting = existingTabs.map((id) => `:not([data-tab-id="${id}"])`).join('');
  await open('shell', 'New Terminal');
  const terminal = workspace.locator(
    `.tab-content-wrapper[aria-hidden=false]${excludeExisting} .xterm-helper-textarea:visible`,
  );
  await terminal.waitFor({ timeout: 15000 });
  const toolId = await terminal.evaluate((node) => node.closest('.panel').dataset.panelId);
  assert(toolId && toolId !== (await chatPanel.getAttribute('data-panel-id')));
  const toolPanel = workspace.locator(`.panel[data-panel-id="${toolId}"]`);
  const rightTab = toolPanel.locator('[data-panel-tab-bar] [role=tab][aria-selected=true]');
  const checkPositions = async () => {
    await chat.waitFor({ timeout: 8000 });
    const left = await chatPanel.boundingBox();
    const right = await toolPanel.boundingBox();
    assert(left && right && right.x >= left.x + left.width - 1, 'Tools must be beside chat');
  };
  await checkPositions();
  const terminalId = await rightTab.getAttribute('data-tab-id');
  assert(terminalId);
  const shellPid = async (stage) => {
    const file = join(userDataDir, stage);
    assert(!/['\r\n]/.test(file));
    await terminal.focus();
    assert(await terminal.evaluate((element) => element === document.activeElement));
    await page.keyboard.type(`echo $$ > '${file}'`);
    await page.keyboard.press('Enter');
    for (let attempt = 0; attempt < 50; attempt++) {
      const pid = await readFile(file, 'utf8').catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return '';
      });
      if (/^\d+\n$/.test(pid)) return pid.trim();
      await delay(100);
    }
    assert.fail(`Terminal did not execute the ${stage} command`);
  };
  const initialPid = await shellPid('before-switch');
  const count = await selected.count();
  await open('browser', 'New Browser');
  await terminal.waitFor({ state: 'hidden', timeout: 8000 });
  await checkPositions();
  assert.equal(await selected.count(), count);
  const browserId = await rightTab.getAttribute('data-tab-id');
  assert(browserId && browserId !== terminalId);
  assert(
    !existingTabs.includes(
      await rightTab.evaluate((tab) => globalThis.CSS.escape(tab.dataset.tabId)),
    ),
  );
  const activeBrowser = workspace.locator(
    `.tab-content-wrapper[aria-hidden=false][data-tab-id="${browserId}"]`,
  );
  const readBrowser = await loadBrowserDraft(activeBrowser, url);
  const origin = await readBrowser(true);
  await workspace.locator(`[data-tab-id="${terminalId}"]`).first().click();
  await terminal.waitFor({ timeout: 8000 });
  await checkPositions();
  const before = await terminal.elementHandle();
  const originalSize = await page.evaluate(() => [window.innerWidth, window.innerHeight]);
  async function resize(width, height) {
    await app.evaluate(
      ({ BrowserWindow }, { url, width, height }) => {
        const frame = BrowserWindow.getAllWindows().find((win) =>
          win.contentView.children.some(
            (child) => child.getVisible() && child.webContents?.getURL() === url,
          ),
        );
        frame.setContentSize(width, height);
      },
      { url: page.url(), width, height },
    );
    await page.waitForFunction((w) => window.innerWidth === w, width, { timeout: 5000 });
  }
  if (process.env.BENCH_NARROW_TOOL) {
    assert(process.env.BENCH_COLLAPSE_TOOL);
    const editor = chatPanel
      .locator('.tab-content-wrapper[aria-hidden=false] .tiptap[contenteditable=true]:visible')
      .first();
    await editor.click({ timeout: 5000 });
    assert.equal((await editor.innerText()).trim(), '');
    async function assertChatFocus() {
      const focus = await editor.evaluate((node) => {
        const current = document.activeElement;
        return {
          inEditor: node === current,
          tag: current?.tagName,
          classes: current?.className,
          panel: current?.closest('[data-panel-id]')?.getAttribute('data-focused'),
        };
      });
      assert(focus.inEditor, 'Unexpected keyboard focus after resize: ' + JSON.stringify(focus));
    }
    await page.keyboard.insertText('Unsent narrow chat draft');
    try {
      await resize(800, 600);
      await terminal.waitFor({ state: 'hidden', timeout: 5000 });
      await assertChatFocus();
      assert.equal((await editor.innerText()).trim(), 'Unsent narrow chat draft');
      if (process.env.BENCH_TOOLS_SCREENSHOT)
        await page.screenshot({
          path: process.env.BENCH_TOOLS_SCREENSHOT + '.chat.png',
          animations: 'disabled',
        });
      await resize(...originalSize);
      await terminal.waitFor({ timeout: 5000 });
      await assertChatFocus();
      assert.equal((await editor.innerText()).trim(), 'Unsent narrow chat draft');
      console.log('Chat retained focus and unsent text through narrow and wide layouts.');
    } finally {
      if (
        (await editor.isVisible()) &&
        (await editor.innerText()).trim() === 'Unsent narrow chat draft'
      )
        await editor.fill('');
    }
    await terminal.focus();
    await toolPanel.locator('[role=tab][aria-selected=true]').first().click({ timeout: 5000 });
    await resize(800, 600);
    await workspace.locator('[data-bench-tool-overlay]').waitFor({ timeout: 5000 });
    await toolPanel.evaluate(async (panel) => {
      const overlay = panel.closest('[data-bench-tool-overlay]');
      await Promise.all(
        overlay.getAnimations().map((animation) => animation.finished.catch(() => {})),
      );
    });
    await toolPanel
      .getByRole('button', { name: 'Collapse panel', exact: true })
      .click({ trial: true, timeout: 5000 });
    const box = await toolPanel.boundingBox();
    const rail = await workspace.locator('[data-workspace-sidebar-rail-shell]').boundingBox();
    assert(box && rail && box.x + box.width <= rail.x + 1, JSON.stringify({ box, rail }));
    if (process.env.BENCH_TOOLS_SCREENSHOT)
      await page.screenshot({
        path: process.env.BENCH_TOOLS_SCREENSHOT + '.narrow.png',
        animations: 'disabled',
      });
  }
  if (process.env.BENCH_COLLAPSE_TOOL) {
    await toolPanel
      .getByRole('button', { name: 'Collapse panel', exact: true })
      .click({ timeout: 5000 });
    await chat.waitFor({ timeout: 5000 });
  } else {
    await chatPanel.getByRole('button', { name: 'Zoom Panel', exact: true }).click();
  }
  await terminal.waitFor({ state: 'hidden', timeout: 5000 });
  await chatPanel.getByRole('button', { name: 'Unzoom Panel', exact: true }).click();
  await terminal.waitFor({ timeout: 5000 });
  if (process.env.BENCH_NARROW_TOOL) {
    await resize(...originalSize);
    await workspace
      .locator('[data-bench-tool-overlay]')
      .waitFor({ state: 'detached', timeout: 5000 });
  }
  assert(await before.evaluate((element) => element.isConnected));
  assert.equal(await rightTab.getAttribute('data-tab-id'), terminalId);
  assert.equal(await shellPid('after-zoom'), initialPid);
  await checkPositions();
  if (process.env.BENCH_TOOLS_SCREENSHOT)
    await page.screenshot({ path: process.env.BENCH_TOOLS_SCREENSHOT, animations: 'disabled' });
  await workspace.locator(`[role=tab][data-tab-id="${browserId}"]`).click();
  assert.deepEqual(await readBrowser(false), ['Unsent browser draft', 620, origin]);
  console.log('The same browser document retained its form and scroll position');
  console.log(
    'Chat stayed selected and the same shell answered before and after switching and zooming',
  );
}

export async function loadBrowserDraft(activeBrowser, url) {
  const address = activeBrowser.locator('[data-browser-address-surface]');
  await address.click({ timeout: 8000 });
  await address.getByRole('textbox').fill(url, { timeout: 5000 });
  await address.getByRole('textbox').press('Enter');
  const browser = activeBrowser.locator('webview:visible');
  const readBrowser = async (initialize) => {
    await browser.waitFor({ timeout: 10000 });
    return browser.evaluate(
      async (view, { url, initialize }) => {
        for (let i = 0; i < 100; i++) {
          if (view.getURL() === url && !view.isLoading()) {
            return view.executeJavaScript(
              initialize
                ? `document.querySelector('input').value = 'Unsent browser draft'; window.scrollTo(0, 620); performance.timeOrigin`
                : `[document.querySelector('input').value, window.scrollY, performance.timeOrigin]`,
            );
          }
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        throw new Error('The local browser fixture did not load');
      },
      { url, initialize },
    );
  };
  return readBrowser;
}
