/**
 * Wire-contract tests for SetupScriptBanner (PROTOCOL §5.25).
 *
 * Asserts that the banner calls `workspace.getSetupScript` with the correct
 * `workspaceId` and hides when the daemon returns a non-empty script.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, waitFor } from '@testing-library/svelte';

// Mock the backend transport
const {
  backendRequestMock,
  mockWorkspace,
  mockDismissed,
  mockBannerStateHydrated,
  mockHostAdministrationDenied,
  mockDispatch,
  recordLastUsedMock,
} = vi.hoisted(() => ({
  backendRequestMock: vi.fn(),
  mockWorkspace: { value: { id: 'ws-test', repositoryPath: '/test/repo' } as any },
  mockDismissed: { value: false },
  mockBannerStateHydrated: { value: true },
  mockHostAdministrationDenied: { value: false },
  mockDispatch: vi.fn(),
  recordLastUsedMock: vi.fn(),
}));

vi.mock('$features/setup-scripts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$features/setup-scripts')>()),
  recordLastUsedSetupScript: recordLastUsedMock,
}));

vi.mock('$lib/client/live/backend-transport', async () =>
  (await import('../../../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    backendRequest: backendRequestMock,
    backendSubscribe: vi.fn(async () => ({ subscriptionId: 'sub-1' })),
    backendUnsubscribe: vi.fn(async () => {}),
    onBackendNotification: vi.fn(() => () => {}),
    onBackendReconnected: vi.fn(() => () => {}),
    detectLiveStateCapability: vi.fn(async () => false),
    isBackendAvailable: () => true,
    BackendError: class BackendError extends Error {},
  }),
);

// Mock selectors
vi.mock('$store/renderer/slices/workspace/workspace-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/workspace/workspace-selectors')
  >()),
  selectWorkspaceById: vi.fn(() => ({
    subscribe: (fn: (value: any) => void) => {
      fn(mockWorkspace.value);
      return () => {};
    },
  })),
}));

vi.mock('$store/renderer/slices/setup-scripts/setup-scripts-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/setup-scripts/setup-scripts-selectors')
  >()),
  selectIsSetupScriptBannerDismissed: vi.fn(() => ({
    subscribe: (fn: (value: boolean) => void) => {
      fn(mockDismissed.value);
      return () => {};
    },
  })),
  selectIsSetupScriptBannerStateHydrated: vi.fn(() => ({
    subscribe: (fn: (value: boolean) => void) => {
      fn(mockBannerStateHydrated.value);
      return () => {};
    },
  })),
}));

// Mock appStore dispatch
// These terminal tests never read Git status or admit a principal.
vi.mock('$store/renderer/slices/principal/principal-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/principal/principal-selectors')
  >()),
  selectPrincipalActionContext: { select: () => null },
  selectHostAdministrationDenied: vi.fn(() => ({
    subscribe: (fn: (value: boolean) => void) => {
      fn(mockHostAdministrationDenied.value);
      return () => {};
    },
  })),
}));
vi.mock('$store/renderer/store', async () => ({
  store: (await import('$store/renderer/utils/test-helpers/selector-runtime')).withSelectorRuntime({
    dispatch: mockDispatch,
  }),
}));

// Mock logger
vi.mock('$lib/utils/client-logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
  }),
}));

// Mock terminal history tracker
const { mockHistories } = vi.hoisted(() => ({
  mockHistories: {
    value: [] as Array<{ commands: Array<{ command: string; timestamp: number }> }>,
  },
}));
vi.mock('$features/terminal/terminal-history-tracker', () => ({
  terminalHistoryTracker: {
    updateCounter: {
      subscribe: vi.fn((fn: (value: number) => void) => {
        fn(0);
        return () => {};
      }),
    },
    getHistoriesForWorkspace: vi.fn(() => mockHistories.value),
    getHistory: vi.fn(() => null),
  },
}));

// Mock CodeEditor component to avoid monaco-editor imports
vi.mock('$lib/components/editor/CodeEditor.svelte', async () => {
  const { default: MockCodeEditor } = await import('./mocks/MockCodeEditor.svelte');
  return { default: MockCodeEditor };
});

// Mock all FA icons
vi.mock('svelte-fa', async () => {
  const { default: MockFa } = await import('./mocks/MockFa.svelte');
  return { default: MockFa };
});

// Mock button component
vi.mock('$lib/components/ui/button', async () => {
  const { default: MockButton } = await import('./mocks/MockButton.svelte');
  return { Button: MockButton };
});

// Mock svelte transitions
vi.mock('svelte/transition', () => ({
  fly: () => ({}),
}));

// Mock svelte easing
vi.mock('svelte/easing', () => ({
  cubicOut: () => {},
}));

// Mock sonner toast
vi.mock('$lib/components/patterns/notify', () => ({
  notify: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

// Mock uuid
vi.mock('uuid', () => ({
  v4: () => 'mock-uuid',
}));

// Mock FA icons
vi.mock('@fortawesome/free-solid-svg-icons', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@fortawesome/free-solid-svg-icons')>()),
  faWandMagicSparkles: {},
  faXmark: {},
  faFloppyDisk: {},
  faChevronRight: {},
}));

import SetupScriptBanner from '../SetupScriptBanner.svelte';
import type { WorkspaceSetupScript } from '$lib/client/app-client';
import { notify } from '$lib/components/patterns/notify';
import {
  dismissSetupScriptBannerForRepo,
  dismissSetupScriptBannerForWorkspace,
} from '$store/renderer/slices/setup-scripts/setup-scripts-slice';

describe('SetupScriptBanner wire contract', () => {
  beforeEach(() => {
    backendRequestMock.mockReset();
    mockDispatch.mockReset();
    mockWorkspace.value = { id: 'ws-test', repositoryPath: '/test/repo' } as any;
    mockDismissed.value = false;
    mockBannerStateHydrated.value = true;
    mockHostAdministrationDenied.value = false;
    mockHistories.value = [];
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('calls workspace.getSetupScript with workspaceId on mount', async () => {
    const scriptRecord: WorkspaceSetupScript = {
      script: '',
      projectType: null,
      updatedAt: Date.now(),
      generatedBy: null,
    };
    backendRequestMock.mockResolvedValue({ setupScript: scriptRecord });

    render(SetupScriptBanner, { props: { workspaceId: 'ws-test' } });

    await waitFor(() => {
      expect(backendRequestMock).toHaveBeenCalledWith('workspace.getSetupScript', {
        workspaceId: 'ws-test',
      });
    });
  });

  it('hides the banner when the daemon returns a non-empty script', async () => {
    const scriptRecord: WorkspaceSetupScript = {
      script: '#!/bin/bash\necho "setup"\n',
      projectType: 'bash',
      updatedAt: Date.now(),
      generatedBy: 'agent',
    };
    backendRequestMock.mockResolvedValue({ setupScript: scriptRecord });

    const { container } = render(SetupScriptBanner, { props: { workspaceId: 'ws-test' } });

    // Wait for request to complete and state to settle
    await waitFor(() => {
      expect(backendRequestMock).toHaveBeenCalled();
    });

    // Wait an additional tick for the effect to complete and DOM to update
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Banner should not be visible
    expect(container.querySelector('.setup-script-banner')).toBeNull();
  });

  it('shows the banner when the daemon returns an empty script', async () => {
    const scriptRecord: WorkspaceSetupScript = {
      script: '',
      projectType: null,
      updatedAt: Date.now(),
      generatedBy: null,
    };
    backendRequestMock.mockResolvedValue({ setupScript: scriptRecord });

    const { container } = render(SetupScriptBanner, { props: { workspaceId: 'ws-test' } });

    // Wait for request to complete and state to settle
    await waitFor(() => {
      expect(backendRequestMock).toHaveBeenCalled();
    });

    // Wait for the banner element to appear after the async effect completes
    await waitFor(() => {
      expect(container.querySelector('.setup-script-banner')).toBeTruthy();
    });
  });

  it('shows the banner when the daemon returns null (no script)', async () => {
    backendRequestMock.mockResolvedValue({ setupScript: null });

    const { container } = render(SetupScriptBanner, { props: { workspaceId: 'ws-test' } });

    // Wait for request to complete
    await waitFor(() => {
      expect(backendRequestMock).toHaveBeenCalled();
    });

    // Wait for the banner element to appear after the async effect completes
    await waitFor(() => {
      expect(container.querySelector('.setup-script-banner')).toBeTruthy();
    });
  });

  it('renders the editor panel resize handle on the shared app-resize-handle contract', async () => {
    backendRequestMock.mockResolvedValue({ setupScript: null });

    const result = render(SetupScriptBanner, { props: { workspaceId: 'ws-test' } });

    await waitFor(() => {
      expect(result.container.querySelector('.setup-script-banner')).toBeTruthy();
    });
    expect(result.container.querySelector('[data-resize-axis="x"]')).toBeNull();

    (result.getByText('Create setup script').closest('button') as HTMLButtonElement).click();
    await waitFor(() => {
      expect(result.getByText('Save')).toBeTruthy();
    });

    const resizeHandle = result.container.querySelector<HTMLElement>('[data-resize-axis="x"]');
    expect(resizeHandle).toBeTruthy();
    expect(resizeHandle!.classList.contains('app-resize-handle')).toBe(true);
    // The handle belongs to the editor side panel, the element that also hosts Save.
    expect(resizeHandle!.parentElement!.contains(result.getByText('Save'))).toBe(true);
  });

  it('shows the banner on RPC failure (fallback behavior)', async () => {
    backendRequestMock.mockRejectedValue(new Error('connection failed'));

    const { container } = render(SetupScriptBanner, { props: { workspaceId: 'ws-test' } });

    // Wait for request to complete (rejection)
    await waitFor(() => {
      expect(backendRequestMock).toHaveBeenCalled();
    });

    // Wait for the banner element to appear after the async effect handles the failure
    await waitFor(() => {
      expect(container.querySelector('.setup-script-banner')).toBeTruthy();
    });
  });

  /** Expand the editor panel and click Save (the panel auto-fills from history). */
  async function expandAndSave(result: ReturnType<typeof render>) {
    await waitFor(() => {
      expect(result.container.querySelector('.setup-script-banner')).toBeTruthy();
    });
    (result.getByText('Create setup script').closest('button') as HTMLButtonElement).click();
    await waitFor(() => {
      expect(result.getByText('Save')).toBeTruthy();
    });
    (result.getByText('Save').closest('button') as HTMLButtonElement).click();
  }

  it('records the script as the repo last-used default on Save', async () => {
    backendRequestMock.mockResolvedValue({ setupScript: null });
    mockHistories.value = [{ commands: [{ command: 'pnpm install', timestamp: 1 }] }];

    const result = render(SetupScriptBanner, { props: { workspaceId: 'ws-test' } });
    await expandAndSave(result);

    await waitFor(() => {
      expect(recordLastUsedMock).toHaveBeenCalledWith(
        '/test/repo',
        expect.objectContaining({ content: expect.stringContaining('pnpm install') }),
      );
    });
    expect(notify.success).toHaveBeenCalled();
    expect(notify.error).not.toHaveBeenCalled();
  });

  it('shows an error and does not claim success when the workspace has no repo path', async () => {
    backendRequestMock.mockResolvedValue({ setupScript: null });
    mockWorkspace.value = { id: 'ws-test' } as any;
    mockHistories.value = [{ commands: [{ command: 'pnpm install', timestamp: 1 }] }];

    const result = render(SetupScriptBanner, { props: { workspaceId: 'ws-test' } });
    await expandAndSave(result);

    await waitFor(() => {
      expect(notify.error).toHaveBeenCalled();
    });
    expect(recordLastUsedMock).not.toHaveBeenCalled();
    expect(notify.success).not.toHaveBeenCalled();
  });

  it("dispatches per-repo dismissal with normalized repo/folder path on Don't show again", async () => {
    backendRequestMock.mockResolvedValue({ setupScript: null });
    mockWorkspace.value = { id: 'ws-test', repositoryPath: '/test/my-folder/', plainFolder: true };

    const result = render(SetupScriptBanner, { props: { workspaceId: 'ws-test' } });
    await waitFor(() => {
      expect(result.container.querySelector('.setup-script-banner')).toBeTruthy();
    });

    (result.getByText("Don't show again").closest('button') as HTMLButtonElement).click();

    expect(mockDispatch).toHaveBeenCalledWith(dismissSetupScriptBannerForRepo('/test/my-folder'));
  });

  it('falls back to workspace-scoped dismissal when the workspace has no repo or folder path', async () => {
    backendRequestMock.mockResolvedValue({ setupScript: null });
    mockWorkspace.value = { id: 'ws-no-path' };

    const result = render(SetupScriptBanner, { props: { workspaceId: 'ws-no-path' } });
    await waitFor(() => {
      expect(result.container.querySelector('.setup-script-banner')).toBeTruthy();
    });

    (result.getByText("Don't show again").closest('button') as HTMLButtonElement).click();

    expect(mockDispatch).toHaveBeenCalledWith(dismissSetupScriptBannerForWorkspace('ws-no-path'));
  });

  it('stays hidden while daemon banner dismissal state is still hydrating or principal is loading', async () => {
    backendRequestMock.mockResolvedValue({ setupScript: null });
    mockBannerStateHydrated.value = false;
    mockHostAdministrationDenied.value = false;

    const { container } = render(SetupScriptBanner, { props: { workspaceId: 'ws-test' } });
    await waitFor(() => {
      expect(backendRequestMock).toHaveBeenCalled();
    });
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(container.querySelector('.setup-script-banner')).toBeNull();
  });

  it('shows without waiting for owner settings hydration when host administration is denied', async () => {
    backendRequestMock.mockResolvedValue({ setupScript: null });
    mockBannerStateHydrated.value = false;
    mockHostAdministrationDenied.value = true;

    const { container } = render(SetupScriptBanner, { props: { workspaceId: 'ws-test' } });
    await waitFor(() => {
      expect(container.querySelector('.setup-script-banner')).toBeTruthy();
    });
  });

  it('scopes session close to the active workspace so switching workspaces can show the banner again', async () => {
    backendRequestMock.mockResolvedValue({ setupScript: null });

    const result = render(SetupScriptBanner, { props: { workspaceId: 'ws-a' } });
    await waitFor(() => {
      expect(result.container.querySelector('.setup-script-banner')).toBeTruthy();
    });

    (result.getByLabelText('Close') as HTMLButtonElement).click();
    await waitFor(() => {
      expect(result.container.querySelector('.setup-script-banner')).toBeNull();
    });

    await result.rerender({ workspaceId: 'ws-b' });
    await waitFor(() => {
      expect(result.container.querySelector('.setup-script-banner')).toBeTruthy();
    });
  });
});
