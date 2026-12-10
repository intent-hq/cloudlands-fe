import { expect, test } from '../../../../test/ct-test';
import type { AgentMessage } from '$shared/types';
import ChatPanelOperationalGeometryHost from './ChatPanelOperationalGeometryHost.svelte';

test('condensed Working owns one loading announcement before and during the reply', async ({
  mount,
}, info) => {
  const question: AgentMessage = {
    id: 'single-loader-question',
    role: 'user',
    timestamp: '2026-10-23T12:00:00Z',
    metadata: { fromPrincipalId: 'local-user' },
    contentBlocks: [{ type: 'text', text: 'Check the implementation.' }],
  };
  const answer: AgentMessage = {
    id: 'single-loader-answer',
    role: 'assistant',
    timestamp: '2026-10-23T12:00:01Z',
    contentBlocks: [{ type: 'text', text: 'I am checking the implementation.' }],
  };
  const component = await mount(ChatPanelOperationalGeometryHost, {
    hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
    props: {
      liveMessages: [question],
      liveStreaming: true,
      transcriptReady: true,
      fullTranscript: false,
      height: 700,
    },
  });
  const working = component.getByTestId('response-group-disclosure');
  const secondaryLoading = component.locator('[data-streaming-typing-row]');
  await expect(working).toHaveAccessibleName(/^Working/);
  await expect(component.getByRole('status', { name: 'Loading', exact: true })).toHaveCount(1);
  await expect(secondaryLoading).toHaveCount(0);
  const originalWorking = await working.elementHandle();
  expect(originalWorking).not.toBeNull();

  await component.update({ props: { liveMessages: [question, answer] } });
  const answerSource = component.locator('[data-message-id="single-loader-answer"]');
  await expect(answerSource).toHaveCount(1);
  // Collapsed, one continuous work clip peeks at the newest live work.
  const clip = component.locator('[data-live-work-clip]');
  await expect(clip).toHaveCount(1);
  await expect(clip).toHaveAttribute('data-clipped', '');
  await expect(clip).toContainText('I am checking the implementation.');
  const originalClip = await clip.elementHandle();
  await expect(working).toHaveAccessibleName(/^Working/);
  await expect(component.getByRole('status', { name: 'Loading', exact: true })).toHaveCount(1);
  await expect(secondaryLoading).toHaveCount(0);
  expect(await originalWorking!.evaluate((node) => node.isConnected)).toBe(true);
  await working.click();
  await expect(working).toHaveAttribute('aria-expanded', 'true');
  await expect(answerSource.getByText('I am checking the implementation.')).toBeVisible();
  // Opened, the same clip stays mounted and unclipped.
  await expect(clip).toHaveCount(1);
  await expect(clip).not.toHaveAttribute('data-clipped');
  expect(await originalClip!.evaluate((node) => node.isConnected)).toBe(true);
  await expect(answerSource).toHaveCount(1);
  await expect(secondaryLoading).toHaveCount(0);
  await info.attach('condensed-single-loader.png', {
    body: await component.screenshot(),
    contentType: 'image/png',
  });

  await component.update({ props: { fullTranscript: true } });
  await expect(working).toHaveCount(0);
  await expect(secondaryLoading).toHaveCount(1);
  await expect(component.getByRole('status', { name: 'Loading', exact: true })).toHaveCount(1);
  await component.update({ props: { liveStreaming: false } });
  await expect(secondaryLoading).toHaveCount(0);
  await expect(component.getByRole('status', { name: 'Loading', exact: true })).toHaveCount(0);
});

for (const renderer of ['streaming', 'retained'] as const) {
  test(`${renderer}: live tool details stay in Working and preserve their source as results arrive`, async ({
    mount,
  }, info) => {
    const question: AgentMessage = {
      id: 'tool-preview-question',
      role: 'user',
      timestamp: '2026-10-23T12:00:00Z',
      metadata: { fromPrincipalId: 'local-user' },
      contentBlocks: [{ type: 'text', text: 'Check the latest changes.' }],
    };
    const written: AgentMessage = {
      id: 'tool-preview-written',
      role: 'assistant',
      timestamp: '2026-10-23T12:00:01Z',
      contentBlocks: [{ type: 'text', text: 'Checking the implementation.' }],
    };
    const tools: AgentMessage = {
      id: 'tool-preview-tools',
      role: 'assistant',
      timestamp: '2026-10-23T12:00:02Z',
      contentBlocks: [
        {
          type: 'thinking',
          text: [
            'Plan the conversation update.',
            'Read the existing message structure.',
            'Check the work disclosure.',
            'Follow the current verification output.',
            'Keep recent work readable.',
            'Keep the original source available.',
          ].join('\n'),
        },
        { type: 'tool_use', id: 'preview-older', name: 'view', input: { path: 'older.ts' } },
        { type: 'tool_result', tool_use_id: 'preview-older', output: 'Earlier result' },
        { type: 'tool_use', id: 'preview-latest', name: 'view', input: { path: 'latest.ts' } },
      ],
    };
    const blank: AgentMessage = {
      id: 'tool-preview-blank',
      role: 'assistant',
      timestamp: '2026-10-23T12:00:03Z',
      contentBlocks: [],
    };
    const messages = (message: AgentMessage) => [
      question,
      written,
      message,
      ...(renderer === 'retained' ? [blank] : []),
    ];
    const component = await mount(ChatPanelOperationalGeometryHost, {
      hooksConfig: { mockBackend: { 'agent.getQueue': { success: true, queue: [] } } },
      props: {
        liveMessages: messages(tools),
        liveStreaming: true,
        transcriptReady: true,
        fullTranscript: false,
        height: 700,
      },
    });
    const working = component.getByTestId('response-group-disclosure');
    const originalWorking = await working.elementHandle();
    const latest = component.locator('[data-tool-use-id="preview-latest"]');
    const workPreview = component.locator('[data-live-work-clip]');
    const writtenSource = component.locator('[data-message-id="tool-preview-written"]');
    await expect(working).toHaveAttribute('aria-expanded', 'false');
    await expect(writtenSource).toHaveCount(1);
    // Collapsed, the work clip keeps the newest row in view.
    await expect(workPreview).toHaveAttribute('data-clipped', '');
    await expect(latest).toBeInViewport();
    await expect(workPreview).toContainText('latest.ts');
    await expect(workPreview).toContainText('Keep the original source available.');
    await expect(component.locator('[data-streaming-typing-row]')).toHaveCount(0);
    await expect(component.getByRole('status', { name: 'Loading', exact: true })).toHaveCount(1);
    await working.click();
    await expect(working).toHaveAttribute('aria-expanded', 'true');
    // Opened, the same clip stays mounted, unclipped, with every work row readable.
    await expect(workPreview).toHaveCount(1);
    await expect(workPreview).not.toHaveAttribute('data-clipped');
    await expect(writtenSource.getByText('Checking the implementation.')).toBeVisible();
    await expect(writtenSource).toHaveCount(1);
    await expect(latest).toBeVisible();
    await expect(component.locator('[data-tool-use-id]')).toHaveCount(2);
    expect(
      await latest.evaluate((node) =>
        node.closest('[data-message-id]')?.getAttribute('data-message-id'),
      ),
    ).toBe('tool-preview-tools');

    const original = await latest.elementHandle();
    const completedTool: AgentMessage = {
      ...tools,
      contentBlocks: [
        ...tools.contentBlocks!,
        { type: 'tool_result', tool_use_id: 'preview-latest', output: 'Latest result is paired.' },
      ],
    };
    await component.update({ props: { liveMessages: messages(completedTool) } });
    await expect(latest).toBeVisible();
    expect(await original!.evaluate((node) => node.isConnected)).toBe(true);
    await latest.getByRole('button').first().click();
    await expect(latest.getByText('Latest result is paired.', { exact: false })).toBeVisible();
    await info.attach(`latest-tool-${renderer}.png`, {
      body: await component.screenshot(),
      contentType: 'image/png',
    });
    await working.click();
    await expect(working).toHaveAttribute('aria-expanded', 'false');
    // Closed again, the same clip peeks at the newest work row.
    await expect(workPreview).toHaveAttribute('data-clipped', '');
    await expect(latest).toBeInViewport();
    await expect(workPreview).toContainText('latest.ts');

    const finished: AgentMessage = {
      id: 'tool-preview-finished',
      role: 'assistant',
      timestamp: '2026-10-23T12:00:04Z',
      contentBlocks: [{ type: 'text', text: 'The latest check passed.' }],
    };
    await component.update({
      props: { liveMessages: [question, written, completedTool, finished], liveStreaming: false },
    });
    await expect(component.getByText('The latest check passed.')).toBeVisible();
    await expect(component.locator('[data-tool-use-id]')).toHaveCount(0);
    await expect(component.getByText('Checking the implementation.')).toBeHidden();
    await working.click();
    await expect(component.locator('[data-tool-use-id]')).toHaveCount(2);
    await expect(latest.getByText('Latest result is paired.', { exact: false })).toBeVisible();
    await working.click();
    await component.update({
      props: { liveMessages: messages(completedTool), liveStreaming: true },
    });
    // Live and closed, the clip peeks at the newest work row.
    await expect(workPreview).toHaveAttribute('data-clipped', '');
    await expect(latest).toBeInViewport();
    await working.focus();
    await component.update({ props: { liveStreaming: false } });
    expect(await originalWorking!.evaluate((node) => node.isConnected)).toBe(true);
    await expect(working).toBeFocused();
    await expect(working).toHaveAttribute('aria-expanded', 'false');
    await expect(component.locator('[data-tool-use-id]')).toHaveCount(0);
    await expect(component.getByText('Checking the implementation.')).toBeVisible();
    await working.press('Enter');
    await expect(latest).toBeVisible();
    await expect(latest.getByText('Latest result is paired.', { exact: false })).toBeVisible();
    await working.press('Space');
    await expect(component.locator('[data-tool-use-id]')).toHaveCount(0);

    await component.update({
      props: { liveMessages: messages(completedTool), liveStreaming: true },
    });
    await expect(workPreview).toHaveAttribute('data-clipped', '');
    const liveSources = messages(completedTool);
    const interruptedSources = liveSources.map((message, index) =>
      index === liveSources.length - 1
        ? {
            ...message,
            metadata: {
              ...message.metadata,
              interrupted: true,
              stopReason: 'interrupted',
              interruptReason: 'preempted_by_message',
              interruptedBy: { kind: 'agent' as const, name: 'Coordinator' },
            },
          }
        : message,
    );
    await working.focus();
    await component.update({
      props: { liveMessages: interruptedSources, liveStreaming: false },
    });
    await expect(writtenSource.getByText('Checking the implementation.')).toBeHidden();
    await expect(component.getByTestId('stopped-indicator')).toBeVisible();
    await expect(component.getByRole('status', { name: 'Loading', exact: true })).toHaveCount(0);
    await expect(working).toBeFocused();
    await expect(working).toHaveAttribute('aria-expanded', 'false');
    expect(await originalWorking!.evaluate((node) => node.isConnected)).toBe(true);
    await expect(writtenSource).toHaveCount(1);
    await working.press('Enter');
    await expect(writtenSource.getByText('Checking the implementation.')).toBeVisible();
    await expect(latest.getByText('Latest result is paired.', { exact: false })).toBeVisible();
    await expect(writtenSource).toHaveCount(1);
    await working.press('Space');
    await expect(writtenSource.getByText('Checking the implementation.')).toBeHidden();
    await component.update({ props: { fullTranscript: true } });
    // Full transcript follows main: finished tool groups start closed.
    const fullTranscriptTools = component
      .locator('[data-message-id="tool-preview-tools"]')
      .getByTestId('response-group-disclosure');
    await expect(fullTranscriptTools).toBeVisible();
    await expect(fullTranscriptTools).toHaveAttribute('aria-expanded', 'false');
    await fullTranscriptTools.press('Enter');
    await expect(fullTranscriptTools).toHaveAttribute('aria-expanded', 'true');
    await expect(component.locator('[data-tool-use-id]')).toHaveCount(2);
    await expect(writtenSource.getByText('Checking the implementation.')).toBeVisible();
  });
}
