import { fireEvent, waitFor, within } from '@testing-library/svelte';
import { waitForClosingLayers, waitForLayerExit } from './layer-exit';

/**
 * Unit-test (jsdom) helpers for a row's `RowActions` "…" menu. A row region may hold
 * several menus (a shared workspace and its guests), so each trigger in `row` is opened
 * in turn until one offers `name`.
 */

function menuTriggers(row: HTMLElement): HTMLElement[] {
  return within(row)
    .queryAllByRole('button')
    .filter((button) => button.getAttribute('aria-haspopup') === 'menu');
}

function openMenuOf(trigger: HTMLElement): HTMLElement | null {
  const id = trigger.getAttribute('aria-controls');
  const menu = id ? document.getElementById(id) : null;
  return menu?.getAttribute('data-state') === 'open' ? menu : null;
}

/** The menu item `name` from the first of `row`'s action menus that has it, left open. */
async function openRowAction(row: HTMLElement, name: string | RegExp): Promise<HTMLElement> {
  await waitForClosingLayers();
  const triggers = menuTriggers(row);
  if (triggers.length === 0) throw new Error('The row has no actions menu.');
  for (const trigger of triggers) {
    await fireEvent.click(trigger);
    const menu = await waitFor(() => {
      const open = openMenuOf(trigger);
      if (!open) throw new Error('The actions menu did not open.');
      return open;
    });
    const item = within(menu).queryByRole('menuitem', { name });
    if (item) return item;
    await fireEvent.keyDown(menu, { key: 'Escape' });
    await waitForLayerExit(menu);
  }
  throw new Error(`No actions menu in the row offers ${String(name)}.`);
}

/** Whether a menu item from {@link openRowAction} is disabled. */
function isRowActionDisabled(item: HTMLElement): boolean {
  return item.getAttribute('aria-disabled') === 'true' || item.hasAttribute('data-disabled');
}

/** Pick `name` from `row`'s actions menu and wait for the menu to close. */
export async function clickRowAction(row: HTMLElement, name: string | RegExp): Promise<void> {
  const item = await openRowAction(row, name);
  await fireEvent.click(item);
  await waitForLayerExit(item);
}

/** Read whether `name` is disabled in `row`'s actions menu, then close the menu. */
export async function rowActionDisabled(row: HTMLElement, name: string | RegExp): Promise<boolean> {
  const item = await openRowAction(row, name);
  const disabled = isRowActionDisabled(item);
  await fireEvent.keyDown(item, { key: 'Escape' });
  await waitForLayerExit(item);
  return disabled;
}

/** Whether any of `row`'s actions menus offers `name`; leaves every menu closed. */
export async function hasRowAction(row: HTMLElement, name: string | RegExp): Promise<boolean> {
  try {
    await rowActionDisabled(row, name);
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('No actions menu')) return false;
    if (error instanceof Error && error.message === 'The row has no actions menu.') return false;
    throw error;
  }
}
