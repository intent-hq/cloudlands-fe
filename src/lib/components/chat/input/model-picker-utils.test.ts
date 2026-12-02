import { describe, expect, it, vi } from 'vitest';

import type { AuggieModel } from '$features/auggie/auggie-models.client';
import type { DropdownOption } from '$lib/components/ui/dropdown';

// The picker utils normalize provider ids via the providerCatalog slice —
// provide a hydrated §5.38-shaped mock state instead of booting the full store.
vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  const { initialState, providerCatalogLoaded, providerCatalogReducer } =
    await import('$store/renderer/slices/provider-catalog/provider-catalog-slice');
  const { MOCK_PROVIDER_CATALOG } =
    await import('../../../../test/fixtures/provider-catalog.fixture');
  const providerCatalog = providerCatalogReducer(
    initialState,
    providerCatalogLoaded(MOCK_PROVIDER_CATALOG),
  );
  for (const [id, provider] of [
    ['A', 'auggie'],
    ['B', 'codex'],
  ]) {
    const entry = MOCK_PROVIDER_CATALOG.providers.find((row) => row.id === provider)!;
    providerCatalog.byWorkspaceId ??= {};
    providerCatalog.byWorkspaceId[id] = {
      catalog: {
        providers: [{ ...entry, legacyAliases: ['shared-alias'], canBeDisabled: id === 'A' }],
      },
      settings: [{ path: 'model.defaultProvider', value: provider }] as never,
      specialists: [],
      readiness: {},
    };
  }
  return createAppStoreMockModule({ state: () => ({ providerCatalog }) });
});

import {
  collapseCodexEffortModels,
  filterDefaultPseudoOptions,
  findModelFallbackOption,
  isDefaultPseudoModelId,
  isProviderTurnedOff,
  isProviderTurnedOn,
  isProviderEnabled,
  isUserProviderSettled,
  normalizeModelIdForMatch,
  toDropdownOptions,
} from './model-picker-utils';

const sampleModel: AuggieModel = { value: 'auggie:sonnet4.6', label: 'Sonnet 4.6' };
const sampleDropdownOption: DropdownOption = {
  value: 'auggie:sonnet4.6',
  label: 'Sonnet 4.6',
  description: 'A model',
};

describe('normalizeModelIdForMatch', () => {
  it('matches a bare session model to its compound catalog id when the default is unresolved', () => {
    expect(normalizeModelIdForMatch('gpt5.6-sol', 'auggie')).toBe('auggie:gpt5.6-sol');
    expect(normalizeModelIdForMatch('auggie:gpt5.6-sol', 'auggie')).toBe('auggie:gpt5.6-sol');
  });

  it('preserves an explicit different provider', () => {
    expect(normalizeModelIdForMatch('codex:gpt5.6-sol', 'auggie')).toBe('codex:gpt5.6-sol');
  });
});

describe('toDropdownOptions', () => {
  it('preserves legacy metadata in option data', () => {
    expect(
      toDropdownOptions([{ value: 'opus4.1', label: 'Opus 4.1', isLegacyModel: true }]),
    ).toEqual([
      expect.objectContaining({
        value: 'opus4.1',
        data: expect.objectContaining({ isLegacyModel: true }),
      }),
    ]);
  });
});

describe('collapseCodexEffortModels', () => {
  it('collapses live-shaped Codex effort rows to one base model', () => {
    const result = collapseCodexEffortModels([
      {
        value: 'codex:gpt-5.6-sol[LOW]',
        label: 'GPT-5.6-Sol',
        description: 'Low reasoning effort',
        effortLevels: ['low'],
      },
      {
        value: 'codex:gpt-5.6-sol/medium',
        label: 'GPT-5.6-Sol',
        description: 'Codex model with balanced speed and intelligence',
        effortLevels: ['medium'],
      },
      {
        value: 'codex:gpt-5.6-sol:xhigh',
        label: 'GPT-5.6-Sol',
        description: 'Higher effort',
        effortLevels: ['xhigh'],
      },
      {
        value: 'codex:gpt-5.6-sol[ultra]',
        label: 'GPT-5.6-Sol (Ultra)',
        description: 'Ultra reasoning effort',
        effortLevels: ['ultra', 'high', 'custom'],
        isDefault: true,
      },
    ]);

    expect(result).toEqual([
      expect.objectContaining({
        value: 'codex:gpt-5.6-sol',
        label: 'GPT-5.6-Sol',
        description: 'Codex model with balanced speed and intelligence',
        effortLevels: ['low', 'medium', 'high', 'xhigh', 'ultra', 'custom'],
        isDefault: true,
      }),
    ]);
  });

  it('keeps the same base id isolated across providers', () => {
    const result = collapseCodexEffortModels([
      { value: 'codex:gpt-5.5[none]', label: 'GPT-5.5 (none)' },
      { value: 'auggie:gpt-5.5[none]', label: 'Auggie GPT-5.5 (none)' },
    ]);

    expect(result).toEqual([
      expect.objectContaining({
        value: 'codex:gpt-5.5',
        label: 'GPT-5.5',
        effortLevels: ['none'],
      }),
      { value: 'auggie:gpt-5.5[none]', label: 'Auggie GPT-5.5 (none)' },
    ]);
  });
});

describe('isUserProviderSettled', () => {
  it('returns false while a disabled agent provider fetch is still pending', () => {
    const result = isUserProviderSettled({
      agentProviderModels: null,
      agentProviderError: null,
      enabledProviderIds: ['codex'],
      allProviderModels: { codex: [sampleDropdownOption] },
      modelProvider: 'auggie',
    });
    expect(result).toBe(false);
  });

  it('returns true when a disabled agent provider has loaded', () => {
    const result = isUserProviderSettled({
      agentProviderModels: [sampleModel],
      agentProviderError: null,
      enabledProviderIds: ['codex'],
      allProviderModels: {},
      modelProvider: 'auggie',
    });
    expect(result).toBe(true);
  });

  it('returns true when the disabled agent-provider fetch errored', () => {
    const result = isUserProviderSettled({
      agentProviderModels: null,
      agentProviderError: 'network blew up',
      enabledProviderIds: ['codex'],
      allProviderModels: {},
      modelProvider: 'auggie',
    });
    expect(result).toBe(true);
  });

  it('returns true when a disabled agent provider definitively returns no models', () => {
    const result = isUserProviderSettled({
      agentProviderModels: [],
      agentProviderError: null,
      enabledProviderIds: ['codex'],
      allProviderModels: { codex: [sampleDropdownOption] },
      modelProvider: 'auggie',
    });
    expect(result).toBe(true);
  });

  it('returns false when the enabled provider has no models yet', () => {
    const emptyResult = isUserProviderSettled({
      agentProviderModels: null,
      agentProviderError: null,
      enabledProviderIds: ['auggie'],
      allProviderModels: { auggie: [] },
      modelProvider: 'auggie',
    });
    expect(emptyResult).toBe(false);

    const missingResult = isUserProviderSettled({
      agentProviderModels: null,
      agentProviderError: null,
      enabledProviderIds: ['auggie'],
      allProviderModels: {},
      modelProvider: 'auggie',
    });
    expect(missingResult).toBe(false);
  });

  it('returns true when the enabled provider has loaded ≥1 model', () => {
    const result = isUserProviderSettled({
      agentProviderModels: null,
      agentProviderError: null,
      enabledProviderIds: ['auggie'],
      allProviderModels: { auggie: [sampleDropdownOption] },
      modelProvider: 'auggie',
    });
    expect(result).toBe(true);
  });

  it('normalizes raw enabled provider ids through the catalog before checking membership', () => {
    // 'acp' is an alias that the catalog lookup resolves to the default
    // provider ('auggie'). Passing the raw alias must still recognize the
    // provider as enabled so the helper evaluates settledness, not treat it
    // as "not enabled".
    const result = isUserProviderSettled({
      agentProviderModels: null,
      agentProviderError: null,
      enabledProviderIds: ['acp'],
      allProviderModels: { auggie: [] },
      modelProvider: 'auggie',
    });
    expect(result).toBe(false);
  });
});

describe('isProviderTurnedOff / isProviderTurnedOn', () => {
  // The argument is the daemon-owned projection (PROTOCOL §5.12): a complete
  // on/off map, or `{}` while the host's list is unknown.
  it('reads the projection as is', () => {
    expect(isProviderTurnedOff({ auggie: false, codex: true }, 'auggie')).toBe(true);
    expect(isProviderTurnedOff({ auggie: false, codex: true }, 'codex')).toBe(false);
    expect(isProviderTurnedOn({ auggie: false, codex: true }, 'codex')).toBe(true);
    expect(isProviderTurnedOn({ auggie: false, codex: true }, 'auggie')).toBe(false);
  });

  it('knows neither while the host list is unknown', () => {
    expect(isProviderTurnedOff({}, 'auggie')).toBe(false);
    expect(isProviderTurnedOn({}, 'auggie')).toBe(false);
  });

  it('is false for an empty provider id', () => {
    expect(isProviderTurnedOff({ auggie: false }, '')).toBe(false);
    expect(isProviderTurnedOn({ auggie: true }, '')).toBe(false);
  });
  // §5.54: enablement stays keyed by the base provider.
  it('treats a profile as its base provider', () => {
    expect(isProviderTurnedOff({ codex: false }, 'codex@pwork00000001')).toBe(true);
    expect(isProviderTurnedOn({ codex: true }, 'codex@pwork00000001')).toBe(true);
    expect(isProviderTurnedOff({ 'codex@pwork00000001': false }, 'codex@pwork00000001')).toBe(
      false,
    );
  });
});

describe('findModelFallbackOption', () => {
  const option = (value: string, isDefault = false): DropdownOption => ({
    value,
    label: value,
    data: { isDefault },
  });

  it("prefers the user's globally selected model over the CLI-marked default", () => {
    // Coordinator ruling (spec Decisions): the CLI-marked default is a
    // *default*, not an override — the user's explicit global pick wins.
    const options = [option('auggie:a'), option('auggie:cli-default', true), option('auggie:b')];
    const result = findModelFallbackOption({
      options,
      globallySelectedModel: 'auggie:b',
    });
    expect(result?.value).toBe('auggie:b');
  });

  it('falls back to the CLI-marked default when the global pick is absent', () => {
    const options = [option('auggie:a'), option('auggie:cli-default', true)];
    const result = findModelFallbackOption({
      options,
      globallySelectedModel: 'auggie:not-listed',
    });
    expect(result?.value).toBe('auggie:cli-default');
  });

  it('falls back to the first available option when neither resolves', () => {
    const options = [option('auggie:a'), option('auggie:b')];
    const result = findModelFallbackOption({ options, globallySelectedModel: null });
    expect(result?.value).toBe('auggie:a');
  });

  it('excludes the sentinel and respects restrictToProvider before resolving', () => {
    const options = [
      option('use-default'),
      option('codex:x', true),
      option('auggie:cli-default', true),
      option('auggie:y'),
    ];
    const result = findModelFallbackOption({
      options,
      excludeValue: 'use-default',
      restrictToProvider: 'auggie',
      globallySelectedModel: 'codex:x',
    });
    // codex:x is filtered out by the provider restriction, so the in-provider
    // CLI default wins over first-available.
    expect(result?.value).toBe('auggie:cli-default');
  });

  it('never falls back to a hidden default pseudo-row when real rows exist', () => {
    const options = [option('auggie:default'), option('auggie:a')];
    const result = findModelFallbackOption({ options, globallySelectedModel: null });
    expect(result?.value).toBe('auggie:a');
  });

  it('falls back to the sole default pseudo-row when nothing else exists (D1)', () => {
    const options = [option('auggie:default')];
    const result = findModelFallbackOption({ options, globallySelectedModel: null });
    expect(result?.value).toBe('auggie:default');
  });
});

describe('isDefaultPseudoModelId', () => {
  it('matches bare and provider-prefixed default ids case-insensitively', () => {
    expect(isDefaultPseudoModelId('default')).toBe(true);
    expect(isDefaultPseudoModelId('claude-code:default')).toBe(true);
    expect(isDefaultPseudoModelId('claude-code:Default')).toBe(true);
    expect(isDefaultPseudoModelId('auggie:sonnet')).toBe(false);
    expect(isDefaultPseudoModelId('auggie:default-plus')).toBe(false);
  });
});

describe('filterDefaultPseudoOptions', () => {
  const opt = (value: string): DropdownOption => ({ value, label: value });

  it('drops default pseudo-rows when real rows remain', () => {
    expect(filterDefaultPseudoOptions([opt('auggie:default'), opt('auggie:a')])).toEqual([
      opt('auggie:a'),
    ]);
  });

  it('keeps the pseudo-row when it is the only row (D1)', () => {
    expect(filterDefaultPseudoOptions([opt('auggie:default')])).toEqual([opt('auggie:default')]);
  });
});

it('uses workspace alias metadata for model matching, provider gates, and fallback ownership', () => {
  expect(normalizeModelIdForMatch('shared-alias:model', undefined, 'A')).toBe('auggie:model');
  expect(normalizeModelIdForMatch('shared-alias:model', undefined, 'B')).toBe('codex:model');
  expect(isProviderEnabled(['shared-alias'], 'auggie', 'A')).toBe(true);
  expect(isProviderEnabled(['shared-alias'], 'auggie', 'B')).toBe(false);
  expect(isProviderTurnedOff({ auggie: false, codex: false }, 'shared-alias', 'A')).toBe(true);
  expect(isProviderTurnedOff({ auggie: false, codex: true }, 'shared-alias', 'B')).toBe(false);
  const option = { value: 'model', label: 'Model' };
  expect(
    findModelFallbackOption({ options: [option], restrictToProvider: 'codex', workspaceId: 'A' }),
  ).toBeUndefined();
  expect(
    findModelFallbackOption({ options: [option], restrictToProvider: 'codex', workspaceId: 'B' }),
  ).toBe(option);
  expect(
    isUserProviderSettled({
      agentProviderModels: null,
      agentProviderError: null,
      enabledProviderIds: ['shared-alias'],
      allProviderModels: { codex: [sampleModel] },
      modelProvider: 'codex',
      workspaceId: 'B',
    }),
  ).toBe(true);
});
