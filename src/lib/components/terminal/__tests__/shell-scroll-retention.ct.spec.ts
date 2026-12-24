import { expect, test } from '../../../../test/ct-test';
import ShellScrollRetentionHarness from './mocks/ShellScrollRetentionHarness.svelte';

test('ScriptOutputViewer retains scrolled-up position and continues tail-following across workspace switch unmount/remount', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 600 });
  const component = await mount(ShellScrollRetentionHarness, {
    props: { mode: 'script', mounted: true },
  });
  await expect(component).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('.xterm-screen')).toBeVisible();
  await expect(page.getByTestId('chat-floating-scroll-to-bottom-button')).toHaveCount(0);

  const xtermRows = page.locator('.xterm-rows');

  // Wait for initial 180-line snapshot to settle at the end.
  await expect.poll(async () => xtermRows.innerText()).toContain('Line 180 output');

  // Switch away (unmount) while at the end, append output while away, switch back (remount):
  // should land at the end and continue following live output.
  await component.update({ props: { mode: 'script', mounted: false } });
  await expect(page.locator('.xterm-screen')).toHaveCount(0);
  await component.update({ props: { mode: 'script', mounted: true } });
  await expect(page.locator('.xterm-screen')).toBeVisible();
  await expect.poll(async () => xtermRows.innerText()).toContain('Line 180 output');

  await page.evaluate(() => {
    (
      window as unknown as { __shellScrollTest: { appendScriptLines(s: string): void } }
    ).__shellScrollTest.appendScriptLines('Line 181 live\nLine 182 live\n');
  });
  await expect.poll(async () => xtermRows.innerText()).toContain('Line 182 live');
  await expect(page.getByTestId('chat-floating-scroll-to-bottom-button')).toHaveCount(0);

  // Scroll up well into the middle using real mouse wheel over the xterm viewport.
  const box = await page.locator('.xterm-screen').boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await expect
    .poll(async () => {
      // eslint-disable-next-line intent/no-raw-mouse-wheel-in-ct -- xterm 6.0.0 uses a virtual ScrollableElement (no native scrollTop); polled until the viewport scrolls up
      await page.mouse.wheel(0, -360);
      const text = await xtermRows.innerText();
      return !text.includes('Line 182 live') && !text.includes('Line 170 output');
    })
    .toBe(true);
  await expect(page.getByTestId('chat-floating-scroll-to-bottom-button')).toBeVisible();
  const scrolledTextBefore = await xtermRows.innerText();
  expect(scrolledTextBefore).not.toContain('Line 182 live');
  expect(scrolledTextBefore).not.toContain('Line 001 output');

  // Switch away and back: must retain scrolled-up position (not reset to Line 001 or jump to end).
  await component.update({ props: { mode: 'script', mounted: false } });
  await expect(page.locator('.xterm-screen')).toHaveCount(0);
  await component.update({ props: { mode: 'script', mounted: true } });
  await expect(page.locator('.xterm-screen')).toBeVisible();
  await expect(page.getByTestId('chat-floating-scroll-to-bottom-button')).toBeVisible();

  await expect.poll(async () => xtermRows.innerText()).toBe(scrolledTextBefore);
});

test('MachineRunOutput follows the end and retains a scrolled-up position across unmount/remount', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 600 });
  const component = await mount(ShellScrollRetentionHarness, {
    props: { mode: 'machine-run', mounted: true },
  });
  await expect(component).toHaveAttribute('data-ready', 'true');
  const scroller = page.locator('[data-machine-run-output]');
  await expect(scroller.locator('pre')).toContainText('Line 180 output');

  // Starts pinned to the end.
  await expect
    .poll(() => scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight <= 8))
    .toBe(true);

  // Scroll up into the middle.
  await scroller.evaluate((el) => {
    el.scrollTop = 320;
    el.dispatchEvent(new Event('scroll'));
  });
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(320);

  // Unmount and remount: keeps scrollTop = 320 instead of resetting to 0.
  await component.update({ props: { mode: 'machine-run', mounted: false } });
  await expect(scroller).toHaveCount(0);
  await component.update({ props: { mode: 'machine-run', mounted: true } });
  await expect(scroller.locator('pre')).toContainText('Line 180 output');
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(320);

  // Scroll back to end, unmount/remount, and append output: continues following the end.
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    el.dispatchEvent(new Event('scroll'));
  });
  await component.update({ props: { mode: 'machine-run', mounted: false } });
  await component.update({ props: { mode: 'machine-run', mounted: true } });
  await expect(scroller.locator('pre')).toContainText('Line 180 output');
  await page.evaluate(() => {
    (
      window as unknown as { __shellScrollTest: { appendMachineRunLines(s: string): void } }
    ).__shellScrollTest.appendMachineRunLines('Line 181 remote\nLine 182 remote\n');
  });
  await expect(scroller.locator('pre')).toContainText('Line 182 remote');
  await expect
    .poll(() => scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight <= 8))
    .toBe(true);
});

test('Terminal retains scrolled-up position and continues tail-following across workspace switch detach/reattach', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 600 });
  const component = await mount(ShellScrollRetentionHarness, {
    props: { mode: 'terminal', mounted: true },
  });
  await expect(component).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('.xterm-screen')).toBeVisible();

  const getState = () =>
    page.evaluate(() =>
      (
        window as unknown as {
          __shellScrollTest: {
            getTerminalState(): { viewportY: number; baseY: number } | null;
          };
        }
      ).__shellScrollTest.getTerminalState(),
    );

  // Starts at bottom (following).
  await expect
    .poll(async () => {
      const s = await getState();
      return s !== null && s.baseY > 50 && s.viewportY === s.baseY;
    })
    .toBe(true);

  // Switch away while at bottom, print new lines, switch back: stays at bottom and follows.
  await component.update({ props: { mode: 'terminal', mounted: false } });
  await expect(page.locator('.xterm-screen')).toHaveCount(0);
  await page.evaluate(() => {
    (
      window as unknown as { __shellScrollTest: { appendTerminalLines(s: string): void } }
    ).__shellScrollTest.appendTerminalLines('Line 181 while away\nLine 182 while away\n');
  });
  await component.update({ props: { mode: 'terminal', mounted: true } });
  await expect(page.locator('.xterm-screen')).toBeVisible();
  await expect
    .poll(async () => {
      const s = await getState();
      return s !== null && s.viewportY === s.baseY;
    })
    .toBe(true);

  // Scroll up using real mouse wheel, switch away, print more lines, switch back: retains position.
  const box = await page.locator('.xterm-screen').boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await expect
    .poll(async () => {
      // eslint-disable-next-line intent/no-raw-mouse-wheel-in-ct -- xterm 6.0.0 uses a virtual ScrollableElement (no native scrollTop); polled until the viewport scrolls up
      await page.mouse.wheel(0, -600);
      const s = await getState();
      return s !== null && s.viewportY > 0 && s.viewportY < s.baseY - 10;
    })
    .toBe(true);
  const scrolledViewportY = (await getState())!.viewportY;

  await component.update({ props: { mode: 'terminal', mounted: false } });
  await expect(page.locator('.xterm-screen')).toHaveCount(0);
  await page.evaluate(() => {
    (
      window as unknown as { __shellScrollTest: { appendTerminalLines(s: string): void } }
    ).__shellScrollTest.appendTerminalLines('Line 183 while scrolled\n');
  });
  await component.update({ props: { mode: 'terminal', mounted: true } });
  await expect(page.locator('.xterm-screen')).toBeVisible();
  await expect.poll(async () => (await getState())?.viewportY).toBe(scrolledViewportY);
});
