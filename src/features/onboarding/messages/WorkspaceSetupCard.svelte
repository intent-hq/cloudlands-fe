<script lang="ts">
  /**
   * WorkspaceSetupCard — A live status card showing workspace creation progress.
   *
   * Shows 4 steps: repo clone, branch, setup script, agent start.
   * Each step transitions through pending → active → done states.
   * Used both during onboarding (replacing the form) and at the top of the chat panel.
   *
   * Underlined elements are interactive:
   * - Repo name → opens GitHub URL (if available)
   * - Worktree path → OpenComboButton dropdown (open in Finder/editor/terminal)
   * - Branch name → copies to clipboard
   * - "this terminal" → focuses the setup terminal
   * - Specialist name → rich tooltip with description, prompt preview, settings link
   */
  import { blur, slide } from '$lib/motion';
  import Fa from 'svelte-fa';
  import {
    faFolderOpen,
    faCodeBranch,
    faTerminal,
    faRobot,
  } from '@fortawesome/free-solid-svg-icons';
  import { notify } from '$lib/components/patterns/notify';
  import { m } from '$shared/paraglide/messages.js';
  import ShimmerOverlay from '$lib/components/ui/ShimmerOverlay.svelte';
  import { Button } from '$lib/components/ui/button';
  import OpenComboButton from '$features/external-editors/components/OpenComboButton.svelte';
  import { TooltipRich } from '$lib/components/ui/tooltip';
  import {
    DEFAULT_NEW_WORKSPACE_SPECIALIST_ID,
    getSpecialistById,
  } from '$lib/constants/specialists';
  import { navigateToSettings } from '$lib/utils/workspace-navigation';
  import { selectSpecialists } from '$store/renderer/slices/specialists/specialists-selectors';
  import { selectHidesHostCheckoutPaths } from '$store/renderer/slices/principal/principal-selectors';
  import { selectWorkspaceCreateProgress } from '$store/renderer/slices/workspace-create-progress/workspace-create-progress-selectors';
  import {
    createProgressLabel,
    formatCreateProgressPercent,
  } from '$lib/components/workspace/initializer/create-progress-label';
  import { createProgressTransferLabel } from '$lib/components/workspace/initializer/create-progress-transfer';
  import {
    CHAT_OPERATIONAL_SUMMARY_TONE_CLASS,
    OPERATIONAL_ROW_GEOMETRY_TOKENS_CLASS,
  } from '$lib/components/chat/operational-disclosure-row';

  type StepStatus = 'pending' | 'active' | 'done';

  interface Props {
    /** Display name of the repository (e.g. "wattenberger-2023") */
    repoName: string;
    /** GitHub URL for the repo (if available) */
    repoUrl?: string;
    /** Original source repo path (before worktree) */
    repoPath?: string;
    /** Where the worktree/clone was created */
    worktreePath?: string;
    /** Workspace the worktree belongs to; gates editor opens on workspace locality (monorepo#2171) */
    workspaceId?: string;
    /** Branch name for the workspace */
    branch?: string;
    /** Base ref the branch was created from (e.g. "origin/main") */
    baseRef?: string;
    /** Detected project type label (e.g. "Node.js (pnpm)") */
    projectType?: string;
    /** Whether a setup script is running or was run. undefined = no setup script. */
    setupScriptStatus?: StepStatus;
    /** The setup script content (for tooltip preview) */
    setupScriptContent?: string;
    /** Callback to focus the setup terminal */
    onFocusSetupTerminal?: () => void;
    /**
     * Fallback display name when `specialistId` resolves to nothing (neither
     * the live catalog nor the bundled constants know the id).
     */
    specialistName?: string;
    /** The specialist ID for name resolution, tooltip and settings linking */
    specialistId?: string;
    /** Whether the user provided an initial prompt */
    hasPrompt?: boolean;
    /** Overall creation phase */
    repoStatus?: StepStatus;
    branchStatus?: StepStatus;
    agentStatus?: StepStatus;
    /** If true, the workspace works directly on the branch without an isolated checkout (worktree or CoW clone) */
    skipIsolation?: boolean;
    /**
     * Plain-folder workspace (Labs): agents work directly in the user's folder,
     * with no isolated copy, no branch and no undo.
     */
    plainFolder?: boolean;
    /**
     * FE-minted correlation id of the in-flight `workspace.create` (echoed on
     * git:clone:progress frames, PROTOCOL §5.1). When set and frames arrive,
     * the repo step shows the live stage label + percent + bar; without it
     * (ChatPanel usage, older daemons) the card renders exactly as before.
     * The caller must key this component on the id — the selector readable
     * binds at init only (STATE_MANAGEMENT.md).
     */
    progressId?: string;
  }

  let {
    repoName,
    repoPath,
    worktreePath,
    workspaceId,
    branch,
    baseRef = 'origin/main',
    projectType,
    setupScriptStatus,
    setupScriptContent,
    onFocusSetupTerminal,
    specialistName,
    specialistId,
    hasPrompt = true,
    repoStatus = 'pending',
    branchStatus = 'pending',
    agentStatus = 'pending',
    skipIsolation = false,
    plainFolder = false,
    progressId,
  }: Props = $props();

  // Selector readables bind at component init only (STATE_MANAGEMENT.md); the
  // caller keys this component on progressId, so the initial value is the only
  // one it ever renders. An absent id binds a never-matching key (null entry).
  // svelte-ignore state_referenced_locally
  const progressEntry$ = selectWorkspaceCreateProgress(progressId ?? '');
  const specialists$ = selectSpecialists();
  const hidesHostPaths$ = selectHidesHostCheckoutPaths();
  const effectiveRepoPath = $derived($hidesHostPaths$ ? undefined : repoPath);
  const effectiveWorktreePath = $derived($hidesHostPaths$ ? undefined : worktreePath);

  // Monotonic floor: track the highest percent seen so the label and bar
  // never move backwards even if frames arrive out of order. Clamped to 100
  // at the source so text, bar width, and ARIA can never disagree (negatives
  // are excluded by the > maxPercent guard against the initial 0).
  let maxPercent = $state(0);
  $effect(() => {
    const percent = Math.min($progressEntry$?.percent ?? 0, 100);
    if (percent > maxPercent) maxPercent = percent;
  });

  const liveProgress = $derived($progressEntry$?.sawFrame === true);
  const transferLabel = $derived(
    $progressEntry$?.transfer ? createProgressTransferLabel($progressEntry$.transfer) : null,
  );

  /** For skipIsolation mode, strip the remote prefix (e.g. "origin/main" → "main") */
  const displayBranch = $derived(baseRef.replace(/^[^/]+\//, ''));

  const specialist = $derived(specialistId ? getSpecialistById(specialistId) : undefined);
  /**
   * Resolve the name by id: the live catalog first (file / project overrides
   * of a bundled specialist carry their configured name), then the bundled
   * constants, then the passed-in `specialistName`. Callers such as ChatPanel
   * pass the agent *session* name, which must not shadow the specialist name
   * once the id resolves (a renamed agent still shows its specialist here).
   */
  const catalogSpecialist = $derived(
    specialistId ? $specialists$.find((s) => s.id === specialistId) : undefined,
  );
  const displaySpecialistName = $derived(
    catalogSpecialist?.name || specialist?.name || specialistName,
  );
  /** Both the Coordinator and the Developer write a spec before implementing. */
  const writesSpecFirst = $derived(
    specialistId === 'spec-writer' || specialistId === DEFAULT_NEW_WORKSPACE_SPECIALIST_ID,
  );

  const steps = $derived.by(() => {
    // A plain folder has no branch step.
    const all: StepStatus[] = plainFolder ? [repoStatus] : [repoStatus, branchStatus];
    if (setupScriptStatus) all.push(setupScriptStatus);
    all.push(agentStatus);
    return all;
  });

  const totalSteps = $derived(steps.length);
  const completedSteps = $derived(steps.filter((s) => s === 'done').length);
  const currentStep = $derived(Math.min(completedSteps + 1, totalSteps));
  const allDone = $derived(completedSteps === totalSteps);
  const title = $derived(
    allDone ? m.onboarding_setupCard_ready_title() : m.onboarding_setupCard_settingUp_title(),
  );

  function copyToClipboard(text: string, label: string) {
    navigator.clipboard.writeText(text);
    notify.success(m.onboarding_setupCard_copied_label({ label }));
  }

  function shortenPath(p: string): string {
    return p.replace(/^\/Users\/[^/]+/, '~');
  }

  function openSpecialistSettings() {
    if (specialistId) {
      navigateToSettings({ specialist: specialistId, hash: 'specialists' });
    }
  }
</script>

<div
  class="{OPERATIONAL_ROW_GEOMETRY_TOKENS_CLASS} w-full overflow-hidden transition-all duration-spring-slow ease-spring-slow motion-reduce:transition-none"
>
  <!-- Header -->
  <div
    class="flex items-baseline gap-2.5 pt-3 pb-2"
    style:padding-inline="var(--operational-row-inline-padding)"
  >
    <div class="inline-grid *:[grid-area:1/1]">
      {#key allDone}
        <h3
          class="text-lg font-semibold tracking-[-0.016em] transition-colors duration-spring-slow ease-spring-slow motion-reduce:transition-none"
          in:blur={{ tier: 'slow', distance: 3 }}
          out:blur={{ tier: 'slow', distance: 3 }}
        >
          {#if allDone}
            <span class="inline-flex items-center gap-1.5">
              {title}
            </span>
          {:else}
            {title}
          {/if}
        </h3>
      {/key}
    </div>
    {#if !allDone}
      <span class="text-sm font-mono text-muted-foreground tabular-nums">
        <span class="inline-grid *:[grid-area:1/1]">
          {#key currentStep}
            <span class="inline-block col-span-1 row-span-1" in:slide={{ axis: 'y', tier: 'slow' }}>
              {currentStep}
            </span>
          {/key}
        </span>/{totalSteps}
      </span>
    {/if}
  </div>

  <!-- Steps -->
  <div class="space-y-0.5 pb-4">
    {#snippet stepRow(
      status: StepStatus,
      icon: typeof faFolderOpen,
      iconClass: string,
      activeContent: import('svelte').Snippet,
      doneContent: import('svelte').Snippet,
    )}
      <div
        class="relative flex items-start overflow-hidden rounded-md py-0.75 text-base leading-relaxed"
        style:gap="0.25rem"
        style:padding-inline="var(--operational-row-inline-padding)"
        transition:slide={{ tier: 'slow' }}
      >
        {#if status === 'active'}
          <div class="absolute inset-0 left-5">
            <ShimmerOverlay />
          </div>
        {/if}
        <span
          class="{CHAT_OPERATIONAL_SUMMARY_TONE_CLASS} relative z-10 mt-1 flex size-4 shrink-0 items-center justify-start"
          data-testid="workspace-setup-step-icon"
        >
          <Fa {icon} size={14} class={iconClass} />
        </span>
        <div
          class="setup-step-content min-w-0 text-muted-foreground font-normal leading-snug relative z-10"
          data-testid="workspace-setup-step-content"
        >
          {#if status === 'active'}
            <div
              in:slide={{ axis: 'y', tier: 'moderate' }}
              out:slide={{ axis: 'y', tier: 'moderate' }}
            >
              {@render activeContent()}
            </div>
          {:else}
            <div
              in:slide={{ axis: 'y', tier: 'moderate' }}
              out:slide={{ axis: 'y', tier: 'moderate' }}
            >
              {@render doneContent()}
            </div>
          {/if}
        </div>
      </div>
    {/snippet}

    <!-- Step 1: Repository -->
    {#if repoStatus !== 'pending'}
      {@render stepRow(
        repoStatus,
        faFolderOpen,
        '-ml-px transform scale-[0.98]',
        repoActive,
        repoDone,
      )}
    {/if}
    {#snippet repoNameCopyable(after = '')}
      {#if effectiveRepoPath}
        {@render copyableRef(
          repoName,
          m.onboarding_setupCard_originalFolder_label(),
          effectiveRepoPath,
          after,
        )}
      {:else}
        {repoName}{after}
      {/if}
    {/snippet}
    {#snippet repoActive()}
      {#if liveProgress && $progressEntry$}
        <!-- Live daemon-driven provisioning progress (git:clone:progress
             frames, PROTOCOL §5.1): stage label + monotonic percent, with a
             determinate bar. Mirrors CreateButtonProgress. -->
        <span data-testid="setup-card-progress-label">
          {m.workspace_compactInitializer_progressWithPercent_label({
            label: createProgressLabel($progressEntry$),
            percent: formatCreateProgressPercent(maxPercent),
          })}
        </span>
        <div class="mt-1 h-[2px] w-full max-w-64 rounded-full bg-secondary overflow-hidden">
          <div
            class="h-full bg-foreground/60 transition-[width] duration-spring-slow ease-spring-slow motion-reduce:transition-none"
            style="width: {maxPercent}%"
            role="progressbar"
            aria-label={createProgressLabel($progressEntry$)}
            aria-valuemin="0"
            aria-valuemax="100"
            aria-valuenow={maxPercent}
            data-testid="setup-card-progress-bar"
          ></div>
        </div>
        {#if transferLabel}
          <div class="mt-1 text-xs tabular-nums" data-testid="setup-card-progress-transfer">
            {transferLabel}
          </div>
        {/if}
      {:else if skipIsolation || plainFolder}
        {m.onboarding_setupCard_opening_before()}
        {@render repoNameCopyable(m.onboarding_setupCard_opening_after())}
      {:else}
        {m.onboarding_setupCard_creatingIsolatedCopy_before()} {@render repoNameCopyable()}
      {/if}
    {/snippet}
    {#snippet repoDone()}
      {#if plainFolder}
        {@const folderPath = effectiveWorktreePath || effectiveRepoPath}
        <span data-testid="setup-card-plain-folder">
          {m.onboarding_setupCard_workingInFolder_before()}
          {#if folderPath}
            <OpenComboButton
              filePath={folderPath}
              {workspaceId}
              isDirectory={true}
              variant="sidebar"
              compact
              inline
              class="setup-path"
            >
              {@render referenceLabel(shortenPath(folderPath), '.')}
            </OpenComboButton>
          {:else}
            {repoName}.
          {/if}
          {m.onboarding_setupCard_plainFolderInPlace_label()}
        </span>
      {:else if skipIsolation}
        {m.onboarding_setupCard_workingDirectlyOn_before()}
        <code class="text-sm bg-secondary py-1 px-1.5">{displayBranch}</code
        >{#if effectiveWorktreePath}{' '}{m.onboarding_setupCard_at_label()}
          <OpenComboButton
            filePath={effectiveWorktreePath}
            {workspaceId}
            isDirectory={true}
            variant="sidebar"
            compact
            inline
            class="setup-path"
          >
            {@render referenceLabel(shortenPath(effectiveWorktreePath), '.')}
          </OpenComboButton>{:else}.{/if}
      {:else}
        {m.onboarding_setupCard_createdIsolatedCopy_before()}
        {@render repoNameCopyable(
          effectiveWorktreePath ? '' : '.',
        )}{#if effectiveWorktreePath}{' '}{m.onboarding_setupCard_at_label()}
          <OpenComboButton
            filePath={effectiveWorktreePath}
            {workspaceId}
            isDirectory={true}
            variant="sidebar"
            compact
            inline
            class="setup-path"
          >
            {@render referenceLabel(shortenPath(effectiveWorktreePath), '.')}
          </OpenComboButton>{/if}
      {/if}
    {/snippet}

    <!-- Step 2: Branch -->
    {#if branchStatus !== 'pending' && !skipIsolation && !plainFolder}
      {@render stepRow(branchStatus, faCodeBranch, '', branchActive, branchDone)}
    {/if}
    {#snippet branchActive()}
      {#if skipIsolation}
        {#if branch}
          {m.onboarding_setupCard_workingOnBranchNamed_before()}
          <span class="">{branch}</span>{m.onboarding_setupCard_workingOnBranchActive_after()}
        {:else}
          {m.onboarding_setupCard_workingOnBranch_label()}
        {/if}
      {:else if branch}
        {m.onboarding_setupCard_creatingBranch_before()} <span class="">{branch}</span>
        {m.onboarding_setupCard_creatingBranch_middle()}
        {@render copyableRef(
          baseRef,
          m.onboarding_setupCard_baseRef_label(),
          undefined,
          m.onboarding_setupCard_creatingBranch_after(),
        )}
      {:else}
        {m.onboarding_setupCard_creatingBranchNoName_label()}
      {/if}
    {/snippet}
    {#snippet referenceLabel(text: string, punctuation = '')}
      {@const characters = Array.from(text)}
      <!-- Native buttons are atomic inline boxes. Keep punctuation inside the
           control, joined to the final character even during emergency wrapping. -->
      <span class="underline underline-offset-2">{characters.slice(0, -1).join('')}</span><span
        class="whitespace-nowrap"
        ><span class="underline underline-offset-2">{characters.at(-1) ?? ''}</span><span
          class="setup-reference-punctuation"
          aria-hidden="true">{punctuation}</span
        ></span
      >
    {/snippet}
    {#snippet copyableRef(text: string, label: string, copyValue?: string, after = '')}
      {@const punctuation = after.match(/^\p{P}+/u)?.[0] ?? ''}
      <Button
        variant="plain"
        wrapContent={false}
        class="setup-inline-link cursor-pointer hover:text-foreground transition-colors"
        onclick={() => copyToClipboard(copyValue ?? text, label)}
      >
        {@render referenceLabel(text, punctuation)}
      </Button>{after.slice(punctuation.length)}
    {/snippet}
    {#snippet branchDone()}
      {#if skipIsolation}
        {#if branch}
          {m.onboarding_setupCard_workingOnBranchNamed_before()}
          {@render copyableRef(
            branch,
            m.onboarding_setupCard_branchName_label(),
            undefined,
            m.onboarding_setupCard_workingOnBranchDone_after(),
          )}
        {:else}
          {m.onboarding_setupCard_workingDirectlyOnBranch_label()}
        {/if}
      {:else if branch}
        {m.onboarding_setupCard_workingInNewBranch_before()}
        {@render copyableRef(
          branch,
          m.onboarding_setupCard_branchName_label(),
          undefined,
          m.onboarding_setupCard_workingInNewBranch_middle(),
        )}
        {@render copyableRef(
          baseRef,
          m.onboarding_setupCard_baseRef_label(),
          undefined,
          m.onboarding_setupCard_workingInNewBranch_after(),
        )}
      {:else}
        {m.onboarding_setupCard_branchCreated_label()}
      {/if}
    {/snippet}

    <!-- Step 3: Setup Script (optional) -->
    {#if setupScriptStatus && setupScriptStatus !== 'pending'}
      {@render stepRow(setupScriptStatus, faTerminal, 'ml-[0.5px]', setupActive, setupDone)}
    {/if}
    {#snippet setupActive()}
      {m.onboarding_setupCard_runningSetup_before()}
      {#if projectType}<span class="">{projectType}</span
        >{:else}{m.onboarding_setupCard_project_label()}{/if}
      {m.onboarding_setupCard_runningSetup_after()}
    {/snippet}
    {#snippet setupDone()}
      {m.onboarding_setupCard_ranSetup_before()}
      {#if projectType}<span class="">{projectType}</span
        >{:else}{m.onboarding_setupCard_project_label()}{/if}
      {m.onboarding_setupCard_ranSetup_middle()}{#if onFocusSetupTerminal}{' '}{m.onboarding_setupCard_ranSetupIn_middle()}
        <TooltipRich
          class="inline"
          side="bottom"
          align="start"
          interactive
          maxWidth="22rem"
          delayDuration={300}
        >
          {#snippet trigger()}
            <Button
              variant="plain"
              wrapContent={false}
              class="setup-inline-link underline underline-offset-2 cursor-pointer hover:text-foreground transition-colors"
              onclick={onFocusSetupTerminal}>{m.onboarding_setupCard_terminalTab_label()}</Button
            >
          {/snippet}
          {#snippet content()}
            {#if setupScriptContent}
              <pre
                class="text-xs text-muted-foreground font-mono leading-snug line-clamp-2 whitespace-pre-wrap">{setupScriptContent}</pre>
            {/if}
          {/snippet}
          {#snippet footer()}
            <span class="text-xs text-muted-foreground opacity-50"
              >{m.onboarding_setupCard_openTerminal_footer()}</span
            >
          {/snippet}
        </TooltipRich>{/if}{m.onboarding_setupCard_ranSetup_after()}
    {/snippet}

    <!-- Step 4: Agent -->
    {#if agentStatus !== 'pending'}
      {@render stepRow(agentStatus, faRobot, 'ml-[-0.5px]', agentActive, agentDone)}
    {/if}
    {#snippet specialistWithTooltip()}
      <TooltipRich
        class="inline"
        side="bottom"
        align="start"
        interactive
        maxWidth="22rem"
        delayDuration={300}
      >
        {#snippet trigger()}
          <Button
            variant="plain"
            wrapContent={false}
            class="setup-inline-link underline underline-offset-2 cursor-pointer hover:text-foreground transition-colors"
            onclick={openSpecialistSettings}>{displaySpecialistName}</Button
          >
        {/snippet}
        {#snippet content()}
          {#if specialist}
            <p class="text-xs text-muted-foreground leading-snug">{specialist.description}</p>
          {/if}
        {/snippet}
        {#snippet footer()}
          <span class="text-xs text-muted-foreground opacity-50">
            {m.onboarding_setupCard_editInSettings_footer()}
          </span>
        {/snippet}
      </TooltipRich>
    {/snippet}
    {#snippet agentActive()}
      {#if !hasPrompt && specialistId}
        {m.onboarding_setupCard_agentReadyNamed_before()}
        {@render specialistWithTooltip()}
        {m.onboarding_setupCard_agentReadyNamed_after()}
      {:else if !hasPrompt}
        {m.onboarding_setupCard_agentReady_label()}
      {:else if writesSpecFirst}
        {m.onboarding_setupCard_specStartingUp_before()}
        {@render specialistWithTooltip()}
        {m.onboarding_setupCard_specStartingUp_after()}
      {:else if specialistId}
        {m.onboarding_setupCard_startingUpNamed_before()}
        {@render specialistWithTooltip()}
        {m.onboarding_setupCard_startingUpNamed_after()}
      {:else}
        {m.onboarding_setupCard_startingUp_label()}
      {/if}
    {/snippet}
    {#snippet agentDone()}
      {#if !hasPrompt && specialistId}
        {m.onboarding_setupCard_agentReadyNamed_before()}
        {@render specialistWithTooltip()}
        {m.onboarding_setupCard_agentReadyNamed_after()}
      {:else if !hasPrompt}
        {m.onboarding_setupCard_agentReady_label()}
      {:else if writesSpecFirst}
        {m.onboarding_setupCard_specDone_before()}
        {@render specialistWithTooltip()}
        {m.onboarding_setupCard_specDone_after()}
      {:else if specialistId}
        {m.onboarding_setupCard_agentDoneNamed_before()}
        {@render specialistWithTooltip()}
        {m.onboarding_setupCard_agentDoneNamed_after()}
      {:else}
        {m.onboarding_setupCard_agentOrienting_label()}
      {/if}
    {/snippet}
  </div>
</div>

<style>
  .setup-step-content {
    overflow-wrap: anywhere;
  }

  .setup-step-content :global(.setup-inline-link),
  .setup-step-content :global(.setup-path button) {
    display: inline;
    padding: 0;
    height: auto;
    min-height: 0;
    border: 0;
    background: transparent;
    font: inherit;
    letter-spacing: inherit;
    vertical-align: baseline;
    white-space: normal;
    text-align: inherit;
    overflow-wrap: anywhere;
  }

  .setup-step-content :global(.setup-path) {
    display: inline;
  }

  .setup-step-content :global(.setup-path button) {
    text-decoration: none;
  }

  @keyframes celebrate-settle {
    0% {
      transform: scale(0.995);
    }
    100% {
      transform: scale(1);
    }
  }

  @keyframes celebrate-glow {
    0% {
      box-shadow: 0 0 16px 2px hsl(var(--primary) / 0.15);
    }
    100% {
      box-shadow: 0 0 0 0 hsl(var(--primary) / 0);
    }
  }

  :global(.setup-card-celebrate) {
    animation:
      celebrate-settle var(--spring-slow) var(--ease-spring-slow),
      celebrate-glow 1.2s ease-out;
  }
</style>
