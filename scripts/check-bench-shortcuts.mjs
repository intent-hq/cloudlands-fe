// Run against an isolated Vite stack with a mock Coordinator. Requires two closed direct chats.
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
  page.setDefaultTimeout(15000);
  await page.goto('http://127.0.0.1:' + stack.devPort + '/workspace/' + workspace + '?bench=1', {
    timeout: 90000,
    waitUntil: 'domcontentloaded',
  });
  const bench = page.locator('[data-retained-workspace-active="true"] [data-bench]');
  const chat = bench.getByRole('tab', { name: /Coordinator/ }).first();
  await chat.click({ timeout: 90000 });
  const buttons = bench.locator('[data-bench-reopen]');
  await buttons.nth(1).waitFor();
  // Constrain just the scrollport so the real shortcuts overflow at any window width.
  await buttons.first().evaluate((node) => {
    const strip = node.closest('nav').parentElement;
    strip.style.maxWidth = '112px';
    if (strip.scrollWidth <= strip.clientWidth) throw new Error('Expected horizontal overflow');
  });
  await buttons.first().focus();
  for (const [key, expected] of [
    ['End', buttons.last()],
    ['ArrowRight', buttons.first()],
    ['ArrowLeft', buttons.last()],
    ['Home', buttons.first()],
  ]) {
    await page.keyboard.press(key);
    assert(
      await expected.evaluate((node) => {
        const strip = node.closest('nav').parentElement.getBoundingClientRect();
        const rect = node.getBoundingClientRect();
        return (
          document.activeElement === node &&
          rect.left >= strip.left - 1 &&
          rect.right <= strip.right + 1
        );
      }),
      key,
    );
    assert.equal(await chat.getAttribute('aria-selected'), 'true');
  }
  console.log(
    'Overflow shortcuts wrapped in view without switching Coordinator',
    await buttons.count(),
  );
} finally {
  await browser.close();
}
