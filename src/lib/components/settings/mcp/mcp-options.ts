/**
 * MCP Server Preset Options
 *
 * Pre-configured MCP servers for one-click installation in Settings → Connections → MCP servers.
 */

import { m } from '$shared/paraglide/messages.js';
import type { McpTransportType, McpAuthType } from './types';

type UserInputType = 'argument' | 'environmentVariable';

interface UserInputConfig {
  label: string;
  description?: string;
  placeholder?: string;
  correspondingArg?: string;
  type: UserInputType;
  envVarName?: string;
  defaultValue?: string;
}

export interface McpInstallOption {
  label: string;
  description: string;
  iconName: string;
  // For stdio presets
  command?: string;
  args?: string[];
  userInput?: UserInputConfig[];
  // For http/sse presets
  type?: McpTransportType;
  url?: string;
  authType?: McpAuthType;
}

// Primary Quick Install presets (8). `label` doubles as the server-name identifier
// (normalizeServerName), so labels stay literal; localized copy uses getters
// so it re-evaluates with the active locale on each render.
export const primaryMcpOptions: McpInstallOption[] = [
  {
    label: 'Linear',
    get description() {
      return m.settings_mcp_preset_linear_description();
    },
    iconName: 'linear',
    type: 'http',
    url: 'https://mcp.linear.app/mcp',
    authType: 'oauth',
  },
  {
    label: 'Notion',
    get description() {
      return m.settings_mcp_preset_notion_description();
    },
    iconName: 'notion',
    type: 'http',
    url: 'https://mcp.notion.com/mcp',
    authType: 'oauth',
  },
  {
    label: 'Sentry',
    get description() {
      return m.settings_mcp_preset_sentry_description();
    },
    iconName: 'sentry',
    type: 'http',
    url: 'https://mcp.sentry.dev/mcp',
    authType: 'oauth',
  },
  {
    label: 'Supabase',
    get description() {
      return m.settings_mcp_preset_supabase_description();
    },
    iconName: 'supabase',
    type: 'http',
    url: 'https://mcp.supabase.com/mcp',
    authType: 'oauth',
  },
  {
    label: 'Vercel',
    get description() {
      return m.settings_mcp_preset_vercel_description();
    },
    iconName: 'vercel',
    type: 'http',
    url: 'https://mcp.vercel.com/',
    authType: 'oauth',
  },
  {
    label: 'Cloudflare',
    get description() {
      return m.settings_mcp_preset_cloudflare_description();
    },
    iconName: 'cloudflare',
    type: 'http',
    url: 'https://mcp.cloudflare.com/mcp',
    authType: 'oauth',
  },
  {
    label: 'Snowflake',
    get description() {
      return m.settings_mcp_preset_snowflake_description();
    },
    iconName: 'snowflake',
    command: 'uvx',
    args: ['snowflake-labs-mcp', '--service-config-file'],
    userInput: [
      {
        get label() {
          return m.settings_mcp_preset_snowflake_configInput_label();
        },
        get description() {
          return m.settings_mcp_preset_snowflake_configInput_description();
        },
        placeholder: '/path/to/config.yaml',
        correspondingArg: '--service-config-file',
        type: 'argument',
      },
    ],
  },
  {
    label: 'PostHog',
    get description() {
      return m.settings_mcp_preset_posthog_description();
    },
    iconName: 'posthog',
    type: 'http',
    url: 'https://mcp.posthog.com/mcp',
    authType: 'oauth',
  },
];

// Additional presets shown when the user expands "More".
export const moreMcpOptions: McpInstallOption[] = [
  {
    label: 'Atlassian',
    get description() {
      return m.settings_mcp_preset_atlassian_description();
    },
    iconName: 'atlassian',
    type: 'http',
    url: 'https://mcp.atlassian.com/v2/mcp',
    authType: 'oauth',
  },
  {
    label: 'Context7',
    get description() {
      return m.settings_mcp_preset_context7_description();
    },
    iconName: 'context7',
    type: 'http',
    url: 'https://mcp.context7.com/mcp',
    authType: 'none',
  },
  {
    label: 'Exa',
    get description() {
      return m.settings_mcp_preset_exa_description();
    },
    iconName: 'exa',
    type: 'http',
    url: 'https://mcp.exa.ai/mcp',
    authType: 'none',
  },
  {
    label: 'Playwright',
    get description() {
      return m.settings_mcp_preset_playwright_description();
    },
    iconName: 'playwright',
    command: 'npx',
    args: ['-y', '@playwright/mcp@latest'],
    userInput: [],
  },
  {
    label: 'Neon',
    get description() {
      return m.settings_mcp_preset_neon_description();
    },
    iconName: 'neon',
    type: 'http',
    url: 'https://mcp.neon.tech/mcp',
    authType: 'oauth',
  },
  {
    label: 'Firecrawl',
    get description() {
      return m.settings_mcp_preset_firecrawl_description();
    },
    iconName: 'firecrawl',
    type: 'http',
    url: 'https://mcp.firecrawl.dev/v2/mcp-oauth',
    authType: 'oauth',
  },
  {
    label: 'Convex',
    get description() {
      return m.settings_mcp_preset_convex_description();
    },
    iconName: 'convex',
    command: 'npx',
    args: ['-y', 'convex@latest', 'mcp', 'start'],
    userInput: [],
  },
  {
    label: 'Railway',
    get description() {
      return m.settings_mcp_preset_railway_description();
    },
    iconName: 'railway',
    command: 'npx',
    args: ['-y', '@railway/mcp-server'],
    userInput: [],
  },
  {
    label: 'MongoDB',
    get description() {
      return m.settings_mcp_preset_mongodb_description();
    },
    iconName: 'mongodb',
    command: 'npx',
    args: ['-y', 'mongodb-mcp-server', '--connectionString'],
    userInput: [
      {
        get label() {
          return m.settings_mcp_preset_mongodb_connectionInput_label();
        },
        get description() {
          return m.settings_mcp_preset_mongodb_connectionInput_description();
        },
        placeholder: 'mongodb://username:password@host:port/database', // pragma: allowlist secret
        correspondingArg: '--connectionString',
        type: 'argument',
      },
    ],
  },
  {
    label: 'Redis',
    get description() {
      return m.settings_mcp_preset_redis_description();
    },
    iconName: 'redis',
    command: 'uvx',
    args: ['--from', 'redis-mcp-server@latest', 'redis-mcp-server', '--url'],
    userInput: [
      {
        get label() {
          return m.settings_mcp_preset_redis_urlInput_label();
        },
        get description() {
          return m.settings_mcp_preset_redis_urlInput_description();
        },
        placeholder: 'rediss://<USERNAME>:<PASSWORD>@<HOST>:<PORT>',
        correspondingArg: '--url',
        type: 'argument',
      },
    ],
  },
  {
    label: 'CircleCI',
    get description() {
      return m.settings_mcp_preset_circleci_description();
    },
    iconName: 'circleci',
    command: 'npx',
    args: ['-y', '@circleci/mcp-server-circleci'],
    userInput: [
      {
        get label() {
          return m.settings_mcp_preset_circleci_tokenInput_label();
        },
        get description() {
          return m.settings_mcp_preset_circleci_tokenInput_description();
        },
        placeholder: 'YOUR_CIRCLE_CI_TOKEN',
        type: 'environmentVariable',
        envVarName: 'CIRCLECI_TOKEN',
      },
      {
        get label() {
          return m.settings_mcp_preset_circleci_baseUrlInput_label();
        },
        get description() {
          return m.settings_mcp_preset_circleci_baseUrlInput_description();
        },
        placeholder: 'https://circleci.com',
        defaultValue: 'https://circleci.com',
        type: 'environmentVariable',
        envVarName: 'CIRCLECI_BASE_URL',
      },
    ],
  },
  {
    // i18n-ignore (label doubles as the server-name identifier)
    label: 'Sequential Thinking',
    get description() {
      return m.settings_mcp_preset_sequentialThinking_description();
    },
    iconName: 'brain',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-sequential-thinking'],
    userInput: [],
  },
];

const mcpOptions: McpInstallOption[] = [...primaryMcpOptions, ...moreMcpOptions];

/** Normalize a label or server name for comparison (lowercase, spaces → hyphens) */
export function normalizeServerName(name: string): string {
  return name.toLowerCase().replace(/\s+/g, '-');
}

/**
 * Check if a server with this label already exists
 */
export function isServerInstalled(label: string, installedServers: { name: string }[]): boolean {
  const normalized = normalizeServerName(label);
  return installedServers.some((s) => normalizeServerName(s.name) === normalized);
}

/**
 * Find a matching preset for a server by name
 */
export function findMatchingPreset(serverName: string): McpInstallOption | undefined {
  const normalized = normalizeServerName(serverName);
  return mcpOptions.find((opt) => normalizeServerName(opt.label) === normalized);
}
