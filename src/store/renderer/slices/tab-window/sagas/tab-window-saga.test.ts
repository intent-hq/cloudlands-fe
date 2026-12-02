import { runSaga } from 'redux-saga';
import { describe, expect, it, vi } from 'vitest';
import { createCollection } from '@themislib/themis/utils/collections/collection-utils';

vi.mock('../../panel-layout/sagas/panel-layout-saga', () => ({
  hydrateWorkspaceLayout: function* () {},
}));
vi.mock('$lib/electron-bridge', () => ({ invoke: vi.fn(), isElectron: () => true }));

import { registryRemoteClosesPending } from '../../browser-tab-registry/browser-tab-registry-slice';
import { closeTab, emptyWorkspaceState } from '../../panel-layout/panel-layout-slice';
import type { PanelTab } from '../../panel-layout/panel-layout-types';
import { onTabClosedInWindow } from './tab-window-saga';

const WS = 'ws-1';
const OWN = 'cli-desk';

function run(hidden: PanelTab) {
  const state = {
    panelLayout: {
      byWorkspaceId: {
        [WS]: { ...emptyWorkspaceState, hiddenTabs: createCollection('id', [hidden]) },
      },
    },
    browserClients: { ownClientId: OWN },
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
  it('records the close of a mirror for its host before destroying the copy', async () => {
    expect(await run(browserCopy({ hostClientId: 'cli-laptop' }))).toEqual([
      registryRemoteClosesPending([{ tabId: 'b1', wsId: WS, hostClientId: 'cli-laptop' }]),
      expect.objectContaining({ type: closeTab.type }),
    ]);
  });

  it('only destroys a tab hosted here', async () => {
    const own = await run(browserCopy({ hostClientId: OWN }));
    const unacknowledged = await run(browserCopy({}));
    for (const dispatched of [own, unacknowledged]) {
      expect(dispatched.map((action) => action.type)).toEqual([closeTab.type]);
    }
  });
});
