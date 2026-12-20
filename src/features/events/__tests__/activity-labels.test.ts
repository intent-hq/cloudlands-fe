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
