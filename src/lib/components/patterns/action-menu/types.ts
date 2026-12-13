import type { IconDefinition } from '$lib/icons/phosphor-icons';

interface ActionBase {
  id: string;
  label: string;
  description?: string;
  icon?: IconDefinition;
  shortcut?: string;
  disabled?: boolean;
  disabledReason?: string;
  when?: boolean;
  group?: string;
  /** Optional command identity, used to reject duplicate targets in the same scope. */
  commandId?: string;
  closeOnSelect?: boolean;
}

interface CommandAction extends ActionBase {
  kind: 'action';
  destructive?: boolean;
  checked?: never;
  children?: never;
}

interface CheckboxAction extends ActionBase {
  kind: 'checkbox';
  checked: boolean;
  indeterminate?: boolean;
  /** `switch` for an on/off setting; the default check marks membership in a set. */
  indicator?: 'check' | 'switch';
  destructive?: never;
  children?: never;
}

export interface RadioAction extends ActionBase {
  kind: 'radio';
  value: string;
  swatch?: string;
  checked?: never;
  destructive?: never;
  children?: never;
}

interface RadioGroupAction extends ActionBase {
  kind: 'radio-group';
  value: string;
  presentation?: 'swatches';
  children: readonly RadioAction[];
  checked?: never;
  destructive?: never;
}

interface ContainerAction extends ActionBase {
  kind: 'submenu' | 'section';
  children: readonly ActionDefinition[];
  checked?: never;
  destructive?: never;
}

interface LabelAction extends ActionBase {
  kind: 'label';
  checked?: never;
  destructive?: never;
  children?: never;
}

/** Compatibility for existing command arrays. New definitions should specify kind. */
interface LegacyAction extends ActionBase {
  kind?: undefined;
  destructive?: boolean;
  checked?: boolean;
  children?: readonly ActionDefinition[];
}

export type ActionDefinition =
  CommandAction | CheckboxAction | RadioGroupAction | ContainerAction | LabelAction | LegacyAction;

export type ResolvedAction = ActionDefinition | RadioAction;

export type ActionHandler = (id: string, event: Event) => void;

export interface ActionSplit {
  visible: ActionDefinition[];
  overflow: ActionDefinition[];
}
