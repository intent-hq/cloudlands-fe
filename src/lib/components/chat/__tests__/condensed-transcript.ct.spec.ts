import { expect, test } from '../../../../test/ct-test';
import CondensedTranscriptHost from './CondensedTranscriptHost.svelte';
import ChatPanelOperationalGeometryHost from './ChatPanelOperationalGeometryHost.svelte';
import {
  condensedEventHistory as eventHistory,
  condensedEventQueue,
} from '../condensed-transcript.preview-fixtures';

test.setTimeout(120_000);

for (const renderer of ['streaming', 'settled'] as const) {
  test(`${renderer}: reveal working details without losing the answer or keyboard focus`, async ({
    mount,
    page,
  }, info) => {
    const component = await mount(CondensedTranscriptHost, { props: { renderer } });
    const activity = component.getByTestId('response-group-disclosure');
    await expect(activity).toHaveAttribute('aria-expanded', 'false');
    await expect(component.getByText('Both changes are ready to review.')).toBeVisible();
    await expect(component.getByText('I found the existing implementation.')).toBeHidden();
    await expect(component.locator('[data-tool-use-id]')).toHaveCount(0);
    await info.attach('condensed.png', {
      body: await component.screenshot(),
      contentType: 'image/png',
    });

    await activity.focus();
    await page.keyboard.press('Enter');
    await expect(activity).toHaveAttribute('aria-expanded', 'true');
    await expect(component.getByText('I found the existing implementation.')).toBeVisible();
    await expect(component.locator('[data-tool-use-id]')).toHaveCount(2);
    await expect(component.getByText('Both changes are ready to review.')).toBeVisible();
    await info.attach('details.png', {
      body: await component.screenshot(),
      contentType: 'image/png',
    });
    await page.keyboard.press('Space');
    await expect(activity).toHaveAttribute('aria-expanded', 'false');
    await expect(activity).toBeFocused();
  });
}

test('an earlier grouped answer stays expanded below its activity', async ({ mount }, info) => {
  const component = await mount(CondensedTranscriptHost, {
    props: {
      latest: false,
      contentOverride: [
        { type: 'text', text: '<group:Working>Read the source.' },
        { type: 'tool_use', id: 'grouped-read', name: 'view', input: { path: 'src/source.ts' } },
        { type: 'text', text: '</group><group:Result>Both answer parts stay visible.' },
        { type: 'text', text: 'The second part is ready too.</group>' },
      ],
    },
  });
  await expect(component.getByText('Both answer parts stay visible.')).toBeVisible();
  await expect(component.getByText('The second part is ready too.')).toBeVisible();
  await expect(component.getByTestId('response-group-disclosure').first()).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await info.attach('grouped-answer.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('live summary updates in place and retains a manually opened disclosure at completion', async ({
  mount,
  page,
}, info) => {
  await page.clock.install();
  const component = await mount(CondensedTranscriptHost, { props: { live: true } });
  const activity = component.getByTestId('response-group-disclosure');
  await expect(activity).toHaveAttribute('aria-expanded', 'false');
  const summary = component.getByTestId('turn-activity-step');
  const previous = await summary.innerText();
  const elapsed = component.getByTestId('turn-activity-duration');
  const duration = await elapsed.innerText();
  await page.clock.fastForward(2000);
  await expect(elapsed).not.toHaveText(duration);
  await component.update({ props: { live: true, phase: 'next' } });
  await expect(summary).not.toHaveText(previous);
  await expect(activity).toHaveAttribute('aria-expanded', 'false');
  await activity.click();
  await component.update({ props: { live: false, phase: 'complete' } });
  await expect(activity).toHaveAttribute('aria-expanded', 'true');
  await expect(component.getByText('Both changes are ready to review.')).toBeVisible();
  const finalDuration = await elapsed.innerText();
  await page.clock.fastForward(3000);
  await expect(elapsed).toHaveText(finalDuration);
  await info.attach('live-completed.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('full transcript restores intermediate narration and survives a renderer remount', async ({
  mount,
}, info) => {
  const component = await mount(CondensedTranscriptHost);
  await component.update({ props: { raw: true } });
  await expect(component.locator('[data-tool-use-id]')).toHaveCount(2);
  await expect(component.getByText('I found the existing implementation.')).toBeVisible();
  await expect(component.getByTestId('turn-activity-step')).toHaveCount(0);
  await component.update({ props: { raw: true, generation: 1 } });
  await expect(component.getByText('I found the existing implementation.')).toBeVisible();
  await info.attach('full-transcript.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('a narrow dark conversation keeps its activity control and answer usable', async ({
  mount,
  page,
}, info) => {
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  const component = await mount(CondensedTranscriptHost, { props: { theme: 'dark', width: 300 } });
  const activity = component.getByTestId('response-group-disclosure');
  await expect(activity).toBeInViewport();
  await expect(component.getByText('Both changes are ready to review.')).toBeVisible();
  const overflows = await component.evaluate((root) => root.scrollWidth > root.clientWidth);
  expect(overflows).toBe(false);
  await activity.click();
  await expect(component.getByText('I found the existing implementation.')).toBeVisible();
  await info.attach('narrow-dark.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('automatic history and pending events share one pinned row, separate from human messages', async ({
  mount,
  page,
}, info) => {
  const component = await mount(ChatPanelOperationalGeometryHost, {
    hooksConfig: {
      mockBackend: { 'agent.getQueue': { success: true, queue: condensedEventQueue } },
    },
    props: {
      width: 560,
      height: 680,
      fullTranscript: false,
      transcriptReady: true,
      cardSeamMessages: eventHistory,
      queueMessages: condensedEventQueue,
    },
  });
  const footer = component.getByTestId('event-subscriptions-card');
  const disclosure = component.getByTestId('event-subscriptions-summary');
  await expect(footer).toBeVisible();
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
  await expect(disclosure).toHaveAccessibleName(/needs attention/i);
  await expect(component.locator('[data-conversation-role="user"]')).toHaveCount(1);
  await expect(component.getByText('The change is ready.')).toBeVisible();
  await expect(component.getByTestId('turn-activity-duration')).toHaveText('42s');
  await expect(component.getByText('Keep my draft in the queue.')).toBeVisible();
  await expect(component.getByText('The deployment check failed.')).toBeHidden();
  await disclosure.focus();
  await page.keyboard.press('Enter');
  await expect(component.getByText('The deployment check failed.')).toBeVisible();
  await expect(component.getByText('The build completed.')).toBeVisible();
  await expect(component.getByText('All checks passed.')).toBeVisible();
  await info.attach('waiting-events.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
  await page.keyboard.press('Space');
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
  await expect(disclosure).toBeFocused();
  const pinned = await footer.evaluate(
    (element) => !!element.closest('[data-testid="chat-composer-shell"]'),
  );
  expect(pinned).toBe(true);
});

test('full transcript keeps automatic inputs visibly distinct from human prompts', async ({
  mount,
}, info) => {
  const component = await mount(ChatPanelOperationalGeometryHost, {
    hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
    props: {
      width: 560,
      height: 800,
      fullTranscript: true,
      cardSeamMessages: eventHistory,
    },
  });
  await expect(component.locator('[data-conversation-role="event"]')).toHaveCount(3);
  await expect(component.locator('[data-conversation-role="user"]')).toHaveCount(1);
  await info.attach('expanded-events.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

for (const navigation of ['search', 'deep-link'] as const) {
  test(`${navigation} reveals automatic event history in the pinned footer`, async ({
    mount,
    page,
  }, info) => {
    const component = await mount(ChatPanelOperationalGeometryHost, {
      hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
      props: {
        width: 560,
        height: 740,
        fullTranscript: false,
        transcriptReady: true,
        cardSeamMessages: eventHistory,
      },
    });
    const disclosure = component.getByTestId('event-subscriptions-summary');
    await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    if (navigation === 'search') {
      await component
        .getByTestId('chat-transcript-scroll-viewport')
        .click({ position: { x: 4, y: 4 } });
      await page.keyboard.press('ControlOrMeta+f');
      await component
        .getByRole('search', { name: 'Find in panel' })
        .getByRole('textbox')
        .fill('All checks passed.');
    } else {
      await page.evaluate(() =>
        window.dispatchEvent(
          new CustomEvent('chat:open-message', {
            detail: {
              agentId: 'chat-panel-operational-agent',
              messageId: 'pr-update',
              query: 'All checks passed.',
              requestId: 'automatic-event-link',
            },
          }),
        ),
      );
    }
    await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    await expect(component.getByText('All checks passed.')).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate((kind) => {
          const registry = CSS.highlights;
          return registry
            ? [...registry.keys()].some((key) =>
                kind === 'search' ? key === 'current-search-result' : key.includes('deep-open'),
              )
            : false;
        }, navigation),
      )
      .toBe(true);
    await info.attach(`${navigation}-event.png`, {
      body: await component.screenshot(),
      contentType: 'image/png',
    });
  });
}

test('a failed subscription stays prominent while the event row is collapsed', async ({
  mount,
}, info) => {
  const component = await mount(ChatPanelOperationalGeometryHost, {
    hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
    props: {
      width: 320,
      height: 520,
      fullTranscript: false,
      transcriptReady: true,
      cardSeamMessages: [
        ...eventHistory,
        {
          id: 'failed-worker',
          role: 'user',
          timestamp: '2026-10-22T12:01:00.000Z',
          metadata: {
            type: 'event_notification',
            eventCount: 1,
            eventTypes: ['agent:failed'],
            events: [
              {
                type: 'agent:failed',
                timestamp: '2026-10-22T12:01:00.000Z',
                data: { agentId: 'worker', agentName: 'Build verifier' },
              },
            ],
          },
          contentBlocks: [
            { type: 'text', text: '[WORKSPACE EVENTS]\nThe build verifier stopped.' },
          ],
        },
      ],
    },
  });
  const disclosure = component.getByTestId('event-subscriptions-summary');
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
  await expect(disclosure).toHaveAccessibleName(/needs attention/i);
  await expect(disclosure).toBeInViewport();
  await info.attach('failed-event.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});
