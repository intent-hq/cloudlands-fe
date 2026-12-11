import { cleanup, render, within } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getLocale, overwriteGetLocale } from '$shared/paraglide/runtime.js';
import { DiagramPrimitiveSchema } from '$shared/types/notes-primitives';
import { computeLayout } from './layout-engine';
import {
  CUSTOM_WORKBENCH_CASES,
  DIAGRAM_WORKBENCH_CASE_GROUPS,
  DIAGRAM_WORKBENCH_CASE_IDS,
  DIAGRAM_WORKBENCH_CASES,
  DIAGRAM_WORKBENCH_CUSTOM_CASE_IDS,
  DIAGRAM_WORKBENCH_MERMAID_CASE_IDS,
  MERMAID_WORKBENCH_CASES,
} from './diagram-workbench.preview-fixtures';
import DiagramWorkbenchPreview, { preview } from './diagram-workbench.preview.svelte';

// Loading belongs to the workbench; isolate it from unrelated renderer lifecycles.
vi.mock('$lib/components/markdown/MermaidRenderer.svelte', async () => ({
  default: (await import('../workspace/initializer/__tests__/mocks/MockComponent.svelte')).default,
}));

vi.mock('./DiagramRenderer.svelte', async () => ({
  default: (await import('../workspace/initializer/__tests__/mocks/MockComponent.svelte')).default,
}));

const originalGetLocale = getLocale;

afterEach(() => {
  cleanup();
  overwriteGetLocale(originalGetLocale);
});

describe('diagram workbench case scope', () => {
  afterEach(() => window.history.replaceState({}, '', '/'));

  function mount(id: keyof typeof preview.states, search = '') {
    window.history.replaceState({}, '', `/sandbox/diagram-workbench${search}`);
    return render(DiagramWorkbenchPreview, { props: preview.states[id].props });
  }

  const mountedCases = (container: HTMLElement) =>
    [...container.querySelectorAll<HTMLElement>('[data-diagram-case]')].map(
      (element) => element.dataset.diagramCase,
    );

  it('mounts every case without a scope attribute by default', () => {
    const { container } = mount('custom-architecture', '?state=custom-architecture');
    const workbench = container.querySelector<HTMLElement>('[data-diagram-workbench]')!;

    expect(mountedCases(container)).toEqual(
      DIAGRAM_WORKBENCH_CASE_GROUPS.flatMap(({ caseIds }) => caseIds),
    );
    expect(workbench.hasAttribute('data-diagram-workbench-scope')).toBe(false);
  });

  it('mounts only the requested case under its own group with cases=target', () => {
    const { container } = mount('custom-architecture', '?state=custom-architecture&cases=target');
    const workbench = container.querySelector<HTMLElement>('[data-diagram-workbench]')!;
    const group = DIAGRAM_WORKBENCH_CASE_GROUPS.find(({ caseIds }) =>
      (caseIds as readonly string[]).includes('custom-architecture'),
    )!;

    expect(mountedCases(container)).toEqual(['custom-architecture']);
    expect(workbench.dataset.diagramWorkbenchScope).toBe('target');
    expect([...container.querySelectorAll('.case-group h2')].map((heading) => heading.id)).toEqual([
      `diagram-group-${group.id}`,
    ]);
  });

  // sandbox:shot, sandbox:probe and sandbox:previews always request fit=component.
  it('mounts only the requested case for a component-fit capture', () => {
    const { container } = mount('mermaid-flow', '?state=mermaid-flow&fit=component');
    const workbench = container.querySelector<HTMLElement>('[data-diagram-workbench]')!;

    expect(mountedCases(container)).toEqual(['mermaid-flow']);
    expect(workbench.dataset.diagramWorkbenchScope).toBe('target');
  });

  it('gates component-fit capture readiness on the requested case alone', async () => {
    const { container } = mount('mermaid-loading', '?state=mermaid-loading&fit=component');
    const workbench = container.querySelector<HTMLElement>('[data-diagram-workbench]')!;

    await vi.waitFor(() => expect(workbench.dataset.diagramWorkbenchReady).toBe('true'));
  });

  it('gates readiness on the requested case alone with cases=target', async () => {
    const scoped = mount('mermaid-loading', '?state=mermaid-loading&cases=target');
    const scopedWorkbench = scoped.container.querySelector<HTMLElement>(
      '[data-diagram-workbench]',
    )!;
    await vi.waitFor(() => expect(scopedWorkbench.dataset.diagramWorkbenchReady).toBe('true'));
    expect(scopedWorkbench.dataset.diagramWorkbenchGeneration).toBe('1');
    cleanup();

    // The default page still waits for every renderer, which the mocks never mount.
    const full = mount('mermaid-loading', '?state=mermaid-loading');
    const fullWorkbench = full.container.querySelector<HTMLElement>('[data-diagram-workbench]')!;
    await Promise.resolve();
    expect(fullWorkbench.dataset.diagramWorkbenchReady).toBe('false');
  });
});

describe('diagram workbench fixtures', () => {
  it('declares the exact all-case readiness contract and initialization budget', () => {
    expect(preview.captureReadiness).toEqual({
      selector: '[data-diagram-workbench-ready="true"]',
      count: 1,
      generationAttribute: 'data-diagram-workbench-generation',
      readinessTimeoutMs: 45_000,
    });
  });

  it('publishes stable IDs from one authoritative registry', () => {
    expect(DIAGRAM_WORKBENCH_CASE_IDS).toEqual(Object.keys(DIAGRAM_WORKBENCH_CASES));
    expect(DIAGRAM_WORKBENCH_MERMAID_CASE_IDS).toEqual(
      DIAGRAM_WORKBENCH_CASE_IDS.filter((id) => DIAGRAM_WORKBENCH_CASES[id].kind !== 'custom'),
    );
    expect(DIAGRAM_WORKBENCH_CUSTOM_CASE_IDS).toEqual(
      DIAGRAM_WORKBENCH_CASE_IDS.filter((id) => DIAGRAM_WORKBENCH_CASES[id].kind === 'custom'),
    );
    expect(DIAGRAM_WORKBENCH_CASE_IDS).toEqual(
      expect.arrayContaining([
        'mermaid-nested-routing',
        'mermaid-minimal-sequence',
        'mermaid-state-recovery',
        'mermaid-minimal-state',
        'mermaid-minimal-class',
        'mermaid-minimal-entity-relationship',
        'custom-service-boundaries',
        'custom-delivery-walkthrough',
      ]),
    );
  });

  it('groups every case once in stable single-page order', () => {
    const groupedCases = DIAGRAM_WORKBENCH_CASE_GROUPS.flatMap(({ caseIds }) => caseIds);

    expect(DIAGRAM_WORKBENCH_CASE_GROUPS.map(({ id }) => id)).toEqual([
      'mermaid',
      'stress',
      'custom',
      'interaction',
      'status',
    ]);
    expect(groupedCases).toHaveLength(DIAGRAM_WORKBENCH_CASE_IDS.length);
    expect(new Set(groupedCases).size).toBe(DIAGRAM_WORKBENCH_CASE_IDS.length);
    expect(groupedCases.sort()).toEqual(Object.keys(DIAGRAM_WORKBENCH_CASES).sort());
  });

  it('keeps representative Mermaid grammars and stress cases in the integrated fixture', () => {
    expect(MERMAID_WORKBENCH_CASES['mermaid-flow'].source).toMatch(/^flowchart LR/);
    expect(MERMAID_WORKBENCH_CASES['mermaid-single-node'].source).toContain('唯一のノード');
    expect(MERMAID_WORKBENCH_CASES['mermaid-two-node'].source.match(/-->/g)).toHaveLength(1);
    expect(MERMAID_WORKBENCH_CASES['mermaid-disconnected'].source).toContain(
      'Disconnected observer',
    );
    expect(MERMAID_WORKBENCH_CASES['mermaid-topology-stress'].source).toContain('B --> B');
    expect(MERMAID_WORKBENCH_CASES['mermaid-nested-groups'].source).toContain('subgraph Inner');
    expect(MERMAID_WORKBENCH_CASES['mermaid-sequence'].source).toMatch(/^sequenceDiagram/);
    expect(MERMAID_WORKBENCH_CASES['mermaid-state'].source).toMatch(/^stateDiagram-v2/);
    expect(MERMAID_WORKBENCH_CASES['mermaid-state'].source).toContain(
      'RunningTool --> Streaming: Tool completes',
    );
    expect(MERMAID_WORKBENCH_CASES['mermaid-class'].source).toMatch(/^classDiagram/);
    expect(MERMAID_WORKBENCH_CASES['mermaid-entity-relationship'].source).toMatch(/^erDiagram/);
    expect(MERMAID_WORKBENCH_CASES['mermaid-groups'].source).toContain('subgraph Browser');
    expect(MERMAID_WORKBENCH_CASES['mermaid-dense-graph'].source.match(/-->/g)).toHaveLength(11);
    expect(MERMAID_WORKBENCH_CASES['mermaid-long-labels'].source.match(/<br\/>/g)).toHaveLength(3);
    expect(MERMAID_WORKBENCH_CASES['mermaid-multiline-labels'].source).toContain('<br/>');
    expect(MERMAID_WORKBENCH_CASES['mermaid-cycle-fanout'].source).toContain('Review --> Hub');
    expect(MERMAID_WORKBENCH_CASES['mermaid-invalid-source'].source).toContain('Missing close');
    expect(MERMAID_WORKBENCH_CASES['mermaid-empty-content'].source).toBe('');
    expect(DIAGRAM_WORKBENCH_CASES['mermaid-loading'].kind).toBe('loading');
  });

  it('defines minimal examples and explicit contracts for the added showcase cases', () => {
    const showcaseIds = [
      'mermaid-single-node',
      'mermaid-minimal-sequence',
      'mermaid-minimal-state',
      'mermaid-state-recovery',
      'mermaid-minimal-class',
      'mermaid-minimal-entity-relationship',
      'mermaid-nested-routing',
      'custom-service-boundaries',
      'custom-delivery-walkthrough',
    ] as const;

    for (const id of showcaseIds) {
      const fixture = DIAGRAM_WORKBENCH_CASES[id];
      expect(fixture.title.trim()).not.toBe('');
      expect(fixture.description.trim()).not.toBe('');
      expect(fixture.visualContract?.trim()).not.toBe('');
    }
  });

  it.each([
    ['en', 'Diagram is loading', 'Rendering diagram…'],
    ['de', 'Diagramm wird geladen', 'Diagramm wird gerendert…'],
  ] as const)(
    'renders the %s loading case as a localized, text-only status',
    (locale, accessibleName, label) => {
      overwriteGetLocale(() => locale);
      const { container } = render(DiagramWorkbenchPreview, {
        props: preview.states['mermaid-loading'].props,
      });
      const stage = container.querySelector<HTMLElement>(
        '[data-diagram-case-stage="mermaid-loading"]',
      )!;
      const status = within(stage).getByRole('status', { name: accessibleName });

      expect(status.textContent?.trim()).toBe(label);
      expect(within(status).getByText(label)).toBeTruthy();
      expect(status.querySelector('svg, img, canvas, [aria-hidden="true"]')).toBeNull();
    },
  );

  it('keeps every custom grammar deterministic and schema-valid', () => {
    const cases = Object.values(CUSTOM_WORKBENCH_CASES);
    const grammars = new Set<string>();

    for (const fixture of cases) {
      expect(fixture.kind).toBe('custom');
      if (fixture.kind !== 'custom') continue;
      expect(DiagramPrimitiveSchema.safeParse(fixture.diagram).success).toBe(true);
      expect(fixture.diagram.createdAt).toBe('2026-08-23T12:00:00.000Z');
      grammars.add(fixture.diagram.grammar);
    }

    expect([...grammars].sort()).toEqual([
      'architecture',
      'data_flow',
      'dependency_graph',
      'flowchart',
      'network',
      'sequence',
      'state_machine',
      'timeline',
    ]);
  });

  it('includes groups, walkthroughs, semantic styles, and file and note bindings', () => {
    const architecture = CUSTOM_WORKBENCH_CASES['custom-architecture'];
    expect(architecture.kind).toBe('custom');
    if (architecture.kind !== 'custom') return;

    expect(architecture.diagram.model.groups).toHaveLength(2);
    expect(architecture.diagram.states?.map(({ id }) => id)).toEqual([
      'orient',
      'connect',
      'observe',
    ]);
    expect(architecture.diagram.model.nodes.map(({ semanticStyle }) => semanticStyle)).toEqual(
      expect.arrayContaining(['active', 'success']),
    );
    expect(architecture.diagram.model.nodes.flatMap(({ binding }) => binding?.type ?? [])).toEqual(
      expect.arrayContaining(['file', 'note']),
    );
  });

  it('models disconnected service groups and staged delivery state changes', () => {
    const boundaries = CUSTOM_WORKBENCH_CASES['custom-service-boundaries'];
    const walkthrough = CUSTOM_WORKBENCH_CASES['custom-delivery-walkthrough'];
    expect(boundaries.kind).toBe('custom');
    expect(walkthrough.kind).toBe('custom');
    if (boundaries.kind !== 'custom' || walkthrough.kind !== 'custom') return;

    expect(boundaries.diagram.model.groups).toHaveLength(4);
    expect(boundaries.diagram.model.nodes.filter(({ kind }) => kind === 'db')).toHaveLength(2);
    const connectedNodeIds = new Set(
      boundaries.diagram.model.edges.flatMap(({ from, to }) => [from, to]),
    );
    expect(['metrics', 'dashboard'].every((id) => connectedNodeIds.has(id))).toBe(true);
    expect(
      boundaries.diagram.model.edges.some(
        ({ from, to }) => !['metrics', 'dashboard'].includes(from) && to === 'dashboard',
      ),
    ).toBe(false);

    const states = walkthrough.diagram.states ?? [];
    expect(states).toHaveLength(4);
    expect(states.every(({ camera }) => Boolean(camera?.focus))).toBe(true);
    expect(new Set(states.flatMap(({ visibleGroups }) => visibleGroups ?? [])).size).toBe(3);
    expect(new Set(states.map(({ visibleNodes }) => visibleNodes?.join('|'))).size).toBe(
      states.length,
    );
    expect(new Set(states.map(({ visibleEdges }) => visibleEdges?.join('|'))).size).toBe(
      states.length,
    );
  });

  it.each(Object.entries(CUSTOM_WORKBENCH_CASES))(
    'computes a finite integrated layout for %s',
    (_state, fixture) => {
      expect(fixture.kind).toBe('custom');
      if (fixture.kind !== 'custom') return;

      const layout = computeLayout(
        fixture.diagram.model,
        fixture.diagram.baseView,
        fixture.diagram.grammar,
      );
      expect(layout.nodes).toHaveLength(fixture.diagram.model.nodes.length);
      expect(layout.edges).toHaveLength(fixture.diagram.model.edges.length);
      for (const node of layout.nodes) {
        expect([node.x, node.y, node.width, node.height].every(Number.isFinite)).toBe(true);
        expect(node.width).toBeGreaterThan(0);
        expect(node.height).toBeGreaterThan(0);
      }
      for (const edge of layout.edges) {
        expect(edge.path).toMatch(/^M/);
        expect(edge.points?.flatMap(({ x, y }) => [x, y]).every(Number.isFinite)).toBe(true);
      }
    },
  );

  it('preserves exact manual-column centers and a straight route', () => {
    const fixture = CUSTOM_WORKBENCH_CASES['custom-disconnected-extremes'];
    expect(fixture.kind).toBe('custom');
    if (fixture.kind !== 'custom') return;
    const layout = computeLayout(
      fixture.diagram.model,
      fixture.diagram.baseView,
      fixture.diagram.grammar,
    );
    const unicode = layout.nodes.find(({ id }) => id === 'unicode')!;
    const multiline = layout.nodes.find(({ id }) => id === 'multiline')!;
    const route = layout.edges.find(({ id }) => id === 'x2')!;

    expect(unicode.x + unicode.width / 2).toBe(multiline.x + multiline.width / 2);
    expect(route.points).toEqual([
      { x: unicode.x + unicode.width / 2, y: unicode.y + unicode.height },
      { x: multiline.x + multiline.width / 2, y: multiline.y },
    ]);
  });

  it('keeps ordered, separated bottom ports and exact attachments for the topology fan-out', () => {
    const fixture = CUSTOM_WORKBENCH_CASES['custom-topology-stress'];
    expect(fixture.kind).toBe('custom');
    if (fixture.kind !== 'custom') return;
    const layout = computeLayout(
      fixture.diagram.model,
      fixture.diagram.baseView,
      fixture.diagram.grammar,
    );
    const hub = layout.nodes.find(({ id }) => id === 'hub')!;
    const start = (id: string) => layout.edges.find((edge) => edge.id === id)!.points![0];
    const centerX = hub.x + hub.width / 2;

    expect(start('z6').x).toBeLessThan(centerX);
    expect(start('z7').x).toBeGreaterThan(centerX);
    expect(start('z7').x - start('z6').x).toBeGreaterThanOrEqual(32);
    for (const [edgeId, targetId] of [
      ['z6', 'success'],
      ['z7', 'failure'],
    ]) {
      const edge = layout.edges.find(({ id }) => id === edgeId)!;
      const points = edge.points!;
      const target = layout.nodes.find(({ id }) => id === targetId)!;
      expect(edge.from).toBe('hub');
      expect(edge.to).toBe(targetId);
      expect(points[0].x).toBeGreaterThan(hub.x);
      expect(points[0].x).toBeLessThan(hub.x + hub.width);
      expect(points[0].y).toBe(hub.y + hub.height);
      expect(points[1].x).toBe(points[0].x);
      expect(points[1].y - points[0].y).toBeGreaterThanOrEqual(24);
      expect(points.at(-1)).toEqual({ x: target.x + target.width / 2, y: target.y });
      expect(points.at(-2)!.x).toBe(points.at(-1)!.x);
      expect(points.at(-1)!.y - points.at(-2)!.y).toBeGreaterThanOrEqual(24);
    }
    expect(start('z8')).toEqual({ x: hub.x + hub.width, y: hub.y + hub.height / 2 });
  });
});
