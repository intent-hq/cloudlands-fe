import { expect, type Page, type TestInfo } from '@playwright/test';
import { test } from './root-browser-fixtures';
import { startSandboxServer } from '../scripts/sandbox/runner.mjs';
import { loadBundledInterFont } from './test-fonts';

let server: Awaited<ReturnType<typeof startSandboxServer>> | undefined;
let baseUrl = process.env.UI_PREVIEW_BASE_URL?.replace(/\/$/, '') ?? '';
test.describe.configure({ timeout: 120_000 });
test.beforeAll(async () => {
  test.setTimeout(360_000);
  if (baseUrl) return;
  server = await startSandboxServer();
  baseUrl = server.baseUrl.replace(/\/$/, '');
  expect(baseUrl).not.toBe('');
});
test.afterAll(async () => server?.close());
test.afterEach(async ({ page }, info) => {
  if (info.status !== info.expectedStatus) await evidence(page, info, 'failure-state');
});

const cards = (page: Page) =>
  page.locator('#toast-overflow-region [data-sonner-toast]:not([data-removed="true"])');
async function open(page: Page, state: string, theme = 'light', scale = 1) {
  await page.emulateMedia({
    reducedMotion: 'reduce',
    colorScheme: theme === 'dark' ? 'dark' : 'light',
  });
  await page.goto(`${baseUrl}/sandbox/toast-overflow?state=${state}&theme=${theme}&motion=reduced`);
  await expect(page.getByTestId('catalog-scene')).toHaveAttribute('data-preview-ready', 'true', {
    timeout: 90_000,
  });
  await expect(page.getByTestId('toast-overflow-preview')).toHaveAttribute('data-scenario', state);
  await loadBundledInterFont(page, { baseUrl: `${baseUrl}/` });
  if (scale !== 1)
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = `${size * 100}%`;
    }, scale);
  await expect(cards(page).first()).toBeVisible();
  await expect(cards(page).first()).toHaveAttribute('data-mounted', 'true');
}
async function geometry(page: Page) {
  return page.evaluate(async () => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    const rect = (el: Element) => {
      const { x, y, width, height, top, bottom, left, right } = el.getBoundingClientRect();
      return { x, y, width, height, top, bottom, left, right };
    };
    const region = document.querySelector('#toast-overflow-region');
    return {
      viewport: { width: innerWidth, height: innerHeight },
      rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
      cards: [
        ...(region?.querySelectorAll<HTMLElement>(
          '[data-sonner-toast]:not([data-removed="true"])',
        ) ?? []),
      ].map((card) => ({
        ...rect(card),
        visible: card.dataset.visible,
        expanded: card.dataset.expanded,
        inert: card.inert,
        styled: card.dataset.styled,
        scrollHeight: card.scrollHeight,
        clientHeight: card.clientHeight,
        overflowY: getComputedStyle(card).overflowY,
        text: [
          ...card.querySelectorAll<HTMLElement>(
            '[data-title], [data-description], [data-toast-title], [data-toast-description]',
          ),
        ].map((el) => ({
          ...rect(el),
          kind: el.matches('[data-title], [data-toast-title]') ? 'title' : 'description',
          lineHeight: parseFloat(getComputedStyle(el).lineHeight),
          paddingHeight:
            parseFloat(getComputedStyle(el).paddingTop) +
            parseFloat(getComputedStyle(el).paddingBottom),
          fullLength: el.textContent?.length,
        })),
        controls: [...card.querySelectorAll<HTMLElement>('button, summary')].map((el) => ({
          ...rect(el),
          label: el.getAttribute('aria-label') ?? el.textContent?.trim(),
        })),
        parts: [
          ...card.querySelectorAll<HTMLElement>(
            '[data-title], [data-description], [data-toast-title], [data-toast-description], [data-toast-optional], [data-toast-glyph], [data-icon], button, summary, code, .toast-progress-label, .progress-bar',
          ),
        ]
          .filter((part) => !part.closest('details:not([open])') || part.closest('summary'))
          .map(rect)
          .filter((part) => part.width > 0 && part.height > 0),
        scrollRegions: [card, ...card.querySelectorAll<HTMLElement>('*')]
          .filter(
            (el) =>
              /auto|scroll/.test(getComputedStyle(el).overflowY) &&
              el.scrollHeight > el.clientHeight + 1,
          )
          .map((el) => ({
            ...rect(el),
            scrollHeight: el.scrollHeight,
            clientHeight: el.clientHeight,
          })),
      })),
      clearAll: document.querySelector('.toast-clear-all')
        ? rect(document.querySelector('.toast-clear-all')!)
        : null,
    };
  });
}
async function evidence(page: Page, info: TestInfo, name: string) {
  const measured = await geometry(page);
  await info.attach(`${name}-geometry`, {
    body: JSON.stringify(measured, null, 2),
    contentType: 'application/json',
  });
  await info.attach(`${name}-screenshot`, {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  return measured;
}
async function bounded(page: Page, info: TestInfo, name: string) {
  // Wait for Sonner's measured height and its entry transition to settle before capturing.
  await expect
    .poll(async () => {
      const state = await geometry(page);
      return state.cards.every(
        (card) =>
          card.height <= Math.min(16 * state.rem, state.viewport.height / 2) + 1 &&
          (card.visible === 'false' ||
            (card.top >= -1 &&
              card.bottom <= state.viewport.height + 1 &&
              (card.inert ||
                (card.scrollHeight <= card.clientHeight + 1 &&
                  card.scrollRegions.length === 0 &&
                  card.parts.every(
                    (part) =>
                      part.left >= card.left - 1 &&
                      part.right <= card.right + 1 &&
                      part.top >= card.top - 1 &&
                      part.bottom <= card.bottom + 1,
                  ))))),
      );
    })
    .toBe(true);
  const state = await evidence(page, info, name);
  for (const card of state.cards) {
    if (card.visible === 'false') continue;
    expect(card.left).toBeGreaterThanOrEqual(-1);
    expect(card.right).toBeLessThanOrEqual(state.viewport.width + 1);
    expect(card.top).toBeGreaterThanOrEqual(-1);
    expect(card.bottom).toBeLessThanOrEqual(state.viewport.height + 1);
    for (const text of card.text) {
      expect(text.height - text.paddingHeight).toBeLessThanOrEqual(
        text.lineHeight * (text.kind === 'title' ? 2 : 3) + 1,
      );
    }
    if (card.inert) continue;
    expect(card.scrollHeight).toBeLessThanOrEqual(card.clientHeight + 1);
    expect(card.scrollRegions).toHaveLength(0);
    for (const part of card.parts) {
      expect(part.left).toBeGreaterThanOrEqual(card.left - 1);
      expect(part.right).toBeLessThanOrEqual(card.right + 1);
      expect(part.top).toBeGreaterThanOrEqual(card.top - 1);
      expect(part.bottom).toBeLessThanOrEqual(card.bottom + 1);
    }
  }
  const expanded = state.cards
    .filter((card) => card.visible !== 'false' && card.expanded === 'true')
    .sort((a, b) => a.top - b.top);
  for (let index = 1; index < expanded.length; index += 1) {
    expect(expanded[index].top).toBeGreaterThanOrEqual(expanded[index - 1].bottom + 7);
  }
  return state;
}

for (const environment of [
  { name: 'desktop', width: 1024, height: 768, theme: 'light', scale: 1 },
  { name: 'narrow-short-dark', width: 360, height: 320, theme: 'dark', scale: 1 },
  { name: 'larger-text', width: 420, height: 480, theme: 'light', scale: 1.5 },
  { name: 'short-larger-text', width: 360, height: 320, theme: 'dark', scale: 1.5 },
]) {
  test(`contains standard and custom content: ${environment.name}`, async ({ page }, info) => {
    await page.setViewportSize(environment);
    for (const scenario of [
      'standard',
      'deleted',
      'url-unicode',
      'empty',
      'actions',
      'details',
      'application-error',
      'discussion',
      'blocker',
      'failure',
      'auth',
      'retrying',
      'update-available',
      'update-downloading',
      'update-downloaded',
      'update-error',
    ]) {
      await open(page, scenario, environment.theme, environment.scale);
      await bounded(page, info, `${environment.name}-${scenario}`);
    }
  });
}

// Regression: the intentd-behind toast once put its whole version sentence in
// the title, which shares the header row with Update + close and is clamped
// to two lines, so "behind this app's v…" was cut off.
for (const environment of [
  { name: 'desktop', width: 1024, height: 768 },
  { name: 'narrow', width: 360, height: 400 },
]) {
  test(`shows the full daemon-behind message: ${environment.name}`, async ({ page }, info) => {
    await page.setViewportSize(environment);
    await open(page, 'daemon-behind');
    const card = cards(page).first();
    await expect(card.locator('[data-title]')).toBeVisible();
    await expect(card.locator('[data-description]')).toContainText('0.11.5');
    await expect(card.locator('[data-description]')).toContainText('0.12.0');
    await bounded(page, info, `daemon-behind-${environment.name}`);
    await expect(card.locator('[data-title], [data-description]')).toHaveCount(2);
    const clipped = await card
      .locator('[data-title], [data-description]')
      .evaluateAll((elements) =>
        elements.filter((el) => el.scrollHeight > el.clientHeight + 1).map((el) => el.textContent),
      );
    expect(clipped).toEqual([]);
    // The Update action stays reachable beside the short title.
    const update = card.locator(':scope > button[data-button]');
    await update.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('toast-overflow-events')).toContainText('update');
  });

  test(`shows the full backend-update-failed message: ${environment.name}`, async ({
    page,
  }, info) => {
    await page.setViewportSize(environment);
    await open(page, 'backend-update-failed', 'dark');
    const card = cards(page).first();
    await expect(card.locator('[data-title]')).toContainText('Backend update failed');
    await expect(card.locator('[data-description]')).toContainText('installation is incomplete');
    await bounded(page, info, `backend-update-failed-${environment.name}`);
    const clipped = await card
      .locator('[data-title], [data-description]')
      .evaluateAll((elements) =>
        elements.filter((el) => el.scrollHeight > el.clientHeight + 1).map((el) => el.textContent),
      );
    expect(clipped).toEqual([]);
  });

  test(`shows the workspace-create-failed title and detail: ${environment.name}`, async ({
    page,
  }, info) => {
    await page.setViewportSize(environment);
    await open(page, 'workspace-create-failed', 'dark');
    const card = cards(page).first();
    await expect(card.locator('[data-title]')).toContainText('Failed to create workspace');
    await expect(card.locator('[data-description]')).toContainText(
      "git clone failed: Cloning into 'clementos'",
    );
    await expect(card.locator('[data-description]')).not.toContainText(
      'workspace.create clone failed',
    );
    await bounded(page, info, `workspace-create-failed-${environment.name}`);
    await expect(card.locator('[data-title], [data-description]')).toHaveCount(2);
    const clippedTitle = await card
      .locator('[data-title]')
      .evaluateAll((elements) =>
        elements.filter((el) => el.scrollHeight > el.clientHeight + 1).map((el) => el.textContent),
      );
    expect(clippedTitle).toEqual([]);
  });

  // Regression: the external intentd version-mismatch toast once put the whole
  // sentence in the 2-line title and dropped descriptions on machine-rail forwarding.
  for (const scenario of [
    'daemon-version-mismatch',
    'daemon-version-mismatch-forwarded',
  ] as const) {
    test(`shows the full ${scenario} message: ${environment.name}`, async ({ page }, info) => {
      await page.setViewportSize(environment);
      await open(page, scenario);
      const card = cards(page).first();
      await expect(card.locator('[data-title]')).toBeVisible();
      await expect(card.locator('[data-description]')).toContainText('0.11.478');
      await expect(card.locator('[data-description]')).toContainText('0.11.475');
      await bounded(page, info, `${scenario}-${environment.name}`);
      await expect(card.locator('[data-title], [data-description]')).toHaveCount(2);
      const clipped = await card
        .locator('[data-title], [data-description]')
        .evaluateAll((elements) =>
          elements
            .filter((el) => el.scrollHeight > el.clientHeight + 1)
            .map((el) => el.textContent),
        );
      expect(clipped).toEqual([]);
    });
  }
}

test('keeps Undo, long actions, custom callbacks, copy, details and close usable', async ({
  page,
  context,
}, info) => {
  await page.setViewportSize({ width: 360, height: 400 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  for (const [scenario, button, event] of [
    ['deleted', 'Undo', 'undo'],
    ['actions', 'Review all changes in the workspace before continuing', 'action'],
    ['actions', 'Keep working and remind me about these changes later', 'cancel'],
    ['application-error', 'Copy', 'copy'],
    ['application-error', 'Retry', 'retry'],
    ['application-error', 'Debug with AI', 'debug'],
    ['failure', 'Retry the agent with a very long display name', 'retry'],
    ['discussion', 'Switch To', 'switch'],
    ['update-available', 'Download', 'download'],
    ['update-downloaded', 'Restart', 'install'],
  ]) {
    await open(page, scenario);
    const action = cards(page).getByRole('button', { name: button, exact: true });
    await action.scrollIntoViewIfNeeded();
    await action.focus();
    await expect(action).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('toast-overflow-events')).toContainText(event);
    await evidence(page, info, `callback-${scenario}-${event}`);
  }
  await open(page, 'retrying');
  await expect(cards(page).getByRole('button', { name: /Retrying/ })).toBeDisabled();
  await open(page, 'details');
  await cards(page).locator('summary').click();
  await expect(cards(page).locator('details')).toHaveAttribute('open', '');
  await cards(page).getByRole('button', { name: 'Copy', exact: true }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('Diagnostic 40:');
  await bounded(page, info, 'details-expanded-truncated');
  await page.setViewportSize({ width: 360, height: 320 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '150%';
  });
  await bounded(page, info, 'details-expanded-short-larger-text');
  await open(page, 'auth');
  await cards(page).getByRole('button', { name: 'Copy', exact: true }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('claude auth login');
  await cards(page).getByRole('button', { name: /Close/ }).click();
  await expect(cards(page)).toHaveCount(0);
});

for (const scenario of ['mixed', 'burst']) {
  test(`contains the actual expanded ${scenario} stack and Clear all`, async ({ page }, info) => {
    await page.setViewportSize({ width: 360, height: 320 });
    await open(page, scenario, 'dark');
    await page.locator('#toast-overflow-region [data-sonner-toast][data-front="true"]').hover();
    await expect(cards(page).first()).toHaveAttribute('data-expanded', 'true');
    await bounded(page, info, `${scenario}-expanded`);
    const clear = page.getByRole('button', { name: /Dismiss all/ });
    await expect(clear).toBeInViewport();
    await clear.click();
    await expect(cards(page)).toHaveCount(0);
    await evidence(page, info, `${scenario}-cleared`);
  });
}

test('keyboard expansion unlocks rear actions and resizing keeps the visible stack in the window', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 900, height: 800 });
  await open(page, 'keyboard-stack');
  const rear = page.locator('#toast-overflow-region [data-sonner-toast][data-index="1"]');
  await expect(rear).toHaveAttribute('inert', '');
  await page.keyboard.press('Alt+t');
  await expect(rear).toHaveAttribute('data-expanded', 'true');
  await expect(rear).not.toHaveAttribute('inert', '');
  const install = rear.getByRole('button', { name: 'Restart', exact: true });
  await install.focus();
  await expect(install).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('toast-overflow-events')).toContainText('install');
  await bounded(page, info, 'keyboard-expanded-rear-action');
  await page.keyboard.press('Escape');
  await expect(rear).toHaveAttribute('data-expanded', 'false');
  await expect(rear).toHaveAttribute('inert', '');
  await page.keyboard.press('Alt+t');
  await page.setViewportSize({ width: 360, height: 240 });
  await expect
    .poll(async () =>
      (await geometry(page)).cards
        .filter((card) => card.visible !== 'false')
        .every((card) => card.top >= -1 && card.bottom <= 241),
    )
    .toBe(true);
  const state = await bounded(page, info, 'keyboard-expanded-after-resize');
  for (const card of state.cards.filter((card) => card.visible === 'false')) {
    expect(card.inert).toBe(true);
  }
  await expect(page.getByRole('button', { name: /Dismiss all/ })).toBeInViewport();
});

test('captures an unbounded reference and the bounded result', async ({ page }, info) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await open(page, 'standard');
  const referenceStyle = await page.addStyleTag({
    content: `
    #toast-overflow-region [data-sonner-toast] {
      max-height: none !important;
      height: auto !important;
      overflow: visible !important;
    }
    #toast-overflow-region [data-title],
    #toast-overflow-region [data-description],
    #toast-overflow-region [data-toast-title],
    #toast-overflow-region [data-toast-description] {
      display: block !important;
      -webkit-line-clamp: unset !important;
      line-clamp: unset !important;
      max-height: none !important;
      overflow: visible !important;
    }
  `,
  });
  try {
    await evidence(page, info, 'before-unbounded-reference-css-override-not-exact-baseline');
  } finally {
    await referenceStyle.evaluate((style) => style.remove());
  }
  await bounded(page, info, 'after-production-toast-bounds');
  await info.attach('before-after-context', {
    body: 'Before is an unbounded reference created by temporarily removing text clamps and the toast height cap with page CSS. It is not an exact baseline. After uses the production styles with the override removed. The user-supplied screenshot remains the actual before evidence.',
    contentType: 'text/plain',
  });
});
