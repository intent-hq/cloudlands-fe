import type { IconDefinition } from '@fortawesome/free-solid-svg-icons';
import type { Snippet } from 'svelte';
import type { InstalledEditor } from '$store/renderer/slices/external-editors/external-editors-slice';

/**
 * Additional menu action that can be added to the workspace actions menu
 */
export interface MenuAction {
  id: string;
  label: string;
  icon?: IconDefinition;
  /** Custom icon snippet (takes priority over `icon` if both are provided) */
  iconSnippet?: Snippet;
  editor?: InstalledEditor;
  onClick: () => void;
  dividerBefore?: boolean;
  variant?: 'default' | 'destructive';
  shortcut?: string;
  /** Current value shown after the label, such as a submenu's selection. */
  detail?: string;
  detailTone?: 'danger';
  /** Marks the item as active/selected (renders a check indicator). */
  checked?: boolean;
  /** `switch` for an on/off setting; checked items otherwise draw a check. */
  indicator?: 'check' | 'switch';
  /** `false` keeps the menu open after selection, e.g. for a switch. */
  closeOnSelect?: boolean;
  disabled?: boolean;
  /** Why the item is unavailable; disables it and shows below the label. */
  disabledReason?: string;
  /** Child menu items; `onClick` is ignored when set. */
  submenu?: MenuAction[];
  /** Passive explanation shown below the submenu's choices. */
  note?: string;
  /** Checked submenu children are one exclusive radio selection; commands stay separate. */
  selection?: 'single';
}
