import { getMcpServerKey } from '$lib/components/settings/mcp/types';
import type { McpServerConfig, McpServerStatus } from './mcp-settings-types';
import { isIpcValidationError } from '$shared/ipc-validation-error';

const MCP_SERVER_STATUSES: readonly McpServerStatus[] = [
  'connected',
  'configured',
  'disconnected',
  'error',
  'auth_required',
  'disabled',
  'stopped',
];

const MCP_TRANSPORT_TYPES: readonly McpServerConfig['type'][] = ['stdio', 'http', 'sse'];
const MCP_AUTH_TYPES: readonly NonNullable<McpServerConfig['authType']>[] = [
  'oauth',
  'header',
  'none',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stableSerialize(value: unknown): string | undefined {
  const seen = new WeakSet<object>();
  try {
    const serialized = JSON.stringify(value, (_key, nestedValue: unknown) => {
      if (!isRecord(nestedValue) && !Array.isArray(nestedValue)) return nestedValue;
      if (seen.has(nestedValue)) return '[Circular]';
      seen.add(nestedValue);
      if (Array.isArray(nestedValue)) return nestedValue;
      return Object.keys(nestedValue)
        .sort()
        .reduce<Record<string, unknown>>((acc, key) => {
          acc[key] = nestedValue[key];
          return acc;
        }, {});
    });
    return serialized === undefined ? undefined : serialized;
  } catch {
    return undefined;
  }
}

function toMcpErrorMessageValue(value: unknown, fallback: string, seen: WeakSet<object>): string {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'string') return value || fallback;
  if (value instanceof Error) return (!isIpcValidationError(value) && value.message) || fallback;
  if (isRecord(value)) {
    if (seen.has(value)) return stableSerialize(value) ?? fallback;
    seen.add(value);
    for (const key of ['message', 'error', 'reason', 'details']) {
      if (key in value) return toMcpErrorMessageValue(value[key], fallback, seen);
    }
  }
  return stableSerialize(value) ?? String(value || fallback);
}

export function toMcpErrorMessage(value: unknown, fallback: string): string {
  return toMcpErrorMessageValue(value, fallback, new WeakSet<object>());
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function stringArray(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    const strings = value.filter((item): item is string => typeof item === 'string');
    return strings.length > 0 ? strings : undefined;
  }
  if (typeof value === 'string') {
    const strings = value.trim().split(/\s+/).filter(Boolean);
    return strings.length > 0 ? strings : undefined;
  }
  return undefined;
}

function stringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const entries = Object.entries(value).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string',
  );
  return Object.fromEntries(entries);
}

function normalizeMcpAuthType(value: unknown): McpServerConfig['authType'] | undefined {
  return MCP_AUTH_TYPES.includes(value as NonNullable<McpServerConfig['authType']>)
    ? (value as NonNullable<McpServerConfig['authType']>)
    : undefined;
}

export function normalizeMcpServerStatus(value: unknown): McpServerStatus | undefined {
  return MCP_SERVER_STATUSES.includes(value as McpServerStatus)
    ? (value as McpServerStatus)
    : undefined;
}

/**
 * Map a daemon `McpServerStatus.state` (PROTOCOL §5.22 — one of
 * `"stopped" | "starting" | "running" | "error"`) to the FE badge status.
 * `null` for unrecognized states so callers can drop the update.
 */
export function mapDaemonMcpState(state: unknown): McpServerStatus | null {
  switch (state) {
    case 'running':
      return 'connected';
    case 'starting':
      return 'configured';
    case 'stopped':
      return 'stopped';
    case 'error':
      return 'error';
    case 'auth_required':
      return 'auth_required';
    default:
      return null;
  }
}

export function normalizeDisabledServers(value: unknown): Record<string, true> {
  if (!Array.isArray(value)) return {};
  return value.reduce<Record<string, true>>((acc, item) => {
    const name = optionalString(item);
    if (name) acc[name] = true;
    return acc;
  }, {});
}

function normalizeMcpServerConfig(value: unknown, fallbackName?: string): McpServerConfig | null {
  if (!isRecord(value)) return null;
  const name = optionalString(value.name) ?? optionalString(fallbackName);
  if (!name) return null;

  const rawType = value.type ?? value.transport;
  const type = MCP_TRANSPORT_TYPES.includes(rawType as McpServerConfig['type'])
    ? (rawType as McpServerConfig['type'])
    : optionalString(value.command)
      ? 'stdio'
      : 'http';

  const config: McpServerConfig = { name, type };
  const id = optionalString(value.id);
  if (id) config.id = id;
  const command = optionalString(value.command);
  const url = optionalString(value.url);
  const args = stringArray(value.args);
  const env = stringRecord(value.env);
  const headers = stringRecord(value.headers);
  const authType = normalizeMcpAuthType(value.authType);

  if (command) config.command = command;
  if (url) config.url = url;
  if (args) config.args = args;
  if (env) config.env = env;
  if (headers) config.headers = headers;
  if (authType) config.authType = authType;
  if (typeof value.disabled === 'boolean') config.disabled = value.disabled;
  return config;
}

function readMcpServersPayload(data: unknown): McpServerConfig[] {
  if (Array.isArray(data)) {
    return data.flatMap((item) => normalizeMcpServerConfig(item) ?? []);
  }
  if (!isRecord(data)) return [];

  const nestedServers = data.mcpServers ?? data.servers;
  if (Array.isArray(nestedServers)) {
    return nestedServers.flatMap((item) => normalizeMcpServerConfig(item) ?? []);
  }
  const serverMap = isRecord(nestedServers) ? nestedServers : data;
  return Object.entries(serverMap).flatMap(
    ([name, config]) => normalizeMcpServerConfig(config, name) ?? [],
  );
}

/** Reject ambiguous identities before any save can mutate daemon state. */
export function validateMcpServerIdentities(servers: McpServerConfig[]): void {
  const keys = new Set<string>();
  const byName = new Map<string, McpServerConfig>();
  for (const server of servers) {
    const key = getMcpServerKey(server);
    if (keys.has(key)) throw new Error(`Duplicate MCP server identity: ${key}`);
    keys.add(key);
    const sameName = byName.get(server.name);
    if (sameName && (!sameName.id || !server.id)) {
      throw new Error(`Duplicate MCP server name requires distinct IDs: ${server.name}`);
    }
    byName.set(server.name, server);
  }
}

export function normalizeMcpServersPayload(data: unknown): McpServerConfig[] {
  const servers = readMcpServersPayload(data);
  validateMcpServerIdentities(servers);
  return servers;
}

export function copyServerForState(source: McpServerConfig): McpServerConfig {
  const server: McpServerConfig = { name: source.name, type: source.type };
  if (source.id !== undefined) server.id = source.id;
  if (source.command !== undefined) server.command = source.command;
  if (source.args !== undefined) server.args = [...source.args];
  if (source.url !== undefined) server.url = source.url;
  if (source.authType !== undefined) server.authType = source.authType;
  if (source.disabled !== undefined) server.disabled = source.disabled;
  if (source.workspaceDisabled !== undefined) server.workspaceDisabled = source.workspaceDisabled;
  if (source.plugin !== undefined) server.plugin = source.plugin;
  return server;
}
