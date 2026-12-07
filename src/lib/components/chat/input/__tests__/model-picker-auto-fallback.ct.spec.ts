import { expect, test } from '../../../../../test/ct-test';
import ModelPickerAutoFallbackHost from './ModelPickerAutoFallbackHost.svelte';

test('auto-fallback stays within the agent provider for bare catalog IDs and shows one toast', async ({
  mount,
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 640, height: 420 });
  await mount(ModelPickerAutoFallbackHost, {
    props: { mode: 'enforce-ownership', pickerCount: 1 },
  });

  const expectedToast = page.getByText(
    'gpt-6.1-sol is no longer available. Switched to GPT-6 Astra.',
  );
  await expect(expectedToast).toBeVisible();
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Clear all' })).toHaveCount(0);
  await expect(page.getByTestId('set-model-calls')).toHaveText(
    JSON.stringify([{ agentId: 'agent-fallback-1', modelId: 'gpt-6-astra', providerId: 'codex' }]),
  );
  await expect(page.getByTestId('selected-models')).toHaveText(JSON.stringify(['gpt-6-astra']));
  await testInfo.attach('single-same-provider-fallback-toast', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
});

test('auto-fallback does not retry in a loop or announce a switch when setModel fails', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 640, height: 420 });
  await mount(ModelPickerAutoFallbackHost, {
    props: { mode: 'reject-all', pickerCount: 1 },
  });

  const singleAttempt = JSON.stringify([
    { agentId: 'agent-fallback-1', modelId: 'gpt-6-astra', providerId: 'codex' },
  ]);
  await expect(page.getByTestId('set-model-calls')).toHaveText(singleAttempt);
  await expect(page.getByTestId('pending-mutations')).toHaveText('0');
  await expect(page.getByTestId('selected-models')).toHaveText(JSON.stringify(['gpt-6.1-sol']));

  // Re-dispatching the catalog forces reactive effects to re-evaluate; the failed episode must stay bounded.
  await page.getByTestId('revalidate-catalog').click();
  await expect(page.getByTestId('catalog-version')).toHaveText('1');
  await expect(page.getByTestId('pending-mutations')).toHaveText('0');
  await expect(page.getByTestId('set-model-calls')).toHaveText(singleAttempt);
  await expect(page.getByTestId('selected-models')).toHaveText(JSON.stringify(['gpt-6.1-sol']));
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);

  // A background reload passes through loading, which hides unavailability; the
  // same catalog returning without the model must not start a second attempt.
  await page.getByTestId('start-catalog-request').click();
  await expect(page.getByTestId('catalog-request')).toHaveText('loading');
  await page.getByTestId('finish-catalog-request').click();
  await expect(page.getByTestId('catalog-request')).toHaveText('settled');
  await expect(page.getByTestId('pending-mutations')).toHaveText('0');
  await expect(page.getByTestId('set-model-calls')).toHaveText(singleAttempt);
  await expect(page.getByTestId('selected-models')).toHaveText(JSON.stringify(['gpt-6.1-sol']));
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
});

test('multiple mounted pickers deduplicate identical fallback switch toasts into one alert', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 640, height: 420 });
  await mount(ModelPickerAutoFallbackHost, {
    props: { mode: 'enforce-ownership', pickerCount: 2 },
  });

  await expect(page.getByTestId('selected-models')).toHaveText(
    JSON.stringify(['gpt-6-astra', 'gpt-6-astra']),
  );
  await expect(
    page.getByText('gpt-6.1-sol is no longer available. Switched to GPT-6 Astra.'),
  ).toHaveCount(1);
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Clear all' })).toHaveCount(0);
});

test('locked picker skips auto-fallback without calling setModel or showing a toast', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 640, height: 420 });
  await mount(ModelPickerAutoFallbackHost, {
    props: { mode: 'enforce-ownership', pickerCount: 1, locked: true },
  });

  await page.getByTestId('revalidate-catalog').click();
  await expect(page.getByTestId('catalog-version')).toHaveText('1');
  await expect(page.getByTestId('set-model-calls')).toHaveText('[]');
  await expect(page.getByTestId('selected-models')).toHaveText(JSON.stringify(['gpt-6.1-sol']));
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
});
