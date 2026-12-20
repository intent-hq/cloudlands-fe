import type { ActionDefinition } from '$lib/components/patterns/collection';

/**
 * What the ordered machine list adds to one row (`machineOrder: 1`): the
 * owner's Move up / Move down items and, with `machineRoles: 1`, the runner
 * role radio group appended to the row's ellipsis menu.
 */
export interface MachineOrderControls {
  actions: ActionDefinition[];
  /** Handles an ordered-list menu item; false for the row's own actions. */
  onAction: (id: string) => boolean;
}

/** Merge the row's own menu items with the list's menu items. */
export function withOrderActions(
  own: ActionDefinition[],
  order: MachineOrderControls | undefined,
): ActionDefinition[] {
  return order ? [...own, ...order.actions] : own;
}
