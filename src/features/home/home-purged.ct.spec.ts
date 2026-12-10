import { expect, test } from '../../test/ct-test';
import Preview from './home.preview.svelte';

// An archived workspace whose folder was purged (`Retired`, PROTOCOL §5.1) is
// presented as archived: there is no Retired chip, it appears only under
// Archived (list and board), and All, Needs you and Running never show it.
test('Home shows purged workspaces under Archived, with no Retired chip', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const component = await mount(Preview, { props: { scenario: 'purged', height: 880 } });
  const purged = component.locator('[data-home-workspace="home-retired"]');
  const filters = component.getByRole('group', { name: 'Status', exact: true });

  const chips = await filters.getByRole('button').allInnerTexts();
  const labels = chips.map((text) => text.replace(/\d+$/, '').trim());
  expect(labels.at(-1)).toBe('Archived');
  expect(labels).not.toContain('Retired');

  await expect(component.locator('[data-home-workspace]').first()).toBeVisible();
  await expect(purged).toHaveCount(0);
  for (const name of ['Needs you', 'Running']) {
    await filters.getByRole('button', { name, exact: false }).first().click();
    await expect(purged).toHaveCount(0);
  }

  await filters.getByRole('button', { name: 'Archived', exact: false }).first().click();
  await expect(purged).toHaveCount(1);
  await expect(purged).not.toContainText('Retired');

  await component.getByRole('button', { name: 'Board view', exact: true }).click();
  const board = component.locator('[data-home-board]');
  await expect(board.getByRole('region', { name: 'Archived', exact: true })).toBeVisible();
  await expect(board.locator('[data-home-workspace="home-retired"]')).toHaveCount(1);
});

// Under Archived, a purged list row keeps the inline "Workspace purged" pill;
// on Board and Lineage cards, archived and purged states move into a tucked
// card footer ("Archived" / "Archived · Purged") below the card face.
test('Home marks purged rows with a pill in List view and tucked footers on Board cards', async ({
  mount,
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const component = await mount(Preview, { props: { scenario: 'purged', height: 880 } });
  const filters = component.getByRole('group', { name: 'Status', exact: true });
  await filters.getByRole('button', { name: 'Archived', exact: false }).first().click();

  const purged = component.locator('[data-home-workspace="home-retired"]');
  const pill = purged.locator('[data-home-workspace-purged]');
  await expect(pill).toHaveText('Workspace purged');
  await expect(
    component.locator('[data-home-workspace="home-archived"] [data-home-workspace-purged]'),
  ).toHaveCount(0);
  await expect(component.locator('[data-home-workspace-purged]')).toHaveCount(1);

  const pillBox = await pill.boundingBox();
  const statusBox = await purged.locator('[data-home-status]').boundingBox();
  const timeBox = await purged.locator('[data-home-row-time]').boundingBox();
  expect(pillBox && statusBox && timeBox).toBeTruthy();
  expect(pillBox!.x + pillBox!.width).toBeLessThanOrEqual(statusBox!.x);
  expect(statusBox!.x).toBeLessThan(timeBox!.x);

  await component.getByRole('button', { name: 'Board view', exact: true }).click();
  const board = component.locator('[data-home-board]');

  const retiredCard = board.locator('[data-home-workspace="home-retired"]');
  const archivedCard = board.locator('[data-home-workspace="home-archived"]');
  const retiredFooter = retiredCard.locator('[data-home-workspace-purged]');
  const archivedFooter = archivedCard.locator('[data-home-workspace-archived]');

  await expect(retiredFooter).toHaveText('Archived · Purged');
  await expect(retiredFooter).toHaveAttribute('data-home-card-lifecycle-footer', 'purged');
  await expect(archivedFooter).toHaveText('Archived');
  await expect(archivedFooter).toHaveAttribute('data-home-card-lifecycle-footer', 'archived');
  await expect(archivedCard.locator('[data-home-workspace-purged]')).toHaveCount(0);
  await expect(board.locator('[data-home-workspace-purged]')).toHaveCount(1);

  for (const card of [retiredCard, archivedCard]) {
    const geometry = await card.evaluate((element) => {
      const cardRect = element.getBoundingClientRect();
      const faceRect = element.querySelector('[data-home-card-face]')?.getBoundingClientRect();
      const metaRect = element.querySelector('[data-home-card-footer]')?.getBoundingClientRect();
      const trayRect = element
        .querySelector('[data-home-card-lifecycle-footer]')
        ?.getBoundingClientRect();
      return {
        cardWidth: cardRect.width,
        faceWidth: faceRect?.width ?? 0,
        faceBottom: faceRect?.bottom ?? 0,
        metaHeight: metaRect?.height ?? 0,
        trayWidth: trayRect?.width ?? 0,
        trayTop: trayRect?.top ?? 0,
        trayBottom: trayRect?.bottom ?? 0,
        cardBottom: cardRect.bottom,
      };
    });
    expect(Math.abs(geometry.trayWidth - geometry.faceWidth)).toBeLessThanOrEqual(1);
    expect(geometry.trayTop).toBeGreaterThanOrEqual(geometry.faceBottom - 1);
    expect(geometry.trayBottom).toBeLessThanOrEqual(geometry.cardBottom + 1);
    expect(geometry.metaHeight).toBeLessThanOrEqual(28);
  }

  await testInfo.attach('board-archived-purged-footers', {
    body: await page.screenshot({ path: testInfo.outputPath('board-archived-purged-footers.png') }),
    contentType: 'image/png',
  });

  await filters.getByRole('button', { name: 'All', exact: false }).first().click();
  await expect(board.locator('[data-home-workspace]').first()).toBeVisible();
  await expect(board.locator('[data-home-card-lifecycle-footer]')).toHaveCount(0);
});

test('Home Lineage shows tucked archived footer without clipping card content', async ({
  mount,
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const component = await mount(Preview, { props: { scenario: 'lineage', height: 780 } });
  const filters = component.getByRole('group', { name: 'Status', exact: true });
  await filters.getByRole('button', { name: 'Archived', exact: false }).first().click();

  const lineage = component.locator('[data-home-lineage]');
  const archivedCard = lineage.locator('[data-home-workspace="home-archived"]');
  const contextAncestor = lineage.locator('[data-home-workspace="home-waiting"]');

  await expect(archivedCard.locator('[data-home-card-lifecycle-footer="archived"]')).toHaveText(
    'Archived',
  );
  await expect(contextAncestor.locator('[data-home-card-lifecycle-footer]')).toHaveCount(0);
  await expect(lineage.locator('[data-home-workspace="home-complete"]')).toHaveCount(0);

  const overflow = await archivedCard.evaluate((element) => ({
    horizontal: element.scrollWidth - element.clientWidth,
    vertical: element.scrollHeight - element.clientHeight,
  }));
  expect(overflow.horizontal).toBeLessThanOrEqual(0);
  expect(overflow.vertical).toBeLessThanOrEqual(0);

  await testInfo.attach('lineage-archived-footer', {
    body: await page.screenshot({ path: testInfo.outputPath('lineage-archived-footer.png') }),
    contentType: 'image/png',
  });
});

test('Home Lineage shows archived children as faded selectable context under All', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const component = await mount(Preview, { props: { scenario: 'lineage', height: 780 } });

  const lineage = component.locator('[data-home-lineage]');
  const archivedNode = lineage.locator('[data-home-lineage-card="home-archived"]');
  const archivedCard = archivedNode.locator('[data-home-workspace="home-archived"]');

  await expect(archivedNode).toHaveAttribute('data-home-lineage-context', 'true');
  await expect(archivedCard.locator('[data-home-card-lifecycle-footer="archived"]')).toHaveText(
    'Archived',
  );
  await archivedCard.click();
  await expect(component.getByRole('region', { name: 'Workspace preview' })).toContainText(
    'Explore alternative layouts',
  );
});
