import type { ComponentProps } from 'svelte';
import { definePreview } from '$lib/component-catalog/preview-definition';
import ProviderDefaultKeyDialog from './ProviderDefaultKeyDialog.svelte';

type Props = ComponentProps<typeof ProviderDefaultKeyDialog>;

const base = {
  open: true,
  static: true,
  providerId: 'dsh',
  providerName: 'DeepSeek Harness',
  provider: 'dsh',
} as const satisfies Partial<Props>;

/** Set API key on a provider's Default configuration (DeepSeek Harness, Grok, Cursor). */
export const preview = definePreview<Props>({
  id: 'provider-default-key',
  title: 'Provider Default: Set API key',
  defaultState: 'empty',
  states: {
    empty: {
      props: { ...base, defaultConfig: { baseProviderId: 'dsh', name: 'Default', env: [] } },
    },
    // A key is already saved: "Saved ••••" with Replace.
    saved: {
      props: {
        ...base,
        defaultConfig: {
          baseProviderId: 'dsh',
          name: 'Default',
          env: [{ key: 'DEEPSEEK_API_KEY', kind: 'set', value: '********' }],
        },
      },
    },
    grok: {
      props: {
        ...base,
        providerId: 'grok',
        providerName: 'Grok Build',
        provider: 'grok',
        defaultConfig: { baseProviderId: 'grok', name: 'Default', env: [] },
      },
    },
    cursor: {
      props: {
        ...base,
        providerId: 'cursor',
        providerName: 'Cursor',
        provider: 'cursor',
        defaultConfig: { baseProviderId: 'cursor', name: 'Default', env: [] },
      },
    },
    antigravity: {
      props: {
        ...base,
        providerId: 'antigravity',
        providerName: 'Google Antigravity',
        provider: 'antigravity',
        defaultConfig: { baseProviderId: 'antigravity', name: 'Default', env: [] },
      },
    },
  },
});

export default ProviderDefaultKeyDialog;
