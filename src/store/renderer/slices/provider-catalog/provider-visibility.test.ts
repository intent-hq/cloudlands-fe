import { describe, expect, it } from 'vitest';
import { store } from '../../store';
import { createCollection } from '@themislib/themis/utils/collections/collection-utils';
import { selectContextListedProviderIds } from './workspace-catalog-selectors';
import { selectIsProviderEnabled } from '../provider-settings/provider-settings-selectors';
import {
  MOCK_CURSOR_PROVIDER,
  MOCK_PROVIDER_CATALOG,
} from '../../../../test/fixtures/provider-catalog.fixture';
import { withHostEnabledProviders } from '../../../../test/fixtures/host-enabled-providers';

describe('provider visibility follows the execution host', () => {
  for (const workspaceId of [undefined, 'remote']) {
    it.each([
      [undefined, false, false],
      [false, false, false],
      [true, false, true],
      [undefined, true, true],
      [false, true, true],
    ])(
      `lists Auggie on ${workspaceId ?? 'local'} installed=%s enabled=%s: %s`,
      (installed, enabled, listed) => {
        // "Enabled" is the execution host's list: the connected host for local
        // reads, the workspace snapshot for workspace reads. The other context
        // gets the opposite answer to prove each reads only its own host.
        const localEnabled = workspaceId ? !enabled : enabled;
        const dispose = store.init();
        try {
          const providers = MOCK_PROVIDER_CATALOG.providers;
          const readiness =
            installed === undefined
              ? {}
              : { auggie: { available: installed, authenticated: false } };
          const state = withHostEnabledProviders(
            {
              ...store.state,
              agentAvailability: {
                ...store.state.agentAvailability,
                providerStatusMap: workspaceId ? { auggie: { available: !installed } } : readiness,
              },
              providerSettings: {
                ...store.state.providerSettings,
                // The saved map is never read for enablement.
                enabledProviders: { auggie: !localEnabled },
              },
              providerCatalog: {
                ...store.state.providerCatalog,
                providers: createCollection('id', providers),
                byWorkspaceId: {
                  remote: {
                    catalog: { providers },
                    readiness,
                    specialists: [],
                    settings: [{ path: 'providers.enabled', value: { auggie: !enabled } }],
                    enabledProviderIds: enabled ? ['auggie'] : [],
                  },
                },
              },
            },
            localEnabled ? ['auggie'] : [],
          );
          const ids = selectContextListedProviderIds.select(state, workspaceId);
          expect(ids.includes('auggie')).toBe(listed);
          expect(ids).toContain('codex');
        } finally {
          dispose();
        }
      },
    );
  }
});

describe('Cursor as an opt-in provider', () => {
  function cursorState(enabledProviders: Record<string, boolean>) {
    const providers = [...MOCK_PROVIDER_CATALOG.providers, MOCK_CURSOR_PROVIDER];
    const readiness = { cursor: { available: true, authenticated: true } };
    // The host's list mirrors what the host would derive from providers.enabled.
    const hostEnabled = Object.entries(enabledProviders)
      .filter(([, on]) => on)
      .map(([id]) => id);
    return withHostEnabledProviders(
      {
        ...store.state,
        agentAvailability: { ...store.state.agentAvailability, providerStatusMap: readiness },
        providerSettings: { ...store.state.providerSettings, enabledProviders },
        providerCatalog: {
          ...store.state.providerCatalog,
          providers: createCollection('id', providers),
          byWorkspaceId: {
            remote: {
              catalog: { providers },
              readiness,
              specialists: [],
              settings: [{ path: 'providers.enabled', value: enabledProviders }],
              enabledProviderIds: hostEnabled,
            },
          },
        },
      },
      hostEnabled,
    );
  }

  for (const workspaceId of [undefined, 'remote']) {
    it.each([{}, { cursor: false }, { cursor: true }])(
      `lists an installed Cursor on ${workspaceId ?? 'local'} with providers.enabled %j`,
      (enabledProviders) => {
        const dispose = store.init();
        try {
          const ids = selectContextListedProviderIds.select(
            cursorState(enabledProviders),
            workspaceId,
          );
          expect(ids).toContain('cursor');
        } finally {
          dispose();
        }
      },
    );
  }

  it.each([
    [{}, false],
    [{ cursor: false }, false],
    [{ cursor: true }, true],
  ])('treats an installed Cursor the host lists from %j as enabled=%s', (enabled, expected) => {
    const dispose = store.init();
    try {
      expect(selectIsProviderEnabled.select(cursorState(enabled), 'cursor')).toBe(expected);
    } finally {
      dispose();
    }
  });
});
