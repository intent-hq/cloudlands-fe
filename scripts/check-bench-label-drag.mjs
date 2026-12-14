// Run with headless-electron.mjs --socket <mock stack socket> --route '/?bench=1'.
import assert from 'node:assert/strict';
import { mkdir, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requireMockStack } from './check-bench-drafts.mjs';

export default async function checkLabelDrag({ app, page }) {
  await requireMockStack();
  const { rpc } = await import(new URL('../../../scripts/sandbox-seed.mjs', import.meta.url).href);
  const socket = process.argv[process.argv.indexOf('--socket') + 1];
  const call = (method, params) => rpc(socket, method, params);
  const list = async () => (await call('workspace.list', {})).workspaces;
  const initial = await list();
  const fixture = async (title, label) => {
    const folder = join(tmpdir(), 'label-fixtures', title);
    await mkdir(folder, { recursive: true });
    const repositoryPath = await realpath(folder);
    const workspace =
      initial.find((w) => w.repositoryPath === repositoryPath) ??
      (await call('workspace.create', { plainFolder: true, repositoryPath, title })).workspace;
    await call('workspace.update', { workspaceId: workspace.id, title, label });
    return workspace.id;
  };
  const id = await fixture('Draft mock', 'Research');
  const review = await fixture('Review mock', 'To Review');
  await fixture('Pinned mock', 'pinned');
  await fixture('Unlabeled mock', null);

  const state = await page.evaluate(() => window.electronAPI.invoke('machine-rail:get-state', {}));
  if (!state.bench)
    await page.evaluate(() => window.electronAPI.invoke('machine-rail:set-desktop-view', {}));
  const frame = app
    .context()
    .pages()
    .find((p) => new URL(p.url()).pathname === '/frame');
  assert(frame, 'Expected the native sidebar');
  const sidebar = frame.locator('[data-testid="frame-bench-host"]');
  const row = (key) => sidebar.locator(`button[data-bench-workspace*="${key}"]`);
  const header = (text) => sidebar.getByRole('button', { name: text, exact: true });
  const move = async (target, label) => {
    await row(id).dragTo(target, { timeout: 10000 });
    const { expect } = await import('@playwright/test');
    await expect
      .poll(async () => (await list()).find((w) => w.id === id)?.label ?? null)
      .toBe(label);
    assert.equal((await list()).find((w) => w.id === review).label, 'To Review');
  };
  await header('To Review').click({ timeout: 15000 });
  await move(header('To Review'), 'To Review');
  await header('To Review').click();
  await move(header('Pinned'), 'pinned');
  await move(row(review), 'To Review');
  await move(header('Workspaces'), null);
  if (process.env.BENCH_LABEL_SCREENSHOT)
    await sidebar.screenshot({ path: process.env.BENCH_LABEL_SCREENSHOT });
}
