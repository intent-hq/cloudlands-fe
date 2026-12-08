/**
 * @vitest-environment jsdom
 *
 * ResumeCostPrompt: the three choices plus Cancel, and which choices show.
 * Whether the prompt shows at all is `resumePromptFor` (resume-prompt.test.ts)
 * and the composer gate (resume-cost-gate.test.ts).
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { m } from '$shared/paraglide/messages.js';
import { store } from '$store/renderer/store';
import type { ResumePromptInfo } from '../../resume-cost-types';
import { warmImport } from '../../../../test/warm-import';

warmImport(() => import('../ResumeCostPrompt.svelte'));

const info: ResumePromptInfo = {
  agentId: 'agent-1',
  usedTokens: 250_000,
  sizeTokens: 1_000_000,
  idleMs: 2 * 60 * 60 * 1000,
  canCompact: true,
  canHandOff: true,
};

async function renderPrompt(overrides: Partial<ResumePromptInfo> = {}) {
  const ResumeCostPrompt = (await import('../ResumeCostPrompt.svelte')).default;
  const onChoice = vi.fn();
  render(ResumeCostPrompt, {
    props: { open: true, agentName: 'Backend Dev', info: { ...info, ...overrides }, onChoice },
  });
  await screen.findByRole('dialog', { name: m.resumeCost_prompt_title() });
  return onChoice;
}

const button = (name: string) => screen.queryByRole('button', { name });

describe('ResumeCostPrompt', () => {
  beforeEach(() => {
    store.init();
  });

  it.each([
    ['handOff', () => m.resumeCost_prompt_handOff_label()],
    ['compact', () => m.resumeCost_prompt_compactFirst_label()],
    ['send', () => m.resumeCost_prompt_sendAnyway_label()],
  ] as const)('answers %s once and closes', async (choice, label) => {
    const onChoice = await renderPrompt();
    await fireEvent.click(button(label())!);
    expect(onChoice).toHaveBeenCalledExactlyOnceWith(choice);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('Cancel answers cancel', async () => {
    const onChoice = await renderPrompt();
    const cancel = screen
      .getAllByRole('button', { name: m.resumeCost_prompt_cancel_label() })
      .at(-1)!;
    await fireEvent.click(cancel);
    expect(onChoice).toHaveBeenCalledExactlyOnceWith('cancel');
  });

  it('Escape answers cancel', async () => {
    const onChoice = await renderPrompt();
    await fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(onChoice).toHaveBeenCalledExactlyOnceWith('cancel'));
  });

  it('names the agent and the tokens that will be re-sent', async () => {
    await renderPrompt();
    expect(screen.getByText(/Backend Dev/)).toBeTruthy();
    expect(screen.getByText(/250K/)).toBeTruthy();
  });

  it('hides Compact first when the agent is not compactable', async () => {
    await renderPrompt({ canCompact: false });
    expect(button(m.resumeCost_prompt_compactFirst_label())).toBeNull();
    expect(button(m.resumeCost_prompt_handOff_label())).toBeTruthy();
    expect(button(m.resumeCost_prompt_sendAnyway_label())).toBeTruthy();
  });

  it('hides Hand off for delegated agents', async () => {
    await renderPrompt({ canHandOff: false });
    expect(button(m.resumeCost_prompt_handOff_label())).toBeNull();
    expect(button(m.resumeCost_prompt_compactFirst_label())).toBeTruthy();
  });

  it.each([
    { canCompact: true, canHandOff: true },
    { canCompact: true, canHandOff: false },
    { canCompact: false, canHandOff: true },
    { canCompact: false, canHandOff: false },
  ])(
    'places Send anyway as the default footer action when canCompact=$canCompact canHandOff=$canHandOff',
    async (overrides) => {
      await renderPrompt(overrides);
      const dialog = screen.getByRole('dialog');
      const footerButtons = Array.from(
        dialog.querySelectorAll<HTMLButtonElement>('[data-slot="dialog-footer"] button'),
      );
      expect(footerButtons.at(-1)).toBe(button(m.resumeCost_prompt_sendAnyway_label()));
    },
  );
});
