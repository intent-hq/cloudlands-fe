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
} as const;

/** Set API key on DeepSeek Harness's Default configuration. */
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
  },
});

export default ProviderDefaultKeyDialog;
