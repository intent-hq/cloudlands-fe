/** The MCP server and tool a call invoked, as the daemon reports them (PROTOCOL §7.1 `mcp`). */
export interface McpIdentity {
  server: string;
  tool: string;
}

/** The `{ server, tool }` identity in `value`, or undefined when it is not one. */
export function mcpIdentityOf(value: unknown): McpIdentity | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { server, tool } = value as Record<string, unknown>;
  if (typeof server !== 'string' || !server || typeof tool !== 'string' || !tool) return undefined;
  return { server, tool };
}
