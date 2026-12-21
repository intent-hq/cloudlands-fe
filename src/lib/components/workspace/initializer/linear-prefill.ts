/**
 * Resolves a pending Linear issue prefill (set by the link action menu or
 * Linear link default action) into the selection shape consumed by the
 * initializer's `handleIssueSelect` path (`itemType: 'linear-issue'`).
 *
 * Fetches full issue details via `appClient.integrations.linearIssue` so the
 * inserted context mention carries title, description, state, priority,
 * assignee, and labels; failures degrade cleanly to a minimal mention
 * (identifier + URL).
 */
import { createLogger } from '$lib/utils/client-logger';
import { m } from '$shared/paraglide/messages.js';
import type { WorkspaceInitializerPendingLinearPrefill } from '$store/renderer/slices/workspace-initializer/workspace-initializer-types';

const logger = createLogger('LinearPrefill');

/**
 * Structurally compatible with IssueSuggestions' `IssueSelectionData`
 * (declared locally so plain-TS consumers don't import types from a .svelte file).
 */
export interface LinearPrefillSelection {
  type: 'linear';
  identifier: string;
  title: string;
  url: string;
  teamKey?: string;
  description?: string;
  metadata?: {
    author?: string;
    assignee?: string;
    state?: string;
    priority?: string;
    labels?: string;
    project?: string;
    createdAt?: string;
    updatedAt?: string;
  };
}

function formatLinearPriority(priority: number | undefined): string | undefined {
  if (priority === undefined) return undefined;
  switch (priority) {
    case 0:
      return m.workspace_issueSuggestions_priorityNone_label();
    case 1:
      return m.workspace_issueSuggestions_priorityUrgent_label();
    case 2:
      return m.workspace_issueSuggestions_priorityHigh_label();
    case 3:
      return m.workspace_issueSuggestions_priorityMedium_label();
    case 4:
      return m.workspace_issueSuggestions_priorityLow_label();
    default:
      return String(priority);
  }
}

export async function resolveLinearPrefillSelection(
  prefill: WorkspaceInitializerPendingLinearPrefill,
): Promise<LinearPrefillSelection> {
  const { identifier, url } = prefill;
  const fallbackTeamKey = identifier.split('-')[0] || undefined;
  const minimal: LinearPrefillSelection = {
    type: 'linear',
    identifier,
    title: prefill.title || identifier,
    url,
    ...(fallbackTeamKey ? { teamKey: fallbackTeamKey } : {}),
  };

  try {
    const { appClient } = await import('$lib/client');
    const issue = await appClient.integrations.linearIssue(identifier);
    return {
      type: 'linear',
      identifier: issue.identifier || identifier,
      title: issue.title || minimal.title,
      url: issue.url || url,
      teamKey: issue.teamKey || fallbackTeamKey,
      description: issue.description,
      metadata: {
        author: issue.creator,
        assignee: issue.assignee,
        state: issue.state,
        priority: formatLinearPriority(issue.priority),
        labels: issue.labels?.join(', '),
        project: issue.project || issue.teamName,
        createdAt: issue.createdAt,
        updatedAt: issue.updatedAt,
      },
    };
  } catch (error) {
    logger.warn('Failed to fetch Linear issue details; degrading to minimal mention', {
      identifier,
      error,
    });
    return minimal;
  }
}
