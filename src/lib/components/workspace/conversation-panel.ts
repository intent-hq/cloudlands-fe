import {
  findConversationPanelId,
  selectPanels,
  selectFocusedPanelId,
} from '$store/renderer/slices/panel-layout/panel-layout-selectors';
import { store } from '$store/renderer/store';

export function conversationPanelId(layoutId: string) {
  return findConversationPanelId(
    selectPanels.select(store.state, layoutId),
    selectFocusedPanelId.select(store.state, layoutId),
  );
}
