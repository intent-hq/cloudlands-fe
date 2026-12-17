import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LinearIssueResult } from '$features/linear-auth/renderer/linear-auth.client';

const linearIssueMock = vi.hoisted(() => vi.fn());
vi.mock('$lib/client', () => ({
  appClient: { integrations: { linearIssue: linearIssueMock } },
}));

import { resolveLinearPrefillSelection } from './linear-prefill';

const ISSUE: LinearIssueResult = {
  id: 'linear-1',
  identifier: 'ENG-123',
  title: 'Dark mode toggle flickers on first paint',
  description: 'Theme is applied after hydration.',
  url: 'https://linear.app/acme/issue/ENG-123/dark-mode-toggle',
  teamName: 'Engineering',
  teamKey: 'ENG',
  state: 'In Progress',
  priority: 2,
  assignee: 'Mona Octocat',
  labels: ['bug', 'frontend'],
  project: 'Dark mode',
  creator: 'Alex',
  createdAt: '2026-01-02T09:00:00Z',
  updatedAt: '2026-01-02T14:00:00Z',
};

describe('resolveLinearPrefillSelection', () => {
  beforeEach(() => {
    linearIssueMock.mockReset();
  });

  it('enriches a pending Linear prefill with full issue details from linearIssue', async () => {
    linearIssueMock.mockResolvedValueOnce(ISSUE);

    const selection = await resolveLinearPrefillSelection({
      workspace: 'acme',
      identifier: 'ENG-123',
      url: 'https://linear.app/acme/issue/ENG-123',
    });

    expect(linearIssueMock).toHaveBeenCalledWith('ENG-123');
    expect(selection).toEqual({
      type: 'linear',
      identifier: 'ENG-123',
      title: ISSUE.title,
      url: ISSUE.url,
      teamKey: 'ENG',
      description: ISSUE.description,
      metadata: {
        author: 'Alex',
        assignee: 'Mona Octocat',
        state: 'In Progress',
        priority: expect.any(String),
        labels: 'bug, frontend',
        project: 'Dark mode',
        createdAt: ISSUE.createdAt,
        updatedAt: ISSUE.updatedAt,
      },
    });
  });

  it('degrades to a minimal mention when fetching Linear issue details fails', async () => {
    linearIssueMock.mockRejectedValueOnce(new Error('Linear is not configured.'));

    const selection = await resolveLinearPrefillSelection({
      workspace: 'acme',
      identifier: 'ENG-123',
      url: 'https://linear.app/acme/issue/ENG-123',
    });

    expect(selection).toEqual({
      type: 'linear',
      identifier: 'ENG-123',
      title: 'ENG-123',
      url: 'https://linear.app/acme/issue/ENG-123',
      teamKey: 'ENG',
    });
  });
});
