import {
  selectFocusedPanelId,
  selectPanels,
} from '$store/renderer/slices/panel-layout/panel-layout-selectors';
import type { PanelState } from '$store/renderer/slices/panel-layout/panel-layout-types';
import { store } from '$store/renderer/store';

export function conversationPanelId(layoutId: string) {
  const panels = selectPanels.select(store.state, layoutId);
  const focusedId = selectFocusedPanelId.select(store.state, layoutId);
  const showsConversation = (panel: PanelState) =>
    panel.tabs.some((tab) => tab.id === panel.activeTabId && tab.type === 'agent');
  const focused = focusedId ? panels[focusedId] : undefined;
  if (focused && showsConversation(focused)) return focused.id;
  return Object.values(panels).find(showsConversation)?.id;
}
