import { expect, test } from '../../../../test/ct-test';
import Preview from '../failure-recovery.preview.svelte';

test('real transcript shows the current failure once, preserves partial output, and returns it to history after recovery', async ({
  mount,
}) => {
  const component = await mount(Preview, { props: { state: 'failed', partial: true } });
  await expect(component.getByTestId('failure-recovery-card')).toHaveCount(1);
  expect(
    await component.evaluate((root) => {
      const history = root.querySelector('.turn-failure-notice')!;
      const current = root.querySelector('[data-testid="failure-recovery-card"]')!;
      return Boolean(history.compareDocumentPosition(current) & Node.DOCUMENT_POSITION_FOLLOWING);
    }),
  ).toBe(true);
  const history = component.getByRole('button', { name: 'Response failed', exact: true });
  await expect(history).toHaveCount(1);
  await expect(
    component.getByText(
      'I reviewed the changed files. The validation results still need checking.',
    ),
  ).toBeVisible();
  await history.click();
  await expect(component.locator('[data-failure-message-id]')).toHaveCount(2);
  await component.update({ props: { state: 'attempting', partial: true } });
  await expect(component.getByTestId('failure-recovery-card')).toHaveCount(0);
  await expect(component.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
  await component.update({ props: { state: 'recovered', partial: true } });
  await expect(
    component.getByText('The review is complete. The validation results are now checked.'),
  ).toBeVisible();
  await expect(component.getByRole('button', { name: 'Response failed', exact: true })).toHaveCount(
    2,
  );
});

test('queued recovery retains terminal Retry and retired sessions remain read-only', async ({
  mount,
}, testInfo) => {
  const component = await mount(Preview, { props: { state: 'queued', width: 320 } });
  await expect(component.getByTestId('failure-recovery-card')).toHaveCount(1);
  await expect(component.getByRole('button', { name: 'Send immediately' })).toBeVisible();
  const retry = component.getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toBeVisible();
  await retry.focus();
  await expect(retry).toBeFocused();
  await testInfo.attach('queued-terminal-retry', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
  await component.update({ props: { state: 'retired', width: 320 } });
  await expect(component.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
  await expect(component.getByRole('button', { name: 'Send immediately' })).toHaveCount(0);
  await expect(component.getByRole('button', { name: 'Details', exact: true })).toBeVisible();
});

test('a usage limit after real work shows one recovery card and no copy of the error', async ({
  mount,
}, testInfo) => {
  const component = await mount(Preview, { props: { state: 'failed', usageLimit: true } });
  const card = component.getByTestId('failure-recovery-card');
  await expect(card).toHaveCount(1);
  await expect(card.getByTestId('error-quota-exceeded')).toBeVisible();
  // The provider's sentence is neither a reply nor a saved failure row.
  await expect(component.getByText(/hit your usage limit/)).toHaveCount(0);
  await expect(component.getByTestId('turn-failure-notice')).toHaveCount(0);
  // The turn's work stays reachable, and the full error stays behind Details.
  await component.getByRole('button', { name: /Worked for/ }).click();
  await expect(component.getByText('I will check the changed files first.')).toBeVisible();
  await card.getByRole('button', { name: 'Details', exact: true }).click();
  await expect(component.getByText(/usageLimitExceeded/)).toBeVisible();
  await testInfo.attach('usage-limit-single-card', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});

test('a rehydrated usage limit session renders one Usage limit card with alternate-provider retry and no duplicate error rows', async ({
  mount,
}, testInfo) => {
  const component = await mount(Preview, {
    props: { state: 'failed', usageLimit: true, rehydrated: true },
  });
  const card = component.getByTestId('failure-recovery-card');
  await expect(card).toHaveCount(1);
  await expect(card.getByTestId('error-quota-exceeded')).toBeVisible();
  await expect(card.getByTestId('quota-provider-label')).toContainText(/Codex/);
  const altButtons = card.getByTestId('retry-with-provider');
  await expect(altButtons).toHaveCount(1);
  await expect(altButtons.first()).toContainText(/Claude Code/);
  await expect(card.getByTestId('quota-retry-same-provider')).toBeVisible();
  // No duplicate error prose or saved failure notice row after reload.
  await expect(component.getByText(/hit your usage limit/)).toHaveCount(0);
  await expect(component.getByTestId('turn-failure-notice')).toHaveCount(0);
  await card.getByRole('button', { name: 'Details', exact: true }).click();
  await expect(component.getByText(/usageLimitExceeded/)).toBeVisible();
  await testInfo.attach('usage-limit-rehydrated-card', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});
