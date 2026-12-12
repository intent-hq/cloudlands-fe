import type { ActionDefinition } from '$lib/components/patterns/collection';
import type { MachineRole } from '$shared/types/remote-machines';

/** Inline role selector data for one row when `machineRoles: 1` is active. */
export interface MachineRoleControl {
  rowId: string;
  name: string;
  value: MachineRole;
  owner: boolean;
  saving: boolean;
  onChange: (role: MachineRole) => void;
}

/**
 * What the ordered machine list adds to one row (`machineOrder: 1`): the
 * owner's Move up / Move down items appended to the row's own menu, plus an
 * optional inline role selector when `machineRoles: 1` is advertised.
 */
export interface MachineOrderControls {
  actions: ActionDefinition[];
  /** Handles a Move up / Move down item; false for the row's own actions. */
  onAction: (id: string) => boolean;
  /** Per-row placement role (`machineRoles: 1`); omitted on older backends. */
  role?: MachineRoleControl;
}

/** Merge the row's own menu items with the list's Move up / Move down items. */
export function withOrderActions(
  own: ActionDefinition[],
  order: MachineOrderControls | undefined,
): ActionDefinition[] {
  return order ? [...own, ...order.actions] : own;
}
