import { expect, test } from '../../../../../test/ct-test';
import type { Locator } from '@playwright/test';
import PanelRightmostColumnSelectorHarness from './mocks/PanelRightmostColumnSelectorHarness.svelte';

test.afterEach(async ({ page }, testInfo) => {
  await testInfo.attach('column-limit-final-state', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
});

async function panelIds(component: Locator) {
  const value = await component.getByTestId('panel-layout-state').getAttribute('data-panel-ids');
  return value?.split(',').filter(Boolean) ?? [];
}

async function actionButtonOwners(component: Locator) {
  return component
    .locator('[data-panel-tabless-header] [data-testid="panel-actions-trigger"]')
    .evaluateAll((buttons) =>
      buttons.map((button) => button.closest('[data-panel-id]')?.getAttribute('data-panel-id')),
    );
}

async function closeButtonOwners(component: Locator) {
  return component
    .locator('[data-panel-tabless-header] [data-testid="panel-close-button"]')
    .evaluateAll((buttons) =>
      buttons.map((button) => button.closest('[data-panel-id]')?.getAttribute('data-panel-id')),
    );
}

async function addColumn(component: Locator) {
  await component.getByTestId('add-column-fixture').click();
}

test('keeps populated and empty panel focus indicators usable as the column count grows', async ({
  mount,
  page,
}) => {
  const component = await mount(PanelRightmostColumnSelectorHarness);
  const actionButtons = component.locator(
    '[data-panel-tabless-header] [data-testid="panel-actions-trigger"]',
  );
  const layoutState = component.getByTestId('panel-layout-state');

  await expect(component.locator('[data-panel-column-count-trigger]')).toHaveCount(0);
  await expect(component.locator('[data-panel-column-count-popover]')).toHaveCount(0);
  await expect(actionButtons).toHaveCount(1);
  expect(await actionButtonOwners(component)).toEqual(['initial-panel']);
  const singlePanel = component.locator('[data-panel-id="initial-panel"]');
  await expect(singlePanel).toHaveAttribute('data-focus-border-visible', 'false');
  const singlePanelStyle = await singlePanel.evaluate((node) => {
    const style = getComputedStyle(node);
    return { color: style.borderTopColor };
  });
  expect(singlePanelStyle.color).toBe('rgba(0, 0, 0, 0)');

  await addColumn(component);
  await expect(layoutState).toHaveAttribute('data-column-count', '2');
  const idsAtTwo = await panelIds(component);
  expect(idsAtTwo).toHaveLength(2);
  await expect(actionButtons).toHaveCount(1);
  expect(await actionButtonOwners(component)).toEqual(['initial-panel']);
  expect(await closeButtonOwners(component)).toEqual(idsAtTwo);
  const emptyAtTwo = component.locator(`[data-panel-id="${idsAtTwo.at(-1)}"]`);
  await expect(emptyAtTwo).toHaveAttribute('data-empty-panel-surface', 'true');
  await expect(emptyAtTwo.locator('[data-empty-panel-header]')).toHaveCount(1);

  await addColumn(component);
  await expect(layoutState).toHaveAttribute('data-column-count', '3');
  const idsAtThree = await panelIds(component);
  expect(idsAtThree).toHaveLength(3);
  await expect(actionButtons).toHaveCount(1);
  expect(await actionButtonOwners(component)).toEqual(['initial-panel']);
  expect(await closeButtonOwners(component)).toEqual(idsAtThree);
  for (const panelId of idsAtThree) {
    const panel = component.locator(`[data-panel-id="${panelId}"]`);
    await panel.click({ position: { x: 12, y: 90 } });
    await expect(layoutState).toHaveAttribute('data-focused-panel-id', panelId);
    await expect(panel).toHaveAttribute('data-focused', 'true');
    const focusedHeader = panel.locator('[data-panel-tabless-header]');
    await expect(focusedHeader).toHaveAttribute('data-column-focused', '');
    const focusedStyle = await panel.evaluate((node) => {
      const style = getComputedStyle(node);
      return {
        borderTopColor: style.borderTopColor,
      };
    });
    expect(focusedStyle.borderTopColor).not.toBe('rgba(0, 0, 0, 0)');
    const panelBorders = await component.locator('[data-panel-id]').evaluateAll((panels) =>
      panels.map((node) => ({
        color: getComputedStyle(node).borderTopColor,
        focused: node.getAttribute('data-focused'),
        width: getComputedStyle(node).borderTopWidth,
      })),
    );
    expect(
      panelBorders.every(({ color, focused, width }) => {
        if (focused === 'true') return Number.parseFloat(width) > 0 && color !== 'rgba(0, 0, 0, 0)';
        return color === 'rgba(0, 0, 0, 0)';
      }),
    ).toBe(true);
    await expect(component.locator('[data-column-focused]')).toHaveCount(1);
  }
  await page.emulateMedia({ forcedColors: 'active' });
  const forcedColorStyle = await component.locator('[data-focused="true"]').evaluate((node) => {
    const probe = document.createElement('span');
    probe.style.color = 'Highlight';
    node.append(probe);
    const highlightColor = getComputedStyle(probe).color;
    probe.remove();
    const style = getComputedStyle(node);
    return {
      borderTopColor: style.borderTopColor,
      borderVisible:
        Number.parseFloat(style.borderTopWidth) > 0 &&
        style.borderTopStyle !== 'none' &&
        style.borderTopStyle !== 'hidden',
      highlightColor,
    };
  });
  expect(forcedColorStyle).toEqual({
    borderTopColor: forcedColorStyle.highlightColor,
    borderVisible: true,
    highlightColor: forcedColorStyle.highlightColor,
  });
  await page.emulateMedia({ forcedColors: 'none' });
  const rightmost = component.locator(`[data-panel-id="${idsAtThree.at(-1)}"]`);
  await expect(rightmost).toHaveAttribute('data-empty-panel-surface', 'true');
  const emptyHeader = rightmost.locator('[data-empty-panel-header]');
  await expect(emptyHeader).toHaveCount(1);

  await addColumn(component);
  await expect(layoutState).toHaveAttribute('data-column-count', '4');
  const idsAtFour = await panelIds(component);
  expect(idsAtFour).toHaveLength(4);
  await expect(actionButtons).toHaveCount(1);
  expect(await actionButtonOwners(component)).toEqual(['initial-panel']);
  expect(await closeButtonOwners(component)).toEqual(idsAtFour);
  const rightmostAtFour = component.locator(`[data-panel-id="${idsAtFour.at(-1)}"]`);
  await expect(rightmostAtFour).toHaveAttribute('data-empty-panel-surface', 'true');
  await expect(rightmostAtFour.locator('[data-empty-panel-header]')).toHaveCount(1);

  await component
    .getByTestId('populate-rightmost-panel')
    .evaluate((button: HTMLButtonElement) => button.click());
  await expect(rightmostAtFour).not.toHaveAttribute('data-empty-panel-surface', 'true');
  await expect(rightmostAtFour.locator('[data-empty-panel-header]')).toHaveCount(0);
  await expect(rightmostAtFour.locator('[data-panel-content-header]')).toHaveCount(1);
  await expect(component.locator('[data-panel-column-count-trigger]')).toHaveCount(0);
  await expect(actionButtons).toHaveCount(2);
  expect(await actionButtonOwners(component)).toEqual(['initial-panel', idsAtFour.at(-1)]);
  for (const button of await actionButtons.all()) {
    await expect(button).toBeVisible();
  }
});

test('adds and focuses empty rightmost columns until the four-column limit', async ({ mount }) => {
  const component = await mount(PanelRightmostColumnSelectorHarness);
  const actionButtons = component.locator(
    '[data-panel-tabless-header] [data-testid="panel-actions-trigger"]',
  );
  const layoutState = component.getByTestId('panel-layout-state');

  for (const count of [2, 3, 4]) {
    await addColumn(component);
    await expect(layoutState).toHaveAttribute('data-column-count', String(count));
    const ids = await panelIds(component);
    const rightmostPanelId = ids.at(-1)!;
    await expect(layoutState).toHaveAttribute('data-focused-panel-id', rightmostPanelId);
    await expect(actionButtons).toHaveCount(1);
    expect(await actionButtonOwners(component)).toEqual(['initial-panel']);
    expect(await closeButtonOwners(component)).toEqual(ids);
    await expect(component.locator(`[data-panel-id="${rightmostPanelId}"]`)).toHaveAttribute(
      'data-empty-panel-surface',
      'true',
    );
  }

  await expect(actionButtons).toHaveCount(1);
  await expect(component.getByTestId('add-column-fixture')).toBeDisabled();
  await expect(layoutState).toHaveAttribute('data-column-count', '4');
  expect(await panelIds(component)).toHaveLength(4);
});
