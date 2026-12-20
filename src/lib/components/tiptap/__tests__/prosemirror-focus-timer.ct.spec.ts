/**
 * Regression test for the prosemirror-view focus-timer patch
 * (intent-hq/intent#11715, intent-hq/intent#11716).
 *
 * On focus, prosemirror-view arms a 20ms timer that restores the state
 * selection when the DOM caret still sits where it was at focus. Chromium
 * puts that caret at the text start, so a Home press right after a click
 * lands on the same point. When the renderer is busy, the timer can run
 * before ProseMirror reads Home's selectionchange, and it snapped the caret
 * back to the click position. This test holds the timer and the
 * selectionchange, then runs them in that order, without waiting on time.
 */
import { test, expect } from '../../../../test/ct-test';
import ChoiceQuestionHarness from './ChoiceQuestionHarness.svelte';

type HeldWindow = Window & {
  __heldFocusTimers?: Array<() => void>;
  __holdSelectionChange?: boolean;
  __heldSelectionChange?: boolean;
};

test('keeps a Home press after click when the focus timer runs before selectionchange', async ({
  mount,
  page,
}) => {
  const component = await mount(ChoiceQuestionHarness, { props: { initialText: 'Test question' } });

  await page.evaluate(() => {
    const w = window as HeldWindow;
    w.__heldFocusTimers = [];
    const realSetTimeout = window.setTimeout;
    window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
      if (delay === 20 && typeof handler === 'function') {
        w.__heldFocusTimers!.push(() => handler(...args));
        return 0;
      }
      return realSetTimeout(handler, delay, ...args);
    }) as typeof window.setTimeout;
    window.addEventListener(
      'selectionchange',
      (event) => {
        if (!w.__holdSelectionChange) return;
        w.__heldSelectionChange = true;
        event.stopImmediatePropagation();
      },
      true,
    );
    document.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Home') w.__holdSelectionChange = true;
      },
      true,
    );
  });

  await component.locator('[data-testid="editable-content"]').click();
  await page.keyboard.press('Home');

  const heldTimers = await page.evaluate(() => {
    const w = window as HeldWindow;
    const timers = w.__heldFocusTimers ?? [];
    for (const run of timers) run();
    w.__holdSelectionChange = false;
    if (w.__heldSelectionChange) document.dispatchEvent(new Event('selectionchange'));
    return timers.length;
  });
  expect(heldTimers).toBeGreaterThan(0);

  await page.keyboard.type('Start: ');
  await expect(component.getByText(/Start: Test question/)).toBeVisible();
});
