import {
  expect,
  expectAnimationsToSettle,
  expectNoAnimations,
  test,
} from '../../../../test/ct-test';
import AssistantProseGeometryHost from './AssistantProseGeometryHost.svelte';

function contrastRatio(foreground: string, background: string): number {
  const luminance = (color: string) => {
    const channels = color
      .match(/[0-9.]+/g)!
      .slice(0, 3)
      .map(Number);
    const linear = channels.map((channel) => {
      const normalized = channel / 255;
      return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  };
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

for (const theme of ['light', 'dark'] as const) {
  for (const width of [320, 720]) {
    for (const zoom of [1, 2]) {
      if (
        (theme === 'light' && (width !== 720 || zoom !== 1)) ||
        (theme === 'dark' && (width !== 320 || zoom !== 2))
      )
        continue;
      test(`keeps operational disclosures accessible in ${theme} at ${width}px and ${zoom * 100}%`, async ({
        mount,
        page,
      }) => {
        const component = await mount(AssistantProseGeometryHost, {
          props: { theme, width, zoom },
        });
        const baseline = component.locator('[data-testid="baseline-geometry"]');
        const groupButton = baseline.locator('[data-testid="group-adjacency"] button').first();
        const groupSummary = baseline
          .locator('[data-testid="group-adjacency"]')
          .locator('[data-testid="response-group-summary"]');
        const prose = baseline.locator('[data-assistant-prose]');

        await expect(groupSummary).toBeVisible();
        const expandedGeometryGroups = component.locator(
          '[data-testid="expanded-group-prose"], [data-testid="expanded-group-operational-rows"], [data-testid="streaming-expanded-group-operational-rows"]',
        );
        for (const disclosure of await expandedGeometryGroups
          .getByTestId('response-group-disclosure')
          .all()) {
          if ((await disclosure.getAttribute('aria-expanded')) === 'false') {
            await disclosure.evaluate((element) => (element as HTMLElement).click());
          }
          await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
        }
        await expect(groupButton).toHaveAttribute('aria-expanded', 'true');
        await groupButton.press('Enter');
        await expect(groupButton).toHaveAttribute('aria-expanded', 'false');
        await expect(prose).toHaveCount(4);

        const operationalRows = baseline.locator(
          '[data-chat-operational-row] [data-operational-disclosure-row]',
        );
        await expect(operationalRows).toHaveCount(5);

        const summaryStyles = await baseline
          .locator('[data-chat-operational-row] [data-operational-summary]')
          .evaluateAll((elements) =>
            elements.map((element) => {
              const style = getComputedStyle(element);
              return { color: style.color };
            }),
          );
        const laneBackground = await component
          .locator('[data-testid="assistant-prose-lane"]')
          .evaluate((element) => getComputedStyle(element).backgroundColor);
        expect(contrastRatio(summaryStyles[0].color, laneBackground)).toBeGreaterThanOrEqual(4.5);
        const disclosure = baseline
          .locator('[data-testid="thinking-row"] [data-testid="reasoning-disclosure"]')
          .first();
        await disclosure.focus();
        await page.keyboard.press('Tab');
        await page.keyboard.press('Shift+Tab');
        await expect(disclosure).toBeFocused();
        const controls = await disclosure.getAttribute('aria-controls');
        expect(controls).toBeTruthy();
        await disclosure.press('Enter');
        await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
        await expect(component.locator(`[id="${controls}"]`)).toContainText('Reasoning body');
        await disclosure.press('Enter');
        await expect(disclosure).toHaveAttribute('aria-expanded', 'false');

        const expandedGroup = component.locator('[data-testid="expanded-group-prose"]');

        await groupButton.click();
        const groupDetails = component.locator(
          '[data-testid="group-adjacency"] [data-operational-expanded-content]',
        );
        await expect(groupDetails).toBeVisible();
        await expect(groupDetails.locator('[data-assistant-prose]')).toHaveCount(0);
        await expectAnimationsToSettle(component.getByTestId('streaming-operational-cluster'), {
          includeFinished: true,
        });

        const assertCluster = async (testId: string, expectedRows: number) => {
          const fixture = component.locator(`[data-testid="${testId}"]`);
          await fixture.scrollIntoViewIfNeeded();
          const rows = fixture.locator('[data-chat-operational-row]');
          await expect(rows).toHaveCount(expectedRows);
        };

        await assertCluster('single-operational-cluster', 1);
        await assertCluster('static-operational-cluster', 5);
        await assertCluster('streaming-operational-cluster', 5);

        await expandedGroup.scrollIntoViewIfNeeded();
        const groupProse = expandedGroup.locator(
          '[data-response-group-content] > [data-operational-window] > [data-operational-window-key] > [data-message-content-block="text"]',
        );
        await expect(groupProse).toBeVisible();

        for (const fixtureId of [
          'expanded-group-operational-rows',
          'streaming-expanded-group-operational-rows',
        ]) {
          const nestedGroup = component.locator(`[data-testid="${fixtureId}"]`);
          await nestedGroup.scrollIntoViewIfNeeded();
          const nestedGroupDisclosure = nestedGroup.locator(
            '[data-testid="response-group-disclosure"]',
          );
          await expect(nestedGroupDisclosure).toHaveAttribute('aria-expanded', 'true');
          const nestedGroupContent = nestedGroup.locator('[data-response-group-content]');
          const nestedRows = nestedGroup.locator('[data-response-group-child]');
          await expect(nestedRows).toHaveCount(2);
          await expect(nestedGroupContent).toBeVisible();
        }

        const staticCluster = component.getByTestId('static-operational-cluster');
        await staticCluster.scrollIntoViewIfNeeded();
        const firstReasoning = staticCluster.getByRole('button', {
          name: 'First reasoning',
          exact: true,
        });
        const firstControls = await firstReasoning.getAttribute('aria-controls');
        expect(firstControls).toBeTruthy();
        const firstDetails = staticCluster.locator(`[id="${firstControls}"]`);
        await expect(firstReasoning).toHaveAttribute('aria-expanded', 'true');
        await expect(firstDetails).toBeVisible();
        await expect(firstDetails).toContainText('First detail');
        // Keyboard activation remains reliable while rows above change height.
        const toggleStaticReasoning = async (name: string, body: string, expanded: boolean) => {
          const button = staticCluster.getByRole('button', { name, exact: true });
          const controls = await button.getAttribute('aria-controls');
          expect(controls).toBeTruthy();
          const details = staticCluster.locator(`[id="${controls}"]`);
          await button.press('Enter');
          await expect(button).toHaveAttribute('aria-expanded', String(expanded));
          await expectAnimationsToSettle(staticCluster);
          if (expanded) {
            await expect(details).toBeVisible();
            await expect(details).toContainText(body);
          } else {
            await expect(details).toBeHidden();
          }
          // The first reasoning surface is independent of the two toggled here.
          await expect(firstReasoning).toHaveAttribute('aria-expanded', 'true');
          await expect(firstDetails).toBeVisible();
          await expect(firstDetails).toContainText('First detail');
        };
        // Full transcript exposes reasoning initially; exercise the reader's collapse first.
        await toggleStaticReasoning('Middle reasoning', 'Middle detail', false);
        await toggleStaticReasoning('Final reasoning', 'Final detail', false);
        await toggleStaticReasoning('Middle reasoning', 'Middle detail', true);
        await toggleStaticReasoning('Final reasoning', 'Final detail', true);
        await expect(
          staticCluster.getByRole('button', { name: 'Middle reasoning', exact: true }),
        ).toHaveAttribute('aria-expanded', 'true');
        await expect(staticCluster.getByText('Middle detail', { exact: true })).toBeVisible();
        await assertCluster('static-operational-cluster', 5);
        await toggleStaticReasoning('Middle reasoning', 'Middle detail', false);
        await expect(
          staticCluster.getByRole('button', { name: 'Final reasoning', exact: true }),
        ).toHaveAttribute('aria-expanded', 'true');
        await expect(staticCluster.getByText('Final detail', { exact: true })).toBeVisible();
        await toggleStaticReasoning('Final reasoning', 'Final detail', false);
        await assertCluster('static-operational-cluster', 5);
      });
    }
  }
}

test('removes operational detail motion when reduced motion is preferred', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(AssistantProseGeometryHost);
  const disclosure = component
    .locator('[data-testid="thinking-row"] [data-testid="reasoning-disclosure"]')
    .first();
  const controls = await disclosure.getAttribute('aria-controls');
  expect(controls).toBeTruthy();

  await disclosure.click();
  const details = component.locator(`[id="${controls}"]`);
  await expect(details).toBeVisible();
  await expect(details).toContainText('Reasoning body');
  await expectNoAnimations(details);
});
