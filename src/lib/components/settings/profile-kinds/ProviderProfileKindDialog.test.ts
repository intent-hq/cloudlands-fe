/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { m } from '$shared/paraglide/messages.js';
import ProviderProfileKindDialog from './ProviderProfileKindDialog.svelte';
import { previewProfileFolder } from './profile-kind-mock';

vi.mock('svelte-fa', async () => ({
  default: (await import('../../workspace/sidebar/__tests__/mocks/MockSimple.svelte')).default,
}));

const claude = {
  open: true,
  static: true,
  provider: 'claude',
  providerName: 'Claude Code',
  folderSuffix: 'k3f9',
} as const;
const codex = { ...claude, provider: 'codex', providerName: 'Codex' } as const;

afterEach(() => cleanup());

describe('ProviderProfileKindDialog (mock-up)', () => {
  it('shows all four Codex kind cards, with the token card naming Business or Enterprise', () => {
    render(ProviderProfileKindDialog, { props: { ...codex, mode: 'add' } });
    for (const kind of ['differentLogin', 'apiKey', 'token', 'advanced']) {
      expect(screen.getByTestId(`provider-profile-kind-${kind}`)).toBeTruthy();
    }
    expect(screen.getByText(m.settings_providerProfileKinds_tokenCodex_description())).toBeTruthy();
  });

  it('shows all four kind cards for Claude, including API key', () => {
    render(ProviderProfileKindDialog, { props: { ...claude, mode: 'add' } });
    for (const kind of ['differentLogin', 'apiKey', 'token', 'advanced']) {
      expect(screen.getByTestId(`provider-profile-kind-${kind}`)).toBeTruthy();
    }
  });

  it('moves from a card to its screen and live-previews the folder from the name', async () => {
    render(ProviderProfileKindDialog, { props: { ...claude, mode: 'add' } });
    await fireEvent.click(screen.getByTestId('provider-profile-kind-differentLogin'));

    expect(screen.getByTestId('provider-profile-starts-fresh')).toBeTruthy();
    const input = screen.getByRole('textbox');
    await fireEvent.input(input, { target: { value: 'Work account' } });
    expect(screen.getByTestId('provider-profile-folder-path').textContent?.trim()).toBe(
      '~/intent/profiles/claude/work-account-k3f9',
    );
  });

  it('closes after Create & sign in when no handler is wired (the row tracks the sign-in)', async () => {
    render(ProviderProfileKindDialog, {
      props: { ...claude, mode: 'add', step: 'details', name: 'Work' },
    });
    await fireEvent.click(
      screen.getByRole('button', { name: m.settings_providerProfileKinds_createAndSignIn_label() }),
    );
    await waitFor(() => expect(screen.queryByTestId('provider-profile-kind-details')).toBeNull());
    expect(screen.queryByText(m.settings_providerProfileKinds_waiting_label())).toBeNull();
  });

  it("without a key check, creates only a key with its provider's format", async () => {
    const onCreate = vi.fn();
    render(ProviderProfileKindDialog, {
      props: {
        ...codex,
        mode: 'add',
        step: 'details',
        kind: 'apiKey',
        name: 'Key',
        keyCheck: false,
        onCreate,
      },
    });
    const input = screen.getByTestId('provider-profile-secret-input');
    const create = () =>
      fireEvent.click(
        screen.getByRole('button', { name: m.settings_providerProfiles_create_label() }),
      );
    await fireEvent.input(input, { target: { value: 'sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA' } });
    await create();
    expect(onCreate).not.toHaveBeenCalled();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    await fireEvent.input(input, { target: { value: 'sk-proj-AAAAAAAAAAAAAAAAAAAAAAAA' } });
    await create();
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('calls onCreateAndSignIn instead of advancing when a handler is wired', async () => {
    const onCreateAndSignIn = vi.fn();
    render(ProviderProfileKindDialog, {
      props: { ...claude, mode: 'add', step: 'details', name: 'Work', onCreateAndSignIn },
    });
    await fireEvent.click(
      screen.getByRole('button', { name: m.settings_providerProfileKinds_createAndSignIn_label() }),
    );
    expect(onCreateAndSignIn).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('provider-profile-sign-in-status')).toBeNull();
  });

  it('offers only Sign in with ChatGPT on the Codex Different-login edit screen', async () => {
    const onSignIn = vi.fn();
    render(ProviderProfileKindDialog, {
      props: {
        ...codex,
        mode: 'edit',
        kind: 'differentLogin',
        name: 'Personal',
        savedName: 'Personal',
        savedFolderPath: '~/intent/profiles/codex/personal-7h2m',
        onSignIn,
      },
    });
    expect(screen.getByTestId('provider-profile-folder-path').textContent?.trim()).toBe(
      '~/intent/profiles/codex/personal-7h2m',
    );
    const actions = screen.getByTestId('provider-profile-sign-in-actions');
    expect(actions.querySelectorAll('button')).toHaveLength(1);
    await fireEvent.click(
      screen.getByRole('button', { name: m.settings_providerProfileKinds_signInChatGpt_label() }),
    );
    expect(onSignIn).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole('button', {
        name: m.settings_providerProfileKinds_switchToAdvanced_label(),
      }),
    ).toBeTruthy();
  });

  it('shows a saved-profile error with Try again when the folder could not be created', () => {
    render(ProviderProfileKindDialog, {
      props: {
        ...claude,
        mode: 'add',
        step: 'details',
        name: 'Work',
        setupError: { kind: 'folderFailed', path: '~/intent/profiles/claude/work-k3f9' },
      },
    });
    expect(screen.getByTestId('provider-profile-setup-error').textContent).toContain(
      '~/intent/profiles/claude/work-k3f9',
    );
    expect(
      screen.getByRole('button', { name: m.settings_providerProfileKinds_tryAgain_label() }),
    ).toBeTruthy();
  });
});

describe('profile-kind mock helpers', () => {
  it('previews the folder in its ~/ form', () => {
    expect(previewProfileFolder('codex', 'Work account', 'k3f9')).toBe(
      '~/intent/profiles/codex/work-account-k3f9',
    );
  });
});

describe('ProviderProfileKindDialog remote-ready marks', () => {
  it('marks API key and Token as remote, Different login as this machine only', () => {
    render(ProviderProfileKindDialog, { props: { ...claude, mode: 'add', remoteMarks: true } });
    for (const kind of ['apiKey', 'token'])
      expect(screen.getByTestId(`provider-profile-kind-remote-${kind}`).dataset.remote).toBe(
        'true',
      );
    expect(screen.getByTestId('provider-profile-kind-remote-differentLogin').dataset.remote).toBe(
      'false',
    );
    expect(screen.queryByTestId('provider-profile-kind-remote-advanced')).toBeNull();
  });

  it('shows no marks or toggle without remote-ready profiles', () => {
    render(ProviderProfileKindDialog, {
      props: { ...claude, mode: 'add', step: 'details', kind: 'advanced', name: 'Gateway' },
    });
    expect(screen.queryByTestId('provider-profile-remote')).toBeNull();
  });

  it('warns about settings that only work on this backend while the toggle is on', async () => {
    render(ProviderProfileKindDialog, {
      props: {
        ...claude,
        mode: 'add',
        step: 'details',
        kind: 'advanced',
        name: 'Vertex',
        remoteMarks: true,
        envRows: [
          { rowId: 'r1', key: 'AWS_PROFILE', mode: 'value', value: 'work' },
          { rowId: 'r2', key: 'ANTHROPIC_BASE_URL', mode: 'value', value: 'http://localhost:4000' },
        ],
      },
    });
    const reasons = () =>
      [
        ...screen
          .getByTestId('provider-profile-remote-warnings')
          .querySelectorAll<HTMLElement>('[data-reason]'),
      ].map((item) => item.dataset.reason);
    expect(reasons()).toEqual(['aws-profile', 'local-url']);
    await fireEvent.click(
      screen.getByRole('switch', { name: m.settings_providerRemote_useOnRemote_label() }),
    );
    expect(screen.queryByTestId('provider-profile-remote-warnings')).toBeNull();
  });

  it('turns the toggle off and locks it when an account folder is set', async () => {
    render(ProviderProfileKindDialog, {
      props: {
        ...codex,
        mode: 'add',
        step: 'details',
        kind: 'advanced',
        name: 'Second login',
        remoteMarks: true,
        envRows: [{ rowId: 'r1', key: 'CODEX_HOME', mode: 'value', value: '~/.codex-2' }],
      },
    });
    const toggle = screen.getByRole('switch', {
      name: m.settings_providerRemote_useOnRemote_label(),
    });
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    expect(toggle.hasAttribute('disabled')).toBe(true);
    expect(
      screen.getByText(
        m.settings_providerRemote_accountFolderBlocked_description({ keys: 'CODEX_HOME' }),
      ),
    ).toBeTruthy();
  });

  it('turns the toggle off and locks it when no set environment variable is entered', async () => {
    render(ProviderProfileKindDialog, {
      props: {
        ...claude,
        mode: 'add',
        step: 'details',
        kind: 'advanced',
        name: 'Empty',
        remoteMarks: true,
        envRows: [{ rowId: 'r1', key: '', mode: 'value', value: '' }],
      },
    });
    const toggle = screen.getByRole('switch', {
      name: m.settings_providerRemote_useOnRemote_label(),
    });
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    expect(toggle.hasAttribute('disabled')).toBe(true);
    expect(screen.getByText(m.settings_providerRemote_noEnvBlocked_description())).toBeTruthy();
  });
});
