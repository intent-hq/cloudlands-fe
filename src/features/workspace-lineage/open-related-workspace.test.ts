import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  steps: [] as string[],
  dispatch: vi.fn(),
  openAndShowWorkspace: vi.fn(),
}));
vi.mock('$store/renderer/store', async () =>
  (await import('$store/renderer/utils/test-helpers/store-mock')).createAppStoreMockModule({
    dispatch: mocks.dispatch,
  }),
);
vi.mock('$lib/utils/show-workspace', () => ({
  openAndShowWorkspace: mocks.openAndShowWorkspace,
}));

import { revealSidebarTabRequested } from '$store/renderer/slices/sidebar-nav/sidebar-nav-slice';
import { openRelatedWorkspace } from './open-related-workspace';

describe('openRelatedWorkspace', () => {
  beforeEach(() => {
    mocks.steps.length = 0;
    mocks.dispatch
      .mockReset()
      .mockImplementation((action: { type: string; payload: unknown }) =>
        mocks.steps.push(`${action.type}:${JSON.stringify(action.payload)}`),
      );
    mocks.openAndShowWorkspace
      .mockReset()
      .mockImplementation((id: string) => (mocks.steps.push(`open:${id}`), Promise.resolve(true)));
  });

  it("selects the target's Related tab before navigating to it", async () => {
    await openRelatedWorkspace('ws-2');
    const reveal = revealSidebarTabRequested('ws-2', 'related');
    expect(mocks.steps).toEqual([`${reveal.type}:${JSON.stringify(reveal.payload)}`, 'open:ws-2']);
  });

  it('resolves false without throwing when navigation fails', async () => {
    mocks.openAndShowWorkspace.mockRejectedValueOnce(new Error('nav'));
    await expect(openRelatedWorkspace('ws-2')).resolves.toBe(false);
  });
});
