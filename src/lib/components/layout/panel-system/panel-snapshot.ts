import type { PanelTab } from '$store/renderer/slices/panel-layout/panel-layout-types';

export function panelSnapshot(
  root: HTMLElement,
  tabs: readonly Pick<PanelTab, 'id' | 'type'>[],
  selected: string | null | undefined,
  active: boolean,
) {
  // IDs can embed file paths. Use positions within this panel only.
  const indexes = new Map(tabs.map((tab, index) => [tab.id, index]));
  const selectedIndex = selected == null ? null : (indexes.get(selected) ?? -1);
  const rendered = Array.from(
    root.querySelectorAll<HTMLElement>(':scope > .panel-content > .tab-content-wrapper'),
    (wrapper) => ({
      index: indexes.get(wrapper.dataset.tabId ?? '') ?? -1,
      loaded: wrapper.firstElementChild?.getAttribute('data-component-loaded') === 'true',
    }),
  );
  return {
    active,
    tabs: tabs.map((tab) => tab.type),
    selectedIndex,
    rendered,
    missingSelectedContent:
      active &&
      selectedIndex !== null &&
      (selectedIndex < 0 || !rendered.some(({ index }) => index === selectedIndex)),
  };
}
