import { expect, test, wheelUntilScrolled } from '../../../../test/ct-test';
import ChatPanelOperationalGeometryHost from './ChatPanelOperationalGeometryHost.svelte';

test.setTimeout(120_000);

test('search reveals a completed response group and restores only search-owned state', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(ChatPanelOperationalGeometryHost, {
    props: { theme: 'light', zoom: 1, width: 560 },
  });
  const group = component.locator('[data-chat-search-disclosure-id="group:b:7"]').first();
  const disclosure = group.getByTestId('response-group-disclosure');
  await wheelUntilScrolled(component.getByTestId('chat-transcript-scroll-viewport'), {
    deltaY: -600,
  });
  await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
  await disclosure.click();
  await expect(group).toHaveAttribute('data-chat-search-expanded', 'false');
  await disclosure.focus();
  await disclosure.press('ControlOrMeta+f');
  const findBar = component.getByRole('search', { name: 'Find in panel' });
  const input = findBar.getByRole('textbox');
  await input.fill('Nested prose alignment reference');
  await expect(group).toHaveAttribute('data-chat-search-expanded', 'true');

  await input.press('Escape');
  await expect(group).toHaveAttribute('data-chat-search-expanded', 'false');

  await disclosure.click();
  await disclosure.press('ControlOrMeta+f');
  await findBar.getByRole('textbox').fill('Nested prose alignment reference');
  await findBar.getByRole('textbox').press('Escape');
  await expect(group).toHaveAttribute('data-chat-search-expanded', 'true');
});

test('search treats headingless reasoning as inline content and preserves titled disclosure state', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(ChatPanelOperationalGeometryHost, {
    props: { theme: 'light', zoom: 1, width: 560, reasoningSearchOnly: true },
  });
  const inlineMessage = component.locator('[data-message-id="assistant-inline-search"]');
  const titledMessage = component.locator('[data-message-id="assistant-titled-search"]');
  const titledGroup = titledMessage.getByTestId('response-group');
  const titledDisclosure = titledGroup.getByTestId('response-group-disclosure');

  await expect(
    inlineMessage.getByText('Inline headingless search target remains visible'),
  ).toBeVisible();
  await expect(inlineMessage.getByRole('button', { name: 'Reasoning' })).toHaveCount(0);
  await expect(inlineMessage.locator('[aria-expanded][aria-label="Reasoning"]')).toHaveCount(0);
  await expect(inlineMessage.locator('[aria-controls][aria-label="Reasoning"]')).toHaveCount(0);
  await expect(inlineMessage.locator('[data-chat-search-disclosure-id^="group:"]')).toHaveCount(0);
  await expect(inlineMessage.locator('[data-operational-expanded-content]')).toHaveCount(0);
  expect(await inlineMessage.ariaSnapshot()).not.toContain('button "Reasoning"');
  await wheelUntilScrolled(component.getByTestId('chat-transcript-scroll-viewport'), {
    deltaY: -600,
  });
  await expect(titledDisclosure).toHaveAttribute('aria-expanded', 'true');
  await titledDisclosure.click();
  await expect(titledDisclosure).toHaveAttribute('aria-expanded', 'false');

  await inlineMessage.getByText('Inline headingless search target remains visible').focus();
  await page.keyboard.press('ControlOrMeta+f');
  const findBar = component.getByRole('search', { name: 'Find in panel' });
  const input = findBar.getByRole('textbox');
  await input.fill('Inline headingless search target');
  await expect(titledDisclosure).toHaveAttribute('aria-expanded', 'false');
  await input.press('Escape');
  await expect(titledDisclosure).toHaveAttribute('aria-expanded', 'false');

  await page.keyboard.press('ControlOrMeta+f');
  await findBar.getByRole('textbox').fill('Hidden titled reasoning search target');
  await expect(titledDisclosure).toHaveAttribute('aria-expanded', 'true');
  await findBar.getByRole('textbox').press('Escape');
  await expect(titledDisclosure).toHaveAttribute('aria-expanded', 'false');

  await titledDisclosure.click();
  await expect(titledDisclosure).toHaveAttribute('aria-expanded', 'true');
  await titledDisclosure.press('ControlOrMeta+f');
  await findBar.getByRole('textbox').fill('Hidden titled reasoning search target');
  await findBar.getByRole('textbox').press('Escape');
  await expect(titledDisclosure).toHaveAttribute('aria-expanded', 'true');
});

test('search reveals collapsed standalone reasoning in match order and restores it (#4336)', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(ChatPanelOperationalGeometryHost, {
    props: { theme: 'light', zoom: 1, width: 560, reasoningSearchOnly: true },
  });
  const standalone = component.locator('[data-message-id="assistant-standalone-search"]');
  const row = standalone.locator('[data-chat-search-disclosure-id="thinking:b:0"]');
  const disclosure = row.getByTestId('reasoning-disclosure');
  const body = row.locator('[data-reasoning-expanded-body]');
  const finalProse = standalone.getByText('Visible final prose repeats');
  const currentHighlightInReasoning = () =>
    page.evaluate(() => {
      const ranges = [...(CSS.highlights?.get('current-search-result') ?? [])] as Range[];
      if (ranges.length !== 1) return null;
      const node = ranges[0].commonAncestorContainer;
      const element = node instanceof Element ? node : node.parentElement;
      return !!element?.closest('[data-reasoning-expanded-body]');
    });

  // Full transcript starts expanded; the reader can still fold reasoning before searching.
  await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
  await disclosure.press('Enter');
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
  await expect(body).toHaveCount(0);

  await finalProse.focus();
  await page.keyboard.press('ControlOrMeta+f');
  const findBar = component.getByRole('search', { name: 'Find in panel' });
  const input = findBar.getByRole('textbox');
  await input.fill('standalone collapsed probe phrase');
  await expect(findBar).toContainText('1 / 2');
  await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
  await expect(body.getByText('Standalone collapsed probe phrase.')).toBeVisible();
  await expect.poll(currentHighlightInReasoning).toBe(true);

  await findBar.getByRole('button', { name: 'Next match' }).click();
  await expect(findBar).toContainText('2 / 2');
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(currentHighlightInReasoning).toBe(false);

  await findBar.getByRole('button', { name: 'Previous match' }).click();
  await expect(findBar).toContainText('1 / 2');
  await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(currentHighlightInReasoning).toBe(true);

  await input.press('Escape');
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false');

  await disclosure.click();
  await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
  await disclosure.press('ControlOrMeta+f');
  await findBar.getByRole('textbox').fill('standalone collapsed probe phrase');
  await findBar.getByRole('textbox').press('Escape');
  await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
});

test('search reveals a grouped orphan result and restores manual disclosure state', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(ChatPanelOperationalGeometryHost, {
    props: { theme: 'light', zoom: 1, width: 560, groupedOrphanSearchOnly: true },
  });
  const group = component.locator('[data-chat-search-disclosure-id="group:b:0"]');
  const disclosure = group.getByTestId('response-group-disclosure');
  await component.getByTestId('chat-transcript-scroll-viewport').hover();
  // eslint-disable-next-line intent/no-raw-mouse-wheel-in-ct -- This short orphan fixture can fit without scrolling; real upward input releases follow-bottom before the disclosure click.
  await page.mouse.wheel(0, -600);
  await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
  await disclosure.click();
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false');

  await disclosure.focus();
  await disclosure.press('ControlOrMeta+f');
  const findBar = component.getByRole('search', { name: 'Find in panel' });
  await findBar.getByRole('textbox').fill('grouped-search-orphan-tool-marker');
  await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
  await expect(group.getByText('grouped-search-orphan-tool-marker', { exact: true })).toBeVisible();
  await findBar.getByRole('textbox').press('Escape');
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false');

  await disclosure.click();
  await disclosure.press('ControlOrMeta+f');
  await findBar.getByRole('textbox').fill('grouped-search-orphan-tool-marker');
  await findBar.getByRole('textbox').press('Escape');
  await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
});

test('search highlights a result query in the standalone payload instead of its card label', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(ChatPanelOperationalGeometryHost, {
    props: { theme: 'light', zoom: 1, width: 560, groupedOrphanSearchOnly: true },
  });
  await component.getByText('Continue after grouped orphan search').focus();
  await page.keyboard.press('ControlOrMeta+f');
  await component.getByRole('search', { name: 'Find in panel' }).getByRole('textbox').fill('tool');

  await expect
    .poll(() =>
      page.evaluate(() => {
        const highlight = CSS.highlights?.get('current-search-result') as
          Iterable<Range> | undefined;
        const range = highlight ? Array.from(highlight)[0] : undefined;
        const parent = range?.startContainer.parentElement;
        return {
          text: range?.toString().toLowerCase(),
          inPayload: Boolean(parent?.closest('[data-tool-result-payload]')),
        };
      }),
    )
    .toEqual({ text: 'tool', inPayload: true });
});
