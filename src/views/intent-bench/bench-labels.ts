import { m } from '$shared/paraglide/messages.js';

export function benchLabelItems(labels: readonly string[], current?: string | null) {
  return [
    { id: 'label-new', label: m.home_workspaceLabel_new_label() },
    ...(current ? [{ id: 'label-clear', label: m.home_workspaceLabel_remove_label() }] : []),
    ...labels.map((label) => ({
      id: 'label:' + label,
      label,
      checked: current?.trim().toLocaleLowerCase() === label.toLocaleLowerCase(),
    })),
  ];
}
