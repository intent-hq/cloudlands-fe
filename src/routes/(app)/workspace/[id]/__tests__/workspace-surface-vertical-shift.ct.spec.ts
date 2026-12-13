import { expect, test } from '../../../../../test/ct-test';
import WorkspaceSurfaceVerticalShiftHarness from './mocks/WorkspaceSurfaceVerticalShiftHarness.svelte';

test('closing the terminal drawer and scrolling a descendant into view does not shift the workspace surface upwards', async ({
  mount,
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1200, height: 800 });

  await mount(WorkspaceSurfaceVerticalShiftHarness);

  const surface = page.locator('[data-workspace-surface="ws-vertical-shift"]');
  const titleRegion = page.locator('[data-workspace-title-region]');
  const panel = page.locator('[data-panel-id="p1"]');
  await expect(surface).toBeVisible();
  await expect(titleRegion).toBeVisible();
  await expect(panel).toBeVisible();

  const initialGeometry = await page.evaluate(() => {
    const surfaceEl = document.querySelector<HTMLElement>('[data-workspace-surface]')!;
    const titleEl = document.querySelector<HTMLElement>('[data-workspace-title-region]')!;
    const panelEl = document.querySelector<HTMLElement>('[data-panel-id="p1"]')!;
    return {
      surfaceTop: surfaceEl.getBoundingClientRect().top,
      titleTop: titleEl.getBoundingClientRect().top,
      panelTop: panelEl.getBoundingClientRect().top,
    };
  });

  // Open then close the bottom terminal/script drawer so .terminal-panel stays
  // mounted off-screen below .workspace-page via translate3d(0, 100%, 0).
  await page.getByTestId('open-drawer').click();
  const terminalPanel = page.locator('.terminal-panel');
  await expect(terminalPanel).toHaveClass(/is-visible/);
  await page.getByTestId('close-drawer').click();
  await expect(terminalPanel).not.toHaveClass(/is-visible/);

  // Simulate descendants near the bottom of both the panel and sidebar calling
  // scrollIntoView({ block: 'center' }) and focus() (for example, heading/task
  // reveal in a note or focus reveal in a sidebar/panel).
  const afterScroll = await page.evaluate(() => {
    const surfaceEl = document.querySelector<HTMLElement>('[data-workspace-surface]')!;
    const sidebarEl = document.querySelector<HTMLElement>('[data-workspace-sidebar]')!;
    const sidebarContentEl = document.querySelector<HTMLElement>('.sidebar-content')!;
    const panelEl = document.querySelector<HTMLElement>('[data-panel-id="p1"]')!;
    const panelContentEl = panelEl.querySelector<HTMLElement>('.panel-content')!;

    for (const host of [panelEl, sidebarEl]) {
      const probe = document.createElement('button');
      probe.type = 'button';
      probe.textContent = 'bottom-probe';
      probe.style.position = 'absolute';
      probe.style.bottom = '4px';
      probe.style.left = '8px';
      host.appendChild(probe);
      probe.scrollIntoView({ block: 'center' });
      probe.focus();
      probe.remove();
    }

    const titleEl = document.querySelector<HTMLElement>('[data-workspace-title-region]')!;
    return {
      surfaceScrollTop: surfaceEl.scrollTop,
      sidebarScrollTop: sidebarEl.scrollTop,
      sidebarContentScrollTop: sidebarContentEl.scrollTop,
      panelScrollTop: panelEl.scrollTop,
      panelContentScrollTop: panelContentEl.scrollTop,
      mainScrollTop: document.querySelector<HTMLElement>('[data-testid="workspace-main-shell"]')!
        .scrollTop,
      slotScrollTop: document.querySelector<HTMLElement>('[data-testid="workspace-content-slot"]')!
        .scrollTop,
      docScrollTop: document.documentElement.scrollTop,
      bodyScrollTop: document.body.scrollTop,
      surfaceTop: surfaceEl.getBoundingClientRect().top,
      titleTop: titleEl.getBoundingClientRect().top,
      panelTop: panelEl.getBoundingClientRect().top,
    };
  });

  await testInfo.attach('workspace-surface-after-scroll', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  expect(afterScroll.surfaceScrollTop).toBe(0);
  expect(afterScroll.sidebarScrollTop).toBe(0);
  expect(afterScroll.sidebarContentScrollTop).toBe(0);
  expect(afterScroll.panelScrollTop).toBe(0);
  expect(afterScroll.panelContentScrollTop).toBe(0);
  expect(afterScroll.mainScrollTop).toBe(0);
  expect(afterScroll.slotScrollTop).toBe(0);
  expect(afterScroll.docScrollTop).toBe(0);
  expect(afterScroll.bodyScrollTop).toBe(0);
  expect(afterScroll.titleTop).toBeCloseTo(initialGeometry.titleTop, 0);
  expect(afterScroll.panelTop).toBeCloseTo(initialGeometry.panelTop, 0);
});

test('keeps panel content constrained inside a short panel so inner scroll containers still scroll', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1200, height: 340 });

  await mount(WorkspaceSurfaceVerticalShiftHarness);

  const panel = page.locator('[data-panel-id="p1"]');
  const emptyState = panel.locator('.empty-state');
  await expect(panel).toBeVisible();
  await expect(emptyState).toBeVisible();

  const metrics = await page.evaluate(() => {
    const panelEl = document.querySelector<HTMLElement>('[data-panel-id="p1"]')!;
    const contentEl = panelEl.querySelector<HTMLElement>('.panel-content')!;
    const scroller = panelEl.querySelector<HTMLElement>('.empty-state')!;
    const tallBlock = document.createElement('div');
    tallBlock.style.height = '600px';
    tallBlock.style.flexShrink = '0';
    scroller.appendChild(tallBlock);

    const contentStyle = getComputedStyle(contentEl);
    const panelRect = panelEl.getBoundingClientRect();
    const contentRect = contentEl.getBoundingClientRect();
    const scrollerRect = scroller.getBoundingClientRect();
    const maxScrollTop = scroller.scrollHeight - scroller.clientHeight;
    scroller.scrollTop = maxScrollTop;
    const reachedScrollTop = scroller.scrollTop;
    tallBlock.remove();

    // Also verify a direct tall block inside .panel-content cannot push it
    // taller than the panel (which min-height: auto under overflow-clip would).
    const directTall = document.createElement('div');
    directTall.style.height = '600px';
    contentEl.appendChild(directTall);
    const contentBottomWithDirectTall = contentEl.getBoundingClientRect().bottom;
    directTall.remove();

    return {
      minHeight: contentStyle.minHeight,
      minWidth: contentStyle.minWidth,
      panelBottom: panelRect.bottom,
      contentBottom: contentRect.bottom,
      contentBottomWithDirectTall,
      scrollerBottom: scrollerRect.bottom,
      maxScrollTop,
      reachedScrollTop,
      contentScrollTop: contentEl.scrollTop,
    };
  });

  expect(metrics.minHeight).toBe('0px');
  expect(metrics.minWidth).toBe('0px');
  expect(metrics.contentBottom).toBeLessThanOrEqual(metrics.panelBottom + 0.5);
  expect(metrics.contentBottomWithDirectTall).toBeLessThanOrEqual(metrics.panelBottom + 0.5);
  expect(metrics.scrollerBottom).toBeLessThanOrEqual(metrics.panelBottom + 0.5);
  expect(metrics.maxScrollTop).toBeGreaterThan(200);
  expect(metrics.reachedScrollTop).toBeGreaterThan(200);
  expect(metrics.contentScrollTop).toBe(0);
});
