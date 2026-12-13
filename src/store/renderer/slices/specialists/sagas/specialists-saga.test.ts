import { withLegacyPrincipal } from '../../../../../test/fixtures/principal-state';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runSaga as reduxRunSaga, stdChannel } from 'redux-saga';
import type { SpecialistDef } from '$lib/client/app-client';

const mocks = vi.hoisted(() => ({
  catalogReads: false,
  create: vi.fn(),
  edit: vi.fn(),
  remove: vi.fn(),
  list: vi.fn(),
  subscribe: vi.fn(),
  subscription: undefined as ((defs: any[]) => void) | undefined,
  unsubscribe: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  loggerError: vi.fn(),
  loggerWarn: vi.fn(),
}));
vi.mock('$lib/client', () => ({
  appClient: {
    specialists: {
      create: mocks.create,
      edit: mocks.edit,
      delete: mocks.remove,
      list: mocks.list,
      get listCatalog() {
        return mocks.catalogReads
          ? async () => ({ specialists: (await mocks.list()) as SpecialistDef[] })
          : undefined;
      },
      subscribe: (handler: (defs: any[]) => void) => {
        mocks.subscription = handler;
        mocks.subscribe(handler);
        return mocks.unsubscribe;
      },
    },
  },
}));
vi.mock('$lib/constants/specialists', () => ({
  GITHUB_DEPENDENT_SPECIALIST_IDS: new Set(['pr-reviewer']),
  SPECIALISTS: [
    {
      id: 'builtin',
      name: 'Builtin',
      description: 'Default',
      defaultBehaviorPrompt: 'Default prompt',
      hidden: true,
    },
  ],
}));
vi.mock('$lib/components/patterns/notify', () => ({
  notify: { error: mocks.toastError, success: mocks.toastSuccess },
}));
vi.mock('$lib/utils/client-logger', () => ({
  createLogger: () => ({ error: mocks.loggerError, warn: mocks.loggerWarn }),
}));

// Load the mocked lazy notification module before timed saga tests.
import '$lib/components/patterns/notify';
import { settingsChanged } from '../../settings-events/settings-events-slice';
import type { StoreState } from '../../../types';
import { selectSpecialists } from '../specialists-selectors';
import {
  createSpecialistFromDraft,
  setSpecialistCreation,
  updateSpecialistDraft,
  deleteFileSpecialist,
  ensureSpecialistsLoaded,
  initialState,
  refetchSpecialistsRequested,
  saveFileSpecialist,
  setBundledSpecialists,
  setBundledSpecialistsLoaded,
  setCustomSpecialistsLoaded,
  setFileSpecialists,
  setFileSpecialistsLoaded,
  setOverridesLoaded,
  specialistsReducer,
} from '../specialists-slice';
import { specialistsSaga } from './specialists-saga';
import {
  providerCatalogReducer,
  workspaceCatalogReceived,
  workspaceCatalogReadFailed,
  workspaceCatalogRequested,
  workspaceCatalogSpecialistsInvalidated,
} from '../../provider-catalog/provider-catalog-slice';
import type { StoreAction } from '../../../types';

function runSaga(
  options: {
    channel: ReturnType<typeof stdChannel>;
    dispatch: (action: any) => unknown;
    getState: () => unknown;
  },
  saga: typeof specialistsSaga,
) {
  const getState = () => withLegacyPrincipal(options.getState() as object);
  return reduxRunSaga(
    {
      ...options,
      getState,
      context: {
        reduxStore: { getState, subscribe: () => () => {} },
        reportRuntimeError: (error: unknown) => {
          throw error;
        },
      },
    },
    saga,
  );
}

const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

const fileDef = (id: string) => ({
  id,
  name: 'Reviewer',
  description: 'Reviews',
  codingAgent: 'codex',
  model: 'gpt',
  modelOptions: [{ model: 'opencode:kimi-k3', hint: 'Use for broad review' }],
  reasoningEffort: 'high',
  behaviorPrompt: 'Review.',
  roleReminder: 'Verify.',
  path: `/tmp/${id}.md`,
  source: 'user' as const,
  hidden: false,
  resolvedModel: 'gpt',
  resolvedProvider: 'codex',
  role: 'internal' as const,
  teamAgents: ['implementor'],
  icon: 'verifier',
  parentAgentId: 'wire-only',
  wireOnly: 'drop',
});

const mappedFileDef = (id: string) => ({
  id,
  name: 'Reviewer',
  description: 'Reviews',
  codingAgent: 'codex',
  model: 'gpt',
  modelOptions: [{ model: 'opencode:kimi-k3', hint: 'Use for broad review' }],
  reasoningEffort: 'high',
  behaviorPrompt: 'Review.',
  roleReminder: 'Verify.',
  filePath: `/tmp/${id}.md`,
  source: 'user' as const,
  hidden: false,
  resolvedModel: 'gpt',
  resolvedProvider: 'codex',
  role: 'internal' as const,
  teamAgents: ['implementor'],
  icon: 'verifier',
});

const sagaState = (files: Record<string, ReturnType<typeof mappedFileDef>> = {}) => ({
  specialists: {
    fileSpecialists: { map: files },
    bundledSpecialists: [],
  },
});

// A successful list carrying only user/project defs means the base set is
// intentionally empty — no hardcoded resurrection (replacement mode).
const expectedListActions = (ids: string[]) => [
  setBundledSpecialists([]),
  setBundledSpecialistsLoaded(true),
  setOverridesLoaded(true),
  setCustomSpecialistsLoaded(true),
  setFileSpecialists(ids.map(mappedFileDef)),
  setFileSpecialistsLoaded(true),
];

// The saga settles the per-dispatch async-action promise with the daemon write
// outcome by dispatching the paired _SUCCESS/_FAILURE stage action.
type WriteAction = ReturnType<typeof saveFileSpecialist> | ReturnType<typeof deleteFileSpecialist>;
const successAction = (action: WriteAction) => ({
  type: `${action.type}_SUCCESS`,
  payload: { request: action.payload, response: undefined, seq: action.seq },
});
const failureAction = (action: WriteAction) => ({
  type: `${action.type}_FAILURE`,
  payload: { request: action.payload, error: expect.any(Error), seq: action.seq },
});

describe('specialistsSaga', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.subscription = undefined;
    mocks.list.mockResolvedValue([]);
    mocks.create.mockResolvedValue({});
    mocks.edit.mockResolvedValue({});
    mocks.remove.mockResolvedValue({});
  });
  afterEach(() => vi.clearAllMocks());

  it('maps subscription payloads field-by-field and unsubscribes on cancellation', async () => {
    const dispatch = vi.fn();
    const task = runSaga(
      {
        channel: stdChannel(),
        dispatch,
        getState: () => ({
          ...sagaState(),
        }),
      },
      specialistsSaga,
    );
    await settle();
    mocks.subscription?.([fileDef('reviewer')]);
    await settle();
    const fileAction = dispatch.mock.calls.find(
      ([action]) => action.type === setFileSpecialists.type,
    )?.[0];
    expect(fileAction).toEqual(
      setFileSpecialists([
        {
          id: 'reviewer',
          name: 'Reviewer',
          description: 'Reviews',
          codingAgent: 'codex',
          model: 'gpt',
          modelOptions: [{ model: 'opencode:kimi-k3', hint: 'Use for broad review' }],
          reasoningEffort: 'high',
          behaviorPrompt: 'Review.',
          roleReminder: 'Verify.',
          filePath: '/tmp/reviewer.md',
          source: 'user',
          hidden: false,
          resolvedModel: 'gpt',
          resolvedProvider: 'codex',
          role: 'internal',
          teamAgents: ['implementor'],
          icon: 'verifier',
        },
      ]),
    );
    task.cancel();
    await task.toPromise();
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('daemon bundled specialists replace the hardcoded set — no resurrection (replacement mode)', async () => {
    const dispatch = vi.fn();
    const task = runSaga(
      { channel: stdChannel(), dispatch, getState: () => sagaState() },
      specialistsSaga,
    );
    await settle();
    mocks.subscription?.([
      {
        id: 'daemon-only',
        name: 'Daemon Only',
        description: 'from daemon',
        behaviorPrompt: 'prompt',
        source: 'bundled' as const,
        hidden: false,
      },
    ]);
    await settle();
    const bundledAction = dispatch.mock.calls.find(
      ([action]) => action.type === setBundledSpecialists.type,
    )?.[0];
    const ids = bundledAction.payload[0].map((s: { id: string }) => s.id);
    expect(ids).toEqual(['daemon-only']);
    expect(ids).not.toContain('builtin');
    task.cancel();
    await task.toPromise();
  });

  it('a user/project-only daemon list keeps the base set empty — no hardcoded resurrection (replacement mode)', async () => {
    const dispatch = vi.fn();
    const task = runSaga(
      { channel: stdChannel(), dispatch, getState: () => sagaState() },
      specialistsSaga,
    );
    await settle();
    mocks.subscription?.([fileDef('reviewer')]);
    await settle();
    const bundledAction = dispatch.mock.calls.find(
      ([action]) => action.type === setBundledSpecialists.type,
    )?.[0];
    expect(bundledAction).toEqual(setBundledSpecialists([]));
    task.cancel();
    await task.toPromise();
  });

  it('falls back to the hardcoded set on an empty initial load', async () => {
    const dispatch = vi.fn();
    const task = runSaga(
      { channel: stdChannel(), dispatch, getState: () => sagaState() },
      specialistsSaga,
    );
    await settle();
    mocks.subscription?.([]);
    await settle();
    const bundledAction = dispatch.mock.calls.find(
      ([action]) => action.type === setBundledSpecialists.type,
    )?.[0];
    expect(bundledAction.payload[0].map((s: { id: string }) => s.id)).toEqual(['builtin']);
    expect(dispatch).toHaveBeenCalledWith(setBundledSpecialistsLoaded(true));
    expect(dispatch).toHaveBeenCalledWith(setFileSpecialistsLoaded(true));
    task.cancel();
    await task.toPromise();
  });

  it('sends exact create payloads and serializes repeated writes for one specialist', async () => {
    mocks.list.mockResolvedValue([fileDef('builtin')]);
    let release!: () => void;
    mocks.create.mockReturnValue(
      new Promise((resolve) => {
        release = () => resolve({});
      }),
    );
    const channel = stdChannel();
    const dispatch = vi.fn();
    const task = runSaga(
      {
        channel,
        dispatch,
        getState: () => sagaState(),
      },
      specialistsSaga,
    );
    const action = saveFileSpecialist({
      id: 'builtin',
      name: 'Builtin',
      description: 'Edited',
      behaviorPrompt: 'Edited prompt',
      scope: 'project',
      workspacePath: '/workspace',
    });
    channel.put(action);
    channel.put(action);
    await settle();
    // The second write waits for the first one (and its refetch).
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create.mock.calls[0]).toEqual([
      'builtin',
      {
        id: 'builtin',
        name: 'Builtin',
        description: 'Edited',
        codingAgent: undefined,
        model: undefined,
        roleReminder: undefined,
        modelOptions: undefined,
        behaviorPrompt: 'Edited prompt',
        source: 'project',
        hidden: true,
      },
      'project',
      '/workspace',
    ]);
    release();
    await settle();
    await settle();
    // The queued write edits the file the first write created.
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.edit.mock.calls.map(([id, , scope]) => [id, scope])).toEqual([
      ['builtin', 'project'],
    ]);
    expect(mocks.list.mock.calls).toEqual([[], []]);
    expect(dispatch.mock.calls.map(([dispatched]) => dispatched)).toEqual([
      successAction(action),
      workspaceCatalogSpecialistsInvalidated(),
      ...expectedListActions(['builtin']),
      successAction(action),
      workspaceCatalogSpecialistsInvalidated(),
      ...expectedListActions(['builtin']),
    ]);
    await expect(action.promise).resolves.toBeUndefined();
    task.cancel();
    await task.toPromise();
  });

  it('keeps writes for different specialists concurrent', async () => {
    let release!: () => void;
    mocks.create.mockImplementation(
      (id: string) =>
        new Promise((resolve) => {
          if (id === 'first') release = () => resolve({});
          else resolve({});
        }),
    );
    const channel = stdChannel();
    const task = runSaga(
      { channel, dispatch: vi.fn(), getState: () => sagaState() },
      specialistsSaga,
    );
    const write = (id: string) =>
      saveFileSpecialist({ id, name: id, description: 'd', behaviorPrompt: 'p', scope: 'user' });
    const first = write('first');
    const second = write('second');
    channel.put(first);
    channel.put(second);
    await settle();

    expect(mocks.create.mock.calls.map(([id]) => id)).toEqual(['first', 'second']);
    await expect(second.promise).resolves.toBeUndefined();
    release();
    await expect(first.promise).resolves.toBeUndefined();
    task.cancel();
    await task.toPromise();
  });

  it('edits the file a queued create just wrote instead of creating it twice', async () => {
    // Settings: pick a model on a built-in (create), then a reasoning level
    // before the list refetch lands (second write for the same id).
    mocks.list.mockResolvedValue([fileDef('builtin')]);
    let state: { specialists: any } = sagaState();
    const channel = stdChannel();
    const dispatch = vi.fn((action: any) => {
      state = { specialists: specialistsReducer(state.specialists, action) };
    });
    const task = runSaga({ channel, dispatch, getState: () => state }, specialistsSaga);
    const write = (patch: Record<string, unknown>) =>
      saveFileSpecialist({
        id: 'builtin',
        name: 'Builtin',
        description: 'Default',
        behaviorPrompt: 'Default prompt',
        scope: 'user',
        ...patch,
      });
    const model = write({ codingAgent: 'codex', model: 'gpt' });
    const effort = write({ codingAgent: 'codex', model: 'gpt', reasoningEffort: 'high' });
    channel.put(model);
    channel.put(effort);
    await expect(model.promise).resolves.toBeUndefined();
    await expect(effort.promise).resolves.toBeUndefined();

    expect(mocks.create.mock.calls.map(([id]) => id)).toEqual(['builtin']);
    expect(mocks.edit).toHaveBeenCalledTimes(1);
    expect(mocks.edit.mock.calls[0][1]).toMatchObject({
      codingAgent: 'codex',
      model: 'gpt',
      reasoningEffort: 'high',
    });
    expect(mocks.toastError).not.toHaveBeenCalled();
    task.cancel();
    await task.toPromise();
  });

  it('sends exact edit arguments and applies the exact post-mutation refetch result', async () => {
    mocks.list.mockResolvedValue([fileDef('edited')]);
    const channel = stdChannel();
    const dispatch = vi.fn();
    const task = runSaga(
      {
        channel,
        dispatch,
        getState: () => sagaState({ edited: mappedFileDef('edited') }),
      },
      specialistsSaga,
    );
    const action = saveFileSpecialist({
      id: 'edited',
      name: 'Edited',
      description: 'Updated',
      codingAgent: 'auggie',
      model: 'opus',
      modelOptions: [{ model: 'opencode:kimi-k3', hint: 'Use for broad review' }],
      roleReminder: 'Check.',
      behaviorPrompt: 'Inspect.',
      scope: 'project',
      workspacePath: '/workspace',
    });
    channel.put(action);
    await settle();

    expect(mocks.edit.mock.calls).toEqual([
      [
        'edited',
        {
          id: 'edited',
          name: 'Edited',
          description: 'Updated',
          codingAgent: 'auggie',
          model: 'opus',
          modelOptions: [{ model: 'opencode:kimi-k3', hint: 'Use for broad review' }],
          roleReminder: 'Check.',
          behaviorPrompt: 'Inspect.',
          source: 'project',
          hidden: false,
          role: 'internal',
          teamAgents: ['implementor'],
          icon: 'verifier',
        },
        'project',
        '/workspace',
      ],
    ]);
    expect(mocks.list.mock.calls).toEqual([[]]);
    expect(dispatch.mock.calls.map(([dispatched]) => dispatched)).toEqual([
      successAction(action),
      workspaceCatalogSpecialistsInvalidated(),
      ...expectedListActions(['edited']),
    ]);
    await expect(action.promise).resolves.toBeUndefined();
    task.cancel();
    await task.toPromise();
  });

  it('round-trips reasoningEffort through the post-mutation refetch so a follow-up save keeps it', async () => {
    // Regression: picking an effort level in the specialist Model row briefly
    // showed the level, then reverted to Auto with no error. The daemon
    // persisted it (the edit request carried it), but the refetched
    // `specialist.list` def was mapped into state without `reasoningEffort`,
    // so the picker re-read `undefined` — and any follow-up save built from
    // that state silently wrote the level away on the daemon too.
    const files: Record<string, ReturnType<typeof mappedFileDef>> = {
      edited: { ...mappedFileDef('edited'), reasoningEffort: undefined },
    };
    mocks.list.mockResolvedValue([{ ...fileDef('edited'), reasoningEffort: 'high' }]);
    const channel = stdChannel();
    const dispatch = vi.fn((dispatched: { type: string; payload?: unknown[] }) => {
      if (dispatched.type === setFileSpecialists.type) {
        for (const spec of dispatched.payload![0] as ReturnType<typeof mappedFileDef>[]) {
          files[spec.id] = spec;
        }
      }
    });
    const task = runSaga({ channel, dispatch, getState: () => sagaState(files) }, specialistsSaga);

    const pickLevel = saveFileSpecialist({
      id: 'edited',
      name: 'Reviewer',
      description: 'Reviews',
      codingAgent: 'auggie',
      model: 'opus',
      modelOptions: [{ model: 'opencode:kimi-k3', hint: 'Use for broad review' }],
      roleReminder: 'Verify.',
      reasoningEffort: 'high',
      behaviorPrompt: 'Review.',
      scope: 'user',
    });
    channel.put(pickLevel);
    await settle();
    await expect(pickLevel.promise).resolves.toBeUndefined();

    // The refetched state must carry the persisted level.
    const refetched = files.edited;
    expect(refetched.reasoningEffort).toBe('high');

    // A follow-up save built from state — as the editor does for a rename or
    // prompt edit — must not drop the level.
    const rename = saveFileSpecialist({
      id: refetched.id,
      name: 'Renamed',
      description: refetched.description,
      codingAgent: refetched.codingAgent,
      model: refetched.model || undefined,
      modelOptions: refetched.modelOptions,
      roleReminder: refetched.roleReminder,
      reasoningEffort: refetched.reasoningEffort,
      behaviorPrompt: refetched.behaviorPrompt,
      scope: refetched.source,
    });
    channel.put(rename);
    await settle();
    await expect(rename.promise).resolves.toBeUndefined();

    // Every edit request — not just the last — carries the level.
    expect(mocks.edit.mock.calls.map(([, spec]) => spec.reasoningEffort)).toEqual(['high', 'high']);
    task.cancel();
    await task.toPromise();
  });

  it('sends exact delete arguments and refetches the exact remaining list', async () => {
    mocks.list.mockResolvedValue([fileDef('remaining')]);
    const channel = stdChannel();
    const dispatch = vi.fn();
    const task = runSaga({ channel, dispatch, getState: () => sagaState() }, specialistsSaga);
    const action = deleteFileSpecialist({
      id: 'removed',
      scope: 'project',
      workspacePath: '/workspace',
    });
    channel.put(action);
    await settle();

    expect(mocks.remove.mock.calls).toEqual([['removed', 'project', '/workspace']]);
    expect(mocks.list.mock.calls).toEqual([[]]);
    expect(dispatch.mock.calls.map(([dispatched]) => dispatched)).toEqual([
      successAction(action),
      workspaceCatalogSpecialistsInvalidated(),
      ...expectedListActions(['remaining']),
    ]);
    await expect(action.promise).resolves.toBeUndefined();
    task.cancel();
    await task.toPromise();
  });

  it('refuses to save a specialist whose prompt was never loaded', async () => {
    const channel = stdChannel();
    const dispatch = vi.fn();
    const task = runSaga(
      {
        channel,
        dispatch,
        getState: () =>
          sagaState({
            huge: { ...mappedFileDef('huge'), behaviorPrompt: '', behaviorPromptOmitted: true },
          }),
      },
      specialistsSaga,
    );
    const action = saveFileSpecialist({
      id: 'huge',
      name: 'Huge',
      description: 'Desc',
      model: 'opus',
      behaviorPrompt: '',
      scope: 'user',
    });
    channel.put(action);
    await settle();

    await expect(action.promise).rejects.toThrow(
      "This specialist's prompt is too large to load, so it can't be saved here.",
    );
    expect(mocks.edit).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(dispatch.mock.calls.map(([dispatched]) => dispatched)).toEqual([failureAction(action)]);
    task.cancel();
    await task.toPromise();
  });

  // Before the daemon catalog loads, built-ins are display-only placeholders
  // with no prompt: a first override would ship an empty prompt.
  it('refuses the first override of a placeholder built-in and refetches', async () => {
    const channel = stdChannel();
    const dispatch = vi.fn();
    const state = {
      specialists: {
        fileSpecialists: { map: {} },
        bundledSpecialists: [
          {
            id: 'builtin',
            name: 'Builtin',
            description: 'Default',
            defaultBehaviorPrompt: '',
            source: 'bundled' as const,
            promptUnavailable: true as const,
          },
        ],
      },
    };
    const task = runSaga({ channel, dispatch, getState: () => state }, specialistsSaga);
    const action = saveFileSpecialist({
      id: 'builtin',
      name: 'Builtin',
      description: 'Desc',
      model: 'opus',
      behaviorPrompt: '',
      scope: 'user',
    });
    channel.put(action);
    await settle();

    await expect(action.promise).rejects.toThrow("Specialists haven't loaded yet.");
    expect(mocks.edit).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    const dispatched = dispatch.mock.calls.map(([d]) => d);
    expect(dispatched).toContainEqual(refetchSpecialistsRequested());
    expect(dispatched).toContainEqual(failureAction(action));
    task.cancel();
    await task.toPromise();
  });

  it('writes the first override once the daemon catalog carries the built-in', async () => {
    const channel = stdChannel();
    const dispatch = vi.fn();
    const state = {
      specialists: {
        fileSpecialists: { map: {} },
        bundledSpecialists: [
          {
            id: 'builtin',
            name: 'Builtin',
            description: 'Desc',
            defaultBehaviorPrompt: 'Daemon prompt',
            source: 'bundled' as const,
          },
        ],
      },
    };
    const task = runSaga({ channel, dispatch, getState: () => state }, specialistsSaga);
    const action = saveFileSpecialist({
      id: 'builtin',
      name: 'Builtin',
      description: 'Desc',
      model: 'opus',
      behaviorPrompt: 'Daemon prompt',
      scope: 'user',
    });
    channel.put(action);
    await settle();

    await expect(action.promise).resolves.toBeUndefined();
    expect(mocks.create).toHaveBeenCalledTimes(1);
    task.cancel();
    await task.toPromise();
  });

  it('rejects the save action promise when the daemon write fails (monorepo review PR#1947)', async () => {
    mocks.create.mockRejectedValue(new Error('daemon write failed'));
    const channel = stdChannel();
    const dispatch = vi.fn();
    const task = runSaga({ channel, dispatch, getState: () => sagaState() }, specialistsSaga);
    const action = saveFileSpecialist({
      id: 'new-one',
      name: 'New One',
      description: 'Desc',
      behaviorPrompt: 'Prompt',
      scope: 'project',
      workspacePath: '/workspace',
    });
    channel.put(action);
    await settle();

    await expect(action.promise).rejects.toThrow('daemon write failed');
    expect(dispatch.mock.calls.map(([dispatched]) => dispatched)).toEqual([failureAction(action)]);
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    task.cancel();
    await task.toPromise();
  });

  it('rejects the delete action promise when the daemon write fails (monorepo review PR#1947)', async () => {
    mocks.remove.mockRejectedValue(new Error('delete rpc failed'));
    const channel = stdChannel();
    const dispatch = vi.fn();
    const task = runSaga({ channel, dispatch, getState: () => sagaState() }, specialistsSaga);
    const action = deleteFileSpecialist({ id: 'gone', scope: 'user' });
    channel.put(action);
    await settle();

    await expect(action.promise).rejects.toThrow('delete rpc failed');
    expect(dispatch.mock.calls.map(([dispatched]) => dispatched)).toEqual([failureAction(action)]);
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    task.cancel();
    await task.toPromise();
  });

  it.each([
    [
      'save',
      () =>
        saveFileSpecialist({
          id: 'new-one',
          name: 'New One',
          description: 'Desc',
          behaviorPrompt: 'Prompt',
          scope: 'user',
        }),
    ],
    ['delete', () => deleteFileSpecialist({ id: 'gone', scope: 'user' })],
  ] as const)(
    'settles the %s and reports the daemon error when its refetch fails',
    async (_kind, makeAction) => {
      mocks.list.mockRejectedValue(new Error('specialist.list timed out after 30000ms'));
      const channel = stdChannel();
      const dispatch = vi.fn();
      const task = runSaga({ channel, dispatch, getState: () => sagaState() }, specialistsSaga);
      const action = makeAction();
      channel.put(action);

      await expect(action.promise).resolves.toBeUndefined();
      await vi.waitFor(() => expect(mocks.toastError).toHaveBeenCalled());
      expect(mocks.toastError).toHaveBeenCalledTimes(1);
      expect(mocks.toastError.mock.calls[0][0]).toMatchObject({
        details: expect.stringContaining('specialist.list timed out after 30000ms'),
      });
      task.cancel();
      await task.toPromise();
    },
  );

  it('treats an already-absent override as reset when the delete allows it', async () => {
    mocks.list.mockResolvedValue([]);
    mocks.remove.mockRejectedValue(
      Object.assign(new Error('specialist not found in user scope: builtin'), {
        code: 'not-found',
        rpcCode: -32602,
        data: { code: 'not-found' },
      }),
    );
    const channel = stdChannel();
    const dispatch = vi.fn();
    const task = runSaga({ channel, dispatch, getState: () => sagaState() }, specialistsSaga);
    const action = deleteFileSpecialist({ id: 'builtin', scope: 'user', allowMissing: true });
    channel.put(action);
    await settle();

    await expect(action.promise).resolves.toBeUndefined();
    expect(mocks.list.mock.calls).toEqual([[]]);
    expect(dispatch.mock.calls[0][0]).toEqual(successAction(action));
    expect(mocks.toastError).not.toHaveBeenCalled();
    task.cancel();
    await task.toPromise();
  });

  it.each([
    ['a not-found delete without allowMissing', { code: 'not-found' }, false],
    ['another daemon rejection with allowMissing', { code: 'INVALID_PARAMS' }, true],
    [
      'an unstructured not-found code with allowMissing',
      { code: 'not-found', data: { code: 'not-found' } },
      true,
    ],
  ])('still reports %s', async (_name, details, allowMissing) => {
    mocks.remove.mockRejectedValue(Object.assign(new Error('rejected'), details));
    const channel = stdChannel();
    const dispatch = vi.fn();
    const task = runSaga({ channel, dispatch, getState: () => sagaState() }, specialistsSaga);
    const action = deleteFileSpecialist({ id: 'builtin', scope: 'user', allowMissing });
    channel.put(action);
    await settle();

    await expect(action.promise).rejects.toThrow('rejected');
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    task.cancel();
    await task.toPromise();
  });

  it('creates after a queued delete even while the project catalog still lists the file', async () => {
    // Clearing a redundant project override deletes it; a reasoning pick right
    // after must recreate it instead of editing the file that is now gone.
    const project = { ...mappedFileDef('builtin'), source: 'project' as const };
    const channel = stdChannel();
    const task = runSaga(
      {
        channel,
        dispatch: vi.fn(),
        getState: () => ({
          ...sagaState(),
          providerCatalog: {
            byWorkspaceId: {
              'ws-1': { specialists: [{ ...fileDef('builtin'), source: 'project' }] },
            },
          },
        }),
      },
      specialistsSaga,
    );
    const owner = { scope: 'project' as const, workspaceId: 'ws-1', workspacePath: '/ws' };
    const remove = deleteFileSpecialist({ id: 'builtin', ...owner, allowMissing: true });
    const save = saveFileSpecialist({
      id: 'builtin',
      name: project.name,
      description: project.description,
      behaviorPrompt: project.behaviorPrompt,
      reasoningEffort: 'high',
      ...owner,
    });
    channel.put(remove);
    channel.put(save);
    await expect(remove.promise).resolves.toBeUndefined();
    await expect(save.promise).resolves.toBeUndefined();

    expect(mocks.edit).not.toHaveBeenCalled();
    expect(mocks.create.mock.calls.map(([id, , scope]) => [id, scope])).toEqual([
      ['builtin', 'project'],
    ]);
    task.cancel();
    await task.toPromise();
  });

  it('edits after a queued create even when its refetch failed', async () => {
    mocks.list.mockRejectedValue(new Error('list failed'));
    const channel = stdChannel();
    const task = runSaga(
      { channel, dispatch: vi.fn(), getState: () => sagaState() },
      specialistsSaga,
    );
    const write = (reasoningEffort?: string) =>
      saveFileSpecialist({
        id: 'builtin',
        name: 'Builtin',
        description: 'Default',
        behaviorPrompt: 'Default prompt',
        codingAgent: 'codex',
        model: 'gpt',
        reasoningEffort,
        scope: 'user',
      });
    const model = write();
    const effort = write('high');
    channel.put(model);
    channel.put(effort);
    await expect(model.promise).resolves.toBeUndefined();
    await expect(effort.promise).resolves.toBeUndefined();

    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.edit.mock.calls[0][1]).toMatchObject({ reasoningEffort: 'high' });
    task.cancel();
    await task.toPromise();
  });

  describe('explicit refetch requests', () => {
    afterEach(() => vi.useRealTimers());

    it.each([
      [false, 1],
      [true, 0],
    ] as const)(
      'ensureSpecialistsLoaded with a loaded roster of %s reads the catalog %i time(s)',
      async (loaded, reads) => {
        vi.useFakeTimers();
        mocks.list.mockResolvedValue([fileDef('loaded')]);
        const state = {
          ...specialistsReducer(initialState, setBundledSpecialistsLoaded(loaded)),
        };
        const channel = stdChannel();
        const task = runSaga(
          {
            channel,
            dispatch: (action: StoreAction<unknown>) => channel.put(action),
            getState: () => ({ specialists: state }),
          },
          specialistsSaga,
        );

        channel.put(ensureSpecialistsLoaded());
        channel.put(ensureSpecialistsLoaded());
        await vi.advanceTimersByTimeAsync(200);

        expect(mocks.list).toHaveBeenCalledTimes(reads);
        task.cancel();
        await task.toPromise();
      },
    );

    it('replaces prior specialists with the authoritative list', async () => {
      vi.useFakeTimers();
      mocks.list.mockResolvedValue([
        {
          id: 'fresh-bundled',
          name: 'Fresh Bundled',
          description: 'Bundled from daemon',
          behaviorPrompt: 'Coordinate.',
          source: 'bundled',
        },
        fileDef('fresh-file'),
      ]);
      let state = specialistsReducer(
        initialState,
        setFileSpecialists([mappedFileDef('stale-file')]),
      );
      const channel = stdChannel();
      const dispatch = vi.fn((action) => {
        state = specialistsReducer(state, action);
      });
      const getState = () =>
        ({ specialists: state, githubAuth: { isAuthenticated: true } }) as unknown as StoreState;
      const task = runSaga({ channel, dispatch, getState }, specialistsSaga);

      channel.put(refetchSpecialistsRequested());
      await vi.advanceTimersByTimeAsync(100);

      expect(mocks.list.mock.calls).toEqual([[]]);
      expect(selectSpecialists.select(getState()).map(({ id }) => id)).toEqual([
        'fresh-bundled',
        'fresh-file',
      ]);
      task.cancel();
      await task.toPromise();
    });

    it('keeps the last-known-good state and logs when the refetch fails', async () => {
      vi.useFakeTimers();
      const error = new Error('list unavailable');
      mocks.list.mockRejectedValue(error);
      let state = {
        ...specialistsReducer(initialState, setFileSpecialists([mappedFileDef('existing')])),
        overridesLoaded: true,
        customSpecialistsLoaded: true,
        fileSpecialistsLoaded: true,
        bundledSpecialistsLoaded: true,
      };
      const priorState = state;
      const channel = stdChannel();
      const dispatch = vi.fn((action) => {
        state = specialistsReducer(state, action);
      });
      const task = runSaga(
        { channel, dispatch, getState: () => ({ specialists: state }) },
        specialistsSaga,
      );

      channel.put(refetchSpecialistsRequested());
      await vi.advanceTimersByTimeAsync(100);

      expect(state).toBe(priorState);
      expect(state.fileSpecialistsLoaded).toBe(true);
      expect(mocks.loggerError).toHaveBeenCalledWith('Failed to refetch specialist list', error);
      // No write happened, so a background refresh failure must not blame one.
      expect(mocks.toastError).not.toHaveBeenCalled();
      task.cancel();
      await task.toPromise();
    });

    it('keeps the loaded roster and flags when a refetch resolves to an empty list', async () => {
      vi.useFakeTimers();
      mocks.list.mockResolvedValue([]);
      let state = initialState;
      const channel = stdChannel();
      const dispatch = vi.fn((action) => {
        state = specialistsReducer(state, action);
      });
      const getState = () => ({ specialists: state }) as unknown as StoreState;
      const task = runSaga({ channel, dispatch, getState }, specialistsSaga);
      await settle();

      mocks.subscription?.([
        {
          id: 'loaded-bundled',
          name: 'Loaded Bundled',
          description: 'Bundled from daemon',
          behaviorPrompt: 'Coordinate.',
          source: 'bundled',
        },
        fileDef('loaded-file'),
      ]);
      await settle();
      const priorState = state;

      channel.put(refetchSpecialistsRequested());
      await vi.advanceTimersByTimeAsync(100);

      expect(mocks.list.mock.calls).toEqual([[]]);
      expect(state).toBe(priorState);
      expect(state.bundledSpecialists.map(({ id }) => id)).toEqual(['loaded-bundled']);
      expect(selectSpecialists.select(getState()).map(({ id }) => id)).toEqual([
        'loaded-bundled',
        'loaded-file',
      ]);
      expect(state.bundledSpecialistsLoaded).toBe(true);
      expect(state.customSpecialistsLoaded).toBe(true);
      expect(state.fileSpecialistsLoaded).toBe(true);
      expect(mocks.loggerWarn).toHaveBeenCalledWith(
        'Ignoring empty specialist list after initial load',
      );
      task.cancel();
      await task.toPromise();
    });

    it('coalesces rapid and in-flight requests into one leading and one trailing refetch', async () => {
      vi.useFakeTimers();
      const resolvers: Array<(defs: any[]) => void> = [];
      mocks.list.mockImplementation(() => new Promise((resolve) => resolvers.push(resolve)));
      const channel = stdChannel();
      const dispatch = vi.fn();
      const task = runSaga({ channel, dispatch, getState: () => sagaState() }, specialistsSaga);

      channel.put(refetchSpecialistsRequested());
      channel.put(refetchSpecialistsRequested());
      await vi.advanceTimersByTimeAsync(100);
      expect(mocks.list).toHaveBeenCalledTimes(1);

      channel.put(refetchSpecialistsRequested());
      channel.put(refetchSpecialistsRequested());
      await vi.advanceTimersByTimeAsync(300);
      expect(mocks.list).toHaveBeenCalledTimes(1);

      resolvers[0]!([fileDef('first')]);
      await vi.advanceTimersByTimeAsync(100);
      expect(mocks.list).toHaveBeenCalledTimes(2);
      resolvers[1]!([fileDef('second')]);
      await vi.advanceTimersByTimeAsync(0);

      const fileActions = dispatch.mock.calls
        .map(([action]) => action)
        .filter((action) => action.type === setFileSpecialists.type);
      expect(fileActions).toEqual([
        setFileSpecialists([mappedFileDef('first')]),
        setFileSpecialists([mappedFileDef('second')]),
      ]);
      task.cancel();
      await task.toPromise();
    });
  });

  describe('settings-driven refetch (monorepo#1925)', () => {
    afterEach(() => vi.useRealTimers());

    it('debounces a model-resolution settings burst into one specialist.list refetch', async () => {
      vi.useFakeTimers();
      mocks.list.mockResolvedValue([fileDef('loaded')]);
      const channel = stdChannel();
      const dispatch = vi.fn();
      const task = runSaga({ channel, dispatch, getState: () => sagaState() }, specialistsSaga);

      channel.put(
        settingsChanged([{ path: 'model.providerDefaults', value: { 'claude-code': 'fable-5' } }]),
      );
      // Unrelated delta inside the debounce window must neither trigger a
      // refetch nor swallow the pending one (predicate-filtered pattern).
      channel.put(settingsChanged([{ path: 'mcp.servers', value: [] }]));
      channel.put(settingsChanged([{ path: 'model.default', value: 'fable-5' }]));
      channel.put(settingsChanged([{ path: 'model.defaultProvider', value: 'claude-code' }]));
      await vi.advanceTimersByTimeAsync(200);

      expect(mocks.list.mock.calls).toEqual([[]]);
      expect(dispatch.mock.calls.map(([action]) => action)).toEqual(
        expectedListActions(['loaded']),
      );
      task.cancel();
      await task.toPromise();
    });

    it('logs without a toast when a settings-driven refetch fails', async () => {
      vi.useFakeTimers();
      const error = new Error('connection closed');
      mocks.list.mockRejectedValue(error);
      const channel = stdChannel();
      const task = runSaga(
        { channel, dispatch: vi.fn(), getState: () => sagaState() },
        specialistsSaga,
      );

      channel.put(settingsChanged([{ path: 'model.default', value: 'fable-5' }]));
      await vi.advanceTimersByTimeAsync(200);

      expect(mocks.loggerError).toHaveBeenCalledWith('Failed to refetch specialist list', error);
      expect(mocks.toastError).not.toHaveBeenCalled();
      task.cancel();
      await task.toPromise();
    });

    it('serializes refetches: deltas arriving mid-flight coalesce into one trailing refetch', async () => {
      vi.useFakeTimers();
      const resolvers: Array<(defs: any[]) => void> = [];
      mocks.list.mockImplementation(() => new Promise((resolve) => resolvers.push(resolve)));
      const channel = stdChannel();
      const dispatch = vi.fn();
      const task = runSaga({ channel, dispatch, getState: () => sagaState() }, specialistsSaga);

      channel.put(settingsChanged([{ path: 'model.default', value: 'fable-5' }]));
      await vi.advanceTimersByTimeAsync(100);
      expect(mocks.list).toHaveBeenCalledTimes(1); // refetch in flight

      // Relevant deltas spaced past the debounce window while the RPC hangs
      // must NOT start concurrent specialist.list calls (single-flight).
      channel.put(settingsChanged([{ path: 'model.defaultProvider', value: 'codex' }]));
      await vi.advanceTimersByTimeAsync(150);
      channel.put(settingsChanged([{ path: 'model.providerDefaults', value: {} }]));
      await vi.advanceTimersByTimeAsync(300);
      expect(mocks.list).toHaveBeenCalledTimes(1);

      resolvers[0]!([fileDef('first')]);
      await vi.advanceTimersByTimeAsync(300);
      expect(mocks.list).toHaveBeenCalledTimes(2); // ONE trailing refetch, not two
      resolvers[1]!([fileDef('second')]);
      await vi.advanceTimersByTimeAsync(0);

      const fileActions = dispatch.mock.calls
        .map(([action]) => action)
        .filter((action) => action.type === setFileSpecialists.type);
      expect(fileActions).toEqual([
        setFileSpecialists([mappedFileDef('first')]),
        setFileSpecialists([mappedFileDef('second')]),
      ]);
      task.cancel();
      await task.toPromise();
    });

    it('does not refetch for settings deltas that do not touch model resolution', async () => {
      vi.useFakeTimers();
      const channel = stdChannel();
      const dispatch = vi.fn();
      const task = runSaga({ channel, dispatch, getState: () => sagaState() }, specialistsSaga);

      channel.put(settingsChanged([{ path: 'mcp.servers', value: [] }]));
      channel.put(settingsChanged([{ path: 'model.defaultReasoningEffort', value: 'high' }]));
      await vi.advanceTimersByTimeAsync(200);

      expect(mocks.list).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
      task.cancel();
      await task.toPromise();
    });
  });
});

describe.each(['list', 'listCatalog'] as const)('specialist creation via %s', (reader) => {
  const tasks: ReturnType<typeof runSaga>[] = [];
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.catalogReads = reader === 'listCatalog';
    mocks.list.mockReset().mockResolvedValue([]);
    mocks.create.mockReset().mockResolvedValue({});
  });
  afterEach(async () => {
    tasks.forEach((task) => task.cancel());
    await Promise.all(tasks.splice(0).map((task) => task.toPromise()));
    vi.useRealTimers();
  });
  function harness() {
    let state = {
      specialists: initialState,
      githubAuth: { isAuthenticated: false },
      providerCatalog: providerCatalogReducer(undefined, { type: '@@init' }),
    };
    const channel = stdChannel();
    const dispatch = vi.fn((action: StoreAction<unknown>) => {
      state = {
        ...state,
        specialists: specialistsReducer(state.specialists, action),
        providerCatalog: providerCatalogReducer(state.providerCatalog, action),
      };
      channel.put(action);
    });
    const task = runSaga({ channel, dispatch, getState: () => state }, specialistsSaga);
    tasks.push(task);
    dispatch(
      updateSpecialistDraft('user', {
        name: 'Reviewer',
        description: 'Reviews',
        behaviorPrompt: 'Review carefully.',
        codingAgent: 'codex',
        model: 'codex:gpt',
        reasoningEffort: 'high',
      }),
    );
    return {
      dispatch,
      state: () => state,
      creation: () => state.specialists.creationByContext.user,
    };
  }
  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  it('creates a visible unique ID instead of reusing a GitHub-gated ID', async () => {
    const h = harness();
    h.dispatch(updateSpecialistDraft('user', { name: 'PR Reviewer' }));
    mocks.list.mockImplementation(async () => [fileDef(mocks.create.mock.calls[0][0])]);
    const action = createSpecialistFromDraft('user');
    h.dispatch(action);
    await expect(action.promise).resolves.toBe('pr-reviewer-2');
    expect(h.dispatch).toHaveBeenCalledWith(workspaceCatalogSpecialistsInvalidated());
    expect(selectSpecialists.select(h.state() as StoreState).map((entry) => entry.id)).toContain(
      'pr-reviewer-2',
    );
  });

  it('does not confirm a persisted entry excluded from the sidebar by GitHub auth', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.dispatch(
      setSpecialistCreation('user', {
        draft: h.creation().draft,
        status: 'refresh-failed',
        specialistId: 'pr-reviewer',
      }),
    );
    mocks.list.mockResolvedValue([fileDef('pr-reviewer')]);
    const action = createSpecialistFromDraft('user');
    h.dispatch(action);
    await vi.advanceTimersByTimeAsync(30000);
    await expect(action.promise).rejects.toThrow();
    expect(h.creation().status).toBe('refresh-failed');
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('keeps pending through write and catalog delays and ignores duplicate submissions', async () => {
    const write = deferred<unknown>();
    const catalog = deferred<ReturnType<typeof fileDef>[]>();
    mocks.create.mockReturnValue(write.promise);
    mocks.list.mockReturnValue(catalog.promise);
    const h = harness();
    const action = createSpecialistFromDraft('user');
    const done = vi.fn();
    void action.promise.then(done);
    h.dispatch(action);
    h.dispatch(createSpecialistFromDraft('user'));
    expect(h.creation().status).toBe('saving');
    expect(mocks.create.mock.calls).toEqual([
      [
        'reviewer',
        {
          id: 'reviewer',
          name: 'Reviewer',
          description: 'Reviews',
          codingAgent: 'codex',
          model: 'gpt',
          reasoningEffort: 'high',
          behaviorPrompt: 'Review carefully.',
          source: 'user',
        },
        'user',
        undefined,
      ],
    ]);
    expect(mocks.list).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
    write.resolve({});
    await settle();
    expect(h.creation().status).toBe('refreshing');
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
    h.dispatch(createSpecialistFromDraft('user'));
    catalog.resolve([fileDef('reviewer')]);
    await expect(action.promise).resolves.toBe('reviewer');
    expect(selectSpecialists.select(h.state() as StoreState).map((s) => s.id)).toContain(
      'reviewer',
    );
    expect(h.creation().draft.name).toBe('');
    expect(h.creation().status).toBe('editing');
    expect(mocks.toastSuccess).toHaveBeenCalledOnce();
    expect(mocks.create).toHaveBeenCalledOnce();
  });

  it('retains every input on write failure and retries the same specialist', async () => {
    mocks.create.mockRejectedValueOnce(new Error('Write failed'));
    const h = harness();
    const original = h.creation().draft;
    const action = createSpecialistFromDraft('user');
    h.dispatch(action);
    await expect(action.promise).rejects.toThrow('Write failed');
    expect(h.creation().draft).toEqual(original);
    expect(h.creation().status).toBe('save-failed');
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    mocks.list.mockResolvedValue([fileDef('reviewer')]);
    const retry = createSpecialistFromDraft('user');
    h.dispatch(retry);
    await expect(retry.promise).resolves.toBe('reviewer');
    expect(mocks.create.mock.calls.map(([id]) => id)).toEqual(['reviewer', 'reviewer']);
  });

  it.each(['rejected', 'missing'] as const)(
    'retries only refresh after a successful write and %s catalog',
    async (failure) => {
      vi.useFakeTimers();
      if (failure === 'rejected') mocks.list.mockRejectedValueOnce(new Error('Offline'));
      const h = harness();
      const action = createSpecialistFromDraft('user');
      h.dispatch(action);
      await vi.advanceTimersByTimeAsync(30000);
      await expect(action.promise).rejects.toThrow();
      expect(h.creation().status).toBe('refresh-failed');
      expect(h.creation().draft.name).toBe('Reviewer');
      expect(mocks.toastSuccess).not.toHaveBeenCalled();
      mocks.list.mockResolvedValue([fileDef('reviewer')]);
      const retry = createSpecialistFromDraft('user');
      h.dispatch(retry);
      await expect(retry.promise).resolves.toBe('reviewer');
      expect(mocks.create).toHaveBeenCalledOnce();
      expect(mocks.list).toHaveBeenCalledTimes(2);
    },
  );

  it('waits for the workspace sidebar, retains recovery on its failure, and retries without writing', async () => {
    mocks.list.mockResolvedValue([fileDef('reviewer')]);
    const h = harness();
    const action = createSpecialistFromDraft('user', 'A');
    h.dispatch(action);
    await vi.waitFor(() => expect(h.dispatch).toHaveBeenCalledWith(workspaceCatalogRequested('A')));
    expect(h.creation().status).toBe('refreshing');
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    h.dispatch(workspaceCatalogReadFailed('A'));
    await expect(action.promise).rejects.toThrow();
    expect(h.creation().status).toBe('refresh-failed');
    const retry = createSpecialistFromDraft('user', 'A');
    h.dispatch(retry);
    await vi.waitFor(() =>
      expect(
        h.dispatch.mock.calls.filter(([a]) => a.type === workspaceCatalogRequested.type),
      ).toHaveLength(2),
    );
    h.dispatch(
      workspaceCatalogReceived(
        'B',
        {
          catalog: { providers: [] },
          settings: [],
          specialists: [fileDef('reviewer')],
          readiness: {},
        },
        0,
      ),
    );
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    h.dispatch(
      workspaceCatalogReceived(
        'A',
        {
          catalog: { providers: [] },
          settings: [],
          specialists: [fileDef('reviewer')],
          readiness: {},
        },
        0,
      ),
    );
    await expect(retry.promise).resolves.toBe('reviewer');
    expect(selectSpecialists.select(h.state() as StoreState, 'A').map((s) => s.id)).toContain(
      'reviewer',
    );
    expect(mocks.create).toHaveBeenCalledOnce();
  });

  it('bounds waiting for a missing workspace catalog', async () => {
    vi.useFakeTimers();
    mocks.list.mockResolvedValue([fileDef('reviewer')]);
    const h = harness();
    const action = createSpecialistFromDraft('user', 'A');
    h.dispatch(action);
    await settle();
    await vi.advanceTimersByTimeAsync(30000);
    await expect(action.promise).rejects.toThrow();
    expect(h.creation().status).toBe('refresh-failed');
    expect(h.creation().draft.name).toBe('Reviewer');
  });

  it.each(['resolved', 'rejected', 'still pending'] as const)(
    'confirms overlapping contexts from the newer catalog when the superseded read is %s',
    async (olderOutcome) => {
      const older = deferred<ReturnType<typeof fileDef>[]>();
      const newer = deferred<ReturnType<typeof fileDef>[]>();
      mocks.list.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
      const h = harness();
      const first = createSpecialistFromDraft('user');
      h.dispatch(first);
      await settle();
      h.dispatch(updateSpecialistDraft('workspace:A', { name: 'Second' }));
      const second = createSpecialistFromDraft('workspace:A', 'A');
      h.dispatch(second);
      await settle();
      expect(mocks.list).toHaveBeenCalledTimes(2);
      if (olderOutcome === 'resolved') older.resolve([fileDef('reviewer')]);
      if (olderOutcome === 'rejected') older.reject(new Error('Obsolete read failed'));
      await settle();
      expect(h.creation().status).toBe('refreshing');
      expect(mocks.toastError).not.toHaveBeenCalled();
      h.dispatch(createSpecialistFromDraft('user'));
      newer.resolve([fileDef('reviewer'), fileDef('second')]);
      await expect(first.promise).resolves.toBe('reviewer');
      expect(h.state().specialists.creationByContext['workspace:A'].status).toBe('refreshing');
      h.dispatch(
        workspaceCatalogReceived(
          'A',
          {
            catalog: { providers: [] },
            settings: [],
            specialists: [fileDef('reviewer'), fileDef('second')],
            readiness: {},
          },
          0,
        ),
      );
      await expect(second.promise).resolves.toBe('second');
      expect(selectSpecialists.select(h.state() as StoreState).map((entry) => entry.id)).toEqual([
        'reviewer',
        'second',
      ]);
      expect(mocks.create.mock.calls.map(([id]) => id)).toEqual(['reviewer', 'second']);
      expect(mocks.toastSuccess).toHaveBeenCalledTimes(2);
      expect(mocks.toastError).not.toHaveBeenCalled();
    },
  );

  it('reports the daemon error when the catalog read after creation fails', async () => {
    mocks.list.mockRejectedValue(new Error('specialist.list timed out after 30000ms'));
    const h = harness();
    const action = createSpecialistFromDraft('user');
    h.dispatch(action);

    await expect(action.promise).rejects.toThrow();
    expect(h.creation().status).toBe('refresh-failed');
    expect(mocks.create).toHaveBeenCalledOnce();
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    expect(mocks.toastError.mock.calls[0][0]).toMatchObject({
      details: expect.stringContaining('specialist.list timed out after 30000ms'),
    });
  });

  it('rejects both waiting contexts on a current read failure and retries without duplicate writes', async () => {
    vi.useFakeTimers();
    const older = deferred<ReturnType<typeof fileDef>[]>();
    const newer = deferred<ReturnType<typeof fileDef>[]>();
    mocks.list.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const h = harness();
    const first = createSpecialistFromDraft('user');
    h.dispatch(first);
    await settle();
    h.dispatch(updateSpecialistDraft('workspace:A', { name: 'Second' }));
    const second = createSpecialistFromDraft('workspace:A');
    h.dispatch(second);
    await settle();
    newer.reject(new Error('Current read failed'));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.creation().status).toBe('refresh-failed');
    expect(h.state().specialists.creationByContext['workspace:A'].status).toBe('refresh-failed');
    await expect(first.promise).rejects.toThrow();
    await expect(second.promise).rejects.toThrow();
    expect(h.creation().status).toBe('refresh-failed');
    expect(h.state().specialists.creationByContext['workspace:A'].status).toBe('refresh-failed');
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    mocks.list.mockResolvedValue([fileDef('reviewer'), fileDef('second')]);
    const retry = createSpecialistFromDraft('user');
    h.dispatch(retry);
    await expect(retry.promise).resolves.toBe('reviewer');
    const secondRetry = createSpecialistFromDraft('workspace:A');
    h.dispatch(secondRetry);
    await expect(secondRetry.promise).resolves.toBe('second');
    expect(mocks.create.mock.calls.map(([id]) => id)).toEqual(['reviewer', 'second']);
    older.resolve([fileDef('reviewer')]);
    await settle();
    expect(selectSpecialists.select(h.state() as StoreState).map((entry) => entry.id)).toEqual([
      'reviewer',
      'second',
    ]);
  });

  it.each(['hung', 'missing'] as const)(
    'bounds a %s global catalog and retries only the refresh',
    async (outcome) => {
      vi.useFakeTimers();
      const read = deferred<ReturnType<typeof fileDef>[]>();
      mocks.list.mockReturnValueOnce(read.promise);
      const h = harness();
      const action = createSpecialistFromDraft('user');
      h.dispatch(action);
      await settle();
      if (outcome === 'missing') read.resolve([fileDef('someone-else')]);
      await vi.advanceTimersByTimeAsync(29999);
      expect(h.creation().status).toBe('refreshing');
      expect(mocks.toastError).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await expect(action.promise).rejects.toThrow();
      expect(h.creation().status).toBe('refresh-failed');
      expect(h.creation().draft.name).toBe('Reviewer');
      mocks.list.mockResolvedValue([fileDef('reviewer')]);
      const retry = createSpecialistFromDraft('user');
      h.dispatch(retry);
      await expect(retry.promise).resolves.toBe('reviewer');
      read.resolve([fileDef('stale')]);
      await settle();
      expect(selectSpecialists.select(h.state() as StoreState).map((entry) => entry.id)).toEqual([
        'reviewer',
      ]);
      expect(mocks.create).toHaveBeenCalledOnce();
    },
  );

  it('accepts a subscription catalog while its own global read is still pending', async () => {
    const read = deferred<ReturnType<typeof fileDef>[]>();
    mocks.list.mockReturnValue(read.promise);
    const h = harness();
    const action = createSpecialistFromDraft('user');
    h.dispatch(action);
    await settle();
    mocks.subscription?.([fileDef('someone-else')]);
    await settle();
    expect(h.creation().status).toBe('refreshing');
    mocks.subscription?.([fileDef('reviewer')]);
    await expect(action.promise).resolves.toBe('reviewer');
    read.reject(new Error('Obsolete read failed'));
    await settle();
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(mocks.toastSuccess).toHaveBeenCalledOnce();
    expect(mocks.create).toHaveBeenCalledOnce();
  });

  it('reserves different IDs for simultaneous contexts with the same name', async () => {
    mocks.create.mockReturnValue(new Promise(() => {}));
    const h = harness();
    h.dispatch(updateSpecialistDraft('workspace:A', { name: 'Reviewer' }));
    h.dispatch(createSpecialistFromDraft('user'));
    h.dispatch(createSpecialistFromDraft('workspace:A'));
    expect(mocks.create.mock.calls.map(([id]) => id)).toEqual(['reviewer', 'reviewer-2']);
  });
});
