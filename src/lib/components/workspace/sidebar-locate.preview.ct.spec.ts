import { activateHoverAction, expect, installPausedClock, test } from '../../../test/ct-test';
import SidebarTabsPreview from './sidebar-tabs.preview.svelte';
import { inUseTab } from './__tests__/sidebar-tab-name';

const note = {
  sidebarTabId: 'notes',
  type: 'note',
  noteId: 'sidebar-preview-note-9',
};
const terminal = {
  sidebarTabId: 'terminals',
  type: 'terminal',
  terminalId: 'sidebar-preview-terminal-0',
};
const script = {
  sidebarTabId: 'terminals',
  type: 'terminal',
  scriptId: 'sidebar-dev-server',
};

for (const collapsed of [false, true]) {
  test(`reveal opens a note's folded ancestor chain (${collapsed ? 'collapsed' : 'pinned'})`, async ({
    mount,
  }, testInfo) => {
    const component = await mount(SidebarTabsPreview, {
      props: { collapsed, nestedNote: true, locate: note },
    });
    const context = component.getByRole('tab', { name: 'Context', exact: true });
    if (collapsed) await context.hover();
    else await context.click();
    const parent = component.locator('[data-note-id="sidebar-preview-note-8"]');
    const ancestor = component.locator('[data-note-id="sidebar-preview-note-7"]');
    await expect(parent).toHaveCount(0);
    await expect(ancestor.getByRole('button', { name: 'Expand', exact: true })).toBeVisible();
    const initialReveal = component.locator('[data-sidebar-preview-locate]');
    await initialReveal.focus();
    await initialReveal.press('Enter');
    await expect(parent).toBeInViewport();
    // The reveal can still be scrolling the tree, so a hovered row may move out from under
    // the pointer; activate the hover-only actions once each row is still instead.
    await activateHoverAction(
      parent.getByRole('button', { name: 'Collapse', exact: true }),
      parent,
      {
        requireChange: false,
      },
    );
    await activateHoverAction(
      ancestor.getByRole('button', { name: 'Collapse', exact: true }),
      ancestor,
      { requireChange: false },
    );
    const row = component.locator(`[data-note-id="${note.noteId}"]`);
    await expect(row).toHaveCount(0);
    const reveal = component.locator('[data-sidebar-preview-locate]');
    await reveal.focus();
    await reveal.press('Enter');
    await expect(row).toBeInViewport();
    await expect(row).toHaveAttribute('data-sidebar-locate-highlight', 'true');
    await expect(parent.getByRole('button', { name: 'Collapse', exact: true })).toBeVisible();
    await expect(ancestor.getByRole('button', { name: 'Collapse', exact: true })).toBeVisible();
    if (collapsed)
      await expect
        .poll(() => row.evaluate((node) => node.contains(document.activeElement)))
        .toBe(true);
    await expect(component.locator('[data-sidebar-section="context"]')).toBeVisible();
    await testInfo.attach('revealed-note-ancestor-chain', {
      body: await component.screenshot(),
      contentType: 'image/png',
    });
  });
}

test('reveal opens the collapsed flyout on the target and keeps it open', async ({
  mount,
  page,
}, testInfo) => {
  const component = await mount(SidebarTabsPreview, {
    props: { collapsed: true, locate: note },
  });
  const flyout = component.locator('[data-workspace-sidebar-flyout]');
  await expect(flyout).toHaveAttribute('data-workspace-sidebar-flyout', 'false');
  await component.locator('[data-sidebar-preview-locate]').click();
  await expect(flyout).toHaveAttribute('data-workspace-sidebar-flyout', 'true');
  const row = flyout.locator(`[data-note-id="${note.noteId}"]`);
  await expect(row).toBeInViewport();
  await expect(row).toHaveAttribute('data-sidebar-locate-highlight', 'true');
  await expect(
    component
      .locator('[data-workspace-sidebar-rail]')
      .getByRole('tab', { name: 'Context', exact: true }),
  ).toHaveAttribute('aria-selected', 'true');
  await testInfo.attach('collapsed-note', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  // Moving back to the work must not close the revealed flyout under the user: focus on
  // the revealed row is what holds it open once the pointer has left.
  await expect.poll(() => row.evaluate((node) => node.contains(document.activeElement))).toBe(true);
  // Step the hover-out close timer by hand instead of sleeping through it.
  await installPausedClock(page);
  await component.getByRole('textbox', { name: 'Workspace draft' }).hover();
  await page.clock.runFor(1000);
  await expect(flyout).toHaveAttribute('data-workspace-sidebar-flyout', 'true');
});

test('a section revealed in the collapsed flyout can take focus before its first frame', async ({
  mount,
  page,
}) => {
  const component = await mount(SidebarTabsPreview, {
    props: { collapsed: true, locate: note },
  });
  const flyout = component.locator('[data-workspace-sidebar-flyout]');
  await expect(flyout).toHaveAttribute('data-workspace-sidebar-flyout', 'false');
  // Reveal focuses the row from a timer, which on a busy main thread runs before the
  // section's first frame. Take focus at that instant: the task that activates the section.
  await page.evaluate((noteId) => {
    const shell = document.querySelector<HTMLElement>('[data-workspace-sidebar-shell]')!;
    new MutationObserver((_records, observer) => {
      const control = shell.querySelector<HTMLElement>(
        `[data-sidebar-section="context"][data-active="true"] [data-note-id="${noteId}"] button`,
      );
      if (!control) return;
      observer.disconnect();
      control.focus();
      shell.dataset.revealFocusLanded = String(document.activeElement === control);
    }).observe(shell, {
      attributes: true,
      attributeFilter: ['data-active'],
      childList: true,
      subtree: true,
    });
  }, note.noteId);
  await component.locator('[data-sidebar-preview-locate]').click();
  await expect(component.locator('[data-workspace-sidebar-shell]')).toHaveAttribute(
    'data-reveal-focus-landed',
    'true',
  );
});

for (const [name, target, selector, groupName] of [
  ['terminal', terminal, `[data-sidebar-shell-terminal="${terminal.terminalId}"]`, 'Terminals'],
  [
    'saved script',
    script,
    `[data-sidebar-shell-script="${script.scriptId}"]`,
    'Development scripts',
  ],
] as const) {
  for (const collapsed of [false, true]) {
    test(`reveal finds a ${name} in Shells (${collapsed ? 'collapsed' : 'pinned'})`, async ({
      mount,
      page,
    }, testInfo) => {
      const component = await mount(SidebarTabsPreview, {
        props: { collapsed, terminals: 1, locate: target },
      });
      const shells = component.getByRole('tab', { name: inUseTab('Shells') });
      if (collapsed) await shells.hover();
      else await shells.click();
      const group = component
        .locator('[data-workspace-shell-list]')
        .getByRole('button', { name: groupName, exact: true });
      await group.click();
      await expect(group).toHaveAttribute('aria-expanded', 'false');
      await expect(component.locator(selector)).toHaveCount(0);
      const reveal = component.locator('[data-sidebar-preview-locate]');
      await reveal.focus();
      await reveal.press('Enter');
      const row = component.locator(selector);
      await expect(row).toBeInViewport();
      await expect(row).toHaveAttribute('data-sidebar-locate-highlight', 'true');
      await expect(group).toHaveAttribute('aria-expanded', 'true');
      await expect(component.locator('[data-sidebar-section="shell"]')).toBeVisible();
      await testInfo.attach(`${name}-${collapsed ? 'collapsed' : 'pinned'}`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
    });
  }
}

test('managers reveal saved scripts but not raw terminals', async ({ mount, page }, testInfo) => {
  const scriptView = await mount(SidebarTabsPreview, {
    props: { manager: true, collapsed: true, terminals: 1, locate: script },
  });
  const rail = scriptView.locator('[data-workspace-sidebar-rail]');
  await expect(rail.getByRole('tab', { name: inUseTab('Shells') })).toBeVisible();
  await scriptView.locator('[data-sidebar-preview-locate]').click();
  const flyout = scriptView.locator('[data-workspace-sidebar-flyout]');
  await expect(flyout).toHaveAttribute('data-workspace-sidebar-flyout', 'true');
  await expect(flyout.locator(`[data-sidebar-shell-script="${script.scriptId}"]`)).toHaveAttribute(
    'data-sidebar-locate-highlight',
    'true',
  );
  await expect(flyout.locator('[data-sidebar-shell-terminal]')).toHaveCount(0);
  await testInfo.attach('manager-script', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await scriptView.unmount();

  const terminalView = await mount(SidebarTabsPreview, {
    props: { manager: true, collapsed: true, terminals: 1, locate: terminal },
  });
  await installPausedClock(page);
  await terminalView.locator('[data-sidebar-preview-locate]').click();
  // Step past the 150 ms reveal timer so an allowed reveal would have opened the flyout.
  await page.clock.runFor(500);
  await expect(terminalView.locator('[data-workspace-sidebar-flyout]')).toHaveAttribute(
    'data-workspace-sidebar-flyout',
    'false',
  );
  await expect(terminalView.locator('[data-sidebar-shell-terminal]')).toHaveCount(0);
});

test('collaborators without script access cannot reveal Shells', async ({ mount, page }) => {
  const component = await mount(SidebarTabsPreview, {
    props: { collaborator: true, collapsed: true, terminals: 1, locate: script },
  });
  await installPausedClock(page);
  await component.locator('[data-sidebar-preview-locate]').click();
  // Step past the 150 ms reveal timer so an allowed reveal would have opened Shells.
  await page.clock.runFor(500);
  await expect(component.locator('[data-workspace-sidebar-flyout]')).toHaveAttribute(
    'data-workspace-sidebar-flyout',
    'false',
  );
  await expect(component.locator('[data-sidebar-section="shell"]')).toHaveCount(0);
});

test('a short rail scrolls its tabs under a fixed expand button', async ({
  mount,
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 640, height: 260 });
  const component = await mount(SidebarTabsPreview, {
    props: { collapsed: true, width: 640, height: 220, terminals: 1, locate: terminal },
  });
  const rail = component.locator('[data-workspace-sidebar-rail]');
  const expand = rail.locator('[data-sidebar-rail-expand]');
  const scroller = rail.locator('[data-sidebar-rail-scroll]');
  expect(await rail.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeLessThan(1);
  expect(await scroller.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeGreaterThan(
    0,
  );
  const before = await expand.boundingBox();

  // Reveal scrolls the target's rail tab into view without moving the expand button.
  await component.locator('[data-sidebar-preview-locate]').click();
  const shells = rail.getByRole('tab', { name: inUseTab('Shells') });
  await expect(shells).toHaveAttribute('aria-selected', 'true');
  await expect(shells).toBeInViewport({ ratio: 1 });
  await expect.poll(() => scroller.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  expect(await expand.boundingBox()).toEqual(before);
  await expect(expand).toBeInViewport({ ratio: 1 });
  await testInfo.attach('short-rail', { body: await page.screenshot(), contentType: 'image/png' });
});

for (const collapsed of [false, true]) {
  test(`reveal scrolls an offscreen virtual file into view (${collapsed ? 'collapsed' : 'pinned'})`, async ({
    mount,
    page,
  }, testInfo) => {
    const filePath = '/preview/sidebar-tabs/file-180.ts';
    const component = await mount(SidebarTabsPreview, {
      props: {
        collapsed,
        extraFiles: 200,
        locate: { sidebarTabId: 'files', type: 'file', filePath },
      },
    });
    const row = component.locator(`[data-file-path="${filePath}"]`);
    await expect(row).toHaveCount(0);
    await component.locator('[data-sidebar-preview-locate]').click();
    await expect(row).toBeInViewport();
    await expect(row).toHaveAttribute('data-sidebar-locate-highlight', 'true');
    await testInfo.attach(`virtual-file-${collapsed ? 'collapsed' : 'pinned'}`, {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  });
}

test('reveal waits for a slow folder expansion before highlighting a nested file', async ({
  mount,
  page,
}, testInfo) => {
  const filePath = '/preview/sidebar-tabs/src/Sidebar.svelte';
  // The paused clock holds the expansion back until the pending state has been checked.
  const component = await installPausedClock(page, () =>
    mount(SidebarTabsPreview, {
      props: {
        collapsed: true,
        extraFiles: 200,
        // Slower than any fixed delay the reveal could rely on.
        revealDelay: 900,
        locate: { sidebarTabId: 'files', type: 'file', filePath },
      },
    }),
  );
  const row = component.locator(`[data-file-path="${filePath}"]`);
  await component.locator('[data-sidebar-preview-locate]').click();
  // Long enough for the reveal to request the expansion, too short for it to land.
  await page.clock.runFor(300);
  const flyout = component.locator('[data-workspace-sidebar-flyout]');
  await expect(flyout).toHaveAttribute('data-workspace-sidebar-flyout', 'true');
  await expect(row).toHaveCount(0);
  await page.clock.resume();
  await expect(row).toBeInViewport();
  await expect(row).toHaveAttribute('data-sidebar-locate-highlight', 'true');
  await testInfo.attach('slow-nested-file', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
});

const agentRow = (id: string) => `[data-lazy-agent-card="${id}"], [data-agent-id="${id}"]`;

for (const [name, props] of [
  ['nested', { items: 12, delegatedParent: 1, collapsed: false }],
  ['virtual', { items: 40, delegatedParent: 30, collapsed: true }],
] as const) {
  test(`reveal opens a collapsed delegation group in the ${name} agent list`, async ({
    mount,
    page,
  }, testInfo) => {
    const id = 'sidebar-preview-delegate-2';
    const component = await mount(SidebarTabsPreview, {
      props: {
        ...props,
        initialSection: 'agents',
        delegated: 3,
        locate: { sidebarTabId: 'agents', type: 'agent', agentId: id },
      },
    });
    const toggle = component.locator(
      `[data-agent-delegation-toggle="sidebar-preview-agent-${props.delegatedParent}"]`,
    );
    const row = component.locator(agentRow(id)).first();
    await expect(row).toHaveCount(0);
    await component.locator('[data-sidebar-preview-locate]').click();
    await expect(row).toBeInViewport();
    await expect(row).toHaveAttribute('data-sidebar-locate-highlight', 'true');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await testInfo.attach(`delegated-${name}`, {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  });
}

test('reveal of an agent that is not loaded consumes safely', async ({ mount, page }) => {
  const component = await mount(SidebarTabsPreview, {
    props: {
      initialSection: 'agents',
      delegated: 3,
      locate: { sidebarTabId: 'agents', type: 'agent', agentId: 'missing-agent' },
    },
  });
  await installPausedClock(page);
  await component.locator('[data-sidebar-preview-locate]').click();
  await expect(component.locator('[data-sidebar-section="agents"]')).toBeVisible();
  // Step past the 150 ms reveal timer so a faulty reveal would have expanded a group or highlighted.
  await page.clock.runFor(500);
  await expect(component.locator('[data-sidebar-locate-highlight]')).toHaveCount(0);
  await expect(
    component.locator('[data-agent-delegation-toggle="sidebar-preview-agent-1"]'),
  ).toHaveAttribute('aria-expanded', 'false');
});

test('reveal waits for a cold file tree before highlighting a nested file', async ({
  mount,
  page,
}, testInfo) => {
  const filePath = '/preview/sidebar-tabs/src/Sidebar.svelte';
  // The tree delay counts from mount, so pause first: the tree cannot arrive before the
  // request has been checked without it.
  await installPausedClock(page);
  const component = await mount(SidebarTabsPreview, {
    props: {
      collapsed: true,
      extraFiles: 200,
      // The tree arrives well after the request; expansion is slow too.
      treeDelay: 1200,
      revealDelay: 400,
      locate: { sidebarTabId: 'files', type: 'file', filePath },
    },
  });
  const tree = component.locator('[data-workspace-sidebar-flyout] [role="tree"]');
  const row = component.locator(`[data-file-path="${filePath}"]`);
  await component.locator('[data-sidebar-preview-locate]').click();
  // Long enough for the reveal to ask for the file, too short for the tree to arrive.
  await page.clock.runFor(300);
  const flyout = component.locator('[data-workspace-sidebar-flyout]');
  await expect(flyout).toHaveAttribute('data-workspace-sidebar-flyout', 'true');
  await expect(tree).toHaveCount(0);
  await page.clock.resume();
  await expect(row).toBeInViewport();
  await expect(row).toHaveAttribute('data-sidebar-locate-highlight', 'true');
  await testInfo.attach('cold-tree-file', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
});

test('a new reveal cancels a pending file reveal without taking focus back', async ({
  mount,
  page,
}) => {
  const props = { collapsed: true, revealDelay: 900 };
  const component = await installPausedClock(page, () =>
    mount(SidebarTabsPreview, {
      props: {
        ...props,
        locate: {
          sidebarTabId: 'files',
          type: 'file',
          filePath: '/preview/sidebar-tabs/src/Sidebar.svelte',
        },
      },
    }),
  );
  await component.locator('[data-sidebar-preview-locate]').click();
  // Step past the 150 ms reveal timer so the slow file expansion is actually in flight.
  await page.clock.runFor(200);
  await expect(component.locator('[data-sidebar-section="files"]')).toBeVisible();
  await expect(page.locator('[data-sidebar-tabs-preview]')).toHaveAttribute(
    'data-sidebar-file-reveal-count',
    '1',
  );
  await component.update({ props: { ...props, locate: note } });
  await component.locator('[data-sidebar-preview-locate]').click();
  await page.clock.runFor(200);
  const row = component.locator(`[data-note-id="${note.noteId}"]`);
  await expect(row).toBeInViewport();
  await expect(row).toHaveAttribute('data-sidebar-locate-highlight', 'true');
  // Let the superseded expansion land; it must not steal the selection or focus.
  await page.clock.runFor(900);
  await expect(component.locator('[data-sidebar-section="context"]')).toBeVisible();
  await expect(component.locator('[data-sidebar-section="files"]')).not.toBeVisible();
  await expect
    .poll(() => row.evaluate((element) => element.contains(document.activeElement)))
    .toBe(true);
});

test('a cancelled file reveal does not replay after returning to the workspace', async ({
  mount,
  page,
}) => {
  const filePath = '/preview/sidebar-tabs/src/Sidebar.svelte';
  const props = {
    revealDelay: 900,
    locate: { sidebarTabId: 'files', type: 'file', filePath },
  };
  const component = await installPausedClock(page, () => mount(SidebarTabsPreview, { props }));
  await component.locator('[data-sidebar-preview-locate]').click();
  // Step past the 150 ms reveal timer so the slow file expansion is in flight before cancelling.
  await page.clock.runFor(200);
  await expect(component.locator('[data-sidebar-section="files"]')).toBeVisible();
  await expect(page.locator('[data-sidebar-tabs-preview]')).toHaveAttribute(
    'data-sidebar-file-reveal-count',
    '1',
  );
  await component.update({ props: { ...props, active: false } });
  const draft = component.getByRole('textbox', { name: 'Workspace draft' });
  await draft.focus();
  await component.update({ props: { ...props, active: true } });
  // Advance past the 900 ms expansion so the file row renders while back in the workspace.
  await page.clock.runFor(1000);
  const row = component.locator(`[data-file-path="${filePath}"]`);
  await expect(row).toBeVisible();
  // Step past any 150 ms reveal timer or observer that an uncancelled request would run.
  await page.clock.runFor(300);
  await expect(row).not.toHaveAttribute('data-sidebar-locate-highlight', 'true');
  await expect(draft).toBeFocused();
});
