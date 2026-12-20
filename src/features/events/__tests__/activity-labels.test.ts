import { describe, it, expect } from 'vitest';
import { getActivityLabel } from '../activity-labels';
import type { WorkspaceEvent } from '../types';

function toolCall(title: string, input: Record<string, unknown> = {}): WorkspaceEvent {
  return { type: 'agent:tool:call', data: { title, input } } as unknown as WorkspaceEvent;
}

describe('agent:tool:call activity label', () => {
  it('uses the summary for a Claude Code "<server>: <tool>" workspace_api title', () => {
    expect(
      getActivityLabel(
        toolCall('workspace-mcp: workspace_api', { code: 'x', summary: 'Replace reviewer' }),
      ),
    ).toBe('Replace reviewer');
  });

  it.each(['my_server: get_items', 'Read: my_file.ts', 'sub-agent-explore: go'])(
    'keeps the prose title %s',
    (title) => {
      expect(getActivityLabel(toolCall(title, { summary: 'Other' }))).toBe(title);
    },
  );
});

describe('agent:tool:call activity label with a daemon-reported MCP identity', () => {
  function mcpCall(title: string, input: Record<string, unknown>, mcp: unknown): WorkspaceEvent {
    return {
      type: 'agent:tool:call',
      data: { title, toolName: 'x', input, mcp },
    } as unknown as WorkspaceEvent;
  }

  it.each(['Workspace API ⟨workspace-mcp⟩', 'workspace-mcp: workspace_api', ''])(
    'uses the summary, not the title %j',
    (title) => {
      expect(
        getActivityLabel(
          mcpCall(
            title,
            { code: 'x', summary: 'Replace reviewer' },
            { server: 'workspace-mcp', tool: 'workspace_api' },
          ),
        ),
      ).toBe('Replace reviewer');
    },
  );

  it('names a foreign tool by its MCP tool name, not the title', () => {
    const label = getActivityLabel(
      mcpCall('github → list_issues', {}, { server: 'github', tool: 'list_issues' }),
    );
    expect(label).toContain('list_issues');
    expect(label).not.toContain('→');
  });
});
