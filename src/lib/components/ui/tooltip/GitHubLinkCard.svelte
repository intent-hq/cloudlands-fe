<script lang="ts">
  /**
   * Hover-card body for a GitHub issue / PR link. Purely presentational: the
   * singleton `LinkTooltip` feeds it the loading / ready / error preview and the
   * sandbox scene renders the same variants without the portal.
   */
  import Fa from 'svelte-fa';
  import {
    faCircle,
    faCircleCheck,
    faCodeMerge,
    faCodePullRequest,
    faHourglassHalf,
    type IconDefinition,
  } from '$lib/icons/phosphor-icons';
  import type { ComponentProps } from 'svelte';
  import { Badge, type BadgeColor } from '$lib/components/ui/badge';
  import { Skeleton } from '$lib/components/ui/skeleton';
  import RelativeTime from '$lib/components/ui/RelativeTime.svelte';
  import { m } from '$shared/paraglide/messages.js';
  import { parseGitHubIssueOrPrUrl, parseLinearIssueUrl } from '$shared/utils/link-helpers';
  import { formatMergeQueueSummary } from '$lib/utils/merge-queue';
  import type { LinearPreviewUpdate } from './linear-link-preview';
  import { formatUrlForDisplay, type LinkTooltipPreview } from './link-tooltip-state.svelte';

  interface Props {
    url: string;
    preview: Exclude<LinkTooltipPreview, { status: 'idle' }>;
    onConnectGitHub?: () => void;
    onConnectLinear?: () => void;
  }

  let { url, preview, onConnectGitHub, onConnectLinear }: Props = $props();

  function isLinearPreview(
    value: Exclude<LinkTooltipPreview, { status: 'idle' }>,
  ): value is LinearPreviewUpdate {
    return 'provider' in value && value.provider === 'linear';
  }

  const linearPreview = $derived(isLinearPreview(preview) ? preview : null);
  const linearData = $derived(linearPreview?.status === 'ready' ? linearPreview.data : null);
  const linearRef = $derived(linearPreview?.ref ?? parseLinearIssueUrl(url));
  const linearIdentifier = $derived(linearData?.identifier ?? linearRef?.identifier ?? '');
  const linearHeaderRef = $derived(
    linearData?.teamName ? `${linearIdentifier} · ${linearData.teamName}` : linearIdentifier,
  );

  const repoPreview = $derived(isLinearPreview(preview) ? null : preview);
  const ref = $derived(parseGitHubIssueOrPrUrl(url));
  const data = $derived(repoPreview?.status === 'ready' ? repoPreview.data : null);
  const resource = $derived(
    repoPreview && 'resource' in repoPreview && repoPreview.resource
      ? repoPreview.resource
      : data && 'resource' in data
        ? data.resource
        : null,
  );
  const kind = $derived(
    linearPreview
      ? 'issue'
      : (data?.kind ??
          (resource?.kind === 'merge-request' ? 'pr' : resource ? 'issue' : ref?.kind) ??
          'issue'),
  );

  // i18n-ignore (provider brand)
  const linearBrand = 'Linear';

  function linearStateColor(stateName: string): BadgeColor {
    const normalized = stateName.trim().toLowerCase();
    if (/^(done|completed|merged|shipped|released)\b/.test(normalized)) return 'green';
    if (/^(in progress|in review|started|review|testing|qa)\b/.test(normalized)) return 'blue';
    if (/^(blocked|triage)\b/.test(normalized)) return 'amber';
    return 'gray';
  }

  function linearPriorityLabel(priority: number | undefined): string | null {
    switch (priority) {
      case 1:
        return m.workspace_issueSuggestions_priorityUrgent_label();
      case 2:
        return m.workspace_issueSuggestions_priorityHigh_label();
      case 3:
        return m.workspace_issueSuggestions_priorityMedium_label();
      case 4:
        return m.workspace_issueSuggestions_priorityLow_label();
      default:
        return null;
    }
  }

  const linearPriority = $derived(linearPriorityLabel(linearData?.priority));
  const linearPerson = $derived(
    linearData?.assignee
      ? linearData.assignee
      : linearData?.creator
        ? m.ui_linkTooltip_gitHubAuthor_label({ author: linearData.creator })
        : null,
  );
  const linearHasMeta = $derived(Boolean(linearPriority || linearPerson || linearData?.updatedAt));

  interface StateStyle {
    icon: IconDefinition;
    iconClass: string;
    badge: ComponentProps<typeof Badge>['variant'];
    label: string;
  }

  const stateStyle = $derived.by((): StateStyle | null => {
    if (!data) return null;
    if (!['open', 'closed', 'merged', 'draft', 'queued'].includes(data.state)) {
      return {
        icon: faCircle,
        iconClass: 'text-muted-foreground',
        badge: 'secondary',
        label:
          data.state === 'locked'
            ? m.ui_linkTooltip_resourceLocked_label()
            : m.ui_linkTooltip_resourceUnknown_label(),
      };
    }
    if (data.kind === 'pr') {
      switch (data.state) {
        case 'merged':
          return {
            icon: faCodeMerge,
            iconClass: 'text-primary',
            badge: 'default',
            label: m.ui_linkTooltip_gitHubStateMerged_label(),
          };
        case 'draft':
          return {
            icon: faCodePullRequest,
            iconClass: 'text-muted-foreground',
            badge: 'secondary',
            label: m.ui_linkTooltip_gitHubStateDraft_label(),
          };
        case 'closed':
          return {
            icon: faCodePullRequest,
            iconClass: 'text-danger',
            badge: 'destructive',
            label: m.ui_linkTooltip_gitHubStateClosed_label(),
          };
        case 'queued':
          return {
            icon: faHourglassHalf,
            iconClass: 'text-queued',
            badge: 'info',
            label: m.ui_linkTooltip_gitHubStateQueued_label(),
          };
        default:
          return {
            icon: faCodePullRequest,
            iconClass: 'text-success',
            badge: 'success',
            label: m.ui_linkTooltip_gitHubStateOpen_label(),
          };
      }
    }
    return data.state === 'closed'
      ? {
          icon: faCircleCheck,
          iconClass: 'text-primary',
          badge: 'default',
          label: m.ui_linkTooltip_gitHubStateClosed_label(),
        }
      : {
          icon: faCircle,
          iconClass: 'text-success',
          badge: 'success',
          label: m.ui_linkTooltip_gitHubStateOpen_label(),
        };
  });

  // i18n-ignore (provider brand)
  const gitlabBrand = 'GitLab';

  const headerIcon = $derived(stateStyle?.icon ?? (kind === 'pr' ? faCodePullRequest : faCircle));
  const owner = $derived(data && 'owner' in data ? data.owner : (ref?.owner ?? ''));
  const repo = $derived(data && 'repo' in data ? data.repo : (ref?.repo ?? ''));
  const number = $derived(data?.number ?? resource?.number ?? ref?.number ?? 0);
  const mergeQueueSummary = $derived(
    data?.kind === 'pr' && data.state === 'queued' && 'mergeQueue' in data
      ? formatMergeQueueSummary(data.mergeQueue)
      : null,
  );
</script>

<div
  class="github-link-card"
  data-preview-status={preview.status}
  data-kind={kind}
  data-provider={linearPreview ? 'linear' : resource ? 'gitlab' : 'github'}
>
  {#if linearPreview}
    <div class="github-link-card-header">
      <svg
        class="h-3 w-3 shrink-0 text-muted-foreground"
        viewBox="0 0 100 100"
        fill="currentColor"
        aria-hidden="true"
      >
        <path
          d="M1.22541 61.5228c-.2225-.9485.90748-1.5459 1.59638-.857L39.3342 97.1782c.6889.6889.0915 1.8189-.857 1.5964C20.0515 94.4522 5.54779 79.9485 1.22541 61.5228ZM.00189135 46.8891c-.01764375.2833.08887215.5599.28957165.7606L52.3503 99.7085c.2007.2007.4773.3075.7606.2896 2.3692-.1476 4.6938-.46 6.9624-.9259.7645-.157 1.0301-1.0963.4782-1.6481L2.57595 39.4485c-.55186-.5519-1.49117-.2863-1.648174.4782-.465915 2.2686-.77832 4.5932-.92588465 6.9624ZM4.21093 29.7054c-.16649.3738-.08169.8106.20765 1.1l64.77602 64.776c.2894.2894.7262.3742 1.1.2077 1.7861-.7956 3.5171-1.6927 5.1855-2.684.5521-.328.6373-1.0867.1832-1.5407L8.43566 24.3367c-.45409-.4541-1.21271-.3689-1.54074.1832-.99132 1.6684-1.88843 3.3994-2.68399 5.1855ZM12.6587 18.074c-.3701-.3701-.393-.9637-.0443-1.3541C21.7795 6.45931 35.1114 0 49.9519 0 77.5927 0 100 22.4073 100 50.0481c0 14.8405-6.4593 28.1724-16.7199 37.3375-.3903.3487-.984.3258-1.3542-.0443L12.6587 18.074Z"
        />
      </svg>
      <span class="github-link-card-ref">{linearHeaderRef}</span>
      {#if linearData?.state}
        <Badge
          variant="solid"
          color={linearStateColor(linearData.state)}
          class="ml-auto h-4 px-1.5"
        >
          {linearData.state}
        </Badge>
      {/if}
    </div>

    {#if linearData}
      <div class="github-link-card-title">{linearData.title}</div>
      {#if linearHasMeta}
        <div class="github-link-card-meta">
          {#if linearPriority}<span class="shrink-0">{linearPriority}</span>{/if}
          {#if linearPriority && (linearPerson || linearData.updatedAt)}<span aria-hidden="true"
              >·</span
            >{/if}
          {#if linearPerson}<span class="truncate">{linearPerson}</span>{/if}
          {#if linearPerson && linearData.updatedAt}<span aria-hidden="true">·</span>{/if}
          {#if linearData.updatedAt}<span class="shrink-0"
              >{m.ui_linkTooltip_gitHubUpdated_before()}<RelativeTime
                date={linearData.updatedAt}
              /></span
            >{/if}
        </div>
      {/if}
    {:else if linearPreview.status === 'error'}
      {#if linearPreview.reason === 'not-configured'}
        <div
          class="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 type-caption text-muted-foreground"
          role="status"
        >
          <span>{m.ui_linkTooltip_linearNotConfigured_description()}</span>
          {#if onConnectLinear}
            <a
              href="/settings?tab=connections"
              class="shrink-0 rounded-xs font-medium text-primary-ink underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              onclick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onConnectLinear();
              }}
            >
              {m.ui_linkTooltip_linearConnect_label()}
            </a>
          {/if}
        </div>
      {:else}
        <div class="type-caption text-muted-foreground" role="status">
          {linearPreview.reason === 'rate-limited'
            ? m.ui_linkTooltip_resourceRateLimited_description({ provider: linearBrand })
            : m.ui_linkTooltip_resourceUnavailable_description({ provider: linearBrand })}
        </div>
      {/if}
      <div class="link-tooltip-url">{formatUrlForDisplay(url)}</div>
    {:else}
      <div
        class="github-link-card-skeleton"
        role="status"
        aria-busy="true"
        aria-label={m.ui_linkTooltip_resourceLoading_ariaLabel({ provider: linearBrand })}
      >
        <Skeleton class="h-3 w-full bg-muted-foreground/20" />
        <Skeleton class="h-3 w-2/3 bg-muted-foreground/20" />
      </div>
      <div class="link-tooltip-url">{formatUrlForDisplay(url)}</div>
    {/if}
  {:else}
    <div class="github-link-card-header">
      <Fa
        icon={headerIcon}
        class="h-3 w-3 shrink-0 {stateStyle?.iconClass ?? 'text-muted-foreground'}"
      />
      {#if resource}
        <span class="github-link-card-ref"
          >{gitlabBrand} · {kind === 'pr'
            ? m.ui_linkTooltip_resourceMergeRequest_label()
            : m.ui_linkTooltip_resourceIssue_label()}
          {kind === 'pr' ? '!' : '#'}{number}</span
        >
      {:else}
        <span class="github-link-card-ref">{owner}/{repo} #{number}</span>
      {/if}
      {#if stateStyle}
        <Badge variant={stateStyle.badge} class="ml-auto h-4 px-1.5">
          {stateStyle.label}
        </Badge>
      {/if}
    </div>
    {#if resource}
      <div class="break-all type-caption text-muted-foreground" data-testid="resource-instance">
        {resource.repository.instanceBaseUrl}
      </div>
      <div class="break-all type-caption" data-testid="resource-project">
        {resource.repository.projectPath}
      </div>
    {/if}

    {#if data}
      <div class="github-link-card-title">{data.title}</div>
      <div class="github-link-card-meta">
        {#if data.author}<span class="truncate"
            >{m.ui_linkTooltip_gitHubAuthor_label({ author: data.author })}</span
          >{/if}
        {#if data.author && data.updatedAt}<span aria-hidden="true">·</span>{/if}
        {#if data.updatedAt}<span class="shrink-0"
            >{m.ui_linkTooltip_gitHubUpdated_before()}<RelativeTime date={data.updatedAt} /></span
          >{/if}
      </div>
      {#if data.kind === 'pr' && data.headRef && data.baseRef}
        <div class="github-link-card-branches">
          <span class="truncate">{data.headRef}</span>
          <span aria-hidden="true" class="shrink-0">→</span>
          <span class="truncate">{data.baseRef}</span>
        </div>
      {/if}
      {#if mergeQueueSummary}
        <div class="github-link-card-queue" data-testid="github-link-card-merge-queue">
          <Fa icon={faHourglassHalf} class="h-3 w-3 shrink-0 text-queued" />
          <span class="truncate">{mergeQueueSummary}</span>
        </div>
      {/if}
    {:else if preview.status === 'error'}
      {#if !resource && preview.reason === 'not-configured'}
        <div
          class="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 type-caption text-muted-foreground"
          role="status"
        >
          <span>{m.ui_linkTooltip_gitHubNotConfigured_description()}</span>
          {#if onConnectGitHub}
            <a
              href="/settings?tab=connections"
              class="shrink-0 rounded-xs font-medium text-primary-ink underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              onclick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onConnectGitHub();
              }}
            >
              {m.ui_linkTooltip_gitHubConnect_label()}
            </a>
          {/if}
        </div>
      {:else}
        <div class="type-caption text-muted-foreground" role="status">
          {resource
            ? preview.reason === 'rate-limited'
              ? m.ui_linkTooltip_resourceRateLimited_description({ provider: gitlabBrand })
              : [
                    'authentication',
                    'project-denied',
                    'resource-denied',
                    'optional-restricted',
                  ].includes(preview.reason)
                ? m.ui_linkTooltip_resourceRestricted_description({ provider: gitlabBrand })
                : m.ui_linkTooltip_resourceUnavailable_description({ provider: gitlabBrand })
            : preview.reason === 'rate-limited'
              ? m.ui_linkTooltip_gitHubRateLimited_description()
              : m.ui_linkTooltip_gitHubUnavailable_description()}
        </div>
      {/if}
      <div class="link-tooltip-url">{formatUrlForDisplay(url)}</div>
    {:else}
      <div
        class="github-link-card-skeleton"
        role="status"
        aria-busy="true"
        aria-label={resource
          ? m.ui_linkTooltip_resourceLoading_ariaLabel({ provider: gitlabBrand })
          : m.ui_linkTooltip_gitHubLoading_ariaLabel()}
      >
        <Skeleton class="h-3 w-full bg-muted-foreground/20" />
        <Skeleton class="h-3 w-2/3 bg-muted-foreground/20" />
      </div>
      <div class="link-tooltip-url">{formatUrlForDisplay(url)}</div>
    {/if}
  {/if}
</div>
