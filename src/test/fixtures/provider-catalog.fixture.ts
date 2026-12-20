/**
 * PROTOCOL §5.38-shaped mock provider catalog for tests.
 *
 * Rows mirror the daemon's compiled-in registry (intent-providers
 * `ACP_PROVIDERS`) so tests exercise realistic ids and display names. No row
 * carries a default designation — the effective default provider is derived
 * from user settings. Seed it into a store by dispatching
 * `providerCatalogLoaded(MOCK_PROVIDER_CATALOG)` (or via
 * `seedProviderCatalog(store)`), never by hardcoding rows inline.
 */
import type { ProviderCatalogEntry, ProviderCatalogResult } from '$shared/provider-catalog';
import { providerCatalogLoaded } from '$store/renderer/slices/provider-catalog/provider-catalog-slice';

export const MOCK_PROVIDER_CATALOG: ProviderCatalogResult = {
  providers: [
    {
      id: 'auggie',
      legacyAliases: ['default', 'acp', 'augment'],
      displayName: 'Augment Auggie',
      shortName: 'Auggie',
      command: 'auggie',
      canBeDisabled: true,
      loginCommandHint: 'auggie login',
      authErrorPatterns: ['not authenticated', 'authentication required', 'auggie login'],
      visible: true,
    },
    {
      id: 'claude-code',
      displayName: 'Anthropic Claude Code',
      shortName: 'Claude Code',
      command: 'claude-agent-acp',
      canBeDisabled: true,
      loginDocsUrl: 'https://code.claude.com/docs/en/quickstart',
      visible: true,
    },
    {
      id: 'codex',
      displayName: 'OpenAI Codex',
      shortName: 'Codex',
      command: 'codex-acp',
      canBeDisabled: true,
      loginDocsUrl: 'https://developers.openai.com/codex/cli#cli-setup',
      visible: true,
    },
    {
      id: 'opencode',
      displayName: 'OpenCode',
      shortName: 'OpenCode',
      command: 'opencode',
      canBeDisabled: true,
      loginDocsUrl: 'https://opencode.ai/docs#configure',
      visible: true,
    },
    {
      id: 'unsloth',
      displayName: 'Unsloth',
      shortName: 'Unsloth',
      command: 'opencode',
      canBeDisabled: true,
      visible: true,
    },
    {
      id: 'pi',
      displayName: 'Pi',
      shortName: 'Pi',
      command: 'pi-acp',
      canBeDisabled: true,
      loginDocsUrl: 'https://pi.dev/docs/latest/quickstart',
      visible: true,
    },
    {
      id: 'droid',
      displayName: 'Factory Droid',
      shortName: 'Droid',
      command: 'droid',
      canBeDisabled: true,
      loginDocsUrl: 'https://docs.factory.ai/cli/getting-started/overview',
      visible: true,
    },
    {
      id: 'grok',
      displayName: 'Grok Build',
      shortName: 'Grok',
      command: 'grok',
      canBeDisabled: true,
      loginCommandHint: 'grok login',
      loginDocsUrl: 'https://docs.x.ai/build/enterprise#authentication',
      visible: true,
    },
    {
      id: 'antigravity',
      displayName: 'Google Antigravity',
      shortName: 'Antigravity',
      command: 'agy',
      canBeDisabled: true,
      loginCommandHint: 'agy acp --login',
      loginDocsUrl: 'https://antigravity.google/docs/ide/extensions',
      visible: true,
    },
    {
      id: 'mock',
      displayName: 'Mock (E2E)',
      shortName: 'Mock',
      command: 'node',
      canBeDisabled: true,
      requiresEnvVar: 'MOCK_AGENT_SCRIPT_PATH',
      visible: false,
    },
  ],
};

/**
 * Mocked Cursor catalog row (Labs-gated, per device). Kept out of
 * `MOCK_PROVIDER_CATALOG` until the daemon registry serves it; tests and
 * previews append it where they exercise Cursor.
 */
export const MOCK_CURSOR_PROVIDER: ProviderCatalogEntry = {
  id: 'cursor',
  displayName: 'Cursor',
  shortName: 'Cursor',
  command: 'cursor-agent',
  canBeDisabled: true,
  loginCommandHint: 'cursor-agent login',
  loginDocsUrl: 'https://cursor.com/docs/cli/reference/authentication',
  supportsTestPrompt: true,
  visible: true,
};

/**
 * The retired Cortex row as an older daemon still serves it (with its enable
 * env var set, so visible). The FE must never offer or check it.
 */
export const MOCK_RETIRED_CORTEX_PROVIDER: ProviderCatalogEntry = {
  id: 'cortex',
  displayName: 'Snowflake Cortex',
  shortName: 'Cortex',
  command: 'cortex-acp',
  canBeDisabled: true,
  requiresEnvVar: 'INTENTD_ENABLE_CORTEX',
  visible: true,
};

/** Mocked DeepSeek Harness catalog row, as the daemon registry serves it. */
export const MOCK_DSH_PROVIDER: ProviderCatalogEntry = {
  id: 'dsh',
  displayName: 'DeepSeek Harness',
  shortName: 'DSH',
  command: 'dsh',
  canBeDisabled: true,
  loginCommandHint: 'dsh web',
  visible: true,
};

/**
 * Dispatch the mock catalog into a store (the shape used by appStore).
 * The store must already be initialized (`appStore.init()`).
 */
export function seedProviderCatalog(store: { dispatch: (action: unknown) => unknown }): void {
  store.dispatch(providerCatalogLoaded(MOCK_PROVIDER_CATALOG));
}
