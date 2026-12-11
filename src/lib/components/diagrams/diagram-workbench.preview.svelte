<script lang="ts" module>
  import { definePreview } from '$lib/component-catalog/preview-definition';
  import { m } from '$shared/paraglide/messages.js';
  import {
    DIAGRAM_WORKBENCH_CASE_GROUPS,
    DIAGRAM_WORKBENCH_CASES,
    type DiagramWorkbenchCase,
    type DiagramWorkbenchCaseId,
  } from './diagram-workbench.preview-fixtures';

  export interface DiagramWorkbenchPreviewProps {
    caseId: DiagramWorkbenchCaseId;
    fixture: DiagramWorkbenchCase;
  }

  /**
   * Opt-in `?cases=target` mounts only the requested state's case. The default page
   * mounts every case and waits for all of them, whose serial Mermaid renders exceed
   * a loaded runner's readiness budget for specs that need one custom case
   * (intent-hq/intent#8188).
   *
   * A component-fit capture (`fit=component`: sandbox:shot, sandbox:probe and the
   * preview load check) names one state and never scrolls, so it is scoped the same
   * way. Waiting there for every other case took the load check past this preview's
   * readiness budget on a shared CI runner and ejected unrelated merge queue entries.
   */
  export const DIAGRAM_WORKBENCH_TARGET_SCOPE_PARAM = 'cases';
  export const DIAGRAM_WORKBENCH_TARGET_SCOPE_VALUE = 'target';

  function mountsTargetCaseOnly(params: URLSearchParams): boolean {
    return (
      params.get(DIAGRAM_WORKBENCH_TARGET_SCOPE_PARAM) === DIAGRAM_WORKBENCH_TARGET_SCOPE_VALUE ||
      params.get('fit') === 'component'
    );
  }

  function countCases(ids: readonly DiagramWorkbenchCaseId[]) {
    return {
      cases: ids.length,
      mermaid: ids.filter((id) => DIAGRAM_WORKBENCH_CASES[id].kind === 'mermaid').length,
      custom: ids.filter((id) => DIAGRAM_WORKBENCH_CASES[id].kind === 'custom').length,
    };
  }

  const allCaseCounts = countCases(
    Object.keys(DIAGRAM_WORKBENCH_CASES) as DiagramWorkbenchCaseId[],
  );

  export const preview = definePreview<DiagramWorkbenchPreviewProps>({
    id: 'diagram-workbench',
    get title() {
      return m.sandbox_diagramWorkbench_title();
    },
    defaultState: 'mermaid-flow',
    captureReadiness: {
      selector: '[data-diagram-workbench-ready="true"]',
      count: 1,
      generationAttribute: 'data-diagram-workbench-generation',
      readinessTimeoutMs: 45_000,
    },
    states: Object.fromEntries(
      Object.entries(DIAGRAM_WORKBENCH_CASES).map(([name, fixture]) => [
        name,
        { props: { caseId: name as DiagramWorkbenchCaseId, fixture } },
      ]),
    ),
  });
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import MermaidRenderer from '$lib/components/markdown/MermaidRenderer.svelte';
  import DiagramRenderer from './DiagramRenderer.svelte';

  let { caseId, fixture }: DiagramWorkbenchPreviewProps = $props();
  let workbenchElement = $state<HTMLElement>();
  let allCasesReady = $state(false);
  let readinessGeneration = $state(0);
  let bindingTargets = $state<Partial<Record<DiagramWorkbenchCaseId, string>>>({});
  const targetOnly =
    typeof window !== 'undefined' &&
    mountsTargetCaseOnly(new URLSearchParams(window.location.search));
  const visibleGroups = $derived(
    targetOnly
      ? DIAGRAM_WORKBENCH_CASE_GROUPS.filter((group) =>
          (group.caseIds as readonly DiagramWorkbenchCaseId[]).includes(caseId),
        ).map((group) => ({ ...group, caseIds: [caseId] }))
      : DIAGRAM_WORKBENCH_CASE_GROUPS,
  );
  const expectedCounts = $derived(targetOnly ? countCases([caseId]) : allCaseCounts);

  function groupTitle(groupId: (typeof DIAGRAM_WORKBENCH_CASE_GROUPS)[number]['id']): string {
    if (groupId === 'mermaid') return m.sandbox_diagramWorkbench_mermaidCases_title();
    if (groupId === 'custom') return m.sandbox_diagramWorkbench_customCases_title();
    if (groupId === 'stress') return m.sandbox_diagramWorkbench_stressCases_title();
    if (groupId === 'interaction') return m.sandbox_diagramWorkbench_interactionCases_title();
    return m.sandbox_diagramWorkbench_statusCases_title();
  }

  onMount(() => {
    if (!workbenchElement) return;
    let scrolledToTarget = false;

    const markReady = () => {
      if (!workbenchElement) return;
      const cases = workbenchElement.querySelectorAll('[data-diagram-case]');
      const mermaidRenderers = [
        ...workbenchElement.querySelectorAll<HTMLElement>('.mermaid-renderer'),
      ];
      const mermaidReady = mermaidRenderers.every((renderer) => {
        const generation = renderer.dataset.renderGeneration;
        const svg = renderer.querySelector<SVGSVGElement>('.mermaid-svg svg');
        return (
          renderer.dataset.renderSettled === 'true' &&
          (Boolean(renderer.querySelector('.mermaid-error, .mermaid-empty')) ||
            (svg?.dataset.layoutSettled === 'true' && svg.dataset.layoutGeneration === generation))
        );
      });
      const customRenderers = [
        ...workbenchElement.querySelectorAll<HTMLElement>('.diagram-renderer'),
      ];
      const customReady = customRenderers.every(
        (renderer) => renderer.dataset.diagramSettled === 'true',
      );
      const ready = !(
        cases.length !== expectedCounts.cases ||
        mermaidRenderers.length !== expectedCounts.mermaid ||
        customRenderers.length !== expectedCounts.custom ||
        !mermaidReady ||
        !customReady
      );
      if (ready === allCasesReady) return;
      allCasesReady = ready;
      if (ready) {
        readinessGeneration += 1;
        if (!scrolledToTarget) {
          scrolledToTarget = true;
          requestAnimationFrame(() => {
            workbenchElement
              ?.querySelector<HTMLElement>(`#${CSS.escape(caseId)}`)
              ?.scrollIntoView({ block: 'start' });
          });
        }
      }
    };

    const observer = new MutationObserver(markReady);
    observer.observe(workbenchElement, {
      attributes: true,
      attributeFilter: [
        'data-render-generation',
        'data-render-settled',
        'data-layout-generation',
        'data-layout-settled',
        'data-diagram-settled',
      ],
      childList: true,
      subtree: true,
    });
    markReady();
    return () => observer.disconnect();
  });
</script>

{#snippet diagram(id: DiagramWorkbenchCaseId, target: DiagramWorkbenchCase)}
  {#if target.kind === 'mermaid'}
    <MermaidRenderer code={target.source} />
  {:else if target.kind === 'custom'}
    <DiagramRenderer
      diagram={target.diagram}
      viewResetKey={caseId}
      onBindingClick={(_event, binding) =>
        (bindingTargets[id] = `${binding.type}: ${binding.target}`)}
    />
  {:else}
    <div
      class="loading-state"
      role="status"
      aria-label={m.sandbox_diagramWorkbench_loading_ariaLabel()}
    >
      <p>{m.sandbox_diagramWorkbench_loading_label()}</p>
    </div>
  {/if}
{/snippet}

<article
  class="diagram-workbench"
  data-diagram-workbench
  data-target-case={caseId}
  data-target-kind={fixture.kind}
  data-diagram-workbench-ready={allCasesReady ? 'true' : 'false'}
  data-diagram-workbench-generation={readinessGeneration}
  data-diagram-workbench-scope={targetOnly ? DIAGRAM_WORKBENCH_TARGET_SCOPE_VALUE : undefined}
  bind:this={workbenchElement}
>
  <header class="page-header">
    <h1>{m.sandbox_diagramWorkbench_title()}</h1>
    <p>{m.sandbox_diagramWorkbench_description()}</p>
  </header>

  {#each visibleGroups as group (group.id)}
    <section class="case-group" aria-labelledby={`diagram-group-${group.id}`}>
      <header class="group-header">
        <h2 id={`diagram-group-${group.id}`}>{groupTitle(group.id)}</h2>
      </header>

      {#each group.caseIds as id (id)}
        {@const target = DIAGRAM_WORKBENCH_CASES[id]}
        <section
          {id}
          class="diagram-case"
          class:is-targeted={id === caseId}
          data-diagram-case={id}
          data-diagram-kind={target.kind}
          data-targeted={id === caseId ? 'true' : 'false'}
        >
          <header class="case-header">
            <h3>{target.title}</h3>
            <p>{target.description}</p>
            {#if 'visualContract' in target && target.visualContract}
              <p class="visual-contract" data-visual-contract>{target.visualContract}</p>
            {/if}
          </header>
          <div
            class="diagram-stage"
            data-diagram-case-stage={id}
            aria-label={m.sandbox_diagramWorkbench_stage_ariaLabel()}
          >
            {@render diagram(id, target)}
          </div>
          {#if bindingTargets[id]}
            <output class="binding-output" data-binding-target>{bindingTargets[id]}</output>
          {/if}
        </section>
      {/each}
    </section>
  {/each}
</article>

<style>
  .diagram-workbench {
    display: grid;
    width: 100%;
    min-width: 0;
    gap: clamp(3.75rem, 8vw, 5.5rem);
  }
  .page-header {
    display: grid;
    gap: 0.75rem;
    max-width: 50rem;
    padding-bottom: 0.5rem;
  }
  .page-header h1 {
    font-family:
      'Source Serif 4 Variable', 'Source Serif 4', 'Source Serif Pro', 'Iowan Old Style',
      'Palatino Linotype', Palatino, Georgia, serif;
    font-optical-sizing: auto;
    font-size: clamp(2rem, 5vw, 3rem);
    font-weight: 560;
    line-height: 1.08;
    letter-spacing: -0.03em;
  }
  .page-header p,
  .case-header p {
    color: hsl(var(--muted-foreground));
    font-family:
      'Source Serif 4 Variable', 'Source Serif 4', 'Source Serif Pro', 'Iowan Old Style',
      'Palatino Linotype', Palatino, Georgia, serif;
    font-optical-sizing: auto;
    line-height: 1.6;
  }
  .page-header p {
    font-size: clamp(var(--text-body-size), 2vw, 1.125rem);
  }
  .case-group {
    display: grid;
    min-width: 0;
  }
  .group-header {
    margin-bottom: 0.5rem;
    border-bottom: 1px solid hsl(var(--border) / 0.72);
    padding-bottom: 0.875rem;
  }
  .group-header h2 {
    color: hsl(var(--muted-foreground));
    font-family:
      'Source Serif 4 Variable', 'Source Serif 4', 'Source Serif Pro', 'Iowan Old Style',
      'Palatino Linotype', Palatino, Georgia, serif;
    font-optical-sizing: auto;
    font-size: clamp(1.2rem, 2.5vw, 1.45rem);
    font-weight: 560;
    line-height: 1.2;
    letter-spacing: -0.015em;
  }
  .diagram-case {
    display: grid;
    contain: layout;
    min-width: 0;
    scroll-margin-top: 1rem;
    gap: 1.25rem;
    border-bottom: 1px solid hsl(var(--border) / 0.48);
    padding: 2rem 0 2.75rem;
  }
  .diagram-case.is-targeted {
    background: var(--diagram-host-surface);
    padding-left: clamp(0.75rem, 2vw, 1.25rem);
  }
  .case-header {
    display: grid;
    gap: 0.375rem;
    max-width: 48rem;
  }
  .case-header h3 {
    font-family:
      'Source Serif 4 Variable', 'Source Serif 4', 'Source Serif Pro', 'Iowan Old Style',
      'Palatino Linotype', Palatino, Georgia, serif;
    font-optical-sizing: auto;
    font-size: clamp(1.1rem, 2vw, 1.3rem);
    font-weight: 580;
    line-height: 1.22;
    letter-spacing: -0.012em;
  }
  .case-header p {
    font-size: var(--text-body-size);
  }
  .case-header .visual-contract {
    border-left: 2px solid hsl(var(--border));
    padding-left: 0.75rem;
    font-size: var(--text-caption-size);
  }
  .diagram-stage {
    box-sizing: border-box;
    width: 100%;
    min-width: 0;
    overflow-x: auto;
    border-radius: var(--radius-medium);
    background: transparent;
    padding: clamp(0.75rem, 2vw, 1.25rem);
  }
  .loading-state {
    display: flex;
    min-height: 5.5rem;
    align-items: center;
    justify-content: center;
    color: hsl(var(--muted-foreground));
    font-family: var(--font-ui);
    font-size: var(--text-body-size);
    text-align: center;
  }
  .loading-state p {
    margin: 0;
  }
  .binding-output {
    border: 1px solid hsl(var(--border));
    border-radius: var(--radius-small);
    background: hsl(var(--muted) / 0.28);
    padding: 0.5rem 0.75rem;
    color: hsl(var(--muted-foreground));
    font-family: var(--font-ui);
    font-size: var(--text-caption-size);
    line-height: 1.45;
    overflow-wrap: anywhere;
  }
  @media (max-width: 30rem) {
    .diagram-case.is-targeted {
      padding-left: 0.625rem;
    }
    .diagram-stage {
      padding-inline: 0.625rem;
    }
  }
</style>
