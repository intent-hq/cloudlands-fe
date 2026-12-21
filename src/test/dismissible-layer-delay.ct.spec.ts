import { expect, test } from './ct-test';
import { expectDismissibleLayerArmed } from './dismissible-layer';
import { DISMISSIBLE_LAYER_ARMED, readDismissibleLayerState } from './dismissible-layer-state';
import SelectHarness from '../lib/components/ui/select/select.test-harness.svelte';

// bits-ui 2.24+ registers outside-pointer listeners synchronously inside its
// watch effect instead of via afterSleep(1) / setTimeout(..., 1). Running with
// 1 ms timers delayed to 3 s proves arming no longer waits on that timer.
const delayMs = 3_000;
test.use({ _ctDismissibleLayerDelayMs: delayMs });

test('bits-ui arms the layer immediately even when 1 ms timers are delayed', async ({
  mount,
  page,
}) => {
  const root = await mount(SelectHarness, { props: { portal: true, searchable: true } });
  const trigger = root.getByRole('combobox', { name: 'Choose fruit' });
  await trigger.focus();
  const openedAt = Date.now();
  await trigger.press('Enter');
  const listbox = page.getByRole('listbox');
  await expect(listbox).toBeVisible();
  expect(await listbox.evaluate(readDismissibleLayerState)).toBe(DISMISSIBLE_LAYER_ARMED);
  expect(Date.now() - openedAt).toBeLessThan(delayMs);

  await expectDismissibleLayerArmed(listbox);
  await root.getByRole('button', { name: 'Outside action' }).click();
  await expect(listbox).toHaveCount(0);
});
