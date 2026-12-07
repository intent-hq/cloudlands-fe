import type { Locator, Page } from '@playwright/experimental-ct-svelte';
import { test, expect } from '../../../test/ct-test';
import Host from './__tests__/EventSubscriptionsTrayHost.svelte';

test.use({ contextOptions: { reducedMotion: 'reduce' } });

const QUEUED_ROW = 'queued-release-result';
const HISTORY_ROW = 'history-release-result';
const categoryFor = (component: Locator, id: string) =>
  component.locator(`[data-testid="watch-tray-category"][data-watch-category="${id}"]`);
const panelFor = (component: Locator, id: string) =>
  component.locator(`[data-testid="watch-tray-panel"][data-watch-category="${id}"]`);
const rowFor = (component: Locator, id: string) =>
  component.locator(`[data-testid="watch-tray-row"][data-watch-id="${id}"]`);
const detailsFor = (page: Page, id: string) =>
  page.locator(`[data-testid="watch-pill-details"][data-watch-id="${id}"]`);

/** Focus alone never opens a category; Enter (or a click) does. */
async function openCategory(component: Locator, id: string) {
  const category = categoryFor(component, id);
  await category.focus();
  await expect(category).toBeFocused();
  if ((await category.getAttribute('aria-expanded')) !== 'true') await category.press('Enter');
  await expectOpen(component, id);
}

/** Focus a row of an open list, then open its detail card with the keyboard. */
async function openRowDetails(row: Locator) {
  await expect(async () => {
    await row.focus();
    await expect(row).toBeFocused({ timeout: 500 });
  }).toPass();
  await row.press('Enter');
}

async function expectOpen(component: Locator, id: string) {
  const category = categoryFor(component, id);
  await expect(category).toHaveAttribute('aria-expanded', 'true');
  const panelId = await category.getAttribute('aria-controls');
  expect(panelId).toBeTruthy();
  await expect(component.locator(`[id="${panelId}"]`)).toBeVisible();
}

for (const scenario of [
  {
    name: 'attention coexists with watches, queued inputs and history',
    props: { attention: true, queued: true, history: true },
    showsWatch: true,
  },
  {
    name: 'attention remains visible without an active watch',
    props: { attention: true, hasWatch: false, queued: true, history: true },
    showsWatch: false,
  },
  {
    name: 'active watches coexist with queued inputs and history',
    props: { queued: true, history: true },
    showsWatch: true,
  },
  {
    name: 'queued inputs remain separate from history',
    props: { hasWatch: false, queued: true, history: true },
    showsWatch: false,
  },
  {
    name: 'history remains reachable after all pending work has gone',
    props: { hasWatch: false, history: true },
    showsWatch: false,
  },
] as const) {
  test(`live tray exposes one category per kind: ${scenario.name}`, async ({ mount, page }) => {
    const component = await mount(Host, { props: scenario.props });
    const tray = component.getByTestId('watch-tray');
    const queued = 'queued' in scenario.props;
    await expect(categoryFor(component, 'hooks')).toHaveCount(scenario.showsWatch ? 1 : 0);
    await expect(categoryFor(component, 'queued')).toHaveCount(queued ? 1 : 0);
    await expect(categoryFor(component, 'history')).toHaveCount(1);
    if ('attention' in scenario.props)
      await expect(categoryFor(component, 'queued')).toHaveAccessibleName(/needs attention/i);
    for (const [id, visible] of [
      ['hooks', scenario.showsWatch],
      ['queued', queued],
      ['history', true],
    ] as const) {
      if (!visible) continue;
      const category = categoryFor(component, id);
      await category.focus();
      await expect(category).toHaveAttribute('aria-expanded', 'false');
      await openCategory(component, id);
      await page.keyboard.press('Escape');
      await expect(category).toHaveAttribute('aria-expanded', 'false');
      await expect(category).toBeFocused();
    }
    await expect(tray).not.toContainText('Expired timer');
    await expect(tray).not.toContainText('Another conversation');
  });
}

test('rows open their detail card and keyboard focus returns through the tray', async ({
  mount,
  page,
}) => {
  const component = await mount(Host);
  const hooks = categoryFor(component, 'hooks');
  const watch = rowFor(component, 'release');
  const draft = component.getByRole('textbox', { name: 'Message draft' });
  await draft.fill('Keep my draft');
  await expect(component.getByTestId('watch-tray')).not.toContainText('Expired timer');
  await expect(component.getByTestId('watch-tray')).not.toContainText('Another conversation');
  await expect(watch).not.toBeVisible();
  await openCategory(component, 'hooks');
  await page.keyboard.press('ArrowUp');
  await expect(watch).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(detailsFor(page, 'release').getByTestId('watch-details-card')).toBeVisible();
  await expect(hooks).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(detailsFor(page, 'release')).toHaveCount(0);
  await expect(watch).toBeFocused();
  await expect(hooks).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(hooks).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(hooks).toHaveAttribute('aria-expanded', 'false');
  await expect(watch).not.toBeVisible();
  await expect(draft).toHaveValue('Keep my draft');
  await component.getByRole('button', { name: 'Fire watch' }).click();
  await expect(component.getByTestId('subscription-utility-area')).toBeHidden();
});

test('clicking a category pins its list and clicking again closes it', async ({ mount }) => {
  const component = await mount(Host, { props: { queued: true, history: true } });
  const queued = categoryFor(component, 'queued');
  await queued.click();
  await expectOpen(component, 'queued');
  await expect(panelFor(component, 'queued')).toContainText('Queued release result');
  await categoryFor(component, 'history').click();
  await expectOpen(component, 'history');
  await expect(queued).toHaveAttribute('aria-expanded', 'false');
  await expect(panelFor(component, 'history')).toContainText('Previous release result');
  await categoryFor(component, 'history').click();
  await expect(categoryFor(component, 'history')).toHaveAttribute('aria-expanded', 'false');
  await expect(panelFor(component, 'history')).not.toBeVisible();
  await queued.click();
  await expectOpen(component, 'queued');
  await component.getByRole('textbox', { name: 'Message draft' }).click();
  await expect(queued).toHaveAttribute('aria-expanded', 'false');
  await expect(panelFor(component, 'queued')).not.toBeVisible();
});

test('narrow tray keeps queued inputs and past events distinct after the watch fires', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 });
  const component = await mount(Host, { props: { queued: true } });
  await component.getByRole('button', { name: 'Fire watch' }).click();
  await expect(categoryFor(component, 'hooks')).toHaveCount(0);
  await openCategory(component, 'queued');
  await expect(rowFor(component, QUEUED_ROW)).toBeVisible();
  await expect(rowFor(component, HISTORY_ROW)).not.toBeVisible();
  await page.keyboard.press('ArrowRight');
  const history = categoryFor(component, 'history');
  await expect(history).toBeFocused();
  await expect(history).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Enter');
  await expectOpen(component, 'history');
  await expect(rowFor(component, HISTORY_ROW)).toBeVisible();
  await expect(rowFor(component, QUEUED_ROW)).not.toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('default condensed card retains its Waiting disclosure', async ({ mount }) => {
  const component = await mount(Host, { props: { tray: false } });
  const summary = component.getByTestId('event-subscriptions-summary');
  await expect(summary).toContainText('Waiting');
  await summary.click();
  await expect(component.getByTestId('event-subscriptions-body')).toBeVisible();
});

test('nontray mixed card keeps its existing Waiting heading and attention badge', async ({
  mount,
}) => {
  const component = await mount(Host, {
    props: { tray: false, attention: true, queued: true, history: true },
  });
  const summary = component.getByTestId('event-subscriptions-summary');
  await expect(summary).toContainText('Waiting');
  await expect(summary).toContainText('Needs attention');
  await summary.click();
  await expect(component.getByRole('button', { name: 'Manage queued input' })).toBeVisible();
  await expect(component.getByRole('button', { name: 'Review previous event' })).toBeVisible();
});

test('mixed watches and queued inputs retain keyboard management and the draft', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 });
  const component = await mount(Host, { props: { queued: true, history: true } });
  const draft = component.getByRole('textbox', { name: 'Message draft' });
  await draft.fill('Keep this unfinished reply');
  await openCategory(component, 'hooks');
  await openRowDetails(rowFor(component, 'release'));
  const hook = detailsFor(page, 'release');
  await expect(hook.getByRole('button', { name: 'Run now', exact: true })).toBeVisible();
  await expect(hook.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
  await page.keyboard.press('Escape');
  const queued = categoryFor(component, 'queued');
  await openCategory(component, 'queued');
  await openRowDetails(rowFor(component, QUEUED_ROW));
  await expect(detailsFor(page, QUEUED_ROW)).toContainText('Queued release result');
  await page.keyboard.press('Escape');
  await expect(rowFor(component, QUEUED_ROW)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(queued).toBeFocused();
  const history = categoryFor(component, 'history');
  await openCategory(component, 'history');
  await rowFor(component, HISTORY_ROW).click();
  await expect(detailsFor(page, HISTORY_ROW)).toContainText('Previous release result');
  await page.keyboard.press('Escape');
  await expect(rowFor(component, HISTORY_ROW)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(history).toBeFocused();
  await expect(history).toHaveAttribute('aria-expanded', 'false');
  await expect(draft).toHaveValue('Keep this unfinished reply');
});

test('tray follows authoritative attention, watch, queued and history transitions', async ({
  mount,
  page,
}) => {
  const component = await mount(Host, { props: { attention: true, queued: true, history: true } });
  const queued = categoryFor(component, 'queued');
  await expect(queued).toHaveAttribute('data-attention', 'true');
  await component.getByRole('button', { name: 'Clear attention', exact: true }).click();
  await expect(queued).toHaveAttribute('data-attention', 'false');
  await expect(queued).not.toHaveAccessibleName(/needs attention/i);
  await expect(categoryFor(component, 'hooks')).toBeVisible();
  await component.getByRole('button', { name: 'Fire watch', exact: true }).click();
  await expect(categoryFor(component, 'hooks')).toHaveCount(0);
  await openCategory(component, 'queued');
  await expect(rowFor(component, QUEUED_ROW)).toBeVisible();
  await page.keyboard.press('Escape');
  await component.getByRole('button', { name: 'Clear queued input', exact: true }).click();
  await expect(queued).toHaveCount(0);
  await openCategory(component, 'history');
  await expect(rowFor(component, HISTORY_ROW)).toBeVisible();
  await page.keyboard.press('Escape');
  await component.getByRole('button', { name: 'Clear history', exact: true }).click();
  await expect(component.getByTestId('subscription-utility-area')).toBeHidden();
});

for (const theme of ['light', 'dark'] as const) {
  test(`many watches stay reachable by keyboard and manageable in ${theme}`, async ({
    mount,
    page,
  }, info) => {
    await page.setViewportSize({ width: 390, height: 700 });
    const component = await mount(Host, { props: { manyWatches: true, theme } });
    const tray = component.getByTestId('watch-tray');
    const categories = component.getByTestId('watch-tray-category');
    await expect(categories).toHaveCount(3);
    await expect(tray).not.toContainText('Another conversation');
    await expect(tray).not.toContainText('Expired timer');
    await expect(
      component.locator('[data-testid="watch-tray-category"][tabindex="0"]'),
    ).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await categories.first().focus();
    for (let index = 0; index < 3; index++) {
      const category = categories.nth(index);
      await expect(category).toBeFocused();
      await expect(category).toBeInViewport();
      await expect(category).toHaveAttribute('aria-expanded', 'false');
      await page.keyboard.press('Enter');
      await expectOpen(component, (await category.getAttribute('data-watch-category')) ?? '');
      await info.attach(`watch-tray-${theme}-${index}.png`, {
        body: await component.screenshot(),
        contentType: 'image/png',
      });
      await page.keyboard.press('ArrowRight');
    }
    await expect(categories.first()).toBeFocused();
    for (const [category, id] of [
      ['prs', 'pr-watch-1'],
      ['prs', 'pr-watch-2'],
      ['hooks', 'release'],
      ['hooks', 'hook-build'],
      ['hooks', 'hook-review'],
      ['scripts', 'script-watch-1'],
      ['scripts', 'script-watch-2'],
    ] as const) {
      await openCategory(component, category);
      const row = rowFor(component, id);
      await expect(row).toBeVisible();
      await openRowDetails(row);
      const details = detailsFor(page, id);
      await expect(details).toBeVisible();
      if (category === 'hooks') {
        if (id === 'hook-review')
          await expect(
            details.getByRole('button', { name: 'Run now', exact: true }),
          ).toBeDisabled();
        else
          await expect(details.getByRole('button', { name: 'Run now', exact: true })).toBeEnabled();
        await expect(details.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
        await expect(details).toContainText('every 10m');
        await expect(details).toContainText('0 runs');
        for (const name of [
          'View script',
          'Cancel',
          ...(id === 'hook-review' ? [] : ['Run now']),
        ]) {
          const action = details.getByRole('button', { name, exact: true });
          await action.focus();
          await expect(action).toBeFocused();
          await expect(action).toBeInViewport();
        }
      } else if (category === 'prs') {
        for (const action of [
          'monitored-pr-open-in-app-action',
          'monitored-pr-open-external-action',
          'monitored-pr-check-flush-action',
          'monitored-pr-cancel-action',
        ]) {
          const control = details.getByTestId(action);
          await expect(control).toBeEnabled();
          await control.focus();
          await expect(control).toBeFocused();
          await expect(control).toBeInViewport();
        }
        await details.getByTestId('monitored-pr-check-flush-action').press('Enter');
      } else {
        await expect(
          details.getByRole('button', {
            name: new RegExp(`Actions for Verify release ${id.endsWith('1') ? 1 : 2}`, 'i'),
          }),
        ).toBeEnabled();
        await expect(details).toContainText('This script is no longer available.');
      }
      // Return to the card after checking its controls so Escape tests the
      // popover itself, rather than a nested icon tooltip.
      await details.focus();
      await expect(details).toBeFocused();
      await info.attach(`watch-detail-${id}-${theme}.png`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      await page.keyboard.press('Escape');
      await expect(details).toHaveCount(0);
      await expect(row).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(categoryFor(component, category)).toBeFocused();
    }
    await component.getByRole('textbox', { name: 'Message draft' }).fill('Keep the release draft');
    await page.setViewportSize({ width: 640, height: 700 });
    await component.getByRole('button', { name: 'Fire watch', exact: true }).click();
    await expect(categories).toHaveCount(0);
    await expect(component.getByRole('textbox', { name: 'Message draft' })).toHaveValue(
      'Keep the release draft',
    );
  });
}
