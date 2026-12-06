import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderAuthFlowSnapshot } from '$shared/provider-auth-flow';
import { store } from '$store/renderer/store';
import { takeAuthFlowCode } from '../auth-flow-code-stash';
import {
  claudeAuthFlowClosed,
  claudeAuthFlowEventReceived,
  claudeAuthFlowRequested,
  claudeAuthFlowSubmitCodeRequested,
  claudeAuthFlowUseTerminalRequested,
} from '../provider-auth-flow-slice';
import ClaudeAuthFlowDialog from './ClaudeAuthFlowDialog.svelte';

const BASE: ProviderAuthFlowSnapshot = {
  flowId: 'auth-flow-ui-1',
  providerId: 'claude-code',
  mode: 'authLogin',
  phase: 'preparing',
  acceptsCode: false,
};

let dispose: () => void;

describe('ClaudeAuthFlowDialog', () => {
  beforeEach(() => {
    dispose = store.init();
  });

  afterEach(() => {
    store.dispatch(claudeAuthFlowClosed());
    cleanup();
    dispose();
    takeAuthFlowCode();
    vi.restoreAllMocks();
  });

  it('renders awaiting_browser state and submits stashed manual code', async () => {
    store.dispatch(
      claudeAuthFlowRequested(
        { providerId: 'claude-code', mode: 'authLogin' },
        { kind: 'defaultLogin', providerId: 'claude-code' },
      ),
    );
    store.dispatch(
      claudeAuthFlowEventReceived({
        ...BASE,
        phase: 'awaiting_browser',
        browserAuthUrl: 'https://claude.com/cai/oauth/authorize?code=true',
        manualAuthUrl: 'https://claude.ai/oauth/authorize?z-manual',
        callbackPort: 43905,
        acceptsCode: true,
      }),
    );

    const dispatchSpy = vi.spyOn(store, 'dispatch');
    render(ClaudeAuthFlowDialog, { props: { static: true, fallbackOpen: true } });

    expect(screen.getByTestId('claude-auth-flow-open-browser')).toBeTruthy();
    expect(screen.getByTestId('claude-auth-flow-open-manual')).toBeTruthy();

    const input = screen.getByTestId('claude-auth-flow-code-input') as HTMLInputElement;
    await fireEvent.input(input, { target: { value: 'abc#xyz' } });
    await fireEvent.click(screen.getByTestId('claude-auth-flow-submit-code'));

    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: claudeAuthFlowSubmitCodeRequested.type }),
    );
    expect(takeAuthFlowCode()).toBe('abc#xyz');
  });

  it('shows signed-in identity on succeeded phase', () => {
    store.dispatch(
      claudeAuthFlowRequested(
        { providerId: 'claude-code', mode: 'authLogin' },
        { kind: 'defaultLogin', providerId: 'claude-code' },
      ),
    );
    store.dispatch(
      claudeAuthFlowEventReceived({
        ...BASE,
        phase: 'succeeded',
        providerRef: 'claude-code',
        identity: { email: 'alex@example.com', subscriptionType: 'Claude Max' },
      }),
    );

    render(ClaudeAuthFlowDialog, { props: { static: true } });
    expect(screen.getByText(/alex@example\.com/)).toBeTruthy();
    expect(screen.getByText('Claude Max')).toBeTruthy();
  });

  it('shows retry and terminal fallback on failed phase', async () => {
    store.dispatch(
      claudeAuthFlowRequested(
        { providerId: 'claude-code', mode: 'authLogin' },
        { kind: 'defaultLogin', providerId: 'claude-code' },
      ),
    );
    store.dispatch(
      claudeAuthFlowEventReceived({
        ...BASE,
        phase: 'failed',
        error: {
          code: 'subscription-required',
          message: 'No active subscription',
          diagnostic: 'CLI said: requires Pro or Max',
        },
      }),
    );

    render(ClaudeAuthFlowDialog, { props: { static: true } });
    expect(screen.getByTestId('claude-auth-flow-retry')).toBeTruthy();
    const dispatchSpy = vi.spyOn(store, 'dispatch');
    await fireEvent.click(screen.getByTestId('claude-auth-flow-use-terminal'));
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: claudeAuthFlowUseTerminalRequested.type }),
    );
  });

  it('renders cancelled phase with a cancelled message and retry button', () => {
    store.dispatch(
      claudeAuthFlowRequested(
        { providerId: 'claude-code', mode: 'authLogin' },
        { kind: 'defaultLogin', providerId: 'claude-code' },
      ),
    );
    store.dispatch(
      claudeAuthFlowEventReceived({
        ...BASE,
        phase: 'cancelled',
      }),
    );

    render(ClaudeAuthFlowDialog, { props: { static: true } });
    expect(screen.getByRole('alert').textContent).toContain('cancelled');
    expect(screen.getByTestId('claude-auth-flow-retry')).toBeTruthy();
  });
});
