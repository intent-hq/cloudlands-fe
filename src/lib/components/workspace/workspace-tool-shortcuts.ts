import { conversationPanelId } from './conversation-panel';
import { openWorkspaceBrowser } from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
import { openTabInRightmostColumnRequested } from '$store/renderer/slices/panel-layout/panel-layout-slice';
import { createPanelTerminalRequested } from '$store/renderer/slices/terminals/terminals-slice';
import { store as appStore } from '$store/renderer/store';
import { m } from '$shared/paraglide/messages.js';

export function workspaceToolShortcuts(useAdjacentTools: () => boolean, browserPanel: boolean) {
  return {
    onCreateTerminal: (workspaceId: string) => {
      const source = useAdjacentTools() && conversationPanelId(workspaceId);
      appStore.dispatch(
        source
          ? createPanelTerminalRequested(workspaceId, source, 'adjacent')
          : createPanelTerminalRequested(workspaceId),
      );
    },
    ...(browserPanel
      ? {
          onCreateBrowser: (workspaceId: string) => {
            const source = useAdjacentTools() && conversationPanelId(workspaceId);
            if (source) {
              appStore.dispatch(openWorkspaceBrowser(workspaceId, 'about:blank', source));
              return;
            }
            appStore.dispatch(
              openTabInRightmostColumnRequested(workspaceId, {
                type: 'browser',
                title: m.layout_tabTypes_browser_title(),
                browserUrl: 'about:blank',
                closable: true,
              }),
            );
          },
        }
      : {}),
  };
}
