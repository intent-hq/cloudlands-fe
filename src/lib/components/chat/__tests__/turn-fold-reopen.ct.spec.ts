import type { AgentMessage, ContentBlock } from '$shared/types';
import { clickAndSettle, expect, test } from '../../../../test/ct-test';
import ChatPanelOperationalGeometryHost from './ChatPanelOperationalGeometryHost.svelte';

// The "Worked for" fold animates its work open. Tool rows inside it render only
// once the operational window admits them, so they must come back every time
// the fold opens, not only the first time.

test.setTimeout(120_000);

const tool = (index: number): ContentBlock[] => [
  {
    type: 'tool_use',
    id: `tool-${index}`,
    toolCallId: `call-${index}`,
    name: 'launch-process',
    input: { command: `echo ${index}`, description: `Run step ${index}` },
  } as ContentBlock,
  {
    type: 'tool_result',
    id: `result-${index}`,
    tool_use_id: `call-${index}`,
    output: 'ok',
  } as ContentBlock,
];

const messages: AgentMessage[] = [
  {
    id: 'user-prompt',
    role: 'user',
    timestamp: '2026-12-02T10:00:00.000Z',
    contentBlocks: [{ type: 'text', text: 'Fix the fold.' }],
  } as AgentMessage,
  {
    id: 'finished-response',
    role: 'assistant',
    timestamp: '2026-12-02T10:03:12.000Z',
    streamingComplete: true,
    metadata: {
      turnStartedAt: '2026-12-02T10:00:00.000Z',
      turnEndedAt: '2026-12-02T10:03:12.000Z',
    },
    contentBlocks: [
      { type: 'text', text: 'Looking at the fold.' },
      ...tool(0),
      { type: 'text', text: 'Running the checks.' },
      ...tool(1),
      { type: 'text', text: 'The fold is fixed.' },
    ],
  } as AgentMessage,
];

test('tool rows come back each time the fold reopens', async ({ mount, page }) => {
  await page.setViewportSize({ width: 1000, height: 900 });
  const host = await mount(ChatPanelOperationalGeometryHost, {
    props: {
      width: 760,
      height: 640,
      collapseIntermediateOutput: true,
      cardSeamMessages: messages,
    },
  });
  const message = host.locator('[data-message-id="finished-response"]');
  const fold = message.getByTestId('turn-fold-disclosure');
  // A drawn tool row has its disclosure header; an unadmitted one is only a spacer.
  const toolRows = message.locator('[data-tool-entry] [data-operational-disclosure-row]');
  await expect(fold).toBeVisible();
  await expect(toolRows).toHaveCount(0);

  for (const round of [1, 2, 3]) {
    await clickAndSettle(fold, message);
    await expect(fold).toHaveAttribute('aria-expanded', 'true');
    await expect(toolRows, `open #${round}`).toHaveCount(2);
    await expect(toolRows.first(), `open #${round}`).toBeVisible();

    await clickAndSettle(fold, message);
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await expect(toolRows, `closed #${round}`).toHaveCount(0);
  }
});
