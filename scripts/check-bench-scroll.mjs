// Isolated mock Vite stack only. Synthetic transcript rows stay in this page.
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
  await page.goto('http://127.0.0.1:' + stack.devPort + '/workspace/' + workspace + '?bench=1', {
    timeout: 90000,
    waitUntil: 'domcontentloaded',
  });
  const bench = page.locator('[data-retained-workspace-active="true"] [data-bench]');
  const chat = bench.getByRole('tab', { name: /Coordinator/ }).first();
  await chat.click({ timeout: 90000 });
  const bar = bench
    .locator('[data-panel-tab-bar]')
    .filter({ has: page.getByRole('tab', { name: /Coordinator/ }) });
  const second = bar.getByText('Agent', { exact: true }).first();
  const transcript = bench
    .locator('.tab-content-wrapper[aria-hidden=false] [data-lightbox-gallery]:visible')
    .first();
  const settle = () =>
    transcript.evaluate(async (node) => {
      let previous = -1,
        stable = 0;
      for (let i = 0; i < 120; i++) {
        await new Promise((resolve) => window.requestAnimationFrame(resolve));
        stable = previous === node.scrollTop ? stable + 1 : 0;
        previous = node.scrollTop;
        if (stable >= 12) return previous;
      }
      throw new Error('Transcript did not settle');
    });
  await second.click();
  await transcript.waitFor();
  await settle();
  await chat.click();
  await settle();
  const positions = [];
  for (const tab of [chat, second]) {
    await tab.click();
    await transcript.waitFor();
    await settle();
    await page.evaluate(async (id) => {
      const load = (path) =>
        import(
          window.performance
            .getEntriesByType('resource')
            .find((entry) => new URL(entry.name).pathname === path)?.name ?? path
        );
      const { store } = await load('/src/store/renderer/store.ts');
      const { selectActiveTab } = await load(
        '/src/store/renderer/slices/panel-layout/panel-layout-selectors.ts',
      );
      const { replaceMessages } = await load(
        '/src/store/renderer/slices/agent-session/agent-session-slice.ts',
      );
      const agentId = selectActiveTab.select(store.state, id).agentId;
      if (!agentId) throw new Error('Missing active agent');
      const messages = Array.from({ length: 40 }, (_, i) => ({
        id: agentId + '-mock-' + i,
        agentId,
        role: i % 2 ? 'assistant' : 'user',
        timestamp: new Date(Date.now() - 60000 + i * 1000).toISOString(),
        contentBlocks: [{ type: 'text', text: 'Bench scroll row ' + i + ' for ' + agentId }],
      }));
      const { appClient } = await load('/src/lib/client/index.ts');
      const subscribe = appClient.chat.subscribe;
      appClient.chat.subscribe = (target, emit, phase, options) =>
        subscribe(
          target,
          (snapshot) =>
            emit(
              target === agentId
                ? {
                    ...snapshot,
                    messages,
                    totalMessages: messages.length,
                    resumed: options?.sinceMessageId
                      ? messages.some((row) => row.id === options.sinceMessageId)
                      : undefined,
                    resetCachedTranscript: false,
                  }
                : snapshot,
            ),
          phase,
          // The daemon cannot resume from page-only IDs. Request a full snapshot
          // so it does not signal a discarded history and force a tail reset.
          target === agentId ? { ...options, sinceMessageId: undefined } : options,
        );
      const agents = appClient.agents;
      const original = agents.getConversation.bind(agents);
      agents.getConversation = async (target, ...args) => {
        if (target !== agentId) return original(target, ...args);
        return {
          messages,
          truncated: false,
          totalMessages: messages.length,
          nextToken: null,
          prevToken: null,
        };
      };
      store.dispatch(replaceMessages(agentId, messages));
    }, workspace);
    await transcript
      .getByText(/Bench scroll row/)
      .first()
      .waitFor({ state: 'attached' });
    await settle();
  }
  for (const [tab, distance] of [
    [chat, 510],
    [second, 970],
  ]) {
    await tab.click();
    await transcript
      .getByText(/Bench scroll row/)
      .first()
      .waitFor({ state: 'attached' });
    await settle();
    await transcript.hover();
    await page.mouse.wheel(0, -distance);
    const top = await settle();
    assert(
      top > 0 &&
        (await transcript.evaluate(
          (node) => node.scrollHeight - node.clientHeight - node.scrollTop > 100,
        )),
    );
    positions.push(top);
  }
  assert.notEqual(positions[0], positions[1]);
  for (const [index, tab] of [chat, second, chat].entries()) {
    await tab.click();
    await transcript
      .getByText(/Bench scroll row/)
      .first()
      .waitFor({ state: 'attached', timeout: 5000 });
    const actual = await settle();
    assert(await transcript.evaluate((node) => node.innerText.includes('Bench scroll row')));
    assert(
      Math.abs(actual - positions[index % 2]) <= 1,
      JSON.stringify({ actual, positions, index }),
    );
  }
  console.log('Independent transcript positions survived three tab switches', positions);
} finally {
  await browser.close();
}
