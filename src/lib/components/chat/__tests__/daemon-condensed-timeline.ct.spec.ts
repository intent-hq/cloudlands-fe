import { expect, test } from '../../../../test/ct-test';
import DaemonCondensedTimelineHost from './DaemonCondensedTimelineHost.svelte';

test('daemon-condensed 1,000-wake stub renders with 0 upfront group RPCs and lazy-hydrates headers, section body, omittedActivity, omittedMessages, and truncated failure count', async ({
  mount,
}, info) => {
  const component = await mount(DaemonCondensedTimelineHost);

  // 1. Initial render: 1,000 updates collapsed, older condensed page + surfaced closing reply
  //    render via real ChatMessage (no "Loading..." placeholders), 0 group RPCs.
  const updatesToggle = component.getByTestId('request-background-more-toggle');
  await expect(updatesToggle).toContainText('1,000 updates');
  await expect(updatesToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(component.getByText('Older condensed page reply renders cleanly.')).toBeVisible();
  await expect(
    component.getByText('All 1,000 checks completed and release is green.'),
  ).toBeVisible();
  await expect(component.getByText('Loading...')).toHaveCount(0);
  await expect(component.getByTestId('turn-failure-count')).toHaveText('25×');

  const initialRpcs = JSON.parse(await component.getByTestId('rpc-log').innerText());
  expect(initialRpcs.headerCalls).toHaveLength(0);
  expect(initialRpcs.messageCalls).toHaveLength(0);

  // 2. Level-1 expand: clicking summary fetches headers page 1 (zero wake body RPCs yet).
  await updatesToggle.click();
  await expect(updatesToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(component.getByText('Checks started on commit 2874fd89')).toBeVisible();
  await expect(component.getByText('Clippy failed on target')).toBeVisible();

  const afterHeaders = JSON.parse(await component.getByTestId('rpc-log').innerText());
  expect(afterHeaders.headerCalls).toEqual([{ startSeq: 2, endSeq: 2001 }]);
  expect(afterHeaders.messageCalls).toHaveLength(0);

  // Header pagination ("Show more") fetches page 2.
  await component.getByTestId('daemon-updates-headers-load-more').click();
  await expect(component.getByText('Unit test suite passed')).toBeVisible();
  const afterMoreHeaders = JSON.parse(await component.getByTestId('rpc-log').innerText());
  expect(afterMoreHeaders.headerCalls).toHaveLength(2);
  expect(afterMoreHeaders.headerCalls[1]).toMatchObject({ nextToken: 'headers-page-2' });

  // 3. Level-2 expand: clicking one update row fetches only that section's [1, 2] messages.
  await component.getByTestId('request-background-toggle').first().click();
  await expect(component.getByText('Monitoring PR #4390 checks.')).toBeVisible();
  await expect(component.getByText('Loading...')).toHaveCount(0);
  const afterSectionBody = JSON.parse(await component.getByTestId('rpc-log').innerText());
  expect(afterSectionBody.messageCalls).toEqual([{ startSeq: 2, endSeq: 3 }]);

  // 4. omittedMessages button hydrates earlier messages of oversized reply inline and can collapse cleanly.
  await component.getByTestId('reply-load-omitted-messages').click();
  await expect(component.getByText('Earlier omitted reply body.')).toBeVisible();
  await expect(component.getByText('Closing summary of the oversized reply.')).toBeVisible();
  await expect(component.getByText('Loading...')).toHaveCount(0);
  const oversizedToggle = component
    .locator('[data-request-reply="reply-oversized"] button[aria-expanded]')
    .first();
  await expect(oversizedToggle).toHaveAttribute('aria-expanded', 'true');
  await oversizedToggle.click();
  await expect(oversizedToggle).toHaveAttribute('aria-expanded', 'false');

  // 5. omittedActivity hydrates when expanding "Worked for ..." on the surfaced reply.
  const workedButton = component
    .locator('[data-request-reply="surfaced-update-w1000"] button[aria-expanded="false"]')
    .first();
  await workedButton.click();
  await expect(component.getByText('make check')).toBeVisible();
  await expect(component.getByText('Loading...')).toHaveCount(0);

  await info.attach('daemon-condensed-expanded.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });
});
