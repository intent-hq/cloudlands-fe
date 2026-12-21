/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CloudAccountState } from '$shared/types/cloud-account';
import CloudAccountSettings from './CloudAccountSettings.svelte';

const USER = {
  id: '01JFUSER',
  displayName: 'Ada Lovelace',
  avatarUrl: null,
  primaryEmail: 'ada@example.com',
  identities: [],
};

function show(account: CloudAccountState, signingOut = false) {
  const handlers = { onSignIn: vi.fn(), onCancel: vi.fn(), onSignOut: vi.fn() };
  render(CloudAccountSettings, { props: { account, signingOut, ...handlers } });
  return handlers;
}

describe('CloudAccountSettings', () => {
  afterEach(cleanup);

  it('signed out: offers GitHub and Google', async () => {
    const handlers = show({ status: 'signed-out', problem: null });
    await fireEvent.click(screen.getByRole('button', { name: 'Sign in with GitHub' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }));
    expect(handlers.onSignIn.mock.calls).toEqual([['github'], ['google']]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('email in use: tells the user to contact support', () => {
    show({ status: 'signed-out', problem: { kind: 'email-in-use' } });
    expect(screen.getByRole('alert').textContent).toContain(
      'This email is already used by another Intent account. Contact support.',
    );
  });

  it('link required: names the provider to sign in with', () => {
    show({ status: 'signed-out', problem: { kind: 'link-required', existingProvider: 'github' } });
    expect(screen.getByRole('alert').textContent).toContain('Sign in with GitHub, then link');
  });

  it('session ended: asks to sign in again', () => {
    show({ status: 'signed-out', problem: { kind: 'session-ended' } });
    expect(screen.getByRole('alert').textContent).toContain('You were signed out.');
  });

  it('signing in: can cancel', async () => {
    const handlers = show({ status: 'signing-in', provider: 'github' });
    expect(screen.getByTestId('cloud-account').textContent).toContain(
      'Continue signing in with GitHub in your browser.',
    );
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(handlers.onCancel).toHaveBeenCalledOnce();
  });

  it('signed in: shows the user and signs out', async () => {
    const handlers = show({ status: 'signed-in', user: USER });
    expect(screen.getByTestId('cloud-account-user').textContent).toContain('Ada Lovelace');
    expect(screen.getByText('ada@example.com')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(handlers.onSignOut).toHaveBeenCalledOnce();
  });

  it('signed in: lists cloud hosts with their role and state', () => {
    render(CloudAccountSettings, {
      props: {
        account: { status: 'signed-in', user: USER },
        tenants: [
          { id: 'cloud:tacme', name: 'Acme', role: 'admin', problem: null },
          { id: 'cloud:told', name: 'Old', role: 'member', problem: 'unavailable' },
        ],
        signingOut: false,
        onSignIn: vi.fn(),
        onCancel: vi.fn(),
        onSignOut: vi.fn(),
      },
    });
    const rows = screen.getAllByTestId('cloud-account-tenant');
    expect(rows.map((row) => row.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      'Acme Admin',
      'Old (unavailable) Member',
    ]);
  });

  it('signed in with no cloud hosts: says so', () => {
    show({ status: 'signed-in', user: USER });
    expect(screen.getByTestId('cloud-account-tenants').textContent).toContain(
      'No cloud hosts yet.',
    );
  });
});
