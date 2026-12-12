// Run with headless-electron.mjs against a disposable mock workspace.
import assert from 'node:assert/strict';
import { requireMockStack } from './check-bench-drafts.mjs';

export default async function checkBenchWindow({ app, page }) {
  await requireMockStack();
  const timeout = 30000;
  const path = new URL(page.url()).pathname;
  assert.match(path, /^\/workspace\/[^/]+$/);
  const frameIds = () =>
    app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .filter((frame) =>
          frame.contentView.children.some(
            (child) =>
              child.webContents?.getURL().startsWith('app://workspaces/workspace/') &&
              child.getVisible(),
          ),
        )
        .map((frame) => frame.id),
    );
  const original = await frameIds();
  assert.equal(original.length, 1);
  const opened = app.context().waitForEvent('page', {
    timeout,
    predicate: async (candidate) => {
      await candidate
        .waitForURL((url) => url.searchParams.get('bench') === '1', { timeout })
        .catch(() => {});
      return new URL(candidate.url()).searchParams.get('bench') === '1';
    },
  });
  const open = () =>
    page.evaluate(
      (route) => window.electronAPI.invoke('window:open-new', { route }),
      path + '?bench=1',
    );
  await Promise.all([open(), open()]);
  const bench = await opened;
  const surface = bench.locator('[data-retained-workspace-active="true"] [data-bench]');
  const chat = surface.getByRole('tab', { name: /Coordinator/ }).first();
  await chat.waitFor({ timeout });
  await open();
  const both = await frameIds();
  assert.equal(both.length, 2);
  assert(both.includes(original[0]));
  await chat.click();
  const editor = surface
    .locator('.tab-content-wrapper[aria-hidden=false] .tiptap[contenteditable=true]:visible')
    .first();
  await editor.waitFor({ timeout });
  assert.equal((await editor.innerText()).trim(), '');
  const draft = 'Keep this when Default closes';
  await editor.click();
  await bench.keyboard.insertText(draft);
  await editor.getByText(draft).waitFor({ timeout });
  const closed = page.waitForEvent('close', { timeout });
  await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).close(), original[0]);
  await closed;
  assert.deepEqual(
    await frameIds(),
    both.filter((id) => id !== original[0]),
  );
  assert.equal(new URL(bench.url()).pathname, path);
  assert.equal((await editor.innerText()).trim(), draft);
  await editor.click();
  await bench.keyboard.press('ControlOrMeta+a');
  await bench.keyboard.insertText('Still editable');
  await editor.getByText('Still editable').waitFor({ timeout });
  await bench.keyboard.press('ControlOrMeta+a');
  await bench.keyboard.press('Backspace');
  console.log(
    'Concurrent and repeated opens reused Bench. The draft stayed editable after Default closed.',
  );
  return bench;
}
