<script lang="ts">
  import { onDestroy } from 'svelte';
  import MagnifyingGlassIcon from 'phosphor-svelte/lib/MagnifyingGlassIcon';
  import CheckIcon from 'phosphor-svelte/lib/CheckIcon';
  import AgentAvatar from '$features/agent/components/agent-avatar/AgentAvatar.svelte';
  import { scrollFade } from '$lib/actions/scroll-fade';
  import { Skeleton } from '$lib/components/ui/skeleton';
  import { formatInteger } from '$lib/i18n/format';
  import { crispOut, springIn } from '$lib/motion';
  import { cn } from '$lib/utils';
  import { prefersReducedMotion } from '$lib/utils/reduced-motion';
  import { m } from '$shared/paraglide/messages.js';
  import { ChangeStage } from '$features/file-tracking/types';
  import { selectGitRead } from '$store/renderer/slices/git/git-selectors';
  import { gitReadRequested, releaseGitRead } from '$store/renderer/slices/git/git-slice';
  import { selectCodeFontFamilyCSS } from '$store/renderer/slices/user-preferences/user-preferences-selectors';
  import { selectWorkspaceById } from '$store/renderer/slices/workspace/workspace-selectors';
  import { store as appStore } from '$store/renderer/store';
  import {
    buildTypingScene,
    computeTypingFrame,
    resolvePreviewElapsedMs,
    type RenderedCodeLine,
    type SyntaxToken,
  } from '../utils/typing-script';

  interface Props {
    workspaceId: string;
    filePath: string;
    /** Bumps whenever a new edit lands or user clicks Replay. */
    animationKey: string | number;
    active?: boolean;
    lineWrapping?: boolean;
    agentId?: string;
    agentName?: string;
    oldContent?: string;
    newContent?: string;
    oldSnippet?: string;
    newSnippet?: string;
    /** True while an in-flight tool call has not yet completed or been confirmed on disk. */
    isPending?: boolean;
    /** Speed multiplier (>1 speeds up typing when rapid bursts are queued). */
    speedMultiplier?: number;
    /** Optional deterministic phase for catalog previews (bypasses rAF loop). */
    previewPhase?: 'finding' | 'deleting' | 'typing' | 'done';
    /** Called when an edit finishes playing all typing phases. */
    onComplete?: () => void;
  }

  let {
    workspaceId,
    filePath,
    animationKey,
    active = true,
    lineWrapping = false,
    agentId = undefined,
    agentName = undefined,
    oldContent = undefined,
    newContent = undefined,
    oldSnippet = undefined,
    newSnippet = undefined,
    isPending = false,
    speedMultiplier = 1,
    previewPhase = undefined,
    onComplete = undefined,
  }: Props = $props();

  const codeFontFamilyCSS = selectCodeFontFamilyCSS();
  const readConsumerId = `live-typer:${crypto.randomUUID()}`;
  // svelte-ignore state_referenced_locally
  const read$ = selectGitRead(workspaceId, readConsumerId);
  // svelte-ignore state_referenced_locally
  const workspace$ = selectWorkspaceById(workspaceId);

  const hasDirectContent = $derived(oldContent !== undefined || newContent !== undefined);
  const hasDirectSnippets = $derived(
    (oldSnippet !== undefined && oldSnippet.length > 0) ||
      (newSnippet !== undefined && newSnippet.length > 0),
  );

  // Fetch live working-tree diff from daemon when full content wasn't supplied inline.
  $effect(() => {
    const wsId = workspaceId;
    const path = filePath;
    const key = animationKey;
    void key;
    if (!active || !wsId || !path || hasDirectContent || previewPhase !== undefined) return;

    const requestId = crypto.randomUUID();
    const workspacePath = $workspace$?.worktreePath || $workspace$?.repositoryPath || '';
    appStore.dispatch(
      gitReadRequested(wsId, readConsumerId, requestId, {
        kind: 'trackedDiff',
        filePath: path,
        workspacePath,
        stage: ChangeStage.Unstaged,
        useProvidedContent: false,
        forceRefresh: true,
        allowHeadReads: true,
      }),
    );
    return () => appStore.dispatch(releaseGitRead(wsId, readConsumerId, requestId));
  });

  const fetchedResult = $derived(
    $read$?.result?.kind === 'trackedDiff' ? $read$.result : undefined,
  );
  const isLoadingDiff = $derived(
    !hasDirectContent &&
      !hasDirectSnippets &&
      previewPhase === undefined &&
      ($read$?.loading ?? false),
  );

  const resolvedOldContent = $derived(hasDirectContent ? oldContent : fetchedResult?.oldContent);
  const resolvedNewContent = $derived(hasDirectContent ? newContent : fetchedResult?.newContent);

  const scene = $derived(
    buildTypingScene({
      filePath,
      oldContent: resolvedOldContent,
      newContent: resolvedNewContent,
      oldSnippet,
      newSnippet,
      speedMultiplier,
    }),
  );

  let elapsedMs = $state(0);
  let viewportEl = $state<HTMLDivElement | null>(null);
  let lastAutoScrolledLine = -1;

  // Drive smooth 60fps animation whenever animationKey or scene changes.
  $effect(() => {
    const currentScene = scene;
    const key = animationKey;
    const mode = previewPhase;
    void key;

    if (mode !== undefined) {
      elapsedMs = resolvePreviewElapsedMs(currentScene, mode);
      return;
    }

    if (!active) return;

    if (prefersReducedMotion() || currentScene.totalDurationMs <= 0) {
      elapsedMs = currentScene.totalDurationMs + 1;
      onComplete?.();
      return;
    }

    elapsedMs = 0;
    lastAutoScrolledLine = -1;
    let rafId = 0;
    let startTime = 0;
    let completed = false;

    const step = (now: number) => {
      if (startTime === 0) startTime = now;
      const next = now - startTime;
      elapsedMs = next;
      if (next >= currentScene.totalDurationMs) {
        elapsedMs = currentScene.totalDurationMs + 1;
        if (!completed) {
          completed = true;
          onComplete?.();
        }
        return;
      }
      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  });

  const frame = $derived(computeTypingFrame(scene, elapsedMs));

  // Keep the active finding/typing line smoothly scrolled inside the viewport.
  $effect(() => {
    const targetIdx = frame.activeLineIndex;
    const currentPhase = frame.phase;
    if (previewPhase !== undefined || !viewportEl || currentPhase === 'done') return;
    if (targetIdx === lastAutoScrolledLine) return;
    lastAutoScrolledLine = targetIdx;
    const targetEl = viewportEl.querySelector<HTMLElement>('[data-live-active-line="true"]');
    if (targetEl) {
      targetEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  });

  const actorLabel = $derived(agentName || agentId || m.liveEdits_actor_external_label());

  function tokenClass(kind: SyntaxToken['kind']): string {
    switch (kind) {
      case 'keyword':
        return 'live-tok-keyword';
      case 'string':
        return 'live-tok-string';
      case 'comment':
        return 'live-tok-comment';
      case 'number':
        return 'live-tok-number';
      case 'type':
        return 'live-tok-type';
      case 'function':
        return 'live-tok-function';
      case 'punctuation':
        return 'live-tok-punct';
      default:
        return 'text-foreground';
    }
  }

  function splitFindMatchSegments(line: RenderedCodeLine): {
    before: string;
    match: string;
    after: string;
  } | null {
    if (
      line.findMatchStart === undefined ||
      line.findMatchEnd === undefined ||
      line.findMatchEnd <= line.findMatchStart
    ) {
      return null;
    }
    return {
      before: line.text.slice(0, line.findMatchStart),
      match: line.text.slice(line.findMatchStart, line.findMatchEnd),
      after: line.text.slice(line.findMatchEnd),
    };
  }

  onDestroy(() => {
    viewportEl = null;
  });
</script>

<div
  class="live-typer-root relative flex h-full w-full flex-col overflow-hidden bg-background"
  data-live-code-typer
  data-phase={frame.phase}
>
  <!-- Floating interactive Find bar while searching/locking onto old_string -->
  {#if frame.findVisible}
    <div
      class="live-find-bar absolute top-3 right-4 z-10 flex max-w-[min(26rem,calc(100%-2rem))] items-center gap-2 rounded-(--radius-medium) border border-border bg-popover px-3 py-1.5 shadow-(--elevation-overlay)"
      in:springIn={{ tier: 'fast' }}
      out:crispOut={{ tier: 'fast' }}
      role="status"
      aria-live="polite"
      data-live-find-bar
      data-locked={frame.findMatchLocked ? 'true' : 'false'}
    >
      <span
        class={cn(
          'shrink-0',
          frame.findMatchLocked ? 'text-warning-ink' : 'live-find-spinner text-muted-foreground',
        )}
        aria-hidden="true"
      >
        <MagnifyingGlassIcon size={14} weight="bold" />
      </span>

      {#if agentId}
        <AgentAvatar {agentId} variant="compact" class="shrink-0" />
      {/if}

      <span
        class="min-w-0 flex-1 truncate type-code text-foreground"
        style:font-family={$codeFontFamilyCSS}
      >
        <span>{frame.findTypedQuery}</span>{#if !frame.findMatchLocked}<span
            class="live-find-caret"
            aria-hidden="true"
          ></span>{/if}
      </span>

      <span
        class={cn(
          'shrink-0 rounded-full px-1.5 type-caption font-medium tabular-nums',
          frame.findMatchLocked
            ? 'bg-warning/20 text-warning-ink'
            : 'bg-muted text-muted-foreground',
        )}
        data-live-find-status
      >
        {#if frame.findMatchLocked}
          {m.liveEdits_find_matchCount_label({
            current: formatInteger(frame.findMatchIndex),
            total: formatInteger(frame.findMatchTotal),
          })}
        {:else}
          {m.liveEdits_find_searching_label()}
        {/if}
      </span>
    </div>
  {/if}

  <!-- Code canvas -->
  <div
    bind:this={viewportEl}
    class="min-h-0 flex-1 overflow-auto py-3"
    use:scrollFade={{ enabled: active }}
    data-live-code-viewport
  >
    {#if isLoadingDiff}
      <div class="flex flex-col gap-2 px-4 py-2">
        <Skeleton class="h-4 w-3/4 rounded" />
        <Skeleton class="h-4 w-1/2 rounded" />
        <Skeleton class="h-4 w-5/6 rounded" />
        <Skeleton class="h-4 w-2/3 rounded" />
      </div>
    {:else if frame.lines.length === 0}
      <div
        class="flex h-full items-center justify-center px-6 text-center type-caption text-muted-foreground"
      >
        {m.liveEdits_typer_noPreview_label()}
      </div>
    {:else}
      <div
        class={cn(
          'live-code-lines w-full type-code',
          lineWrapping ? 'whitespace-pre-wrap break-all' : 'whitespace-pre',
        )}
        style:font-family={$codeFontFamilyCSS}
      >
        {#each frame.lines as line, index (line.id)}
          {#if line.kind === 'fold'}
            <div
              class="flex items-center gap-3 border-y border-border bg-muted/40 px-4 py-1 type-caption text-muted-foreground select-none"
            >
              <span class="w-9 text-right opacity-50" aria-hidden="true">···</span>
              <span>
                {line.hiddenLines === 1
                  ? m.liveEdits_typer_folded_one({ count: formatInteger(line.hiddenLines ?? 0) })
                  : m.liveEdits_typer_folded_many({ count: formatInteger(line.hiddenLines ?? 0) })}
              </span>
            </div>
          {:else}
            {@const isActive = index === frame.activeLineIndex && frame.phase !== 'done'}
            {@const matchSegs = line.kind === 'find-match' ? splitFindMatchSegments(line) : null}
            <div
              class={cn(
                'live-code-row relative flex min-h-6 items-baseline px-4 transition-colors duration-spring-fast ease-spring-fast',
                line.isScanTarget && 'live-code-row--scan',
                line.kind === 'find-match' && 'live-code-row--find-match',
                line.kind === 'deleting' && 'live-code-row--deleting',
                line.kind === 'typing-active' && 'live-code-row--typing',
                line.kind === 'added' && 'live-code-row--added',
              )}
              data-live-code-row={line.kind}
              data-live-active-line={isActive ? 'true' : undefined}
            >
              <!-- Line number gutter -->
              <span
                class="mr-3 w-9 shrink-0 text-right text-muted-foreground tabular-nums select-none"
                aria-hidden="true"
              >
                {line.lineNumber ?? ''}
              </span>

              <!-- Change/find gutter glyph -->
              <span
                class={cn(
                  'mr-2.5 w-3 shrink-0 text-center font-medium select-none',
                  line.kind === 'find-match' && 'text-warning-ink',
                  line.kind === 'deleting' && 'text-danger',
                  (line.kind === 'typing-active' || line.kind === 'added') && 'text-success',
                )}
                aria-hidden="true"
              >
                {#if line.kind === 'deleting'}
                  −
                {:else if line.kind === 'typing-active' || line.kind === 'added'}
                  +
                {:else if line.kind === 'find-match'}
                  ›
                {/if}
              </span>

              <!-- Syntax-tinted code text + live agent caret -->
              <span class="min-w-0 flex-1">
                {#if matchSegs}
                  <span class="text-foreground">{matchSegs.before}</span><mark
                    class="live-find-highlight rounded-xs px-0.5 text-foreground"
                    >{matchSegs.match}</mark
                  ><span class="text-foreground">{matchSegs.after}</span>
                {:else}
                  {#each line.tokens as tok, tokIdx (tokIdx)}
                    <span
                      class={cn(
                        tokenClass(tok.kind),
                        tok.fresh && 'live-fresh-char',
                        line.kind === 'deleting' && 'line-through opacity-75',
                      )}>{tok.text}</span
                    >
                  {/each}
                {/if}

                {#if line.hasCursor}
                  <span
                    class="live-agent-caret inline-flex items-center align-baseline"
                    data-live-agent-caret
                  >
                    <span class="live-caret-bar" aria-hidden="true"></span>
                    <span
                      class="live-caret-tag pointer-events-none ml-2 inline-flex items-center gap-1 rounded-full bg-popover px-2 py-0.5 text-foreground shadow-(--elevation-raised) ring-1 ring-success/50 whitespace-nowrap type-caption font-medium align-middle"
                    >
                      {#if agentId}
                        <AgentAvatar {agentId} variant="compact" class="shrink-0" />
                      {/if}
                      <span class="max-w-36 truncate">{actorLabel}</span>
                    </span>
                  </span>
                {/if}
              </span>
            </div>
          {/if}
        {/each}
      </div>
    {/if}
  </div>

  <!-- Compact live phase telemetry footer -->
  <footer
    class="relative flex shrink-0 items-center justify-between gap-3 border-t border-border bg-card/40 px-4 py-1.5 type-caption text-muted-foreground tabular-nums"
    data-live-typer-footer
  >
    <!-- Live progress bar along the top edge of the footer -->
    <span
      class={cn(
        'pointer-events-none absolute top-0 left-0 h-0.5 transition-[width] duration-spring-fast ease-spring-fast',
        frame.phase === 'finding'
          ? 'bg-warning'
          : frame.phase === 'deleting'
            ? 'bg-danger'
            : 'bg-success',
      )}
      style:width={`${Math.round(frame.progress * 100)}%`}
      aria-hidden="true"
    ></span>

    <div class="flex min-w-0 items-center gap-2">
      {#if frame.phase === 'finding'}
        <span class="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true"></span>
        <span class="truncate text-foreground font-medium">
          {frame.findMatchLocked
            ? m.liveEdits_phase_matchFound_label({ line: formatInteger(frame.activeLineNumber) })
            : m.liveEdits_phase_finding_label()}
        </span>
      {:else if frame.phase === 'deleting'}
        <span class="size-1.5 shrink-0 rounded-full bg-danger" aria-hidden="true"></span>
        <span class="truncate text-foreground font-medium">
          {m.liveEdits_phase_replacing_label({ line: formatInteger(frame.activeLineNumber) })}
        </span>
      {:else if frame.phase === 'typing'}
        <span class="size-1.5 shrink-0 rounded-full bg-success" aria-hidden="true"></span>
        <span class="truncate text-foreground font-medium">
          {m.liveEdits_phase_typing_label({
            line: formatInteger(frame.activeLineNumber),
          })}
        </span>
        {#if frame.charsPerSecond > 0}
          <span class="text-muted-foreground">
            · {m.liveEdits_phase_speed_label({ rate: formatInteger(frame.charsPerSecond) })}
          </span>
        {/if}
      {:else if isPending}
        <span class="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true"></span>
        <span class="truncate text-muted-foreground">{m.liveEdits_phase_pending_label()}</span>
      {:else}
        <CheckIcon size={13} weight="bold" class="shrink-0 text-success" aria-hidden="true" />
        <span class="truncate text-muted-foreground">{m.liveEdits_phase_applied_label()}</span>
      {/if}
    </div>

    {#if frame.totalChars > 0}
      <span class="shrink-0">
        {m.liveEdits_phase_charsProgress_label({
          typed: formatInteger(frame.typedChars),
          total: formatInteger(frame.totalChars),
        })}
      </span>
    {/if}
  </footer>
</div>

<style>
  .live-code-row {
    line-height: 1.55;
  }

  .live-code-row--scan {
    background: hsl(var(--warning) / 0.08);
  }

  .live-code-row--find-match {
    background: hsl(var(--warning) / 0.16);
    box-shadow: inset 2px 0 0 hsl(var(--warning));
  }

  .live-code-row--deleting {
    background: hsl(var(--danger) / 0.15);
    box-shadow: inset 2px 0 0 hsl(var(--danger));
  }

  .live-code-row--typing {
    background: hsl(var(--success) / 0.14);
    box-shadow: inset 2px 0 0 hsl(var(--success));
  }

  .live-code-row--added {
    background: hsl(var(--success) / 0.07);
  }

  .live-find-highlight {
    background: hsl(var(--warning) / 0.34);
    box-shadow: 0 0 0 1px hsl(var(--warning) / 0.65);
  }

  .live-fresh-char {
    background: hsl(var(--success) / 0.24);
    border-radius: 2px;
  }

  .live-caret-bar {
    display: inline-block;
    width: 2px;
    height: 1.15em;
    vertical-align: -0.18em;
    border-radius: 1px;
    background: hsl(var(--success));
    box-shadow: 0 0 8px hsl(var(--success) / 0.75);
    animation: live-caret-pulse 750ms var(--spring-moderate-ease) infinite;
  }

  .live-find-caret {
    display: inline-block;
    width: 1.5px;
    height: 1em;
    margin-left: 1px;
    vertical-align: -0.12em;
    background: hsl(var(--warning));
    animation: live-caret-pulse 600ms var(--spring-fast-ease) infinite;
  }

  .live-find-spinner {
    animation: live-find-bob 650ms var(--spring-moderate-ease) infinite;
  }

  /* Semantic syntax tints derived strictly from theme tokens */
  .live-tok-keyword {
    color: hsl(var(--info));
    font-weight: 500;
  }

  .live-tok-string {
    color: hsl(var(--success));
  }

  .live-tok-comment {
    color: hsl(var(--muted-foreground));
    font-style: italic;
  }

  .live-tok-number {
    color: hsl(var(--warning-ink));
  }

  .live-tok-type {
    color: hsl(var(--info));
  }

  .live-tok-function {
    color: hsl(var(--foreground));
    font-weight: 500;
  }

  .live-tok-punct {
    color: hsl(var(--muted-foreground));
  }

  @keyframes live-caret-pulse {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.45;
    }
  }

  @keyframes live-find-bob {
    0%,
    100% {
      transform: translateX(0);
    }
    50% {
      transform: translateX(1.5px);
    }
  }

  @container style(--motion-reduced: 1) {
    .live-caret-bar,
    .live-find-caret,
    .live-find-spinner {
      animation: none;
    }
  }

  :global([data-reduce-motion]) .live-caret-bar,
  :global([data-reduce-motion]) .live-find-caret,
  :global([data-reduce-motion]) .live-find-spinner,
  :global([data-window-blurred]) .live-caret-bar,
  :global([data-window-blurred]) .live-find-caret,
  :global([data-window-blurred]) .live-find-spinner {
    animation: none;
  }
</style>
