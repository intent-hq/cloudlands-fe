<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';
  import { store } from '$store/renderer/store';
  import type { ProviderAuthFlowSnapshot } from '$shared/provider-auth-flow';
  import {
    claudeAuthFlowClosed,
    claudeAuthFlowEventReceived,
    claudeAuthFlowRequested,
    claudeAuthFlowStartFailed,
    type ProviderAuthFlowOrigin,
  } from '../provider-auth-flow-slice';

  const BASE_SNAPSHOT: ProviderAuthFlowSnapshot = {
    flowId: 'auth-flow-preview-1',
    providerId: 'claude-code',
    mode: 'authLogin',
    phase: 'preparing',
    startedAt: '2026-12-06T06:00:00Z',
    expiresAt: '2026-12-06T06:10:00Z',
    acceptsCode: false,
  };

  function setupState(
    patch: Partial<ProviderAuthFlowSnapshot> | null,
    origin: ProviderAuthFlowOrigin = { kind: 'defaultLogin', providerId: 'claude-code' },
    startError?: string,
  ) {
    return () => {
      const mode = patch?.mode ?? 'authLogin';
      store.dispatch(claudeAuthFlowRequested({ providerId: 'claude-code', mode }, origin));
      if (startError) {
        store.dispatch(claudeAuthFlowStartFailed(startError));
      } else if (patch) {
        store.dispatch(claudeAuthFlowEventReceived({ ...BASE_SNAPSHOT, ...patch }));
      }
      return () => {
        store.dispatch(claudeAuthFlowClosed());
      };
    };
  }

  export const preview = definePreview({
    id: 'claude-auth-flow',
    title: 'Guided Claude auth dialog',
    defaultState: 'awaiting-browser',
    states: {
      preparing: {
        props: { fallbackOpen: false },
        setup: setupState({ phase: 'preparing' }),
      },
      'awaiting-browser': {
        props: { fallbackOpen: false },
        setup: setupState({
          phase: 'awaiting_browser',
          browserAuthUrl:
            'https://claude.com/cai/oauth/authorize?code=true&redirect_uri=http%3A%2F%2Flocalhost%3A43905%2Fcallback',
          manualAuthUrl: 'https://claude.ai/oauth/authorize?z-preview123',
          callbackPort: 43905,
          acceptsCode: true,
        }),
      },
      'awaiting-browser-fallback': {
        props: { fallbackOpen: true },
        setup: setupState({
          phase: 'awaiting_browser',
          browserAuthUrl:
            'https://claude.com/cai/oauth/authorize?code=true&redirect_uri=http%3A%2F%2Flocalhost%3A43905%2Fcallback',
          manualAuthUrl: 'https://claude.ai/oauth/authorize?z-preview123',
          callbackPort: 43905,
          acceptsCode: true,
        }),
      },
      'setup-token': {
        props: { fallbackOpen: false },
        setup: setupState(
          {
            mode: 'setupToken',
            phase: 'awaiting_browser',
            browserAuthUrl:
              'https://claude.com/cai/oauth/authorize?code=true&redirect_uri=http%3A%2F%2Flocalhost%3A45123%2Fcallback&scope=user%3Ainference',
            manualAuthUrl: 'https://claude.ai/oauth/authorize?Ipreview456',
            callbackPort: 45123,
            acceptsCode: true,
          },
          { kind: 'setupToken', providerId: 'claude-code', profileName: 'Claude Max' },
        ),
      },
      verifying: {
        props: { fallbackOpen: false },
        setup: setupState({ phase: 'verifying' }),
      },
      succeeded: {
        props: { fallbackOpen: false },
        setup: setupState({
          phase: 'succeeded',
          providerRef: 'claude-code',
          identity: { email: 'alex@example.com', subscriptionType: 'Claude Max' },
        }),
      },
      failed: {
        props: { fallbackOpen: false },
        setup: setupState({
          phase: 'failed',
          error: {
            code: 'subscription-required',
            message: 'Account does not have an active Claude subscription.',
            diagnostic: 'Error: claude setup-token requires an active Claude Pro or Max plan.',
          },
        }),
      },
    },
  });
</script>

<script lang="ts">
  import ClaudeAuthFlowDialog from './ClaudeAuthFlowDialog.svelte';

  let { fallbackOpen = false }: { fallbackOpen?: boolean } = $props();
</script>

<div class="p-4">
  <ClaudeAuthFlowDialog static {fallbackOpen} />
</div>
