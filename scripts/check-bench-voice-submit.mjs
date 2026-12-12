// Mock Vite only. Capture renderer dispatch without sending a request to a provider.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const stack = JSON.parse(
  await readFile(new URL('../../../.dev/sandbox/stack.json', import.meta.url), 'utf8'),
);
assert(stack.mockAgent);
const workspace = process.argv[2];
assert.match(workspace, /^[\w-]+$/);
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  await page.addInitScript(() => window.performance.setResourceTimingBufferSize(20000));
  page.setDefaultTimeout(15000);
  await page.route(/\/BenchVoice\.svelte(?:\?|$)/, async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    const dispatch = 'store.dispatch(sendMessage(';
    assert.equal(body.split(dispatch).length, 2);
    await route.fulfill({
      response,
      body: body.replace(dispatch, 'window.captureVoice(sendMessage('),
    });
  });
  await page.goto('http://127.0.0.1:' + stack.devPort + '/workspace/' + workspace + '?bench=1', {
    timeout: 90000,
    waitUntil: 'domcontentloaded',
  });
  const bench = page.locator('[data-retained-workspace-active="true"] [data-bench]');
  const chat = bench.getByRole('tab', { name: /Coordinator/ }).first();
  await chat.click({ timeout: 90000 });
  await page.evaluate(async () => {
    const loaded = (path) =>
      window.performance
        .getEntriesByType('resource')
        .find((entry) => new URL(entry.name).pathname === path)?.name ?? path;
    const { store } = await import(loaded('/src/store/renderer/store.ts'));
    const { selectActiveTab, selectFocusedPanelId } = await import(
      loaded('/src/store/renderer/slices/panel-layout/panel-layout-selectors.ts')
    );
    const { selectChiefThreads } = await import(
      loaded('/src/store/renderer/slices/sidebar-nav/sidebar-nav-selectors.ts')
    );
    const id = window.location.pathname.split('/').at(-1);
    const tab = selectActiveTab.select(store.state, id);
    const panel = selectFocusedPanelId.select(store.state, id);
    if (!panel) throw new Error('Expected focused panel');
    if (!tab?.agentId) throw new Error('Expected active agent');

    // The isolated stack has no Assistant provider. Supply only the thread resolver.
    let target = 'mock-assistant';
    selectChiefThreads.select = () => [{ agentId: target, isActive: true, messageCount: 0 }];
    window.switchVoiceThread = (next) => {
      target = next;
    };
    const sends = [];
    window.voiceTrace = () => ({
      sends,
      panel,
      agent: tab.agentId,
      tab: tab.id,
      threads: selectChiefThreads.select(store.state).map((t) => t.agentId),
    });
    window.captureVoice = (action) => sends.push(action.payload);
  });
  await bench.getByRole('button', { name: 'Talk to Assistant' }).click();
  const review = bench.getByRole('region', { name: 'Talk to Assistant' });
  await review.getByText(/Coordinator/).waitFor();
  await review.locator('textarea').fill('Bench submission check');
  const send = review.getByRole('button', { name: 'Send to Assistant' });
  await page.evaluate(() => window.switchVoiceThread('other-assistant'));
  await send.click();
  await review.getByText(/Could not send to Assistant/).waitFor({ timeout: 6000 });
  assert.equal(await page.evaluate(() => window.voiceTrace().sends.length), 0);
  assert.equal(await review.locator('textarea').inputValue(), 'Bench submission check');
  assert.equal(await chat.getAttribute('aria-selected'), 'true');
  // Retry the same review, without recreating its text or capturing new context.
  await page.evaluate(() => window.switchVoiceThread('mock-assistant'));
  await send.evaluate((button) => {
    button.click();
    button.click();
  });
  await review.waitFor({ state: 'detached', timeout: 5000 });
  const { sends, agent, tab, panel, threads } = await page.evaluate(() => window.voiceTrace());
  assert.equal(
    sends.length,
    1,
    'Expected one dispatch with ' + threads.length + ' Assistant threads',
  );
  const [{ agentId, payload }] = sends;
  assert.equal(agentId, 'mock-assistant');
  assert.equal(payload.wsId, '__chief__');
  const [text, context] = payload.text.split('\n\nIntent context: ');
  assert.equal(text, 'Bench submission check');
  const refs = JSON.parse(context);
  assert.equal(refs.workspaceId, workspace);
  assert.equal(refs.agentId, agent);
  assert.equal(refs.tabId, tab);
  assert.equal(refs.panelId, panel);
  console.log(
    'Retry after thread restoration dispatched once on double activation to Assistant with original workspace, panel, tab and agent.',
  );
} finally {
  await browser.close();
}
