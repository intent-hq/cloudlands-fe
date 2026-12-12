<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import { NodeViewWrapper } from 'svelte-tiptap';
  import type { NodeViewProps } from '@tiptap/core';
  import type { DiagramPrimitive } from '$shared/types/notes-primitives';
  import Fa from 'svelte-fa';
  import { faChevronDown } from '@fortawesome/free-solid-svg-icons';
  import { slide } from '$lib/motion';
  import { untrack } from 'svelte';
  import DiagramPresentation from '$lib/components/diagrams/DiagramPresentation.svelte';
  import DiagramRenderer from '$lib/components/diagrams/DiagramRenderer.svelte';
  import {
    diagramHeightCacheKey,
    estimateCustomDiagramHeight,
    formatCustomDiagramPrintSummary,
    getCachedDiagramHeight,
    getNoteDiagramController,
    recordDiagramHeight,
  } from '$lib/components/diagrams/note-diagram-admission';
  import AgentAvatar from '$features/agent/components/agent-avatar/AgentAvatar.svelte';
  import { getWorkspaceRouteContext } from '$lib/utils/workspace-route-context';

  import { openAgentTabRequested } from '$store/renderer/slices/app-layout/app-layout-slice';
  import {
    openWorkspaceFile,
    openWorkspaceNote,
  } from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
  import { store as appStore } from '$store/renderer/store';
  import { getNavigationContext } from '$lib/components/layout/panel-system/panel-context';
  import { m } from '$shared/paraglide/messages.js';

  const workspaceId = getWorkspaceRouteContext()?.workspaceId;

  // TipTap NodeViewProps
  let { node, selected, updateAttributes, editor }: NodeViewProps = $props();

  // Extract primitive data
  let primitive = $derived<DiagramPrimitive | null>(node.attrs.data);

  const admissionController = untrack(() => getNoteDiagramController(editor?.options?.element));
  let admitted = $state(!admissionController || admissionController.isAdmitAllActive());
  let settledForPrint = $state(false);
  let hostElement = $state<HTMLElement>();
  let contentHostElement = $state<HTMLDivElement>();

  function admitNow() {
    if (admitted) return;
    if (admissionController && hostElement) {
      admissionController.admitNow(hostElement);
    }
    admitted = true;
  }

  $effect(() => {
    const target = hostElement;
    if (!admissionController || admitted || !target) return;
    return admissionController.register({
      element: target,
      admit: () => {
        admitted = true;
      },
    });
  });

  // Expanded state
  let expanded = $state(true);
  const instanceId = $props.id();
  const disclosureId = `diagram-disclosure-${instanceId}`;
  const regionId = `diagram-region-${instanceId}`;

  function toggleExpanded() {
    expanded = !expanded;
    if (expanded && !admitted) {
      admitNow();
    }
  }

  // Handle diagram updates
  function handleDiagramUpdate(updates: Partial<DiagramPrimitive>) {
    if (!primitive || !updateAttributes) return;

    updateAttributes({
      data: {
        ...primitive,
        ...updates,
      },
    });
  }

  function toSentenceCase(str: string) {
    return str.charAt(0).toUpperCase() + str.slice(1);
  }
  // Display name
  let displayName = $derived(
    toSentenceCase(
      primitive?.label ||
        m.notes_diagramBlock_grammarDiagram_label({ grammar: primitive?.grammar ?? '' }),
    ),
  );

  let heightCacheKey = $derived(
    primitive ? diagramHeightCacheKey('custom', primitive.id || displayName) : '',
  );
  let estimatedHeight = $derived(
    primitive
      ? (getCachedDiagramHeight(heightCacheKey) ?? estimateCustomDiagramHeight(primitive))
      : 200,
  );

  let printSummary = $derived(formatCustomDiagramPrintSummary(primitive));

  $effect(() => {
    const presentation = hostElement;
    const container = contentHostElement;
    const key = heightCacheKey;
    if (!admitted || !expanded || !presentation || !container || !key) return;
    let recorded = false;
    const record = () => {
      if (recorded) return;
      if (presentation.dataset.diagramPresentationSettled !== 'true') return;
      const renderer = container.querySelector<HTMLElement>('[data-diagram-settled="true"]');
      if (!renderer) return;
      settledForPrint = true;
      const height = renderer.getBoundingClientRect().height;
      if (height > 0) {
        recorded = true;
        recordDiagramHeight(key, height);
        observer.disconnect();
      }
    };
    const observer = new MutationObserver(record);
    observer.observe(presentation, {
      attributes: true,
      attributeFilter: ['data-diagram-presentation-settled'],
    });
    record();
    return () => observer.disconnect();
  });

  // Handle binding clicks - dispatch nav action directly
  function handleBindingClick(e: MouseEvent, binding: { type: string; target: string }) {
    const openInAdjacentPanel = e.metaKey || e.ctrlKey;
    const panelElement = (e.target as HTMLElement)?.closest('[data-panel-id]');
    const sourcePanelId = panelElement?.getAttribute('data-panel-id') ?? undefined;
    const wsId = workspaceId;
    if (!wsId) return;
    const { type, target } = binding;
    if (type === 'file' && target) {
      appStore.dispatch(
        openWorkspaceFile(wsId, target, {
          openInAdjacentPanel,
          sourcePanelId,
          preferDiffIfChanged: true,
        }),
      );
    } else if (type === 'note' && target) {
      appStore.dispatch(openWorkspaceNote(wsId, target, { openInAdjacentPanel, sourcePanelId }));
    }
  }
</script>

<NodeViewWrapper>
  {#if primitive}
    {@const linkedAgentId = primitive.createdByAgentId}
    <DiagramPresentation
      kind="custom"
      selected={Boolean(selected)}
      fileName={displayName}
      deferred={!admitted}
      bind:rootElement={hostElement}
    >
      {#snippet header()}
        <div class="flex min-w-0 items-center gap-2">
          {#if linkedAgentId}
            <!-- Show agent avatar that opens the agent panel -->
            <Button
              type="button"
              variant="ghost"
              class="flex-none hover:opacity-80 transition-opacity cursor-pointer"
              onclick={(event) => {
                const agentWsId = workspaceId;
                if (agentWsId) {
                  appStore.dispatch(
                    openAgentTabRequested(agentWsId, {
                      agentId: linkedAgentId,
                      ...getNavigationContext(event),
                    }),
                  );
                }
              }}
              title={m.notes_diagramBlock_viewAgent_tooltip()}
            >
              <AgentAvatar agentId={linkedAgentId} variant="compact" />
            </Button>
          {/if}
          <Button
            type="button"
            variant="ghost"
            class="flex items-center gap-1.5 text-subtle transition-colors flex-1 min-w-0 cursor-pointer"
            onclick={toggleExpanded}
            id={disclosureId}
            aria-expanded={expanded}
            aria-controls={regionId}
          >
            <Fa
              icon={faChevronDown}
              size="sm"
              class="flex-none text-ghost transition-transform {expanded ? '' : 'rotate-90'}"
            />
            <span class="text-sm truncate">{displayName}</span>
            {#if primitive.states && primitive.states.length > 0}
              <span class="text-xs text-subtle">
                {m.notes_diagramBlock_stateCount_label({ count: primitive.states.length })}
              </span>
            {/if}
          </Button>
        </div>
      {/snippet}

      <!-- Expanded content -->
      <div
        id={regionId}
        role="region"
        aria-labelledby={disclosureId}
        aria-hidden={!expanded}
        bind:this={contentHostElement}
      >
        {#if expanded}
          <div transition:slide={{ axis: 'y', tier: 'moderate' }}>
            {#if admitted}
              <DiagramRenderer
                diagram={primitive}
                onUpdate={handleDiagramUpdate}
                editable={false}
                onBindingClick={handleBindingClick}
              />
            {:else}
              <div
                class="diagram-deferred-placeholder"
                data-diagram-deferred="true"
                aria-busy="true"
                style:min-height="{estimatedHeight}px"
              ></div>
            {/if}
            {#if !admitted || !settledForPrint}
              <div class="diagram-print-fallback" data-diagram-print-fallback="true">
                <div class="diagram-print-fallback-title">{displayName}</div>
                {#if printSummary.nodes.length > 0}
                  <div class="diagram-print-fallback-nodes">{printSummary.nodes.join(' · ')}</div>
                {/if}
                {#if printSummary.groups.length > 0}
                  <ul class="diagram-print-fallback-list">
                    {#each printSummary.groups as groupLine}
                      <li>{groupLine}</li>
                    {/each}
                  </ul>
                {/if}
                {#if printSummary.edges.length > 0}
                  <ul class="diagram-print-fallback-list">
                    {#each printSummary.edges as edgeLine}
                      <li>{edgeLine}</li>
                    {/each}
                  </ul>
                {/if}
                {#if printSummary.states.length > 0}
                  <ul class="diagram-print-fallback-list">
                    {#each printSummary.states as stateLine}
                      <li>{stateLine}</li>
                    {/each}
                  </ul>
                {/if}
              </div>
            {/if}
          </div>
        {/if}
      </div>
    </DiagramPresentation>
  {:else}
    <DiagramPresentation kind="custom" selected={Boolean(selected)} exportable={false}>
      <div class="text-sm text-subtle">{m.notes_diagramBlock_invalid_error()}</div>
    </DiagramPresentation>
  {/if}
</NodeViewWrapper>

<style>
  .diagram-deferred-placeholder {
    width: 100%;
    border-radius: var(--radius-medium);
    background: hsl(var(--muted) / 0.18);
  }

  .diagram-print-fallback {
    display: none;
  }

  @media print {
    .diagram-deferred-placeholder {
      display: none;
    }

    .diagram-print-fallback {
      display: block;
      padding: var(--space-3);
      border: 1px solid hsl(var(--border));
      border-radius: var(--radius-medium);
      font-family: var(--font-ui);
      font-size: 0.75rem;
      line-height: 1.5;
    }

    .diagram-print-fallback-title {
      font-weight: 600;
    }

    .diagram-print-fallback-nodes {
      margin-top: var(--space-1);
    }

    .diagram-print-fallback-list {
      margin: var(--space-1) 0 0;
      padding-left: var(--space-4);
    }
  }
</style>
