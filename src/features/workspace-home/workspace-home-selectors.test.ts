import { beforeEach, describe, expect, it } from 'vitest';
import { store } from '$store/renderer/store';
import { WorkspaceStatusEnum } from '$shared/types';
import type { WorkspaceHome } from '$shared/types/workspace-home';
import { setWorkspaceEntity } from '$store/renderer/slices/workspace/workspace-slice';
import { labelWorkspace } from '../../test/fixtures/workspace-labels-state';
import { selectHomeOpeningNodeId } from './workspace-home-selectors';

const WS = 'ws-home-opening';
const home = (extra: Partial<WorkspaceHome> = {}): WorkspaceHome => ({
  homeId: 'h-1',
  nodeId: 'node-mac',
  name: 'Mac mini',
  state: 'attached',
  since: '2026-12-01T00:00:00Z',
  ...extra,
});
const openingNode = () => selectHomeOpeningNodeId.select(store.state, WS);

beforeEach(() => store.init());

describe('selectHomeOpeningNodeId', () => {
  it('names the machine while the home checkout or setup runs there', () => {
    store.dispatch(
      setWorkspaceEntity(labelWorkspace(WS, { home: home({ setup: { state: 'pending' } }) })),
    );
    expect(openingNode()).toBe('node-mac');
    store.dispatch(
      setWorkspaceEntity(labelWorkspace(WS, { home: home({ setup: { state: 'running' } }) })),
    );
    expect(openingNode()).toBe('node-mac');
  });

  it('is empty once the opening failed or finished', () => {
    store.dispatch(
      setWorkspaceEntity(
        labelWorkspace(WS, { home: home({ setup: { state: 'failed', exitCode: 1 } }) }),
      ),
    );
    expect(openingNode()).toBe('');
    store.dispatch(setWorkspaceEntity(labelWorkspace(WS, { home: home() })));
    expect(openingNode()).toBe('');
  });

  it('is empty for a retired workspace, whose surface shows no banner', () => {
    store.dispatch(
      setWorkspaceEntity(
        labelWorkspace(WS, {
          status: WorkspaceStatusEnum.Retired,
          home: home({ setup: { state: 'running' } }),
        }),
      ),
    );
    expect(openingNode()).toBe('');
  });
});
