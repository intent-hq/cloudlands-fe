/**
 * @vitest-environment jsdom
 *
 * Covers controlled reasoning in the model-options editor: the effort level
 * is picked inside the ModelPicker dropdown (the picker's embedded reasoning
 * selector — no separate per-row effort control exists) and committed as
 * `modelOptions[i].reasoningEffort` (PROTOCOL §5.11), draft rows stay
 * uncommitted until they gain a model, and a model switch to a model lacking
 * the current level resets the row to Default. Rows carry the triple shape
 * `{ provider?, model, hint, reasoningEffort? }` — picks consume the resolved
 * triple the picker emits, falling back to splitting a legacy compound id.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

const EFFORT_PROVIDER = 'codex';
const EFFORT_BARE_MODEL = 'gpt-5.3-codex';
const EFFORT_MODEL = `${EFFORT_PROVIDER}:${EFFORT_BARE_MODEL}`;
const PICKED_MODEL = 'user-picked-model';

const mocks = vi.hoisted(() => ({
  effortLevels: { value: {} as Record<string, string[] | undefined> },
  readable: <T>(value: T) => ({
    subscribe(run: (v: T) => void) {
      run(value);
      return () => {};
    },
  }),
}));

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  return createAppStoreMockModule({ state: () => ({}) });
});

vi.mock('$store/renderer/slices/model/model-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/model/model-selectors')>()),
  selectAvailableModels: () => mocks.readable([]),
  // Provider-scoped effort lookup: keyed by `provider:model` when a provider
  // is given, bare model id otherwise (mirrors the provider-aware selector).
  selectProviderModelEffortLevels: {
    select: (_state: unknown, providerId?: string, modelId?: string) =>
      modelId
        ? mocks.effortLevels.value[providerId ? `${providerId}:${modelId}` : modelId]
        : undefined,
  },
}));

vi.mock('$lib/components/chat/input/ModelPicker.svelte', async () => ({
  default: (await import('../workspace/initializer/__tests__/mocks/MockModelPicker.svelte'))
    .default,
}));

vi.mock('svelte-fa', async () => ({
  default: (await import('../workspace/initializer/__tests__/mocks/MockComponent.svelte')).default,
}));

import SpecialistModelOptions from './SpecialistModelOptions.svelte';

describe('SpecialistModelOptions reasoning', () => {
  afterEach(() => {
    cleanup();
    mocks.effortLevels.value = {};
  });

  it('enables in-dropdown reasoning and commits a picked level on the triple', async () => {
    mocks.effortLevels.value = { [EFFORT_MODEL]: ['low', 'high'] };
    const onCommit = vi.fn();
    render(SpecialistModelOptions, {
      savedOptions: [{ provider: EFFORT_PROVIDER, model: EFFORT_BARE_MODEL, hint: 'deep' }],
      onCommit,
    });

    // The picker hosts the reasoning selector inside its dropdown; no
    // separate per-row effort control renders.
    expect(screen.getByTestId('picker-show-reasoning').textContent).toBe('true');
    expect(screen.getByTestId('picker-reasoning').textContent).toBe('');
    expect(screen.queryByTestId('effort-label')).toBeNull();
    // The picker boundary receives the recombined compound id.
    expect(screen.getByTestId('picker-selected').textContent).toBe(EFFORT_MODEL);
    await fireEvent.click(screen.getByTestId('pick-reasoning'));

    expect(onCommit).toHaveBeenCalledWith([
      {
        provider: EFFORT_PROVIDER,
        model: EFFORT_BARE_MODEL,
        hint: 'deep',
        reasoningEffort: 'high',
      },
    ]);
    // The picked level feeds back into the picker's controlled effort.
    expect(screen.getByTestId('picker-reasoning').textContent).toBe('high');
  });

  it('does not commit an effort change on a draft row until it gains a model', async () => {
    mocks.effortLevels.value = { [PICKED_MODEL]: ['low', 'high'] };
    const onCommit = vi.fn();
    render(SpecialistModelOptions, { savedOptions: [], onCommit });

    // Draft row: controlled reasoning is unset and no commit has fired.
    await fireEvent.click(screen.getByText('Add model option'));
    expect(screen.getByTestId('picker-reasoning').textContent).toBe('');
    expect(onCommit).not.toHaveBeenCalled();

    // Picking a model commits the row.
    await fireEvent.click(screen.getByTestId('pick-model'));
    expect(onCommit).toHaveBeenCalledWith([{ model: PICKED_MODEL, hint: '' }]);
  });

  it('resets the row to Default when the model changes to one lacking the level', async () => {
    mocks.effortLevels.value = { [EFFORT_MODEL]: ['low', 'high'] };
    const onCommit = vi.fn();
    render(SpecialistModelOptions, {
      savedOptions: [
        { provider: EFFORT_PROVIDER, model: EFFORT_BARE_MODEL, hint: '', reasoningEffort: 'high' },
      ],
      onCommit,
    });

    expect(screen.getByTestId('picker-reasoning').textContent).toBe('high');

    // MockModelPicker picks PICKED_MODEL, which has no effortLevels.
    await fireEvent.click(screen.getByTestId('pick-model'));

    expect(onCommit).toHaveBeenCalledWith([{ model: PICKED_MODEL, hint: '' }]);
    expect(screen.getByTestId('picker-reasoning').textContent).toBe('');
  });

  it('splits a compound pick into provider + bare model on the committed triple', async () => {
    const onCommit = vi.fn();
    render(SpecialistModelOptions, { savedOptions: [], onCommit });

    await fireEvent.click(screen.getByText('Add model option'));
    // MockModelPicker's cross-provider button emits a compound id.
    await fireEvent.click(screen.getByTestId('pick-cross-provider-model'));

    expect(onCommit).toHaveBeenCalledWith([
      { provider: 'codex', model: 'cross-provider-model', hint: '' },
    ]);
  });

  it('prefers the resolved triple the picker emits over splitting the model id', async () => {
    const onCommit = vi.fn();
    render(SpecialistModelOptions, { savedOptions: [], onCommit });

    await fireEvent.click(screen.getByText('Add model option'));
    // MockModelPicker's triple button emits a bare id + resolved pick legs
    // (catalog-group attribution for a bare cross-provider pick).
    await fireEvent.click(screen.getByTestId('pick-model-with-triple'));

    expect(onCommit).toHaveBeenCalledWith([
      { provider: 'codex', model: 'bare-picked-model', hint: '' },
    ]);
  });

  it('keeps a supported effort across a cross-provider pick (provider-scoped lookup)', async () => {
    // The effort levels resolve only under the resolved provider's catalog —
    // a provider-blind bare-id lookup would drop the level.
    mocks.effortLevels.value = { 'codex:bare-picked-model': ['low', 'high'] };
    const onCommit = vi.fn();
    render(SpecialistModelOptions, {
      savedOptions: [
        { provider: EFFORT_PROVIDER, model: EFFORT_BARE_MODEL, hint: '', reasoningEffort: 'high' },
      ],
      onCommit,
    });

    // The triple pick emits a BARE id + resolved provider leg; the effort
    // check must consult that provider's catalog, not the active one.
    await fireEvent.click(screen.getByTestId('pick-model-with-triple'));

    expect(onCommit).toHaveBeenCalledWith([
      { provider: 'codex', model: 'bare-picked-model', hint: '', reasoningEffort: 'high' },
    ]);
    expect(screen.getByTestId('picker-reasoning').textContent).toBe('high');
  });

  it('clears a committed row effort back to inherit', async () => {
    const onCommit = vi.fn();
    render(SpecialistModelOptions, {
      savedOptions: [
        { provider: EFFORT_PROVIDER, model: EFFORT_BARE_MODEL, hint: '', reasoningEffort: 'high' },
      ],
      onCommit,
    });

    await fireEvent.click(screen.getByTestId('clear-reasoning'));

    expect(onCommit).toHaveBeenCalledWith([
      { provider: EFFORT_PROVIDER, model: EFFORT_BARE_MODEL, hint: '' },
    ]);
  });
});

describe('SpecialistModelOptions named profiles (§5.54)', () => {
  afterEach(() => cleanup());

  it('round-trips a profile reference on the row provider', async () => {
    const onCommit = vi.fn();
    render(SpecialistModelOptions, {
      savedOptions: [{ provider: 'codex@pwork00000001', model: 'gpt-5-work', hint: 'work' }],
      onCommit,
    });
    // The picker resolves the saved row under that profile's group.
    expect(screen.getByTestId('picker-selected').textContent).toBe(
      'codex@pwork00000001:gpt-5-work',
    );

    await fireEvent.click(screen.getByText('Add model option'));
    await fireEvent.click(screen.getAllByTestId('pick-profile-model')[1]);
    expect(onCommit).toHaveBeenLastCalledWith([
      { provider: 'codex@pwork00000001', model: 'gpt-5-work', hint: 'work' },
      { provider: 'codex@pwork00000001', model: 'gpt-5-work', hint: '' },
    ]);
  });
});

describe('SpecialistModelOptions stacked hint and remove', () => {
  afterEach(() => cleanup());

  const saved = [
    { model: 'first-model', hint: 'first hint' },
    { model: 'second-model', hint: 'second hint' },
  ];

  it('renders the hint as a textarea where Enter inserts a newline without saving', async () => {
    const onCommit = vi.fn();
    render(SpecialistModelOptions, { savedOptions: saved, onCommit });

    const [hint] = screen.getAllByRole('textbox');
    expect(hint.tagName).toBe('TEXTAREA');
    hint.focus();
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    hint.dispatchEvent(enter);

    // The default action (newline insertion) is not suppressed, the box
    // keeps focus, and nothing saves.
    expect(enter.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(hint);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('saves a changed multi-line hint exactly once on blur, trimmed with line breaks kept', async () => {
    const onCommit = vi.fn();
    render(SpecialistModelOptions, { savedOptions: saved, onCommit });

    const [hint] = screen.getAllByRole('textbox') as HTMLTextAreaElement[];
    await fireEvent.input(hint, { target: { value: '  line one\nline two\n\n' } });
    expect(onCommit).not.toHaveBeenCalled();
    await fireEvent.blur(hint);

    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith([
      { model: 'first-model', hint: 'line one\nline two' },
      { model: 'second-model', hint: 'second hint' },
    ]);

    // Leaving again without a change does not save a second time.
    await fireEvent.blur(hint);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('does not save when a hint on a draft option (no model) loses focus', async () => {
    const onCommit = vi.fn();
    render(SpecialistModelOptions, { savedOptions: [], onCommit });

    await fireEvent.click(screen.getByText('Add model option'));
    const hint = screen.getByRole('textbox');
    await fireEvent.input(hint, { target: { value: 'draft hint' } });
    await fireEvent.blur(hint);

    expect(onCommit).not.toHaveBeenCalled();
  });

  it('removes only its own option and saves; removing a draft option does not save', async () => {
    const onCommit = vi.fn();
    render(SpecialistModelOptions, { savedOptions: saved, onCommit });

    await fireEvent.click(screen.getByText('Add model option'));
    let removes = screen.getAllByRole('button', { name: 'Remove model option' });
    expect(removes).toHaveLength(3);

    // Draft (third) option: local only.
    await fireEvent.click(removes[2]);
    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.getAllByRole('textbox')).toHaveLength(2);

    removes = screen.getAllByRole('button', { name: 'Remove model option' });
    await fireEvent.click(removes[0]);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith([{ model: 'second-model', hint: 'second hint' }]);
    const remaining = screen.getAllByRole('textbox') as HTMLTextAreaElement[];
    expect(remaining.map((el) => el.value)).toEqual(['second hint']);
  });

  it('moves keyboard focus to the new option model picker after Add', async () => {
    render(SpecialistModelOptions, { savedOptions: saved, onCommit: vi.fn() });

    await fireEvent.click(screen.getByText('Add model option'));
    await vi.waitFor(() => {
      const pickers = screen.getAllByTestId('mock-model-picker');
      expect(pickers).toHaveLength(3);
      expect(pickers[2].contains(document.activeElement)).toBe(true);
    });
  });

  it('shows the visible text "Remove" with the accessible name "Remove model option"', () => {
    render(SpecialistModelOptions, { savedOptions: saved.slice(0, 1), onCommit: vi.fn() });

    const remove = screen.getByRole('button', { name: 'Remove model option' });
    expect(remove.textContent?.trim()).toBe('Remove');
  });
});
