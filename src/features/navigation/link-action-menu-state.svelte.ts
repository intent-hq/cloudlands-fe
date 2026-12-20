/**
 * Singleton link action menu state.
 *
 * Shown when a GitHub issue/PR link or a terminal web link is plain-clicked
 * (see link-handler.ts). Call `showLinkActionMenu` / `hideLinkActionMenu` from
 * anywhere to control it; the `LinkActionMenu.svelte` component (mounted in the
 * root layout) renders it.
 */

import type { PullRequestWorkspace } from '$lib/client/app-client';
import type { WorkspaceId } from '$shared/types/branded-ids';
import type { GitHubIssueOrPrRef, LinearIssueRef } from '$shared/utils/link-helpers';

export interface LinkActionMenuState {
  visible: boolean;
  /** The clicked link URL. */
  url: string;
  /** Parsed GitHub issue/PR reference for the URL. */
  gitHubRef: GitHubIssueOrPrRef | null;
  /** Parsed Linear issue reference for the URL. */
  linearRef: LinearIssueRef | null;
  /** Click position (viewport coordinates). */
  x: number;
  y: number;
  /** Workspace the click originated from; enables the in-app browser action. */
  workspaceId?: WorkspaceId;
  /** Element that triggered the menu; focus is restored to it on close. */
  anchorElement?: HTMLElement | null;
  /** The link was clicked in the workspace's Home preview: Open in app enters the workspace. */
  openInWorkspace: boolean;
  /** Panel the link was clicked in; Open in app opens beside it. */
  sourcePanelId?: string;
  /** Assistant side panel the link was clicked in; Open in app shows the link there. */
  assistantLayoutId?: string;
  /**
   * Workspaces the daemon linked to the clicked PR (`workspace.findByPullRequest`),
   * most recently linked first. Empty until the lookup for this opening resolves.
   */
  linkedWorkspaces: PullRequestWorkspace[];
  /** Identifies one opening of the menu; a lookup result for an older opening is dropped. */
  openingId: number;
}

export const linkActionMenuState = $state<LinkActionMenuState>({
  visible: false,
  url: '',
  gitHubRef: null,
  linearRef: null,
  x: 0,
  y: 0,
  workspaceId: undefined,
  anchorElement: null,
  openInWorkspace: false,
  sourcePanelId: undefined,
  assistantLayoutId: undefined,
  linkedWorkspaces: [],
  openingId: 0,
});

/**
 * Show the link action menu at the given position. Returns the opening id to
 * pass to {@link setLinkActionMenuLinkedWorkspaces}.
 */
export function showLinkActionMenu(params: {
  url: string;
  gitHubRef: GitHubIssueOrPrRef | null;
  linearRef?: LinearIssueRef | null;
  x: number;
  y: number;
  workspaceId?: WorkspaceId;
  anchorElement?: HTMLElement | null;
  openInWorkspace?: boolean;
  sourcePanelId?: string;
  assistantLayoutId?: string;
}): number {
  linkActionMenuState.openingId += 1;
  linkActionMenuState.linkedWorkspaces = [];
  linkActionMenuState.url = params.url;
  linkActionMenuState.gitHubRef = params.gitHubRef;
  linkActionMenuState.linearRef = params.linearRef ?? null;
  linkActionMenuState.x = params.x;
  linkActionMenuState.y = params.y;
  linkActionMenuState.workspaceId = params.workspaceId;
  linkActionMenuState.anchorElement = params.anchorElement ?? null;
  linkActionMenuState.openInWorkspace = params.openInWorkspace ?? false;
  linkActionMenuState.sourcePanelId = params.sourcePanelId;
  linkActionMenuState.assistantLayoutId = params.assistantLayoutId;
  linkActionMenuState.visible = true;
  return linkActionMenuState.openingId;
}

/**
 * Apply a PR workspace lookup result, but only while the menu is still showing
 * the opening that requested it.
 */
export function setLinkActionMenuLinkedWorkspaces(
  openingId: number,
  workspaces: PullRequestWorkspace[],
): void {
  if (!linkActionMenuState.visible || linkActionMenuState.openingId !== openingId) return;
  linkActionMenuState.linkedWorkspaces = workspaces;
}

/** Hide the link action menu. */
export function hideLinkActionMenu(): void {
  linkActionMenuState.visible = false;
  linkActionMenuState.url = '';
  linkActionMenuState.gitHubRef = null;
  linkActionMenuState.linearRef = null;
  linkActionMenuState.workspaceId = undefined;
  linkActionMenuState.anchorElement = null;
  linkActionMenuState.openInWorkspace = false;
  linkActionMenuState.sourcePanelId = undefined;
  linkActionMenuState.assistantLayoutId = undefined;
  linkActionMenuState.linkedWorkspaces = [];
  linkActionMenuState.openingId += 1;
}
