<script lang="ts">
  import * as Tooltip from '$lib/components/ui/tooltip';
  import Fa from 'svelte-fa';
  import { buildWorkspacePRPresentationModel } from '$lib/components/workspace/sidebar/workspace-pr-presentation';
  import { prRepoFromUrl } from '$lib/components/workspace/sidebar/sidebar-changes-utils';
  import { PullRequestStatus, type Workspace } from '$shared/types';
  import { getPrStatusAppearance } from '$lib/utils/pr-status-appearance';
  import { isPlainFolderWorkspace } from '$lib/utils/plain-folder-workspace';
  import { cn } from '$lib/utils.js';

  let { workspace, class: className = '' }: { workspace: Workspace; class?: string } = $props();
  // Plain folders have no PRs, so the row shows no PR badge.
  const plainFolder = $derived(isPlainFolderWorkspace(workspace));
  const candidates = $derived(
    plainFolder
      ? []
      : workspace.pullRequests?.length
        ? workspace.pullRequests
        : workspace.activePullRequest
          ? [workspace.activePullRequest]
          : [],
  );
  const lifecycle = $derived.by(() => {
    // List rows can arrive in active-PR or merge order. Rank the whole pool
    // before choosing the badge, retaining terminal state over stale draft bits.
    // A URL-derived repo also keeps cross-repo identities distinct before the
    // workspace's own repository metadata has loaded.
    const workspaceRepo =
      workspace.repositoryOwner && workspace.repositoryName
        ? `${workspace.repositoryOwner}/${workspace.repositoryName}`
        : candidates.map((pr) => prRepoFromUrl(pr.url)).find(Boolean);
    return buildWorkspacePRPresentationModel({
      workspacePRs: candidates.map((pr) => ({
        ...pr,
        isDraft: pr.status === PullRequestStatus.Open && pr.isDraft,
      })),
      activePR: null,
      monitors: [],
      workspaceRepo,
      buildPrUrl: (_number, url) => url ?? '',
      getDisplayTitle: (pr) => pr.title,
    })[0];
  });
  const pull = $derived(
    candidates.find((pr) => pr.number === lifecycle?.number && pr.url === lifecycle.url),
  );
  // Enrichment is optional. Missing values retain the explicit lifecycle state.
  const appearance = $derived(
    pull && lifecycle
      ? getPrStatusAppearance({
          lifecycle: lifecycle.status,
          isInMergeQueue: pull.isInMergeQueue,
          hasConflicts: pull.mergeConflicts === true || pull.mergeableState === 'dirty',
          failedChecks: pull.ciStatus?.failed,
          pendingChecks: pull.ciStatus?.pending,
          reviewDecision: pull.reviewDecision,
        })
      : null,
  );
</script>

{#if pull && appearance}
  <Tooltip.Provider
    ><Tooltip.Root
      ><Tooltip.Trigger
        >{#snippet child({ props: homeTooltipProps })}<span
            {...homeTooltipProps}
            class={cn(
              'inline-flex min-w-0 max-w-full shrink-0 items-center gap-1 overflow-hidden rounded-md px-1.5 py-0.5 text-xs',
              appearance.backgroundClass,
              appearance.foregroundClass,
              className,
            )}
            data-home-workspace-pr-badge
            data-pr-status={appearance.kind}
          >
            <Fa icon={appearance.icon} class="shrink-0" />
            <span class="min-w-0 truncate">{appearance.label}</span>
            <span class="shrink-0 tabular-nums">#{pull.number}</span>
          </span>{/snippet}</Tooltip.Trigger
      ><Tooltip.Content>{`${appearance.label} · #${pull.number} · ${pull.title}`}</Tooltip.Content
      ></Tooltip.Root
    ></Tooltip.Provider
  >
{/if}
