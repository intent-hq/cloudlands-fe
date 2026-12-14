import type { GenericAction } from '@themislib/themis/types';
import type { Task } from 'redux-saga';
import { all, call, join, put, type SagaGenerator } from 'typed-redux-saga';

import { isElectron } from '$lib/electron-bridge';
import {
  isWorkspaceCommandPayload,
  type WorkspaceCommandPayload,
} from '$shared/ipc/workspace-command-payloads';
import { createLogger } from '$lib/utils/client-logger';
import { isFocusInTerminal } from '$lib/utils/keyboardShortcuts';
import { navigateToAppRouteSaga } from '$lib/utils/show-workspace';
import { dispatchWindowEvent } from '$lib/utils/window-events';
import { takeEveryFromElectronChannel } from '../../../utils/ipc-channel';
import { browserTabZoomRequested } from '../../browser/browser-slice';
import type { BrowserZoomAction } from '../../browser/browser-types';
import { createNoteRequested } from '../../note-read-tracking/note-read-tracking-slice';
import {
  selectActiveTabInPanel,
  selectConversationPanelId,
  selectFocusedPanelId,
} from '../../panel-layout/panel-layout-selectors';
import {
  closeActiveTab,
  openTabInRightmostColumnRequested,
  reopenClosedTab,
  selectNextTab,
  selectPreviousTab,
} from '../../panel-layout/panel-layout-slice';
import { setShowCreateModal } from '../../sidebar-nav/sidebar-nav-slice';
import {
  createPanelTerminalRequested,
  createTerminalRequested,
} from '../../terminals/terminals-slice';
import { selectDesktopViewId } from '../../machine-rail/machine-rail-selectors';
import { desktopView } from '$shared/desktop-views';
import { openWorkspaceBrowser } from '../../workspace-navigation/workspace-navigation-slice';
import { createAgentRequested } from '../../workspace-agents/workspace-agents-slice';

const logger = createLogger('MenuIpcSaga');
const bufferPolicy = {
  kind: 'lossless' as const,
  rationale: 'Discrete menu commands must retain arrival order and must not be dropped.',
};
let running = false;

function* navigate(path: string | null): SagaGenerator<void> {
  if (typeof path !== 'string' || path.length === 0) return;
  if (path === '/?create=true' || path === '/workspace/new') {
    yield* put(setShowCreateModal(true));
    return;
  }
  // Window ▸ Recent Workspaces sends a workspace route: open its tab too.
  try {
    yield* call(navigateToAppRouteSaga, path);
  } catch (error) {
    logger.warn('Failed to navigate from menu IPC', { path, error });
  }
}

function* putForWorkspace(
  data: WorkspaceCommandPayload | null,
  makeAction: (workspaceId: string) => GenericAction,
): SagaGenerator<void> {
  if (isWorkspaceCommandPayload(data)) yield* put(makeAction(data.workspaceId));
}

function* newAgent(data: WorkspaceCommandPayload | null): SagaGenerator<void> {
  if (!isWorkspaceCommandPayload(data)) return;
  const workspaceId = data.workspaceId;
  const focusInTerminal = yield* call(isFocusInTerminal);
  if (focusInTerminal) {
    yield* call(() => dispatchWindowEvent('workspace:new-terminal', { workspaceId }));
    return;
  }
  yield* put(createAgentRequested(workspaceId));
}

function* adjacentConversation(workspaceId: string): SagaGenerator<string | undefined> {
  if (!desktopView(yield* selectDesktopViewId.effect()).adjacentTools) return;
  return yield* selectConversationPanelId.effect(workspaceId);
}

function* newBrowser(data: WorkspaceCommandPayload | null): SagaGenerator<void> {
  if (!isWorkspaceCommandPayload(data)) return;
  const workspaceId = data.workspaceId;
  const source = yield* adjacentConversation(workspaceId);
  if (source) {
    yield* put(openWorkspaceBrowser(workspaceId, 'about:blank', source));
    return;
  }
  yield* put(
    openTabInRightmostColumnRequested(workspaceId, {
      type: 'browser',
      title: 'Browser',
      browserUrl: 'about:blank',
      closable: true,
    }),
  );
}

function* zoom(
  data: WorkspaceCommandPayload | null,
  action: BrowserZoomAction,
): SagaGenerator<void> {
  if (!isWorkspaceCommandPayload(data)) return;
  const workspaceId = data.workspaceId;
  const panelId = yield* selectFocusedPanelId.effect(workspaceId);
  if (!panelId) return;
  const tab = yield* selectActiveTabInPanel.effect(workspaceId, panelId);
  if (tab?.type === 'browser') yield* put(browserTabZoomRequested(workspaceId, tab.id, action));
}

export function* menuIpcSaga(): SagaGenerator<void> {
  if (!isElectron() || running) return;
  running = true;
  const options = { bufferPolicy };
  try {
    const tasks: Task[] = [
      yield* takeEveryFromElectronChannel<string | null>('navigate', navigate, options),
      yield* takeEveryFromElectronChannel<WorkspaceCommandPayload | null>(
        'menu:new-agent',
        newAgent,
        options,
      ),
      yield* takeEveryFromElectronChannel<WorkspaceCommandPayload | null>(
        'menu:new-note',
        function* (data) {
          yield* putForWorkspace(data, createNoteRequested);
        },
        options,
      ),
      yield* takeEveryFromElectronChannel<WorkspaceCommandPayload | null>(
        'menu:new-terminal',
        function* (data) {
          if (!isWorkspaceCommandPayload(data)) return;
          const source = yield* adjacentConversation(data.workspaceId);
          yield* put(
            source
              ? createPanelTerminalRequested(data.workspaceId, source, 'adjacent')
              : createTerminalRequested(data.workspaceId),
          );
        },
        options,
      ),
      yield* takeEveryFromElectronChannel<WorkspaceCommandPayload | null>(
        'menu:new-browser',
        newBrowser,
        options,
      ),
      yield* takeEveryFromElectronChannel<WorkspaceCommandPayload | null>(
        'menu:close-tab',
        function* (data) {
          yield* putForWorkspace(data, closeActiveTab);
        },
        options,
      ),
      yield* takeEveryFromElectronChannel<WorkspaceCommandPayload | null>(
        'menu:reopen-closed-tab',
        function* (data) {
          yield* putForWorkspace(data, reopenClosedTab);
        },
        options,
      ),
      yield* takeEveryFromElectronChannel<WorkspaceCommandPayload | null>(
        'menu:select-previous-tab',
        function* (data) {
          yield* putForWorkspace(data, selectPreviousTab);
        },
        options,
      ),
      yield* takeEveryFromElectronChannel<WorkspaceCommandPayload | null>(
        'menu:select-next-tab',
        function* (data) {
          yield* putForWorkspace(data, selectNextTab);
        },
        options,
      ),
      yield* takeEveryFromElectronChannel<WorkspaceCommandPayload | null>(
        'menu:zoom-in',
        function* (data) {
          yield* zoom(data, 'in');
        },
        options,
      ),
      yield* takeEveryFromElectronChannel<WorkspaceCommandPayload | null>(
        'menu:zoom-out',
        function* (data) {
          yield* zoom(data, 'out');
        },
        options,
      ),
      yield* takeEveryFromElectronChannel<WorkspaceCommandPayload | null>(
        'menu:reset-zoom',
        function* (data) {
          yield* zoom(data, 'reset');
        },
        options,
      ),
    ];
    yield* all(tasks.map((task) => join(task)));
  } finally {
    running = false;
  }
}
