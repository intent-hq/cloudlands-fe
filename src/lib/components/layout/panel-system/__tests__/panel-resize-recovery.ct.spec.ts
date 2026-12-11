import { expect, test } from '../../../../../test/ct-test';
import fs from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import PanelResizeRecoveryHarness from './mocks/PanelResizeRecoveryHarness.svelte';

const shotDir = process.env.CAPTURE_SHOTS_DIR;

async function captureShot(component: Locator, name: string): Promise<void> {
  if (!shotDir) return;
  fs.mkdirSync(shotDir, { recursive: true });
  await component
    .getByTestId('resize-recovery-host')
    .screenshot({ path: path.join(shotDir, `${name}.png`) });
}

async function readPanelGeometry(
  component: Locator,
): Promise<{ widths: number[]; lefts: number[]; handleLefts: number[] }> {
  return component.evaluate(() => {
    const panels = Array.from(
      document.querySelectorAll<HTMLElement>(
        '.panel-split-container.horizontal > .panel-split-child',
      ),
    );
    const handles = Array.from(
      document.querySelectorAll<HTMLElement>(
        '.panel-split-container.horizontal > .panel-split-handle-wrapper .panel-split-handle',
      ),
    );
    return {
      widths: panels.map((element) => element.getBoundingClientRect().width),
      lefts: panels.map((element) => element.getBoundingClientRect().left),
      handleLefts: handles.map((element) => element.getBoundingClientRect().left),
    };
  });
}

async function waitForStableWidths(component: Locator): Promise<number[]> {
  let widths: number[] = [];
  await expect
    .poll(async () => {
      const first = await readPanelGeometry(component);
      await component.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
      const second = await readPanelGeometry(component);
      widths = second.widths;
      const same = (a: number[], b: number[]) =>
        a.length === b.length && a.every((value, index) => Math.abs(value - b[index]) < 0.5);
      return (
        first.widths.length > 0 &&
        first.widths.every((width) => width > 0) &&
        same(first.widths, second.widths) &&
        same(first.lefts, second.lefts) &&
        same(first.handleLefts, second.handleLefts)
      );
    })
    .toBe(true);
  return widths;
}

async function dragSplitHandle(page: Page, handleIndex: number, deltaX: number): Promise<void> {
  const handle = page
    .locator('.panel-split-container.horizontal > .panel-split-handle-wrapper .panel-split-handle')
    .nth(handleIndex);
  await expect(handle).toBeVisible();
  const box = (await handle.boundingBox())!;
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + deltaX, startY, { steps: 8 });
  await page.mouse.up();
}

for (const { label, viewportWidth, deviceScaleFactor } of [
  { label: '100% DPI subpixel floor (1211px)', viewportWidth: 1211, deviceScaleFactor: 1 },
  { label: '125% Windows DPI scaling (1214px)', viewportWidth: 1214, deviceScaleFactor: 1.25 },
  { label: '150% Windows DPI scaling (1210px)', viewportWidth: 1210, deviceScaleFactor: 1.5 },
]) {
  test.describe(label, () => {
    test.use({ deviceScaleFactor });

    test('shrinks browser panel back after dragging it all the way to the minimum sibling floor', async ({
      mount,
      page,
    }) => {
      await page.setViewportSize({ width: viewportWidth + 40, height: 600 });
      const component = await mount(PanelResizeRecoveryHarness, {
        props: { viewportWidth, panelTypes: ['note', 'browser'] },
      });

      const initial = await waitForStableWidths(component);
      expect(initial).toHaveLength(2);

      // Drag left past the 10% floor to expand the browser panel to maximum extent.
      await dragSplitHandle(page, 0, -900);
      const expanded = await waitForStableWidths(component);
      expect(expanded[1]).toBeGreaterThan(initial[1] + 200);
      expect(expanded[0]).toBeLessThan(initial[0] - 200);
      if (deviceScaleFactor === 1.25) await captureShot(component, '01-expanded-to-floor-125dpi');

      // Now drag right to shrink the browser panel back.
      await dragSplitHandle(page, 0, 260);
      const shrunk = await waitForStableWidths(component);
      expect(shrunk[0]).toBeGreaterThan(expanded[0] + 200);
      expect(shrunk[1]).toBeLessThan(expanded[1] - 200);
      if (deviceScaleFactor === 1.25) await captureShot(component, '02-shrunk-back-125dpi');
    });
  });
}

test('shrinks a left-side browser panel after expanding it all the way to the right floor', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 1260, height: 600 });
  const component = await mount(PanelResizeRecoveryHarness, {
    props: { viewportWidth: 1211, panelTypes: ['browser', 'note'] },
  });

  const initial = await waitForStableWidths(component);
  await dragSplitHandle(page, 0, 900);
  const expanded = await waitForStableWidths(component);
  expect(expanded[0]).toBeGreaterThan(initial[0] + 200);

  await dragSplitHandle(page, 0, -260);
  const shrunk = await waitForStableWidths(component);
  expect(shrunk[0]).toBeLessThan(expanded[0] - 200);
  expect(shrunk[1]).toBeGreaterThan(expanded[1] + 200);
});

test('keeps both dividers responsive in a 3-column layout after one panel hits the 10% floor', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 1260, height: 600 });
  const component = await mount(PanelResizeRecoveryHarness, {
    props: { viewportWidth: 1211, panelTypes: ['note', 'note', 'browser'] },
  });

  const initial = await waitForStableWidths(component);
  expect(initial).toHaveLength(3);

  // Push panel 0 down to its 10% floor.
  await dragSplitHandle(page, 0, -900);
  const atFloor = await waitForStableWidths(component);
  expect(atFloor[0]).toBeLessThan(initial[0] - 150);

  // Drag the second divider while panel 0 sits at the subpixel-rounded 10% floor.
  await dragSplitHandle(page, 1, -180);
  const afterSecondDivider = await waitForStableWidths(component);
  expect(afterSecondDivider[2]).toBeGreaterThan(atFloor[2] + 120);

  // Drag the first divider back right.
  await dragSplitHandle(page, 0, 180);
  const recovered = await waitForStableWidths(component);
  expect(recovered[0]).toBeGreaterThan(atFloor[0] + 120);
  await captureShot(component, '03-three-column-recovered');
});

test('clears dominant expansion and keeps the new width when dragging an expanded browser divider', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 1260, height: 600 });
  const component = await mount(PanelResizeRecoveryHarness, {
    props: { viewportWidth: 1211, panelTypes: ['note', 'browser'] },
  });

  await waitForStableWidths(component);
  await component.getByTestId('expand-last-panel').click({ force: true });
  await expect(component.getByTestId('resize-recovery-host')).toHaveAttribute(
    'data-expanded-panel-id',
    'p2',
  );
  const expanded = await waitForStableWidths(component);

  await dragSplitHandle(page, 0, 220);
  await expect(component.getByTestId('resize-recovery-host')).toHaveAttribute(
    'data-expanded-panel-id',
    '',
  );
  const shrunk = await waitForStableWidths(component);
  expect(shrunk[0]).toBeGreaterThan(expanded[0] + 160);
  expect(shrunk[1]).toBeLessThan(expanded[1] - 160);
  await captureShot(component, '04-dominant-expanded-shrunk');
});

test('clears panel-resizing body class if the window blurs mid-drag', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1260, height: 600 });
  const component = await mount(PanelResizeRecoveryHarness, {
    props: { viewportWidth: 1211, panelTypes: ['note', 'browser'] },
  });

  await waitForStableWidths(component);
  const handle = page
    .locator('.panel-split-container.horizontal > .panel-split-handle-wrapper .panel-split-handle')
    .first();
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect
    .poll(() => page.evaluate(() => document.body.classList.contains('panel-resizing')))
    .toBe(true);

  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect
    .poll(() => page.evaluate(() => document.body.classList.contains('panel-resizing')))
    .toBe(false);
  await page.mouse.up();
});
