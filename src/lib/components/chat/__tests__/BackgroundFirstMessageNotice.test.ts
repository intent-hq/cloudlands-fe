/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { store as appStore } from '$store/renderer/store';
import { startRootStoreLifecycle } from '$store/renderer/root-store-lifecycle';
import type { WorkspaceBackgroundFirstMessageDelivery } from '$store/renderer/slices/workspace-initializer/workspace-initializer-types';
import {
  workspaceBackgroundFirstMessageAttachmentRemoved,
  workspaceBackgroundFirstMessageDeliveryCleared,
  workspaceBackgroundFirstMessageDeliveryStarted,
  workspaceBackgroundFirstMessageRetryRequested,
} from '$store/renderer/slices/workspace-initializer/workspace-initializer-slice';
import BackgroundFirstMessageNotice from '../BackgroundFirstMessageNotice.svelte';

let disposeStore: (() => void) | undefined;

beforeEach(() => {
  disposeStore = startRootStoreLifecycle(appStore, { startSagas: () => [] });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  appStore.dispatch(workspaceBackgroundFirstMessageDeliveryCleared('ws-1'));
  disposeStore?.();
  disposeStore = undefined;
});

const failedDelivery: WorkspaceBackgroundFirstMessageDelivery = {
  workspaceId: 'ws-1',
  agentId: 'agent-1',
  admission: 'host/owner',
  status: 'failed',
  stage: 'attachments',
  error: 'attachment-placement-failed',
  heldMessage: {
    content: 'Please investigate the crash',
    imageBlocks: [],
    contextReferences: [],
  },
  stagedItems: [
    {
      id: 'file-1',
      type: 'file',
      label: 'crash.log',
      sourcePath: '/tmp/crash.log',
      placementStatus: 'failed',
      placementError: 'file not found',
    },
  ],
};

describe('BackgroundFirstMessageNotice', () => {
  it('stays hidden while initial background delivery is still sending', () => {
    appStore.dispatch(
      workspaceBackgroundFirstMessageDeliveryStarted({
        ...failedDelivery,
        status: 'sending',
        stage: undefined,
        error: undefined,
      }),
    );
    render(BackgroundFirstMessageNotice, {
      props: { workspaceId: 'ws-1', agentId: 'agent-1', isInitialWorkspaceAgent: true },
    });
    expect(screen.queryByTestId('background-first-message-notice')).toBeNull();
  });

  it('renders the retained prompt, failed attachment, and dispatches retry/dismiss/remove', async () => {
    appStore.dispatch(workspaceBackgroundFirstMessageDeliveryStarted(failedDelivery));
    const dispatchSpy = vi.spyOn(appStore, 'dispatch');
    render(BackgroundFirstMessageNotice, {
      props: { workspaceId: 'ws-1', agentId: 'agent-1', isInitialWorkspaceAgent: true },
    });

    expect(screen.getByTestId('background-first-message-notice')).toBeTruthy();
    expect(screen.getByTestId('background-first-message-prompt').textContent).toContain(
      'Please investigate the crash',
    );
    expect(screen.getByText('crash.log')).toBeTruthy();

    await fireEvent.click(screen.getByTestId('background-first-message-retry'));
    expect(dispatchSpy).toHaveBeenCalledWith(workspaceBackgroundFirstMessageRetryRequested('ws-1'));

    const removeButton = screen.getByLabelText('Remove attachment');
    await fireEvent.click(removeButton);
    expect(dispatchSpy).toHaveBeenCalledWith(
      workspaceBackgroundFirstMessageAttachmentRemoved('ws-1', 'file-1'),
    );

    await fireEvent.click(screen.getByTestId('background-first-message-dismiss'));
    expect(dispatchSpy).toHaveBeenCalledWith(
      workspaceBackgroundFirstMessageDeliveryCleared('ws-1'),
    );
  });

  it('does not render for a different agent in the same workspace', () => {
    appStore.dispatch(workspaceBackgroundFirstMessageDeliveryStarted(failedDelivery));
    render(BackgroundFirstMessageNotice, {
      props: { workspaceId: 'ws-1', agentId: 'agent-other', isInitialWorkspaceAgent: false },
    });
    expect(screen.queryByTestId('background-first-message-notice')).toBeNull();
  });
});
