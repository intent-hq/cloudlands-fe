import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  dismissMock,
  dispatchMock,
  generateReportMock,
  appStoreFactoryMock,
  selectWorkspaceByIdMock,
  selectCurrentWorkspaceTabIdMock,
  selectSelectedModelMock,
  selectHidesAgentLifecycleActionsMock,
  appErrorMock,
} = vi.hoisted(() => ({
  dismissMock: vi.fn(),
  dispatchMock: vi.fn(),
  generateReportMock: vi.fn(),
  appStoreFactoryMock: vi.fn(),
  selectWorkspaceByIdMock: vi.fn(),
  selectCurrentWorkspaceTabIdMock: vi.fn(),
  selectSelectedModelMock: vi.fn(),
  selectHidesAgentLifecycleActionsMock: vi.fn(),
  appErrorMock: vi.fn(),
}));

vi.mock('$lib/components/patterns/notify', () => ({
  notify: {
    appError: appErrorMock,
    error: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');

  return createAppStoreMockModule({
    state: () => appStoreFactoryMock()?.getState?.() ?? {},
    dispatch: (...args: any[]) => appStoreFactoryMock()?.dispatch?.(...args),
  });
});

vi.mock('$store/renderer/slices/model/model-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/model/model-selectors')>()),
  selectSelectedModel: { select: selectSelectedModelMock },
}));

vi.mock('$store/renderer/slices/workspace/workspace-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/workspace/workspace-selectors')
  >()),
  selectWorkspaceById: { select: selectWorkspaceByIdMock },
  selectHidesAgentLifecycleActions: { select: selectHidesAgentLifecycleActionsMock },
}));

vi.mock('$store/renderer/slices/tab-state/tab-state-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/tab-state/tab-state-selectors')
  >()),
  selectCurrentWorkspaceTabId: { select: selectCurrentWorkspaceTabIdMock },
}));

vi.mock('$lib/utils/error-handler.svelte', () => ({
  errorHandler: {
    attemptRecovery: vi.fn(),
    dismiss: dismissMock,
  },
}));

vi.mock('$lib/utils/error-reporter', () => ({
  errorReporter: { generateReport: generateReportMock },
}));

import { showErrorToast } from '../error-toast';

describe('showErrorToast', () => {
  const legacyState = {
    model: {
      selectedModel: 'legacy-global-model',
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    generateReportMock.mockReturnValue({ agentPrompt: 'diagnostic context' });
    appStoreFactoryMock.mockReturnValue({ getState: () => legacyState, dispatch: dispatchMock });
    selectWorkspaceByIdMock.mockReturnValue({ id: 'ws-1' });
    selectCurrentWorkspaceTabIdMock.mockReturnValue('ws-1');
    selectSelectedModelMock.mockReturnValue('selector-global-model');
    selectHidesAgentLifecycleActionsMock.mockReturnValue(false);
  });

  const error = () =>
    ({
      id: 'error-1',
      title: 'Broken',
      message: 'Something went wrong',
      timestamp: new Date('2026-03-17T00:00:00.000Z'),
      type: 'error',
      recoverable: true,
    }) as any;

  it('offers the debug-with-agent action when the active workspace allows agent creation', () => {
    showErrorToast(error());

    const [props] = appErrorMock.mock.calls[0];
    expect(props.onDebug).toEqual(expect.any(Function));
    expect(selectHidesAgentLifecycleActionsMock).toHaveBeenCalledWith(legacyState, 'ws-1');
  });

  it('withholds the debug-with-agent action when agent lifecycle actions are hidden', () => {
    selectHidesAgentLifecycleActionsMock.mockReturnValue(true);

    showErrorToast(error());

    const [props] = appErrorMock.mock.calls[0];
    expect(props.onDebug).toBeUndefined();
    expect(props.onCopy).toEqual(expect.any(Function));
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it('uses the global selected model when launching the debug agent', async () => {
    const error = {
      id: 'error-1',
      title: 'Broken',
      message: 'Something went wrong',
      timestamp: new Date('2026-03-17T00:00:00.000Z'),
      type: 'error',
      recoverable: true,
    } as any;

    showErrorToast(error);

    const [props] = appErrorMock.mock.calls[0];
    await props.onDebug();

    expect(selectSelectedModelMock).toHaveBeenCalledWith(legacyState);
    expect(dispatchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'workspaceAgents/createAgentFromConfigRequested',
        payload: expect.arrayContaining([
          'ws-1',
          // 'Debug Agent' is a generated placeholder — the session must stay
          // self-renameable (nameExplicitlySet: false on the wire).
          expect.objectContaining({
            model: 'selector-global-model',
            name: 'Debug Agent',
            nameExplicitlySet: false,
          }),
          expect.objectContaining({ openAgent: true }),
        ]),
      }),
    );
    expect(dismissMock).toHaveBeenCalledWith('error-1');
  });
});
