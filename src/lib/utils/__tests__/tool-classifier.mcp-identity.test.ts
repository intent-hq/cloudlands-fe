import { describe, it, expect } from 'vitest';
import { classifyTool, type ClassifyToolOptions } from '../tool-classifier';
import { mcpIdentityOf } from '$shared/types/mcp-identity';

function classifyToolUse(toolUse: {
  name: string;
  input: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}) {
  const options: ClassifyToolOptions = { mcp: mcpIdentityOf(toolUse.metadata?.mcp) };
  return classifyTool(toolUse.name, toolUse.input, undefined, options);
}

// Titles each adapter sends for the same workspace_api call, plus a made-up
// future format. With the daemon-reported identity (§7.1 `mcp`), none is parsed.
const TITLES = [
  'workspace-mcp: workspace_api', // Claude Code (claude-agent-acp 0.118), Cursor
  'mcp__workspace-mcp__workspace_api', // Claude Code (older)
  'mcp.workspace-mcp.workspace_api', // Codex
  'Run mcp_workspace-mcp_workspace_api', // Antigravity
  'Workspace API ⟨workspace-mcp⟩', // a future format no parser knows
];

const WS_API = { server: 'workspace-mcp', tool: 'workspace_api' };

describe('classifyTool with a daemon-reported MCP identity', () => {
  it.each(TITLES)('shows the summary for title %s', (title) => {
    const display = classifyToolUse({
      name: 'workspace_api',
      input: { code: 'return 1', summary: 'Read workspace details', _acpTitle: title },
      metadata: { toolKind: 'other', status: 'started', mcp: WS_API },
    });
    expect(display.hidden).toBeFalsy();
    expect(display.verb).toBe('Read workspace details');
    expect(display.mcpSource).toBe('workspace-mcp');
  });

  it('shows the summary even when the block name is the raw title', () => {
    const title = 'Workspace API ⟨workspace-mcp⟩';
    const display = classifyTool(
      title,
      { code: 'return 1', summary: 'Replace reviewer', _acpTitle: title },
      undefined,
      { mcp: WS_API },
    );
    expect(display.verb).toBe('Replace reviewer');
  });

  it('hides the row until the summary streams in, whatever the title', () => {
    const display = classifyToolUse({
      name: 'workspace_api',
      input: { _acpTitle: 'Workspace API ⟨workspace-mcp⟩' },
      metadata: { mcp: WS_API },
    });
    expect(display.hidden).toBe(true);
  });

  it('never shows the title of a foreign MCP tool', () => {
    const title = 'github → list_issues';
    const display = classifyToolUse({
      name: 'github_list_issues',
      input: { repo: 'intent-hq/intent', _acpTitle: title },
      metadata: { mcp: { server: 'github', tool: 'list_issues' } },
    });
    expect(display.mcpSource).toBe('github');
    expect([display.verb, display.subject].join(' ')).not.toContain(title);
  });

  it('names a server with underscores by its tool', () => {
    const display = classifyToolUse({
      name: 'my_server_get_items',
      input: { _acpTitle: 'my_server: get_items' },
      metadata: { mcp: { server: 'my_server', tool: 'get_items' } },
    });
    expect(display.mcpSource).toBe('my_server');
    expect(display.hidden).toBeFalsy();
    expect([display.verb, display.subject].join(' ')).not.toContain('my_server');
  });
});

describe('mcpIdentityOf', () => {
  it.each([
    undefined,
    null,
    'x',
    {},
    { server: 'a' },
    { server: '', tool: 't' },
    { server: 1, tool: 't' },
  ])('rejects %j', (value) => {
    expect(mcpIdentityOf(value)).toBeUndefined();
  });

  it('keeps only server and tool', () => {
    expect(mcpIdentityOf({ server: 's', tool: 't', extra: 1 })).toEqual({ server: 's', tool: 't' });
  });
});
