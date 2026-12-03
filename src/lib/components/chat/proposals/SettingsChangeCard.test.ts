/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Proposal } from '$shared/types/proposal';

const selectorState = vi.hoisted(() => ({
  applied: null as null | { appliedAt: number; reverseChanges: [] },
  status: 'idle' as 'idle' | 'applying' | 'applied' | 'undoing' | 'failed',
  error: null as string | null,
}));

vi.mock(
  '$store/renderer/slices/settings-proposal-history/settings-proposal-history-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/settings-proposal-history/settings-proposal-history-selectors')
    >()),
    selectProposalAppliedState: vi.fn(() => ({
      subscribe: (run: (value: typeof selectorState.applied) => void) => {
        run(selectorState.applied);
        return () => {};
      },
    })),
  }),
);

vi.mock(
  '$store/renderer/slices/proposal-lifecycle/proposal-lifecycle-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/proposal-lifecycle/proposal-lifecycle-selectors')
    >()),
    selectProposalStatus: vi.fn(() => ({
      subscribe: (run: (value: typeof selectorState.status) => void) => {
        run(selectorState.status);
        return () => {};
      },
    })),
    selectProposalError: vi.fn(() => ({
      subscribe: (run: (value: typeof selectorState.error) => void) => {
        run(selectorState.error);
        return () => {};
      },
    })),
  }),
);

const clientMocks = vi.hoisted(() => ({ settingsGet: vi.fn() }));

vi.mock('$lib/client', () => ({
  appClient: { settings: { get: clientMocks.settingsGet } },
}));

vi.mock('svelte-fa', async () => {
  const MockFa = (await import('../../ui/__tests__/mocks/Fa.svelte')).default;
  return { default: MockFa, Fa: MockFa };
});

import SettingsChangeCard from './SettingsChangeCard.svelte';
import { warmImport } from '../../../../test/warm-import';

function makeProposal(): Proposal {
  return {
    kind: 'settings-change',
    payload: {
      changes: [{ path: 'theme.activePresetId', value: 'dracula' }],
    },
    applyToolCallId: 'tool-settings-theme',
    preview: {
      title: 'Theme preset: Dracula',
      summary: 'Switch the theme preset to Dracula.',
      applyLabel: 'Apply',
      fields: [
        { key: 'theme.activePresetId', label: 'Theme preset', before: null, after: 'dracula' },
      ],
    },
  };
}

// Pre-warm the component module graph so the cold dynamic import is not
// billed to the first test's timeout (intent-hq/monorepo#1464).
warmImport(() => import('../../ui/__tests__/mocks/Fa.svelte'));

describe('SettingsChangeCard', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-21T12:00:00Z'));
    selectorState.applied = null;
    selectorState.status = 'idle';
    selectorState.error = null;
    clientMocks.settingsGet.mockReset();
    clientMocks.settingsGet.mockResolvedValue(null);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('renders friendly summary and before/after rows without JSON chrome', () => {
    const { container } = render(SettingsChangeCard, { props: { proposal: makeProposal() } });

    expect(screen.getByText('Theme preset: Dracula')).toBeTruthy();
    expect(screen.getByText('Switch the theme preset to Dracula.')).toBeTruthy();
    expect(
      container.querySelector('[data-proposal-before-after-row="theme.activePresetId"]')
        ?.textContent,
    ).toContain('Default → Dracula');
    expect(screen.getByRole('button', { name: 'Not now' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Apply' })).toBeTruthy();
    expect(container.textContent).not.toContain('app-settings.proposal.json');
    expect(
      screen.getByRole('heading', { name: 'Apply these settings changes?' }).className,
    ).toContain('type-title');
    expect(container.innerHTML).not.toContain('text-subtle');
  });

  it('renders nullable enum default labels and applies null edits', async () => {
    const proposal = makeProposal();
    proposal.payload = { changes: [{ path: 'theme.activePresetId', value: null }] };
    proposal.preview.title = 'Theme preset: Default';
    proposal.preview.fields = [
      { key: 'theme.activePresetId', label: 'Theme preset', before: 'dracula', after: 'Default' },
    ];
    const onApply = vi.fn();
    render(SettingsChangeCard, { props: { proposal, onApply } });

    expect(screen.getByText('Theme preset: Default')).toBeTruthy();
    expect(screen.getByText('Dracula → Default')).toBeTruthy();
    const trigger = screen.getByLabelText('Theme preset');
    expect(trigger.textContent).toContain('Default');

    await fireEvent.keyDown(trigger, { key: 'Enter' });
    await fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    await fireEvent.keyDown(trigger, { key: 'Enter' });
    await waitFor(() => expect(trigger.textContent).toContain('Dracula'));
    await fireEvent.keyDown(trigger, { key: 'Enter' });
    await fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    await fireEvent.keyDown(trigger, { key: 'Enter' });
    await waitFor(() => expect(trigger.textContent).toContain('Default'));
    await fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    expect(onApply.mock.calls[0]?.[0].editedFields['theme.activePresetId']).toBeNull();
  });

  it('shows applied timestamp and Undo instead of Apply when history exists', async () => {
    selectorState.applied = { appliedAt: Date.now() - 2 * 60 * 1000, reverseChanges: [] };
    const onUndo = vi.fn();
    render(SettingsChangeCard, { props: { proposal: makeProposal(), onUndo } });

    expect(screen.getByText(/Applied 2 min ago/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();

    await fireEvent.click(screen.getByRole('button', { name: 'Undo' }));

    expect(onUndo).toHaveBeenCalledWith('tool-settings-theme');
  });

  it('renders lifecycle progress, disabled controls, and aria-live status', () => {
    selectorState.status = 'applying';
    render(SettingsChangeCard, { props: { proposal: makeProposal() } });

    const status = screen.getByRole('status');
    expect(status.textContent).toContain('Applying…');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(screen.getByRole('button', { name: 'Applying…' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Not now' }).hasAttribute('disabled')).toBe(true);
  });

  it('renders undo progress for applied settings proposals', () => {
    selectorState.applied = { appliedAt: Date.now() - 60_000, reverseChanges: [] };
    selectorState.status = 'undoing';
    render(SettingsChangeCard, { props: { proposal: makeProposal() } });

    expect(screen.getByRole('status').textContent).toContain('Undoing…');
    expect(screen.getByRole('button', { name: 'Undoing…' }).hasAttribute('disabled')).toBe(true);
  });

  it('shows Retry only on failed lifecycle and retries apply', async () => {
    selectorState.status = 'failed';
    selectorState.error = 'Nope';
    const onApply = vi.fn();
    render(SettingsChangeCard, { props: { proposal: makeProposal(), onApply } });

    const status = screen.getByRole('status');
    expect(status.textContent).toContain('Action failed: Nope');
    expect(status.getAttribute('aria-live')).toBe('assertive');
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();

    await fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ proposal: makeProposal() }));
  });

  it('restores initialEditedFields and reports enum edits via onEditedFieldsChange', async () => {
    const proposal = makeProposal();
    proposal.payload = { changes: [{ path: 'theme.activePresetId', value: null }] };
    proposal.preview.fields = [
      { key: 'theme.activePresetId', label: 'Theme preset', before: 'dracula', after: 'Default' },
    ];
    const onEditedFieldsChange = vi.fn();
    const onApply = vi.fn();
    render(SettingsChangeCard, {
      props: {
        proposal,
        onApply,
        onEditedFieldsChange,
        initialEditedFields: { 'theme.activePresetId': 'dracula' },
      },
    });

    // Restored edit overrides the proposal's own value on apply.
    await fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply.mock.calls[0]?.[0].editedFields['theme.activePresetId']).toBe('dracula');

    // A fresh edit reports string-serialized fields for persistence.
    const trigger = screen.getByLabelText('Theme preset');
    await fireEvent.keyDown(trigger, { key: 'Enter' });
    await fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    await fireEvent.keyDown(trigger, { key: 'Enter' });
    await waitFor(() => expect(onEditedFieldsChange).toHaveBeenCalled());
    const reported = onEditedFieldsChange.mock.calls.at(-1)?.[0];
    expect(typeof reported).toBe('object');
    expect(Object.values(reported).every((value) => typeof value === 'string')).toBe(true);
  });
  // Daemon settings outside the app schema get their definition from the
  // daemon, so they format and edit like schema rows instead of raw text.
  it('formats and edits a proposable daemon setting from its daemon definition', async () => {
    clientMocks.settingsGet.mockImplementation(async (path: string) =>
      path === 'logging.level'
        ? {
            path,
            label: 'Log level',
            description: '',
            category: 'logging',
            type: 'enum',
            enumValues: ['error', 'warn', 'info', 'debug'],
            defaultValue: 'info',
            proposable: true,
            value: 'info',
          }
        : {
            path,
            label: 'Purge archived workspace folders (days)',
            description: '',
            category: 'workspace',
            type: 'number',
            min: 1,
            proposable: true,
            value: 14,
          },
    );
    const proposal: Proposal = {
      kind: 'settings-change',
      applyToolCallId: 'tool-settings-daemon',
      payload: {
        changes: [
          { path: 'logging.level', value: 'debug' },
          { path: 'agents.toolPayloadRetentionDays', value: 7 },
        ],
      },
      preview: {
        title: 'Update 2 settings',
        fields: [
          { key: 'logging.level', label: 'Log level', before: 'info', after: 'debug' },
          {
            key: 'agents.toolPayloadRetentionDays',
            label: 'Tool payload retention (days)',
            before: '14.0',
            after: '7',
          },
        ],
      },
    };
    const onApply = vi.fn();
    const { container } = render(SettingsChangeCard, { props: { proposal, onApply } });

    const trigger = await screen.findByLabelText('Log level');
    expect(trigger.textContent).toContain('debug');
    await waitFor(() =>
      expect(
        container.querySelector(
          '[data-proposal-before-after-row="agents.toolPayloadRetentionDays"]',
        )?.textContent,
      ).toBe('14 → 7'),
    );

    await fireEvent.keyDown(trigger, { key: 'Enter' });
    await fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    await fireEvent.keyDown(trigger, { key: 'Enter' });
    await waitFor(() => expect(trigger.textContent).not.toContain('debug'));
    await fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    expect(onApply.mock.calls[0]?.[0].editedFields['logging.level']).toBeDefined();
    expect(clientMocks.settingsGet).toHaveBeenCalledWith('logging.level');
  });

  it('renders a daemon setting the daemon refuses as plain text without an editor', async () => {
    clientMocks.settingsGet.mockResolvedValue({
      path: 'server.tunnel.only',
      label: 'Tunnel only',
      description: '',
      category: 'server',
      type: 'enum',
      enumValues: ['a', 'b'],
      proposable: false,
      value: 'a',
    });
    const proposal: Proposal = {
      kind: 'settings-change',
      applyToolCallId: 'tool-settings-refused',
      payload: { changes: [{ path: 'server.tunnel.only', value: 'b' }] },
      preview: {
        title: 'Tunnel only: b',
        fields: [{ key: 'server.tunnel.only', label: 'Tunnel only', before: 'a', after: 'b' }],
      },
    };
    render(SettingsChangeCard, { props: { proposal } });

    await waitFor(() => expect(clientMocks.settingsGet).toHaveBeenCalled());
    expect(screen.getByText('a → b')).toBeTruthy();
    expect(screen.queryByLabelText('Tunnel only')).toBeNull();
  });
});
