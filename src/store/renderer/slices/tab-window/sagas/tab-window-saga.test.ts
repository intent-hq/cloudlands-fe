import { runSaga } from 'redux-saga';
import { describe, expect, it, vi } from 'vitest';
import { createCollection } from '@themislib/themis/utils/collections/collection-utils';

vi.mock('../../panel-layout/sagas/panel-layout-saga', () => ({
  hydrateWorkspaceLayout: function* () {},
}));
vi.mock('$lib/electron-bridge', () => ({ invoke: vi.fn(), isElectron: () => true }));

import { closeBrowserTabRequested } from '../../browser-clients/browser-clients-slice';
import { closeTab, emptyWorkspaceState } from '../../panel-layout/panel-layout-slice';
import type { PanelTab } from '../../panel-layout/panel-layout-types';
import { onTabClosedInWindow } from './tab-window-saga';

const WS = 'ws-1';
const OWN = 'cli-desk';

function run(hidden: PanelTab, liveClientsLoaded = false) {
  const state = {
    panelLayout: {
      byWorkspaceId: {
        [WS]: { ...emptyWorkspaceState, hiddenTabs: createCollection('id', [hidden]) },
      },
    },
    browserClients: {
      ownClientId: OWN,
      liveClients: createCollection('clientId', []),
      liveClientsLoaded: false,
      byWorkspaceId: liveClientsLoaded
        ? { [WS]: { liveClients: createCollection('clientId', []), liveClientsLoaded: true } }
        : {},
    },
  };
  const dispatched: { type: string; payload?: unknown }[] = [];
  return runSaga(
    { dispatch: (action: { type: string }) => dispatched.push(action), getState: () => state },
    onTabClosedInWindow,
    { tabWindowId: 'tw-1', workspaceId: WS, sourceLayoutId: WS, tabId: hidden.id },
  )
    .toPromise()
    .then(() => dispatched);
}

const browserCopy = (overrides: Partial<PanelTab>): PanelTab => ({
  id: 'b1',
  type: 'browser',
  title: 'Example',
  closable: true,
  tabWindowId: 'tw-1',
  ...overrides,
});

describe('tab window close', () => {
  // intent-hq/intent#10555: destroying the copy only dropped it here; the
  // host kept the row and the next load brought the tab back.
  it('closes a mirror on its host, forcing when the host is offline', async () => {
    expect(await run(browserCopy({ hostClientId: 'cli-laptop' }))).toEqual([
      closeBrowserTabRequested('b1', false),
      expect.objectContaining({ type: closeTab.type }),
    ]);
    expect((await run(browserCopy({ hostClientId: 'cli-laptop' }), true))[0]).toEqual(
      closeBrowserTabRequested('b1', true),
    );
  });

  it('only destroys a tab hosted here', async () => {
    const own = await run(browserCopy({ hostClientId: OWN }));
    const unacknowledged = await run(browserCopy({}));
    for (const dispatched of [own, unacknowledged]) {
      expect(dispatched.map((action) => action.type)).toEqual([closeTab.type]);
    }
  });
});
