import { expect, test } from '../../../../test/ct-test';
import NoteDiagramProgressiveHarness from './NoteDiagramProgressiveHarness.svelte';

test('reveals 24-diagram note as soon as visible diagrams settle while offscreen diagrams stay deferred with placeholders', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 820 });
  const component = await mount(NoteDiagramProgressiveHarness);

  const editorWrapper = component.locator('.tiptap-editor-wrapper');
  await expect(editorWrapper).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });

  // At reveal time, all 24 diagram blocks exist in the document, the first
  // visible diagrams are admitted, and far-offscreen diagrams start deferred
  // with non-zero reserved placeholders.
  const snapshot = await component.evaluate((root) => {
    const blocks = [...root.querySelectorAll('.node-mermaidBlock, .node-diagram_block')];
    const deferred = blocks.filter((b) =>
      Boolean(b.querySelector('[data-diagram-deferred="true"]')),
    );
    const deferredHeights = deferred.map((b) =>
      Math.round(
        b.querySelector('[data-diagram-deferred="true"]')?.getBoundingClientRect().height ?? 0,
      ),
    );
    return {
      total: blocks.length,
      admittedCount: blocks.length - deferred.length,
      deferredCount: deferred.length,
      minDeferredHeight: deferredHeights.length > 0 ? Math.min(...deferredHeights) : 0,
    };
  });

  expect(snapshot.total).toBe(24);
  expect(snapshot.admittedCount).toBeGreaterThanOrEqual(1);
  expect(snapshot.deferredCount).toBeGreaterThan(0);
  expect(snapshot.minDeferredHeight).toBeGreaterThanOrEqual(200);

  const firstPresentation = component
    .locator('.node-mermaidBlock, .node-diagram_block')
    .first()
    .locator('[data-diagram-presentation]');
  await expect(firstPresentation).toHaveAttribute('data-diagram-presentation-settled', 'true', {
    timeout: 10_000,
  });

  // Scrolling to the bottom admits the last diagram promptly.
  const lastPresentation = component
    .locator('.node-mermaidBlock, .node-diagram_block')
    .last()
    .locator('[data-diagram-presentation]');
  await lastPresentation.scrollIntoViewIfNeeded();

  await expect(lastPresentation).toHaveAttribute('data-diagram-presentation-settled', 'true', {
    timeout: 20_000,
  });
});

test('Find-in-note forces admission of deferred diagrams and highlights matches inside them', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 820 });
  const component = await mount(NoteDiagramProgressiveHarness);

  const editorWrapper = component.locator('.tiptap-editor-wrapper');
  await expect(editorWrapper).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });

  // Open Find-in-note with Cmd/Ctrl+F and search for text that only exists
  // inside the last custom diagram (Section 24, initially offscreen/deferred).
  await page.keyboard.press('Control+f');
  const findInput = component.getByRole('searchbox').or(component.locator('input').first());
  await expect(findInput).toBeVisible({ timeout: 5_000 });
  await findInput.fill('Create one reviewable release candidate.');

  // All deferred diagrams are admitted and the match counter finds the match
  // inside the previously offscreen diagram.
  await expect(component.locator('[data-diagram-deferred="true"]')).toHaveCount(0, {
    timeout: 20_000,
  });
  await expect(component).toContainText('1 / 1', { timeout: 10_000 });
});

test('beforeprint synchronously provides ready print content at the print boundary and admits deferred diagrams', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 820 });
  const component = await mount(NoteDiagramProgressiveHarness);

  const editorWrapper = component.locator('.tiptap-editor-wrapper');
  await expect(editorWrapper).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });
  expect(await component.locator('[data-diagram-deferred="true"]').count()).toBeGreaterThan(0);

  // Emulate the synchronous print snapshot boundary right after a print-media
  // container width change triggers ResizeObserver on already-admitted
  // DiagramPresentations: dispatch beforeprint inside the ResizeObserver turn
  // (after presentations' own ResizeObservers mark them unsettled, before any
  // async RAF or Mermaid completion can run).
  await page.emulateMedia({ media: 'print' });
  const printSnapshot = await component.evaluate(async (root) => {
    const host = root.matches('[data-testid="progressive-host"]')
      ? (root as HTMLElement)
      : root.querySelector<HTMLElement>('[data-testid="progressive-host"]');
    const firstLane = root.querySelector<HTMLElement>('.node-mermaidBlock');
    if (!host || !firstLane) {
      throw new Error('Missing progressive harness host or first mermaid lane');
    }

    const initialLaneWidth = firstLane.getBoundingClientRect().width;
    await new Promise<void>((resolve) => {
      let sawResize = false;
      const ro = new ResizeObserver(() => {
        if (sawResize) return;
        if (Math.abs(firstLane.getBoundingClientRect().width - initialLaneWidth) < 1) return;
        sawResize = true;
        ro.disconnect();
        resolve();
      });
      ro.observe(firstLane);
      host.style.width = `${Math.round(host.getBoundingClientRect().width) - 40}px`;
    });

    const unsettledBeforePrint = [
      ...root.querySelectorAll('.node-mermaidBlock, .node-diagram_block'),
    ].filter((block) => {
      const deferred = Boolean(block.querySelector('[data-diagram-deferred="true"]'));
      const settled =
        block
          .querySelector('[data-diagram-presentation]')
          ?.getAttribute('data-diagram-presentation-settled') === 'true';
      return !deferred && !settled;
    }).length;

    window.dispatchEvent(new Event('beforeprint'));
    const blocks = [...root.querySelectorAll('.node-mermaidBlock, .node-diagram_block')];
    const visiblePlaceholders = [...root.querySelectorAll('[data-diagram-deferred="true"]')].filter(
      (el) => getComputedStyle(el).display !== 'none',
    );
    const duplicatedSettledFallbacks = blocks.filter((block) => {
      const settled =
        block
          .querySelector('[data-diagram-presentation]')
          ?.getAttribute('data-diagram-presentation-settled') === 'true';
      const fallback = block.querySelector<HTMLElement>('[data-diagram-print-fallback="true"]');
      return settled && fallback !== null;
    });
    const printableBlocks = blocks.filter((block) => {
      const settled =
        block
          .querySelector('[data-diagram-presentation]')
          ?.getAttribute('data-diagram-presentation-settled') === 'true';
      const fallback = block.querySelector<HTMLElement>('[data-diagram-print-fallback="true"]');
      const hasVisibleFallback =
        fallback !== null &&
        getComputedStyle(fallback).display !== 'none' &&
        (fallback.textContent?.trim().length ?? 0) > 0;
      return settled || hasVisibleFallback;
    });
    const flowchartBlock = root.querySelectorAll('.node-diagram_block')[4];
    const flowchartText =
      flowchartBlock?.querySelector<HTMLElement>('[data-diagram-print-fallback="true"]')
        ?.textContent ??
      flowchartBlock?.textContent ??
      '';
    const lastMermaidBlock = [...root.querySelectorAll('.node-mermaidBlock')].at(-1);
    const lastMermaidText =
      lastMermaidBlock?.querySelector<HTMLElement>('[data-diagram-print-fallback="true"]')
        ?.textContent ??
      lastMermaidBlock?.textContent ??
      '';
    return {
      total: blocks.length,
      unsettledBeforePrint,
      visiblePlaceholderCount: visiblePlaceholders.length,
      duplicatedSettledFallbackCount: duplicatedSettledFallbacks.length,
      printableCount: printableBlocks.length,
      deferredRemaining: root.querySelectorAll('[data-diagram-deferred="true"]').length,
      flowchartText,
      lastMermaidText,
    };
  });
  await page.emulateMedia({ media: 'screen' });

  expect(printSnapshot.total).toBe(24);
  expect(printSnapshot.unsettledBeforePrint).toBeGreaterThan(0);
  expect(printSnapshot.deferredRemaining).toBe(0);
  expect(printSnapshot.visiblePlaceholderCount).toBe(0);
  expect(printSnapshot.duplicatedSettledFallbackCount).toBe(0);
  expect(printSnapshot.printableCount).toBe(24);
  // Custom-diagram print representation preserves directed edges and branch labels
  // (e.g. custom-flowchart's yes/no branches and return edge) synchronously at beforeprint.
  expect(printSnapshot.flowchartText).toContain('Source valid? → Inspect diagram: yes');
  expect(printSnapshot.flowchartText).toContain('Source valid? → Inspect error source: no');
  expect(printSnapshot.flowchartText).toContain(
    'Inspect error source → Select a named case: try another case',
  );
  // Deferred Mermaid block preserves its full graph source synchronously at beforeprint.
  expect(printSnapshot.lastMermaidText).toContain('-->');
});

test('switching away from a 24-diagram note cancels offscreen diagram rendering', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 820 });
  const component = await mount(NoteDiagramProgressiveHarness);

  const editorWrapper = component.locator('.tiptap-editor-wrapper');
  await expect(editorWrapper).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });

  const deferredBeforeSwitch = await component.locator('[data-diagram-deferred="true"]').count();
  expect(deferredBeforeSwitch).toBeGreaterThan(0);

  await component.getByTestId('switch-note').click();
  await expect(component).toContainText('Switched away cleanly with no diagrams.', {
    timeout: 10_000,
  });
  await expect(component.locator('.node-mermaidBlock, .node-diagram_block')).toHaveCount(0);
});

test('switching between two diagram-bearing notes reveals cleanly without deadlocking', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 820 });
  const component = await mount(NoteDiagramProgressiveHarness);

  const editorWrapper = component.locator('.tiptap-editor-wrapper');
  await expect(editorWrapper).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });
  expect(await component.locator('[data-diagram-deferred="true"]').count()).toBeGreaterThan(0);

  await component.getByTestId('switch-diagram-note').click();
  await expect(component).toContainText('Second Diagram Note', { timeout: 10_000 });
  await expect(editorWrapper).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });
  await expect(component.locator('.node-mermaidBlock, .node-diagram_block')).toHaveCount(2);
  await expect(
    component.locator('.node-mermaidBlock').first().locator('[data-diagram-presentation]'),
  ).toHaveAttribute('data-diagram-presentation-settled', 'true', { timeout: 15_000 });
});

test('Edit code on a deferred Mermaid block opens a visible, focused editor', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 820 });
  const component = await mount(NoteDiagramProgressiveHarness, {
    props: { editable: true },
  });

  const editorWrapper = component.locator('.tiptap-editor-wrapper');
  await expect(editorWrapper).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });

  // Target the last Mermaid block while it is still deferred, then click Edit code
  // without scrolling first (programmatic click on the action button in the DOM).
  const lastMermaid = component.locator('.node-mermaidBlock').last();
  await expect(lastMermaid.locator('[data-diagram-deferred="true"]')).toHaveCount(1);

  const editButton = lastMermaid.getByRole('button', { name: /edit/i });
  await editButton.evaluate((el) => (el as HTMLButtonElement).click());

  const textarea = lastMermaid.locator('textarea.code-textarea');
  await expect(textarea).toBeVisible({ timeout: 5_000 });
  await expect(textarea).toBeFocused({ timeout: 5_000 });
  await expect(lastMermaid.locator('[data-diagram-presentation]')).toHaveAttribute(
    'data-diagram-presentation-initializing',
    'false',
  );
});
