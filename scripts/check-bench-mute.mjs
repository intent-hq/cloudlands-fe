// Use headless-electron.mjs with the disposable mock workspace and a fresh profile.
import assert from 'node:assert/strict';
import { openMockBench } from './check-bench-drafts.mjs';

export default async function checkBenchMute({ page }) {
  await openMockBench(page);
  const sidebar = page
    .locator('[data-retained-workspace-active="true"] [data-bench] aside')
    .first();
  const current = sidebar.locator('nav button[aria-current="page"]');
  const muted = current.getByTitle('Mute in Bench');
  const follow = page.getByRole('menuitemcheckbox', { name: 'Follow updates' });
  const mute = page.getByRole('menuitemcheckbox', { name: 'Mute in Bench' });
  const openMenu = async () => {
    await current.hover({ timeout: 12000 });
    await current
      .locator('xpath=ancestor::div[contains(@class,"group/row")]')
      .getByRole('button', { name: 'Section options' })
      .click({ timeout: 5000 });
    await mute.waitFor({ timeout: 5000 });
  };
  const choose = async (item) => {
    await item.click();
    if (await mute.isVisible()) await page.keyboard.press('Escape');
    await mute.waitFor({ state: 'hidden', timeout: 5000 });
  };
  await openMenu();
  assert.equal(await follow.getAttribute('aria-checked'), 'false');
  await choose(follow);
  await openMenu();
  await choose(mute);
  await muted.waitFor({ timeout: 5000 });
  await page.reload();
  await muted.waitFor({ timeout: 20000 });
  assert.equal(await sidebar.getByTitle('Mute in Bench').count(), 1);
  await openMenu();
  assert.equal(await follow.getAttribute('aria-checked'), 'true');
  assert.equal(await mute.getAttribute('aria-checked'), 'true');
  if (process.env.BENCH_MUTE_SCREENSHOT)
    await page.screenshot({ path: process.env.BENCH_MUTE_SCREENSHOT, animations: 'disabled' });
  await choose(mute);
  await muted.waitFor({ state: 'hidden', timeout: 5000 });
  await openMenu();
  assert.equal(await follow.getAttribute('aria-checked'), 'true');
  assert.equal(await mute.getAttribute('aria-checked'), 'false');
  const snooze = page.getByRole('menuitem', { name: 'Snooze 1 hour', exact: true });
  const resume = page.getByRole('menuitem', { name: 'Bring back', exact: true });
  const clock = current.getByTitle(/^Snooze 1 hour/);
  await choose(snooze);
  await page.reload();
  await clock.waitFor({ timeout: 20000 });
  await openMenu();
  assert.equal(await follow.getAttribute('aria-checked'), 'true');
  assert.equal(await mute.getAttribute('aria-checked'), 'false');
  await choose(resume);
  await clock.waitFor({ state: 'detached', timeout: 5000 });
  await openMenu();
  await choose(snooze);
  await clock.waitFor({ timeout: 5000 });
  const duration = await page.evaluate(() => {
    const storage = window.localStorage;
    const key = Object.keys(storage).find((name) => name.startsWith('bench.sections:'));
    if (!key) throw new Error('Missing personal sections');
    const previous = storage.getItem(key);
    const state = JSON.parse(previous);
    const ids = Object.keys(state.snoozedUntil);
    if (ids.length !== 1) throw new Error('Expected one snoozed workspace');
    const remaining = state.snoozedUntil[ids[0]] - Date.now();
    state.snoozedUntil[ids[0]] = Date.now() + 1500;
    const value = JSON.stringify(state);
    storage.setItem(key, value);
    window.dispatchEvent(
      new window.StorageEvent('storage', { key, oldValue: previous, newValue: value }),
    );
    return remaining;
  });
  assert(duration > 3590000 && duration <= 3600000);
  assert(await clock.isVisible());
  await clock.waitFor({ state: 'detached', timeout: 5000 });
  await openMenu();
  await snooze.waitFor({ timeout: 5000 });
  assert.equal(await follow.getAttribute('aria-checked'), 'true');
  assert.equal(await mute.getAttribute('aria-checked'), 'false');
  await choose(follow);
  console.log(
    'Verified the one-hour deadline and automatic expiry with a shortened test deadline.',
  );
  console.log('Workspace snooze survived reload and resumed without changing mute or follow.');
  console.log('Mute survived reload on one workspace and unmute preserved its follow setting.');
}
