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

test('beforeprint synchronously admits all remaining deferred diagrams', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 820 });
  const component = await mount(NoteDiagramProgressiveHarness);

  const editorWrapper = component.locator('.tiptap-editor-wrapper');
  await expect(editorWrapper).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });

  await page.evaluate(() => {
    window.dispatchEvent(new Event('beforeprint'));
  });

  await expect(component.locator('[data-diagram-deferred="true"]')).toHaveCount(0, {
    timeout: 5_000,
  });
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
