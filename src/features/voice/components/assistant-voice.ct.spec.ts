import type { Page } from '@playwright/test';
import { expect, test } from '../../../test/ct-test';
import AssistantVoiceHarness from './AssistantVoiceHarness.svelte';

/** The real recorder, level meter and panel; only the microphone and the transcriber are fake. */
test.setTimeout(90_000);

type Harness = {
  speech: { say: (text: string) => Promise<void>; heard: string[]; micOpen: () => boolean };
  sent: string[];
  receivers: string[];
  openWorkspace: (name: string | null) => void;
};
type HarnessWindow = { assistantVoice: Harness };

const say = (page: Page, text: string) =>
  page.evaluate(
    (value) => (window as unknown as HarnessWindow).assistantVoice.speech.say(value),
    text,
  );
const read = (page: Page) =>
  page.evaluate(() => {
    const { speech, sent, receivers } = (window as unknown as HarnessWindow).assistantVoice;
    return { sent, receivers, heard: speech.heard, micOpen: speech.micOpen() };
  });
const heard = (page: Page, count: number) =>
  expect.poll(async () => (await read(page)).heard.length, { timeout: 15_000 }).toBe(count);

const openWorkspace = (page: Page, name: string | null) =>
  page.evaluate(
    (value) => (window as unknown as HarnessWindow).assistantVoice.openWorkspace(value),
    name,
  );

async function open(page: Page) {
  await page.getByRole('button', { name: 'Talk to agent' }).click();
  const panel = page.getByRole('region', { name: 'Talk to agent' });
  await expect(panel.getByText('Listening')).toBeVisible();
  return { panel, field: panel.locator('textarea') };
}

test('each "send it" submits once, clears the text and keeps listening', async ({
  mount,
  page,
}) => {
  await mount(AssistantVoiceHarness);
  const { field } = await open(page);
  const sent: string[] = [];
  for (const request of ['Fix the build.', 'Then run the tests.']) {
    await say(page, request);
    await expect(field).toHaveValue(request, { timeout: 15_000 });
    expect(await read(page)).toMatchObject({ sent, micOpen: true });
    await say(page, 'Send it.');
    await expect(field).toHaveValue('', { timeout: 15_000 });
    sent.push(request);
    expect(await read(page)).toMatchObject({ sent, micOpen: true });
  }
});

test('speech during a slow transcription is kept in order', async ({ mount, page }) => {
  await mount(AssistantVoiceHarness, { props: { transcribeMs: 3_000 } });
  const { field } = await open(page);
  await say(page, 'Fix the build.');
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 1_700)));
  await say(page, 'Then run the tests.');
  await expect(field).toHaveValue('Fix the build. Then run the tests.', { timeout: 20_000 });
});

test('a last word "send" submits without a pause and is not part of the text', async ({
  mount,
  page,
}) => {
  await mount(AssistantVoiceHarness);
  await open(page);
  await say(page, 'fix the build send');
  await expect
    .poll(async () => (await read(page)).sent, { timeout: 15_000 })
    .toEqual(['fix the build']);
});

test('Stop ends the recording and keeps the text for the Send button', async ({ mount, page }) => {
  await mount(AssistantVoiceHarness);
  const { panel, field } = await open(page);
  await say(page, 'Fix the build.');
  await expect(field).toHaveValue('Fix the build.', { timeout: 15_000 });
  await panel.getByRole('button', { name: 'Stop recording' }).click();
  await expect.poll(async () => (await read(page)).micOpen).toBe(false);
  await panel.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(field).toHaveValue('');
  expect(await read(page)).toMatchObject({ sent: ['Fix the build.'], micOpen: false });
  await panel.getByRole('button', { name: 'Record again' }).click();
  await expect.poll(async () => (await read(page)).micOpen).toBe(true);
});

test('"send it" does not submit when the user keeps talking', async ({ mount, page }) => {
  await mount(AssistantVoiceHarness, { props: { transcribeMs: 2_000 } });
  const { field } = await open(page);
  await say(page, 'Fix the build.');
  await heard(page, 1);
  await say(page, 'Send it.');
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 1_700)));
  await say(page, 'Then run the tests.');
  await expect(field).toHaveValue('Fix the build. Send it. Then run the tests.', {
    timeout: 20_000,
  });
  expect((await read(page)).sent).toEqual([]);
});

test('"cancel" clears the text and keeps listening; Close releases the microphone', async ({
  mount,
  page,
}) => {
  await mount(AssistantVoiceHarness);
  const { panel, field } = await open(page);
  await say(page, 'Fix the build.');
  await expect(field).toHaveValue('Fix the build.', { timeout: 15_000 });
  await say(page, 'and then cancel');
  await expect(field).toHaveValue('', { timeout: 15_000 });
  await say(page, 'Then run the tests.');
  await expect(field).toHaveValue('Then run the tests.', { timeout: 15_000 });
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(panel).toHaveCount(0);
  expect(await read(page)).toMatchObject({ sent: [], micOpen: false });
});

test('steady noise does not hide the pause or reach the transcriber on its own', async ({
  mount,
  page,
}) => {
  await mount(AssistantVoiceHarness, { props: { noise: 0.03 } });
  const { field } = await open(page);
  await say(page, 'Fix the build.');
  await expect(field).toHaveValue('Fix the build.', { timeout: 15_000 });
  await say(page, 'Send it.');
  await expect(field).toHaveValue('', { timeout: 15_000 });
  expect(await read(page)).toMatchObject({
    sent: ['Fix the build.'],
    heard: ['Fix the build.', 'Send it.'],
  });
});

test('typing keeps the microphone open', async ({ mount, page }) => {
  await mount(AssistantVoiceHarness);
  const { field } = await open(page);
  await field.pressSequentially('Now: ');
  await say(page, 'Fix the build.');
  await expect(field).toHaveValue('Now: Fix the build.', { timeout: 15_000 });
  expect((await read(page)).micOpen).toBe(true);
});

test('a failed send keeps the text and the microphone', async ({ mount, page }) => {
  await mount(AssistantVoiceHarness, { props: { failSend: true } });
  const { panel, field } = await open(page);
  await say(page, 'Fix the build.');
  await heard(page, 1);
  await say(page, 'Send it.');
  await expect(panel.getByRole('alert')).toBeVisible({ timeout: 15_000 });
  await expect(field).toHaveValue('Fix the build.');
  expect((await read(page)).micOpen).toBe(true);
});

test('a workspace switch keeps the text and the microphone, and the new agent gets the words', async ({
  mount,
  page,
}) => {
  await mount(AssistantVoiceHarness);
  const { panel, field } = await open(page);
  await say(page, 'Fix the build.');
  await expect(field).toHaveValue('Fix the build.', { timeout: 15_000 });
  await openWorkspace(page, 'second');
  await expect(panel.getByText(/second agent/)).toBeVisible();
  expect((await read(page)).micOpen).toBe(true);
  await say(page, 'Then run the tests.');
  await expect(field).toHaveValue('Fix the build. Then run the tests.', { timeout: 15_000 });
  await say(page, 'Send it.');
  await expect(field).toHaveValue('', { timeout: 15_000 });
  expect(await read(page)).toMatchObject({
    sent: ['Fix the build. Then run the tests.'],
    receivers: ['second-agent'],
    micOpen: true,
  });
});

test('a send while the next workspace loads waits for its agent', async ({ mount, page }) => {
  await mount(AssistantVoiceHarness);
  const { panel, field } = await open(page);
  await field.fill('Fix the build.');
  await openWorkspace(page, null);
  await panel.getByRole('button', { name: 'Send', exact: true }).click();
  await openWorkspace(page, 'second');
  await expect(field).toHaveValue('');
  expect(await read(page)).toMatchObject({ receivers: ['second-agent'] });
});
