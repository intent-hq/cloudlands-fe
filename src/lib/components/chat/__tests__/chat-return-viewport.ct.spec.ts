import type { Locator, Page } from '@playwright/experimental-ct-svelte';
import { expect, test, wheelUntilScrolled } from '../../../../test/ct-test';
import ChatReturnHost, { type ReturnPath } from './ChatReturnHost.svelte';
import { RETURN_SAFETY_NET_TIMING } from '../chat-return-landing';

/** Outlasts every safety-net check after the reveal. */
const SAFETY_NET_QUIET_MS = RETURN_SAFETY_NET_TIMING.windowMs + 500;

// Returning to a chat (workspace switch or agent-tab switch) must never leave
// the transcript viewport parked in blank space — the switch-back skeleton
// collapses the scroll extent and a non-following viewport used to stay at
// ~0 inside the unloaded-history spacer once the rows came back.

test.setTimeout(60_000);
test.use({ viewport: { width: 900, height: 1000 } });

type Harness = {
  leave(
    path: ReturnPath,
    unread?: number,
    options?: { watchedStreaming?: boolean; appendSeenUserPrompt?: boolean },
  ): void;
  reactivate(options?: { startHydrationLoading?: boolean }): void;
  deliverSnapshot(options?: { deferSettle?: boolean }): void;
  awaitingSkeleton(): boolean;
};

const distanceFromBottom = (viewport: Locator) =>
  viewport.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop);

/** Ids of rendered (hydrated) message rows intersecting the viewport. */
const visibleRows = (viewport: Locator) =>
  viewport.evaluate((node) => {
    const box = node.getBoundingClientRect();
    return [...node.querySelectorAll<HTMLElement>('[data-message-id]')]
      .filter((row) => {
        if (row.closest('[data-lazy-visible="false"]')) return false;
        if (!row.textContent?.trim()) return false;
        const rect = row.getBoundingClientRect();
        return rect.height > 0 && rect.bottom > box.top + 1 && rect.top < box.bottom - 1;
      })
      .map((row) => row.dataset.messageId!);
  });

async function openChat(page: Page, mounted: Promise<Locator>) {
  const component = await mounted;
  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  await expect(component.locator('[data-message-id="m-999"]').first()).toBeVisible();
  await expect.poll(() => distanceFromBottom(viewport)).toBeLessThan(3);
  return { component, viewport };
}

/** Let the unloaded-history spacer reconcile (quiet window). */
async function waitForSpacer(viewport: Locator) {
  await expect.poll(() => viewport.evaluate((node) => node.scrollHeight)).toBeGreaterThan(4000);
}

async function scrollUp(viewport: Locator) {
  await waitForSpacer(viewport);
  await wheelUntilScrolled(viewport, { deltaY: -600 });
  await expect.poll(() => distanceFromBottom(viewport)).toBeGreaterThan(300);
}

async function reactivateAndDeliver(page: Page, viewport: Locator) {
  // eslint-disable-next-line intent/no-wait-for-timeout-in-ct -- quiet period: the time away from the chat.
  await page.waitForTimeout(150);
  // Watch every DOM mutation from reactivate through snapshot delivery: the
  // switch-back skeleton must never flash, even transiently on remounts.
  await page.evaluate(() => {
    const win = window as unknown as {
      __skeletonSeen?: boolean;
      __skeletonObserver?: MutationObserver;
    };
    win.__skeletonSeen =
      document.querySelector('[data-testid="chat-transcript-skeleton"]') !== null;
    win.__skeletonObserver?.disconnect();
    const observer = new MutationObserver(() => {
      if (document.querySelector('[data-testid="chat-transcript-skeleton"]')) {
        win.__skeletonSeen = true;
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    win.__skeletonObserver = observer;
  });
  await page.evaluate(() => (window as unknown as { chatReturn: Harness }).chatReturn.reactivate());
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { chatReturn: Harness }).chatReturn.awaitingSkeleton(),
      ),
    )
    .toBe(true);
  // Every return path (same-instance and remount) keeps its Redux-retained
  // transcript painted while the switch-back snapshot is in flight — no
  // chat → skeleton → chat flicker.
  await expect(page.getByTestId('chat-transcript-skeleton')).toHaveCount(0);
  await expect.poll(() => visibleRows(viewport), { timeout: 1500 }).not.toEqual([]);
  // eslint-disable-next-line intent/no-wait-for-timeout-in-ct -- quiet period: the gate window before the snapshot lands.
  await page.waitForTimeout(250);
  await page.evaluate(() =>
    (window as unknown as { chatReturn: Harness }).chatReturn.deliverSnapshot(),
  );
  await expect(page.getByTestId('chat-transcript-skeleton')).toHaveCount(0);
  const skeletonSeen = await page.evaluate(() => {
    const win = window as unknown as {
      __skeletonSeen?: boolean;
      __skeletonObserver?: MutationObserver;
    };
    win.__skeletonObserver?.disconnect();
    win.__skeletonObserver = undefined;
    return win.__skeletonSeen === true;
  });
  expect(skeletonSeen).toBe(false);
}

async function returnTo(page: Page, viewport: Locator, path: ReturnPath, unread = 0) {
  await page.evaluate(
    ([p, u]) =>
      (window as unknown as { chatReturn: Harness }).chatReturn.leave(p as ReturnPath, u as number),
    [path, unread] as const,
  );
  await reactivateAndDeliver(page, viewport);
}

const PATHS: ReturnPath[] = [
  'workspace-quick',
  'workspace-rebuilt',
  'workspace-dropped',
  'tab-quick',
  'tab-rebuilt',
];

for (const path of PATHS) {
  for (const start of ['bottom', 'scrolled'] as const) {
    test(`${path} return from ${start} shows hydrated rows`, async ({ mount, page }) => {
      const { component, viewport } = await openChat(page, mount(ChatReturnHost));
      let readingRow: string | undefined;
      if (start === 'scrolled') {
        await scrollUp(viewport);
        readingRow = (await visibleRows(viewport))[0];
      }
      await returnTo(page, viewport, path);
      const reading = component.locator(`[data-message-id="${readingRow}"]`).first();
      await expect.poll(() => visibleRows(viewport), { timeout: 1500 }).not.toEqual([]);
      if (path.startsWith('workspace-') || start === 'bottom') {
        // Workspace returns (and any return from the bottom) land on the newest row.
        await expect.poll(() => distanceFromBottom(viewport), { timeout: 1500 }).toBeLessThan(3);
        await expect(component.locator('[data-message-id="m-999"]').first()).toBeInViewport();
        await expect(component.getByTestId('chat-scroll-to-bottom-button')).toHaveCount(0);
      } else {
        // Agent-tab return: the cached reading position, else the bottom.
        await expect
          .poll(
            async () =>
              (await reading.isVisible().catch(() => false)) ||
              (await distanceFromBottom(viewport)) < 3,
            { timeout: 1500 },
          )
          .toBe(true);
      }
      // eslint-disable-next-line intent/no-wait-for-timeout-in-ct -- quiet period: the landing must stay put.
      await page.waitForTimeout(500);
      expect(await visibleRows(viewport)).not.toEqual([]);
    });
  }
}

for (const path of ['workspace-quick', 'workspace-rebuilt', 'workspace-dropped'] as const) {
  for (const start of ['bottom', 'scrolled'] as const) {
    test(`${path} return from ${start} with unread lands at the divider`, async ({
      mount,
      page,
    }) => {
      const { component, viewport } = await openChat(page, mount(ChatReturnHost));
      if (start === 'scrolled') await scrollUp(viewport);
      // Every frame from leaving to the landing (including across remounts):
      // the newest unread row must never be on screen (a bottom snap before the
      // jump up to the divider).
      await page.evaluate(() => {
        const log: string[][] = [];
        (window as unknown as { returnFrames: string[][] }).returnFrames = log;
        const sample = () => {
          const node = document.querySelector<HTMLElement>(
            '[data-testid="chat-transcript-scroll-viewport"]',
          );
          if (node) {
            const box = node.getBoundingClientRect();
            log.push(
              [...node.querySelectorAll<HTMLElement>('[data-message-id]')]
                .filter((row) => {
                  const rect = row.getBoundingClientRect();
                  return rect.height > 0 && rect.bottom > box.top + 1 && rect.top < box.bottom - 1;
                })
                .map((row) => row.dataset.messageId!),
            );
          }
          if (log.length < 600) requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      });
      await returnTo(page, viewport, path, 4);
      const divider = component.locator('[data-new-messages-divider]');
      await expect(divider).toHaveCount(1, { timeout: 1500 });
      await expect(divider).toBeInViewport({ timeout: 1500 });
      // eslint-disable-next-line intent/no-wait-for-timeout-in-ct -- quiet period: the landing must stay put.
      await page.waitForTimeout(500);
      await expect(divider).toBeInViewport();
      expect(await visibleRows(viewport)).not.toEqual([]);
      const frames = await page.evaluate(
        () => (window as unknown as { returnFrames: string[][] }).returnFrames,
      );
      expect(frames.filter((rows) => rows.includes('m-1003'))).toEqual([]);
    });
  }
}

async function parkInSpacer(viewport: Locator): Promise<number> {
  // The bug's state: the viewport sits in the unloaded-history spacer and
  // nothing reacts to it. Swallow the resulting scroll event so the
  // scroll-driven paging does not fill the spacer and mask the safety net.
  const parked = await viewport.evaluate(async (node) => {
    const swallow = (event: Event) => {
      if (event.target === node) event.stopImmediatePropagation();
    };
    window.addEventListener('scroll', swallow, true);
    // Mid-spacer: away from the loaded rows and the top paging edge.
    const firstRow = node.querySelector<HTMLElement>('[data-message-id]');
    const firstRowTop = firstRow
      ? node.scrollTop + firstRow.getBoundingClientRect().top - node.getBoundingClientRect().top
      : 0;
    node.scrollTop = Math.max(0, Math.round(firstRowTop / 2 - node.clientHeight / 2));
    // Measured synchronously: the safety net may correct on its next check.
    const box = node.getBoundingClientRect();
    const blank = ![...node.querySelectorAll<HTMLElement>('[data-message-id]')].some((row) => {
      const rect = row.getBoundingClientRect();
      return rect.height > 0 && rect.bottom > box.top + 1 && rect.top < box.bottom - 1;
    });
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    window.removeEventListener('scroll', swallow, true);
    return { blank, top: node.scrollTop };
  });
  expect(parked.blank).toBe(true);
  return parked.top;
}

test('safety net moves a blank revealed viewport within 1 s and records a breadcrumb', async ({
  mount,
  page,
}) => {
  const breadcrumbs: string[] = [];
  page.on('console', (message) => {
    if (message.text().includes('chat-return-landing-correction')) breadcrumbs.push(message.text());
  });
  const { component, viewport } = await openChat(page, mount(ChatReturnHost));
  await waitForSpacer(viewport);
  // A divider landing turns follow off, so only the safety net can recover.
  await returnTo(page, viewport, 'workspace-quick', 4);
  const divider = component.locator('[data-new-messages-divider]');
  await expect(divider).toBeInViewport({ timeout: 1000 });
  const parkedAt = await page.evaluate(() => performance.now());
  await parkInSpacer(viewport);
  // A parked viewport may legitimately start a seek or history fetch, which
  // gates the safety net. Never vacuous: rows must be visible within 1 s of
  // the park, or of the end of the last busy period that followed it.
  const lateBy: number[] = [];
  await expect
    .poll(
      async () => {
        const state = await page.evaluate(() => {
          const harness = (
            window as unknown as {
              chatReturn: { busyNow(): boolean; busyLog(): { t: number; event: string }[] };
            }
          ).chatReturn;
          const ends = harness
            .busyLog()
            .filter((entry) => entry.event.endsWith(':end'))
            .map((entry) => entry.t);
          return { busy: harness.busyNow(), lastEnd: Math.max(0, ...ends), now: performance.now() };
        });
        if ((await visibleRows(viewport)).length > 0) return 'visible';
        if (state.busy) return 'busy';
        const since = state.now - Math.max(parkedAt, state.lastEnd);
        if (since > 1000) lateBy.push(Math.round(since));
        return 'waiting';
      },
      { timeout: 6000, intervals: [50] },
    )
    .toBe('visible');
  expect(lateBy).toEqual([]);
  const busyAfterPark = await page.evaluate(
    (parked) =>
      (
        window as unknown as { chatReturn: { busyLog(): { t: number; event: string }[] } }
      ).chatReturn
        .busyLog()
        .some((entry) => entry.t >= parked && entry.event.endsWith(':start')),
    parkedAt,
  );
  // Which oracle ran: a busy-path pass is not safety-net coverage.
  const oracle = busyAfterPark ? 'busy-path: rows after the last busy period' : 'safety-net';
  test.info().annotations.push({ type: 'oracle', description: oracle });
  console.log(`safety-net probe oracle: ${oracle}`);
  if (!busyAfterPark) {
    // Nothing else could have recovered the viewport: the safety net did,
    // landing on the divider and recording the breadcrumb.
    await expect(divider).toBeInViewport();
    await expect.poll(() => breadcrumbs.length).toBeGreaterThan(0);
  }
});

test('safety net never moves the viewport after user scroll input', async ({ mount, page }) => {
  const { viewport } = await openChat(page, mount(ChatReturnHost));
  await waitForSpacer(viewport);
  await returnTo(page, viewport, 'workspace-quick');
  await wheelUntilScrolled(viewport, { deltaY: -200 });
  const parkedTop = await parkInSpacer(viewport);
  // eslint-disable-next-line intent/no-wait-for-timeout-in-ct -- quiet period: the whole safety-net window must not move.
  await page.waitForTimeout(SAFETY_NET_QUIET_MS);
  expect(Math.abs((await viewport.evaluate((node) => node.scrollTop)) - parkedTop)).toBeLessThan(3);
});

test('agent-tab quick return following the bottom with the divider above stays at the bottom', async ({
  mount,
  page,
}) => {
  // Entry with a short unseen tail latches a divider and follows the bottom;
  // the divider session survives agent-tab switches.
  const { component, viewport } = await openChat(
    page,
    mount(ChatReturnHost, { props: { lastSeen: 'm-995' } }),
  );
  const divider = component.locator('[data-new-messages-divider]');
  await expect(divider).toHaveCount(1);
  // Tall rows arriving while away push the divider above the viewport.
  await returnTo(page, viewport, 'tab-quick', 4);
  await expect.poll(() => distanceFromBottom(viewport), { timeout: 1500 }).toBeLessThan(3);
  await expect(divider).not.toBeInViewport();
  // eslint-disable-next-line intent/no-wait-for-timeout-in-ct -- quiet period: the whole safety-net window must not move.
  await page.waitForTimeout(SAFETY_NET_QUIET_MS);
  expect(await distanceFromBottom(viewport)).toBeLessThan(3);
  await expect(divider).not.toBeInViewport();
});

test('scroll-to-end after a divider landing is not pulled back to the divider', async ({
  mount,
  page,
}) => {
  const { component, viewport } = await openChat(page, mount(ChatReturnHost));
  await returnTo(page, viewport, 'workspace-quick', 4);
  await expect(component.locator('[data-new-messages-divider]')).toBeInViewport({
    timeout: 1500,
  });
  await component.getByTestId('chat-floating-scroll-to-bottom-button').click();
  await expect.poll(() => distanceFromBottom(viewport), { timeout: 1500 }).toBeLessThan(3);
  // eslint-disable-next-line intent/no-wait-for-timeout-in-ct -- quiet period: the whole safety-net window must not move.
  await page.waitForTimeout(SAFETY_NET_QUIET_MS);
  expect(await distanceFromBottom(viewport)).toBeLessThan(3);
});

test('deactivating before spacer reconcile finishes compensating does not strand the retained return viewport', async ({
  mount,
  page,
}) => {
  // Register the observer before mount() so even a slow mount (>400 ms on
  // loaded CI) cannot miss the virtual scrollback spacer mounting.
  await page.evaluate(() => {
    const win = window as unknown as {
      chatReturn?: Harness;
      returnFrames?: string[][];
      __leftOnSpacerAttach?: Promise<boolean>;
    };
    win.__leftOnSpacerAttach = new Promise<boolean>((resolve) => {
      const timer = window.setTimeout(() => {
        observer.disconnect();
        resolve(false);
      }, 10_000);
      const observer = new MutationObserver(() => {
        const scroller = document.querySelector<HTMLElement>(
          '[data-testid="chat-transcript-scroll-viewport"]',
        );
        if (
          scroller?.querySelector('[data-testid="chat-virtual-scrollback-spacer"]') &&
          win.chatReturn
        ) {
          window.clearTimeout(timer);
          observer.disconnect();
          const log: string[][] = [];
          win.returnFrames = log;
          const sample = () => {
            const node = document.querySelector<HTMLElement>(
              '[data-testid="chat-transcript-scroll-viewport"]',
            );
            if (node) {
              const box = node.getBoundingClientRect();
              log.push(
                [...node.querySelectorAll<HTMLElement>('[data-message-id]')]
                  .filter((row) => {
                    const rect = row.getBoundingClientRect();
                    return (
                      rect.height > 0 && rect.bottom > box.top + 1 && rect.top < box.bottom - 1
                    );
                  })
                  .map((row) => row.dataset.messageId!),
              );
            }
            if (log.length < 600) requestAnimationFrame(sample);
          };
          requestAnimationFrame(sample);
          win.chatReturn.leave('workspace-quick', 4);
          resolve(true);
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
  });
  const component = await mount(ChatReturnHost);
  const viewport = component.getByTestId('chat-transcript-scroll-viewport');
  const leftOnSpacerAttach = await page.evaluate(
    () =>
      (window as unknown as { __leftOnSpacerAttach?: Promise<boolean> }).__leftOnSpacerAttach ??
      false,
  );
  expect(leftOnSpacerAttach).toBe(true);
  await reactivateAndDeliver(page, viewport);
  await expect(component.locator('[data-new-messages-divider]')).toBeInViewport({
    timeout: 1500,
  });
  expect(await visibleRows(viewport)).not.toEqual([]);
  const frames = await page.evaluate(
    () => (window as unknown as { returnFrames: string[][] }).returnFrames,
  );
  expect(frames.filter((rows) => rows.includes('m-1003'))).toEqual([]);
});

test('returning to a workspace after watching a streaming turn keeps bottom-follow active without jumping', async ({
  mount,
  page,
}) => {
  const { component, viewport } = await openChat(page, mount(ChatReturnHost));
  await page.evaluate(() =>
    (window as unknown as { chatReturn: Harness }).chatReturn.leave('workspace-quick', 4, {
      watchedStreaming: true,
    }),
  );
  await page.evaluate(() =>
    (window as unknown as { chatReturn: Harness }).chatReturn.reactivate({
      startHydrationLoading: true,
    }),
  );
  // Before the snapshot even settles, returning to a watched streaming tail
  // stays at the bottom instead of sitting stalled at the old scroll position.
  await expect.poll(() => distanceFromBottom(viewport), { timeout: 1500 }).toBeLessThan(3);
  await page.evaluate(() =>
    (window as unknown as { chatReturn: Harness }).chatReturn.deliverSnapshot({
      deferSettle: true,
    }),
  );
  await expect.poll(() => distanceFromBottom(viewport), { timeout: 1500 }).toBeLessThan(3);
  await expect(component.locator('[data-message-id="m-1003"]').first()).toBeInViewport();
  await expect(component.locator('[data-new-messages-divider]')).toHaveCount(0);
});

test('remounted workspace return with unread rows lands on the divider without stalling at scrollTop 0 or waiting for agents.get', async ({
  mount,
  page,
}) => {
  const breadcrumbs: string[] = [];
  page.on('console', (message) => {
    if (message.text().includes('chat-return-landing-correction')) breadcrumbs.push(message.text());
  });
  const { component, viewport } = await openChat(page, mount(ChatReturnHost));
  await page.evaluate(() =>
    (window as unknown as { chatReturn: Harness }).chatReturn.leave('workspace-rebuilt', 4),
  );
  await page.evaluate(() =>
    (window as unknown as { chatReturn: Harness }).chatReturn.reactivate({
      startHydrationLoading: true,
    }),
  );
  // Even before the snapshot arrives, the remounted viewport peeks at the cached
  // unread anchor instead of parking at scrollTop = 0 (top of the transcript).
  await expect
    .poll(() => viewport.evaluate((node) => node.scrollTop), { timeout: 1500 })
    .toBeGreaterThan(200);
  // Deliver the snapshot while hydration is still 'loading' (agents.get in flight).
  await page.evaluate(() =>
    (window as unknown as { chatReturn: Harness }).chatReturn.deliverSnapshot({
      deferSettle: true,
    }),
  );
  const divider = component.locator('[data-new-messages-divider]');
  await expect(divider).toHaveCount(1, { timeout: 1500 });
  await expect(divider).toBeInViewport({ timeout: 1500 });
  expect(breadcrumbs).toEqual([]);
});

test('remounted workspace return with a single tall unread assistant reply in the same turn lands at the divider without following to bottom', async ({
  mount,
  page,
}) => {
  const breadcrumbs: string[] = [];
  page.on('console', (message) => {
    if (message.text().includes('chat-return-landing-correction')) breadcrumbs.push(message.text());
  });
  const { component, viewport } = await openChat(page, mount(ChatReturnHost));
  await page.evaluate(() =>
    (window as unknown as { chatReturn: Harness }).chatReturn.leave('workspace-rebuilt', 1, {
      appendSeenUserPrompt: true,
    }),
  );
  await reactivateAndDeliver(page, viewport);
  const divider = component.locator('[data-new-messages-divider]');
  await expect(divider).toHaveCount(1, { timeout: 1500 });
  await expect(divider).toBeInViewport({ timeout: 1500 });
  // The tall unread reply exceeds the viewport, so landing must stay at the
  // divider rather than measuring a 200px placeholder and following to bottom.
  expect(await distanceFromBottom(viewport)).toBeGreaterThan(200);
  expect(breadcrumbs).toEqual([]);
});
