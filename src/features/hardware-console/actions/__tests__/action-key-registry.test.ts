import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createCollection } from '@themislib/themis/utils/collections/collection-utils';
import { m } from '$shared/paraglide/messages.js';
import type { Workspace } from '$shared/types';
import { QUESTION_RESOURCE_MIME_TYPE } from '$shared/types/question-resource';

const { loggerErrorMock, loggerWarnMock } = vi.hoisted(() => ({
  loggerErrorMock: vi.fn(),
  loggerWarnMock: vi.fn(),
}));

vi.mock('$lib/utils/client-logger', () => ({
  createLogger: () => ({
    error: loggerErrorMock,
    warn: loggerWarnMock,
    info: vi.fn(),
    debug: vi.fn(),
  }),
}));

vi.mock('../../voice/voice-recorder', () => ({
  isVoiceRecordingSupported: vi.fn(() => true),
}));

vi.mock('../../voice/ptt-controller', () => ({
  handleVoiceKeyDown: vi.fn(),
  handleVoiceKeyUp: vi.fn(),
  isPttRecordingActive: vi.fn(() => false),
}));

vi.mock('../../voice/voice-setup-toast', () => ({
  showVoiceSetupToast: vi.fn(),
}));

vi.mock('$features/layout/panel-layout-adapter', () => ({
  getPanelLayoutManager: vi.fn((workspaceId: string) => ({ workspaceId })),
}));

vi.mock('$features/layout/preset-executor', () => ({
  applyContentPreset: vi.fn(async () => true),
}));

vi.mock('$lib/electron-bridge', () => ({
  invoke: vi.fn(async () => ({ cycled: true, windowCount: 2 })),
}));

vi.mock('$lib/utils/platform-capabilities', () => ({
  isElectronPlatform: vi.fn(() => true),
  hasCapability: vi.fn(() => true),
}));

vi.mock('$store/renderer/store', async () =>
  (await import('$store/renderer/utils/test-helpers/store-mock')).createAppStoreMockModule(),
);

vi.mock('$features/workspace/utils/workspace-tab-navigation', () => ({
  closeActiveTabCascade: vi.fn(() => 'panel'),
}));

import { isVoiceRecordingSupported } from '../../voice/voice-recorder';
import {
  handleVoiceKeyDown,
  handleVoiceKeyUp,
  isPttRecordingActive,
} from '../../voice/ptt-controller';
import { showVoiceSetupToast } from '../../voice/voice-setup-toast';
import { applyContentPreset } from '$features/layout/preset-executor';
import { invoke } from '$lib/electron-bridge';
import { hasCapability, isElectronPlatform } from '$lib/utils/platform-capabilities';
import { store as appStore } from '$store/renderer/store';
import { closeActiveTabCascade } from '$features/workspace/utils/workspace-tab-navigation';
import { IPC_CHANNELS } from '$shared/ipc-registry';
import {
  ACTION_KEY_REGISTRY,
  actionSlotIcons,
  getActionKeyDefinition,
  resetActionKeyCycleCursors,
  type ActionKeyContext,
  type ActionKeyState,
} from '../action-key-registry';
import {
  ACTION_KEY_ACTION_IDS,
  DEFAULT_ACTION_MAPPINGS,
  type ActionKeyActionId,
} from '../action-mapping';
import { DEFAULT_CYCLE_SCOPES, type CycleScope, type CycleScopeFamilyId } from '../cycle-scope';

function makeWorkspace(id: string, attention?: 'unread'): Workspace {
  return { id, attention } as unknown as Workspace;
}

function makeSession(
  agentId: string,
  inProgress: boolean,
  overrides: Record<string, unknown> = {},
) {
  return {
    id: agentId,
    status: inProgress ? 'active' : 'Completed',
    isProcessing: inProgress,
    messages: [],
    ...overrides,
  } as never;
}

interface StateOptions {
  currentWorkspaceId?: string | null;
  workspaces?: string[];
  /** Workspace ids open as top tabs, in strip order (default: every workspace). */
  tabs?: string[];
  /** Raw tab strip stacks; overrides `tabs`. */
  tabStacks?: string[][];
  agentsByWorkspace?: Record<
    string,
    { ids: string[]; activeAgentId?: string | null; subAgentIds?: string[] }
  >;
  inProgressAgentIds?: string[];
  sessionOverrides?: Record<string, Record<string, unknown>>;
  unreadWorkspaceIds?: string[];
  selectedTabs?: Record<string, string[]>;
  showCreateModal?: boolean;
  cycleScopes?: Partial<Record<CycleScopeFamilyId, CycleScope>>;
  voiceSettings?: Partial<ActionKeyState['voiceSettings']>;
  panelLayout?: ActionKeyState['panelLayout']['byWorkspaceId'];
}

type TestActionKeyState = ActionKeyState & { currentWorkspaceId: string | null };

function makeState(options: StateOptions = {}): TestActionKeyState {
  const workspaceIds = options.workspaces ?? ['ws-1'];
  const byWorkspaceId: ActionKeyState['workspaceAgents']['byWorkspaceId'] = {};
  const byAgentId: ActionKeyState['agentSessions']['byAgentId'] = {};
  for (const [wsId, entry] of Object.entries(options.agentsByWorkspace ?? {})) {
    const subAgentIds = entry.subAgentIds ?? [];
    byWorkspaceId[wsId] = {
      agentIds: [...entry.ids, ...subAgentIds],
      foregroundAgentIds: entry.ids,
      activeAgentId: entry.activeAgentId ?? null,
    };
    for (const agentId of [...entry.ids, ...subAgentIds]) {
      byAgentId[agentId] = makeSession(
        agentId,
        (options.inProgressAgentIds ?? []).includes(agentId),
        options.sessionOverrides?.[agentId] ?? {},
      );
    }
  }
  return {
    currentWorkspaceId:
      options.currentWorkspaceId === undefined ? 'ws-1' : options.currentWorkspaceId,
    workspace: {
      workspaces: createCollection(
        'id',
        workspaceIds.map((id) =>
          makeWorkspace(id, options.unreadWorkspaceIds?.includes(id) ? 'unread' : undefined),
        ),
      ),
    },
    workspaceAgents: { byWorkspaceId },
    agentSessions: { byAgentId },
    tabState: {
      workspaceStacks: options.tabStacks ?? (options.tabs ?? workspaceIds).map((id) => [id]),
    },
    hardwareConsole: {
      cycleScopeByFamily: { ...DEFAULT_CYCLE_SCOPES, ...options.cycleScopes },
    },
    sidebarNav: {
      multiSelectTabOrder: [],
      multiSelectSelectedTabIdsByWorkspaceId: options.selectedTabs ?? {},
      showCreateModal: options.showCreateModal ?? false,
    },
    voiceSettings: {
      isLoading: false,
      engine: 'daemon',
      osEngineAvailable: false,
      provider: 'elevenlabs',
      keyConfigured: { elevenlabs: true, openai: false },
      ...options.voiceSettings,
    },
    panelLayout: { byWorkspaceId: options.panelLayout ?? {} },
  };
}

/** An assistant message carrying a pending wizard question resource block. */
function questionMessage(messageId: string) {
  return {
    id: messageId,
    role: 'assistant',
    contentBlocks: [
      {
        type: 'resource',
        resource: {
          mimeType: QUESTION_RESOURCE_MIME_TYPE,
          uri: 'intent-question:1',
          text: JSON.stringify({
            attachmentId: 'tar-1',
            header: 'Choice',
            question: 'Which one?',
            options: [{ label: 'A' }, { label: 'B' }],
          }),
        },
      },
    ],
  } as never;
}

function makeContext(state: TestActionKeyState) {
  const dispatch = vi.fn();
  const navigate = vi.fn(() => Promise.resolve());
  const showWorkspace = vi.fn((_workspaceId: string): Promise<unknown> => Promise.resolve(true));
  const focusComposer = vi.fn();
  const showHint = vi.fn();
  const context: ActionKeyContext = {
    state,
    workspaceId: state.currentWorkspaceId,
    dispatch,
    navigate,
    showWorkspace,
    focusComposer,
    showHint,
  };
  return { context, dispatch, navigate, showWorkspace, focusComposer, showHint };
}

/** The setActiveAgentId payloads dispatched, in order. */
function activeAgentDispatches(dispatch: ReturnType<typeof vi.fn>): unknown[] {
  return dispatch.mock.calls
    .map(([action]) => action as { type: string; payload: unknown })
    .filter((action) => action.type === 'workspaceAgents/setActiveAgentId')
    .map((action) => action.payload);
}

beforeEach(() => {
  resetActionKeyCycleCursors();
  vi.clearAllMocks();
});

describe('ACTION_KEY_REGISTRY', () => {
  it('contains exactly the v1 actions in spec order', () => {
    expect(ACTION_KEY_REGISTRY.map((entry) => entry.id)).toEqual([...ACTION_KEY_ACTION_IDS]);
  });

  it('every entry exposes a label and an icon', () => {
    for (const entry of ACTION_KEY_REGISTRY) {
      expect(entry.label.length).toBeGreaterThan(0);
      expect(entry.icon).toBeTruthy();
    }
  });
});

describe('availability', () => {
  it('workspace-scoped actions are unavailable without an active workspace', () => {
    const { context } = makeContext(makeState({ currentWorkspaceId: null }));
    for (const id of [
      'stop-agent',
      'see-spec',
      'toggle-sidebar-tabs',
      'new-agent',
      'switch-window-layouts',
    ] as const) {
      expect(getActionKeyDefinition(id).isAvailable(context)).toBe(false);
    }
    expect(getActionKeyDefinition('new-workspace').isAvailable(context)).toBe(true);
    expect(getActionKeyDefinition('close-tab').isAvailable(context)).toBe(true);
    expect(getActionKeyDefinition('none').isAvailable(context)).toBe(false);
  });

  it('cycle-workspace-agents requires at least one agent anywhere (global)', () => {
    const empty = makeContext(makeState()).context;
    expect(getActionKeyDefinition('cycle-workspace-agents').isAvailable(empty)).toBe(false);

    // Agents only in a non-active workspace still make it available.
    const withAgents = makeContext(
      makeState({
        workspaces: ['ws-1', 'ws-2'],
        agentsByWorkspace: { 'ws-2': { ids: ['a-1'] } },
      }),
    ).context;
    expect(getActionKeyDefinition('cycle-workspace-agents').isAvailable(withAgents)).toBe(true);
  });

  it('cycle-in-progress-agents requires an in-progress agent anywhere', () => {
    const idle = makeContext(
      makeState({ agentsByWorkspace: { 'ws-1': { ids: ['a-1'] } } }),
    ).context;
    expect(getActionKeyDefinition('cycle-in-progress-agents').isAvailable(idle)).toBe(false);

    const busy = makeContext(
      makeState({
        workspaces: ['ws-1', 'ws-2'],
        agentsByWorkspace: { 'ws-2': { ids: ['a-2'] } },
        inProgressAgentIds: ['a-2'],
      }),
    ).context;
    expect(getActionKeyDefinition('cycle-in-progress-agents').isAvailable(busy)).toBe(true);
  });

  it('stop-agent requires an in-progress active agent in the active workspace', () => {
    const idle = makeContext(
      makeState({ agentsByWorkspace: { 'ws-1': { ids: ['a-1'], activeAgentId: 'a-1' } } }),
    ).context;
    expect(getActionKeyDefinition('stop-agent').isAvailable(idle)).toBe(false);

    const busy = makeContext(
      makeState({
        agentsByWorkspace: { 'ws-1': { ids: ['a-1'], activeAgentId: 'a-1' } },
        inProgressAgentIds: ['a-1'],
      }),
    ).context;
    expect(getActionKeyDefinition('stop-agent').isAvailable(busy)).toBe(true);
  });
});

describe('unavailable hints', () => {
  it('cycle-in-progress-agents hints that no agents are in progress when all are idle', () => {
    const { context } = makeContext(makeState({ agentsByWorkspace: { 'ws-1': { ids: ['a-1'] } } }));
    expect(getActionKeyDefinition('cycle-in-progress-agents').getUnavailableHint?.(context)).toBe(
      m.hardwareConsole_actionKey_noInProgressAgents_message(),
    );
  });

  it('each global cycle action has a specific empty-state hint naming its filter', () => {
    const { context } = makeContext(makeState());
    const cases = [
      ['cycle-workspace-agents', m.hardwareConsole_actionKey_noAgents_message()],
      ['cycle-in-progress-agents', m.hardwareConsole_actionKey_noInProgressAgents_message()],
      ['cycle-attention-agents', m.hardwareConsole_actionKey_noAttentionAgents_message()],
      ['cycle-idle-agents', m.hardwareConsole_actionKey_noIdleAgents_message()],
      ['cycle-unread-agents', m.hardwareConsole_actionKey_noUnreadAgents_message()],
      ['cycle-failed-agents', m.hardwareConsole_actionKey_noFailedAgents_message()],
    ] as const;
    for (const [id, hint] of cases) {
      expect(getActionKeyDefinition(id).isAvailable(context)).toBe(false);
      expect(getActionKeyDefinition(id).getUnavailableHint?.(context)).toBe(hint);
    }
  });
});

describe('global cycle family', () => {
  it('cycle-attention-agents matches the LED attention definition (blocker/discussion)', () => {
    const state = makeState({
      workspaces: ['ws-1', 'ws-2'],
      agentsByWorkspace: { 'ws-1': { ids: ['a-1'] }, 'ws-2': { ids: ['a-2'] } },
      sessionOverrides: { 'a-2': { attentionRequestKind: 'blocker' } },
    });
    const { context, dispatch, showWorkspace } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-attention-agents');
    expect(definition.isAvailable(context)).toBe(true);
    definition.execute(context);
    expect(showWorkspace).toHaveBeenCalledWith('ws-2');
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'workspaceAgents/setActiveAgentId',
        payload: ['ws-2', 'a-2'],
      }),
    );
  });

  it('cycle-idle-agents cycles only idle agents', () => {
    const state = makeState({
      agentsByWorkspace: { 'ws-1': { ids: ['a-1', 'a-2'], activeAgentId: null } },
      inProgressAgentIds: ['a-1'],
    });
    const { context, dispatch } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-idle-agents');
    expect(definition.isAvailable(context)).toBe(true);
    definition.execute(context);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'workspaceAgents/setActiveAgentId',
        payload: ['ws-1', 'a-2'],
      }),
    );
  });

  it('cycle-unread-agents cycles agents of workspaces marked unread', () => {
    const state = makeState({
      workspaces: ['ws-1', 'ws-2'],
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1'], activeAgentId: null },
        'ws-2': { ids: ['a-2'], activeAgentId: null },
      },
      unreadWorkspaceIds: ['ws-2'],
    });
    const { context, dispatch, showWorkspace } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-unread-agents');
    expect(definition.isAvailable(context)).toBe(true);
    definition.execute(context);
    expect(showWorkspace).toHaveBeenCalledWith('ws-2');
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'workspaceAgents/setActiveAgentId',
        payload: ['ws-2', 'a-2'],
      }),
    );
  });

  it('cycle-failed-agents cycles only error-status agents', () => {
    const state = makeState({
      agentsByWorkspace: { 'ws-1': { ids: ['a-1', 'a-2'], activeAgentId: null } },
      sessionOverrides: { 'a-2': { status: 'error' } },
    });
    const { context, dispatch } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-failed-agents');
    expect(definition.isAvailable(context)).toBe(true);
    definition.execute(context);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'workspaceAgents/setActiveAgentId',
        payload: ['ws-1', 'a-2'],
      }),
    );
  });

  it('cycle-in-progress-agents orders by last idle time, most recent first', () => {
    const state = makeState({
      agentsByWorkspace: { 'ws-1': { ids: ['a-1', 'a-2'], activeAgentId: null } },
      inProgressAgentIds: ['a-1', 'a-2'],
      sessionOverrides: {
        'a-1': { stopReasonTimestamp: '2026-08-01T10:00:00.000Z' },
        'a-2': { stopReasonTimestamp: '2026-08-01T12:00:00.000Z' },
      },
    });
    const { context, dispatch } = makeContext(state);
    getActionKeyDefinition('cycle-in-progress-agents').execute(context);
    // a-2 idled more recently → it is first in the cycle.
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'workspaceAgents/setActiveAgentId',
        payload: ['ws-1', 'a-2'],
      }),
    );
  });

  it('cycle actions focus the target agent chat composer', () => {
    const state = makeState({
      agentsByWorkspace: { 'ws-1': { ids: ['a-1'], activeAgentId: null } },
      unreadWorkspaceIds: ['ws-1'],
    });
    const { context, focusComposer } = makeContext(state);
    getActionKeyDefinition('cycle-unread-agents').execute(context);
    expect(focusComposer).toHaveBeenCalledWith('a-1');
  });

  it('a successful cycle step shows the action HUD with the action label', () => {
    const cases = [
      ['cycle-workspace-agents', {}, m.hardwareConsole_actionKey_cycleWorkspaceAgents_label()],
      [
        'cycle-in-progress-agents',
        { inProgressAgentIds: ['a-1', 'a-2'] },
        m.hardwareConsole_actionKey_cycleInProgressAgents_label(),
      ],
    ] as const;
    for (const [id, options, label] of cases) {
      resetActionKeyCycleCursors();
      const state = makeState({
        agentsByWorkspace: { 'ws-1': { ids: ['a-1', 'a-2'], activeAgentId: 'a-1' } },
        ...options,
      });
      const { context, dispatch } = makeContext(state);
      getActionKeyDefinition(id).execute(context);
      expect(dispatch, id).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'hardwareConsole/actionHudShown',
          payload: [label],
        }),
      );
    }
  });
});

describe('cycle-unread-agents HUD remaining count', () => {
  /** The actionHudShown payloads dispatched, in order. */
  function hudDispatches(dispatch: ReturnType<typeof vi.fn>): unknown[] {
    return dispatch.mock.calls
      .map(([action]) => action as { type: string; payload: unknown })
      .filter((action) => action.type === 'hardwareConsole/actionHudShown')
      .map((action) => action.payload);
  }

  it('shows "(X more to go)" counting other unread workspaces, not their agents', () => {
    const state = makeState({
      workspaces: ['ws-1', 'ws-2', 'ws-3'],
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1'], activeAgentId: null },
        'ws-2': { ids: ['b-1'], activeAgentId: null },
        'ws-3': { ids: ['c-1'], activeAgentId: null },
      },
      unreadWorkspaceIds: ['ws-1', 'ws-2', 'ws-3'],
    });
    const { context, dispatch } = makeContext(state);
    getActionKeyDefinition('cycle-unread-agents').execute(context);
    expect(hudDispatches(dispatch)).toEqual([
      [m.hardwareConsole_actionKey_cycleUnreadAgents_hudRemaining_many({ count: 2 })],
    ]);
  });

  it('shows the singular "(1 more to go)" form with two unread workspaces', () => {
    const state = makeState({
      workspaces: ['ws-1', 'ws-2'],
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1'], activeAgentId: null },
        'ws-2': { ids: ['b-1'], activeAgentId: null },
      },
      unreadWorkspaceIds: ['ws-1', 'ws-2'],
    });
    const { context, dispatch } = makeContext(state);
    getActionKeyDefinition('cycle-unread-agents').execute(context);
    expect(hudDispatches(dispatch)).toEqual([
      [m.hardwareConsole_actionKey_cycleUnreadAgents_hudRemaining_one({ count: 1 })],
    ]);
  });

  it('counts 0 remaining when one unread workspace holds several agents', () => {
    // Visiting one agent of the workspace clears its whole unread flag, so
    // its sibling agents are not further stops.
    const state = makeState({
      agentsByWorkspace: { 'ws-1': { ids: ['a-1', 'a-2', 'a-3'], activeAgentId: null } },
      unreadWorkspaceIds: ['ws-1'],
    });
    const { context, dispatch } = makeContext(state);
    getActionKeyDefinition('cycle-unread-agents').execute(context);
    expect(hudDispatches(dispatch)).toEqual([
      [m.hardwareConsole_actionKey_cycleUnreadAgents_label()],
    ]);
  });

  it('counts attention agents individually even alongside an unread workspace', () => {
    // Attention persists per-agent until handled, so a separate attention
    // agent stays one more stop after the unread workspace is visited.
    const state = makeState({
      workspaces: ['ws-1', 'ws-2'],
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1', 'a-2'], activeAgentId: null },
        'ws-2': { ids: ['b-1'], activeAgentId: null },
      },
      unreadWorkspaceIds: ['ws-1'],
      sessionOverrides: { 'b-1': { attentionRequestKind: 'blocker' } },
    });
    const { context, dispatch } = makeContext(state);
    getActionKeyDefinition('cycle-unread-agents').execute(context);
    expect(hudDispatches(dispatch)).toEqual([
      [m.hardwareConsole_actionKey_cycleUnreadAgents_hudRemaining_one({ count: 1 })],
    ]);
  });

  it('counts 0 remaining when the visited attention agent shares the unread workspace', () => {
    // The attention agent is visited first (attention precedes unread) and
    // visiting it clears its own workspace's unread flag, so the unread
    // stop of that same workspace is not a further stop.
    const state = makeState({
      agentsByWorkspace: { 'ws-1': { ids: ['a-1', 'a-2'], activeAgentId: null } },
      unreadWorkspaceIds: ['ws-1'],
      sessionOverrides: { 'a-2': { attentionRequestKind: 'discussion' } },
    });
    const { context, dispatch } = makeContext(state);
    getActionKeyDefinition('cycle-unread-agents').execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([['ws-1', 'a-2']]);
    expect(hudDispatches(dispatch)).toEqual([
      [m.hardwareConsole_actionKey_cycleUnreadAgents_label()],
    ]);
  });

  it('shows the plain label (no suffix) when the single candidate is not focused', () => {
    const state = makeState({
      workspaces: ['ws-1', 'ws-2'],
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1'], activeAgentId: 'a-1' },
        'ws-2': { ids: ['b-1'], activeAgentId: null },
      },
      unreadWorkspaceIds: ['ws-2'],
    });
    const { context, dispatch, showHint } = makeContext(state);
    getActionKeyDefinition('cycle-unread-agents').execute(context);
    expect(showHint).not.toHaveBeenCalled();
    expect(hudDispatches(dispatch)).toEqual([
      [m.hardwareConsole_actionKey_cycleUnreadAgents_label()],
    ]);
  });

  it('counts one remaining stop per other unread workspace regardless of its agent count', () => {
    const state = makeState({
      workspaces: ['ws-1', 'ws-2'],
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1', 'a-2'], activeAgentId: null },
        'ws-2': { ids: ['b-1', 'b-2'], activeAgentId: null },
      },
      unreadWorkspaceIds: ['ws-1', 'ws-2'],
    });
    const { context, dispatch } = makeContext(state);
    getActionKeyDefinition('cycle-unread-agents').execute(context);
    expect(hudDispatches(dispatch)).toEqual([
      [m.hardwareConsole_actionKey_cycleUnreadAgents_hudRemaining_one({ count: 1 })],
    ]);
  });

  it('other cycle families keep their plain label regardless of remaining count', () => {
    const state = makeState({
      agentsByWorkspace: { 'ws-1': { ids: ['a-1', 'a-2', 'a-3'], activeAgentId: null } },
    });
    const { context, dispatch } = makeContext(state);
    getActionKeyDefinition('cycle-idle-agents').execute(context);
    expect(hudDispatches(dispatch)).toEqual([
      [m.hardwareConsole_actionKey_cycleIdleAgents_label()],
    ]);
  });
});

describe('cycle-unread-agents union (unread workspaces + attention requests)', () => {
  it('includes an attention-requesting agent whose workspace is not unread', () => {
    const state = makeState({
      workspaces: ['ws-1', 'ws-2'],
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1'], activeAgentId: null },
        'ws-2': { ids: ['a-2'], activeAgentId: null },
      },
      sessionOverrides: { 'a-2': { attentionRequestKind: 'blocker' } },
    });
    const { context, dispatch, showWorkspace } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-unread-agents');
    // Available even though no workspace is unread (DoD: attention-only).
    expect(definition.isAvailable(context)).toBe(true);
    definition.execute(context);
    expect(showWorkspace).toHaveBeenCalledWith('ws-2');
    expect(activeAgentDispatches(dispatch)).toEqual([['ws-2', 'a-2']]);
    // No attention-clearing side effect — only focus/HUD dispatches.
    const types = dispatch.mock.calls.map(([action]) => (action as { type: string }).type);
    expect(new Set(types)).toEqual(
      new Set([
        'hardwareConsole/actionHudShown',
        'workspaceAgents/setActiveAgentId',
        'appLayout/openAgentTabRequested',
      ]),
    );
  });

  it('includes an agent with a pending wizard question (no unread workspace)', () => {
    const state = makeState({
      agentsByWorkspace: { 'ws-1': { ids: ['a-1', 'a-2'], activeAgentId: null } },
      sessionOverrides: { 'a-2': { messages: [questionMessage('msg-1')] } },
    });
    const { context, dispatch } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-unread-agents');
    expect(definition.isAvailable(context)).toBe(true);
    definition.execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([['ws-1', 'a-2']]);
  });

  it('unions unread-workspace agents with attention agents without duplicates', () => {
    // a-1 sits in an unread workspace AND requests attention — it must
    // appear once, at its attention position; the walk alternates between
    // the blocker b-1 (highest bucket) and the discussion a-1.
    const state = makeState({
      workspaces: ['ws-1', 'ws-2'],
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1'], activeAgentId: null },
        'ws-2': { ids: ['b-1'], activeAgentId: null },
      },
      unreadWorkspaceIds: ['ws-1'],
      sessionOverrides: {
        'a-1': { attentionRequestKind: 'discussion' },
        'b-1': { attentionRequestKind: 'blocker' },
      },
    });
    const { context, dispatch } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-unread-agents');
    definition.execute(context);
    definition.execute(context);
    definition.execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([
      ['ws-2', 'b-1'],
      ['ws-1', 'a-1'],
      ['ws-2', 'b-1'],
    ]);
  });

  it('walks blocker → question → discussion → unread regardless of workspace order', () => {
    // Workspace order is deliberately the reverse of the priority order.
    const state = makeState({
      workspaces: ['ws-u', 'ws-d', 'ws-q', 'ws-b'],
      agentsByWorkspace: {
        'ws-u': { ids: ['u-1'], activeAgentId: null },
        'ws-d': { ids: ['d-1'], activeAgentId: null },
        'ws-q': { ids: ['q-1'], activeAgentId: null },
        'ws-b': { ids: ['b-1'], activeAgentId: null },
      },
      unreadWorkspaceIds: ['ws-u'],
      sessionOverrides: {
        'd-1': { attentionRequestKind: 'discussion' },
        'q-1': { messages: [questionMessage('msg-1')] },
        'b-1': { attentionRequestKind: 'blocker' },
      },
    });
    const { context, dispatch } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-unread-agents');
    definition.execute(context);
    definition.execute(context);
    definition.execute(context);
    definition.execute(context);
    definition.execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([
      ['ws-b', 'b-1'],
      ['ws-q', 'q-1'],
      ['ws-d', 'd-1'],
      ['ws-u', 'u-1'],
      ['ws-b', 'b-1'],
    ]);
  });

  it('agents in the same bucket keep the workspace walk order', () => {
    // Two blockers and two questions across workspaces: priority groups
    // them (blockers first), and inside each bucket the workspace order
    // (ws-1, ws-2, ...) is preserved — never re-sorted.
    const state = makeState({
      workspaces: ['ws-1', 'ws-2', 'ws-3', 'ws-4'],
      agentsByWorkspace: {
        'ws-1': { ids: ['q-1'], activeAgentId: null },
        'ws-2': { ids: ['b-1'], activeAgentId: null },
        'ws-3': { ids: ['q-2'], activeAgentId: null },
        'ws-4': { ids: ['b-2'], activeAgentId: null },
      },
      sessionOverrides: {
        'q-1': { messages: [questionMessage('msg-1')] },
        'b-1': { attentionRequestKind: 'blocker' },
        'q-2': { messages: [questionMessage('msg-2')] },
        'b-2': { attentionRequestKind: 'blocker' },
      },
    });
    const { context, dispatch } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-unread-agents');
    definition.execute(context);
    definition.execute(context);
    definition.execute(context);
    definition.execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([
      ['ws-2', 'b-1'],
      ['ws-4', 'b-2'],
      ['ws-1', 'q-1'],
      ['ws-3', 'q-2'],
    ]);
  });

  it('an agent with several attention signals classifies at its highest bucket', () => {
    // dq-1 (discussion + question) walks in the question bucket — after the
    // blocker+question bq-1 (blocker wins) and before the discussion-only d-1.
    const state = makeState({
      workspaces: ['ws-1', 'ws-2', 'ws-3'],
      agentsByWorkspace: {
        'ws-1': { ids: ['d-1'], activeAgentId: null },
        'ws-2': { ids: ['dq-1'], activeAgentId: null },
        'ws-3': { ids: ['bq-1'], activeAgentId: null },
      },
      sessionOverrides: {
        'd-1': { attentionRequestKind: 'discussion' },
        'dq-1': { attentionRequestKind: 'discussion', messages: [questionMessage('msg-1')] },
        'bq-1': { attentionRequestKind: 'blocker', messages: [questionMessage('msg-2')] },
      },
    });
    const { context, dispatch } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-unread-agents');
    definition.execute(context);
    definition.execute(context);
    definition.execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([
      ['ws-3', 'bq-1'],
      ['ws-2', 'dq-1'],
      ['ws-1', 'd-1'],
    ]);
  });

  it('keeps each priority group in tab order, not workspace list order', () => {
    const state = makeState({
      currentWorkspaceId: null,
      workspaces: ['ws-1', 'ws-2', 'ws-3', 'ws-4'],
      tabs: ['ws-4', 'ws-3', 'ws-2', 'ws-1'],
      agentsByWorkspace: {
        'ws-1': { ids: ['b-1'] },
        'ws-2': { ids: ['u-1'] },
        'ws-3': { ids: ['u-2'] },
        'ws-4': { ids: ['b-2'] },
      },
      unreadWorkspaceIds: ['ws-2', 'ws-3'],
      sessionOverrides: {
        'b-1': { attentionRequestKind: 'blocker' },
        'b-2': { attentionRequestKind: 'blocker' },
      },
    });
    const { context, dispatch } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-unread-agents');
    for (let press = 0; press < 5; press += 1) definition.execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([
      ['ws-4', 'b-2'],
      ['ws-1', 'b-1'],
      ['ws-3', 'u-2'],
      ['ws-2', 'u-1'],
      ['ws-4', 'b-2'],
    ]);
  });

  it('resumes in the same priority group at the next tab when the visited stop clears', () => {
    const workspaces = ['ws-1', 'ws-2', 'ws-3', 'ws-4'];
    const agentsByWorkspace = {
      'ws-1': { ids: ['b-1'] },
      'ws-2': { ids: ['b-2'] },
      'ws-3': { ids: ['b-3'] },
      'ws-4': { ids: ['u-4'] },
    };
    const blockers = (ids: string[]) =>
      Object.fromEntries(ids.map((id) => [id, { attentionRequestKind: 'blocker' }]));
    const definition = getActionKeyDefinition('cycle-unread-agents');
    const first = makeContext(
      makeState({
        currentWorkspaceId: null,
        workspaces,
        agentsByWorkspace,
        unreadWorkspaceIds: ['ws-4'],
        sessionOverrides: blockers(['b-1', 'b-2', 'b-3']),
      }),
    );
    definition.execute(first.context);
    definition.execute(first.context);
    expect(activeAgentDispatches(first.dispatch)).toEqual([
      ['ws-1', 'b-1'],
      ['ws-2', 'b-2'],
    ]);

    // b-2's blocker was resolved: the walk continues with the next blocker
    // tab, not back at the first blocker nor ahead at the unread tab.
    const second = makeContext(
      makeState({
        currentWorkspaceId: 'ws-2',
        workspaces,
        agentsByWorkspace,
        unreadWorkspaceIds: ['ws-4'],
        sessionOverrides: blockers(['b-1', 'b-3']),
      }),
    );
    definition.execute(second.context);
    expect(activeAgentDispatches(second.dispatch)).toEqual([['ws-3', 'b-3']]);
  });

  it("the attention portion honors the 'cycle-attention-agents' scope", () => {
    const makeSubAgentState = (scope: CycleScope) =>
      makeState({
        agentsByWorkspace: { 'ws-1': { ids: [], subAgentIds: ['sub-1'], activeAgentId: null } },
        sessionOverrides: { 'sub-1': { attentionRequestKind: 'blocker' } },
        cycleScopes: { 'cycle-attention-agents': scope },
      });
    const definition = getActionKeyDefinition('cycle-unread-agents');

    const topLevel = makeContext(makeSubAgentState('top-level'));
    expect(definition.isAvailable(topLevel.context)).toBe(false);

    const all = makeContext(makeSubAgentState('all'));
    expect(definition.isAvailable(all.context)).toBe(true);
    definition.execute(all.context);
    expect(activeAgentDispatches(all.dispatch)).toEqual([['ws-1', 'sub-1']]);
  });

  it("the unread-workspace portion stays top-level even with attention scope 'all'", () => {
    const state = makeState({
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1'], subAgentIds: ['sub-1'], activeAgentId: null },
      },
      unreadWorkspaceIds: ['ws-1'],
      cycleScopes: { 'cycle-attention-agents': 'all' },
    });
    const { context, dispatch } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-unread-agents');
    definition.execute(context);
    definition.execute(context);
    // sub-1 needs no attention → never cycled into; only the top-level walk.
    expect(activeAgentDispatches(dispatch)).toEqual([
      ['ws-1', 'a-1'],
      ['ws-1', 'a-1'],
    ]);
  });
});

describe('cycle-unread-agents last-active pick (intent-hq/monorepo#1779)', () => {
  it('opens the last active top-level agent of an unread workspace, not the first in order', () => {
    const state = makeState({
      workspaces: ['ws-1', 'ws-2'],
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1'], activeAgentId: 'a-1' },
        'ws-2': { ids: ['b-1', 'b-2', 'b-3'], activeAgentId: null },
      },
      unreadWorkspaceIds: ['ws-2'],
      sessionOverrides: {
        'b-1': { lastActivity: '2026-08-01T08:00:00.000Z' },
        'b-2': { stopReasonTimestamp: '2026-08-01T12:00:00.000Z' },
        'b-3': { lastActivity: '2026-08-01T10:00:00.000Z' },
      },
    });
    const { context, dispatch, showWorkspace } = makeContext(state);
    getActionKeyDefinition('cycle-unread-agents').execute(context);
    expect(showWorkspace).toHaveBeenCalledWith('ws-2');
    expect(activeAgentDispatches(dispatch)).toEqual([['ws-2', 'b-2']]);
  });

  it('falls back to the first foreground agent when no recency signal exists', () => {
    const state = makeState({
      workspaces: ['ws-1', 'ws-2'],
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1'], activeAgentId: 'a-1' },
        'ws-2': { ids: ['b-1', 'b-2'], activeAgentId: null },
      },
      unreadWorkspaceIds: ['ws-2'],
    });
    const { context, dispatch } = makeContext(state);
    getActionKeyDefinition('cycle-unread-agents').execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([['ws-2', 'b-1']]);
  });

  it('each unread workspace contributes exactly one stop — siblings are never visited', () => {
    const state = makeState({
      workspaces: ['ws-1', 'ws-2'],
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1', 'a-2'], activeAgentId: null },
        'ws-2': { ids: ['b-1', 'b-2'], activeAgentId: null },
      },
      unreadWorkspaceIds: ['ws-1', 'ws-2'],
      sessionOverrides: {
        'a-2': { lastActivity: '2026-08-01T10:00:00.000Z' },
        'b-1': { lastActivity: '2026-08-01T11:00:00.000Z' },
      },
    });
    const { context, dispatch } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-unread-agents');
    definition.execute(context);
    definition.execute(context);
    definition.execute(context);
    definition.execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([
      ['ws-1', 'a-2'],
      ['ws-2', 'b-1'],
      ['ws-1', 'a-2'],
      ['ws-2', 'b-1'],
    ]);
  });
});

describe('cycle-unread-agents per-agent unread walk (new daemons)', () => {
  /** The actionHudShown payloads dispatched, in order. */
  function hudDispatches(dispatch: ReturnType<typeof vi.fn>): unknown[] {
    return dispatch.mock.calls
      .map(([action]) => action as { type: string; payload: unknown })
      .filter((action) => action.type === 'hardwareConsole/actionHudShown')
      .map((action) => action.payload);
  }

  it('visits every unread top-level agent of a workspace, in foreground order', () => {
    const state = makeState({
      agentsByWorkspace: { 'ws-1': { ids: ['a-1', 'a-2', 'a-3'], activeAgentId: null } },
      unreadWorkspaceIds: ['ws-1'],
      sessionOverrides: {
        'a-1': { hasUnread: true, lastMessageId: 'm-1' },
        'a-2': { hasUnread: false, lastMessageId: 'm-2' },
        'a-3': { hasUnread: true, lastMessageId: 'm-3' },
      },
    });
    const { context, dispatch } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-unread-agents');
    definition.execute(context);
    definition.execute(context);
    definition.execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([
      ['ws-1', 'a-1'],
      ['ws-1', 'a-3'],
      ['ws-1', 'a-1'],
    ]);
  });

  it('groups the walk by workspace across mixed new/old-daemon workspaces', () => {
    // ws-1 serves per-agent unread (two stops); ws-2's sessions omit
    // lastMessageId (older daemon) so it keeps the single last-active stop.
    const state = makeState({
      workspaces: ['ws-1', 'ws-2'],
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1', 'a-2'], activeAgentId: null },
        'ws-2': { ids: ['b-1', 'b-2'], activeAgentId: null },
      },
      unreadWorkspaceIds: ['ws-1', 'ws-2'],
      sessionOverrides: {
        'a-1': { hasUnread: true, lastMessageId: 'm-1' },
        'a-2': { hasUnread: true, lastMessageId: 'm-2' },
        'b-2': { lastActivity: '2026-08-01T10:00:00.000Z' },
      },
    });
    const { context, dispatch } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-unread-agents');
    definition.execute(context);
    definition.execute(context);
    definition.execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([
      ['ws-1', 'a-1'],
      ['ws-1', 'a-2'],
      ['ws-2', 'b-2'],
    ]);
  });

  it('counts per-agent stops individually in the HUD remaining count', () => {
    // Visiting a-1 marks only a-1 seen: its unread sibling a-2 stays a
    // candidate, unlike the fallback's workspace-clearing count.
    const state = makeState({
      agentsByWorkspace: { 'ws-1': { ids: ['a-1', 'a-2', 'a-3'], activeAgentId: null } },
      unreadWorkspaceIds: ['ws-1'],
      sessionOverrides: {
        'a-1': { hasUnread: true, lastMessageId: 'm-1' },
        'a-2': { hasUnread: true, lastMessageId: 'm-2' },
        'a-3': { hasUnread: true, lastMessageId: 'm-3' },
      },
    });
    const { context, dispatch } = makeContext(state);
    getActionKeyDefinition('cycle-unread-agents').execute(context);
    expect(hudDispatches(dispatch)).toEqual([
      [m.hardwareConsole_actionKey_cycleUnreadAgents_hudRemaining_many({ count: 2 })],
    ]);
  });

  it('mixed count: per-agent stops count individually, fallback workspaces as one', () => {
    // Step lands on a-1 (per-agent, new daemon). Remaining: a-2 (per-agent
    // sibling) + ws-2's single fallback stop = 2, regardless of ws-2's
    // agent count.
    const state = makeState({
      workspaces: ['ws-1', 'ws-2'],
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1', 'a-2'], activeAgentId: null },
        'ws-2': { ids: ['b-1', 'b-2'], activeAgentId: null },
      },
      unreadWorkspaceIds: ['ws-1', 'ws-2'],
      sessionOverrides: {
        'a-1': { hasUnread: true, lastMessageId: 'm-1' },
        'a-2': { hasUnread: true, lastMessageId: 'm-2' },
      },
    });
    const { context, dispatch } = makeContext(state);
    getActionKeyDefinition('cycle-unread-agents').execute(context);
    expect(hudDispatches(dispatch)).toEqual([
      [m.hardwareConsole_actionKey_cycleUnreadAgents_hudRemaining_many({ count: 2 })],
    ]);
  });

  it('a seen-but-unread-workspace new-daemon workspace falls back to one last-active stop', () => {
    // The daemon serves lastMessageId but every agent is already seen: the
    // workspace-level unread flag still yields the single fallback stop.
    const state = makeState({
      agentsByWorkspace: { 'ws-1': { ids: ['a-1', 'a-2'], activeAgentId: null } },
      unreadWorkspaceIds: ['ws-1'],
      sessionOverrides: {
        'a-1': { hasUnread: false, lastMessageId: 'm-1' },
        'a-2': {
          hasUnread: false,
          lastMessageId: 'm-2',
          stopReasonTimestamp: '2026-08-01T10:00:00.000Z',
        },
      },
    });
    const { context, dispatch } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-unread-agents');
    definition.execute(context);
    definition.execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([
      ['ws-1', 'a-2'],
      ['ws-1', 'a-2'],
    ]);
    expect(hudDispatches(dispatch)).toEqual([
      [m.hardwareConsole_actionKey_cycleUnreadAgents_label()],
      [m.hardwareConsole_actionKey_cycleUnreadAgents_label()],
    ]);
  });
});

describe('cycle-unread-agents unhydrated workspaces (intent-hq/monorepo#2438)', () => {
  /** The hydrateAgentsRequested workspace ids dispatched, in order. */
  function hydrateDispatches(dispatch: ReturnType<typeof vi.fn>): unknown[] {
    return dispatch.mock.calls
      .map(([action]) => action as { type: string; payload: unknown })
      .filter((action) => action.type === 'workspaceAgents/hydrateAgentsRequested')
      .map((action) => action.payload);
  }

  it('is available when the only unread workspace has no hydrated sessions', () => {
    const state = makeState({
      workspaces: ['ws-1', 'ws-2'],
      agentsByWorkspace: { 'ws-1': { ids: ['a-1'], activeAgentId: 'a-1' } },
      unreadWorkspaceIds: ['ws-2'],
    });
    const { context } = makeContext(state);
    expect(getActionKeyDefinition('cycle-unread-agents').isAvailable(context)).toBe(true);
  });

  it('steps to the unhydrated workspace: navigates, hydrates, and focuses no agent', () => {
    const state = makeState({
      workspaces: ['ws-1', 'ws-2'],
      agentsByWorkspace: { 'ws-1': { ids: ['a-1'], activeAgentId: 'a-1' } },
      unreadWorkspaceIds: ['ws-2'],
    });
    const { context, dispatch, showWorkspace, focusComposer } = makeContext(state);
    getActionKeyDefinition('cycle-unread-agents').execute(context);
    expect(showWorkspace).toHaveBeenCalledWith('ws-2');
    expect(hydrateDispatches(dispatch)).toEqual([['ws-2']]);
    expect(activeAgentDispatches(dispatch)).toEqual([]);
    expect(focusComposer).not.toHaveBeenCalled();
  });

  it('walks hydrated and unhydrated unread workspaces alternately without sticking', () => {
    const state = makeState({
      workspaces: ['ws-1', 'ws-2'],
      agentsByWorkspace: { 'ws-1': { ids: ['a-1'], activeAgentId: null } },
      unreadWorkspaceIds: ['ws-1', 'ws-2'],
    });
    const { context, dispatch, showWorkspace } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-unread-agents');
    definition.execute(context);
    definition.execute(context);
    definition.execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([
      ['ws-1', 'a-1'],
      ['ws-1', 'a-1'],
    ]);
    expect(hydrateDispatches(dispatch)).toEqual([['ws-2']]);
    expect(showWorkspace.mock.calls).toEqual([['ws-2']]);
  });

  it('counts an unhydrated unread workspace as one remaining stop in the HUD', () => {
    const state = makeState({
      workspaces: ['ws-1', 'ws-2'],
      agentsByWorkspace: { 'ws-1': { ids: ['a-1'], activeAgentId: null } },
      unreadWorkspaceIds: ['ws-1', 'ws-2'],
    });
    const { context, dispatch } = makeContext(state);
    getActionKeyDefinition('cycle-unread-agents').execute(context);
    const hud = dispatch.mock.calls
      .map(([action]) => action as { type: string; payload: unknown })
      .filter((action) => action.type === 'hardwareConsole/actionHudShown')
      .map((action) => action.payload);
    expect(hud).toEqual([
      [m.hardwareConsole_actionKey_cycleUnreadAgents_hudRemaining_one({ count: 1 })],
    ]);
  });

  it('shows the single-candidate hint when the only stop is the active agent-less workspace', () => {
    const state = makeState({
      currentWorkspaceId: 'ws-2',
      workspaces: ['ws-1', 'ws-2'],
      agentsByWorkspace: { 'ws-1': { ids: ['a-1'], activeAgentId: null } },
      unreadWorkspaceIds: ['ws-2'],
    });
    const { context, dispatch, showWorkspace, showHint } = makeContext(state);
    getActionKeyDefinition('cycle-unread-agents').execute(context);
    expect(showHint).toHaveBeenCalledWith(
      m.hardwareConsole_actionKey_noOtherUnreadAgents_message(),
    );
    expect(showWorkspace).not.toHaveBeenCalled();
    // Still re-requests hydration so the press converges the session cache
    // even if the route-mount hydration failed.
    expect(hydrateDispatches(dispatch)).toEqual([['ws-2']]);
  });

  it('resumes the walk when a workspace-level cursor hydrates before the next press', () => {
    const before = makeState({
      workspaces: ['ws-1', 'ws-2', 'ws-3'],
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1'], activeAgentId: null },
        'ws-3': { ids: ['c-1'], activeAgentId: null },
      },
      unreadWorkspaceIds: ['ws-1', 'ws-2', 'ws-3'],
    });
    const definition = getActionKeyDefinition('cycle-unread-agents');
    const first = makeContext(before);
    definition.execute(first.context); // -> ws-1/a-1
    definition.execute(first.context); // -> ws-2 workspace-level stop
    expect(activeAgentDispatches(first.dispatch)).toEqual([['ws-1', 'a-1']]);
    expect(hydrateDispatches(first.dispatch)).toEqual([['ws-2']]);

    // ws-2 hydrates before the next press while still unread: its stop now
    // keys by agent id, so the stored workspace-level cursor resumes from
    // that workspace's stop instead of restarting the walk at ws-1.
    const after = makeState({
      workspaces: ['ws-1', 'ws-2', 'ws-3'],
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1'], activeAgentId: null },
        'ws-2': { ids: ['b-1'], activeAgentId: null },
        'ws-3': { ids: ['c-1'], activeAgentId: null },
      },
      unreadWorkspaceIds: ['ws-1', 'ws-2', 'ws-3'],
    });
    const second = makeContext(after);
    definition.execute(second.context);
    expect(activeAgentDispatches(second.dispatch)).toEqual([['ws-3', 'c-1']]);
  });
});

describe('cycle scope (sub-agents)', () => {
  it('failed defaults to including sub-agents', () => {
    const state = makeState({
      agentsByWorkspace: { 'ws-1': { ids: [], subAgentIds: ['sub-1'], activeAgentId: null } },
      sessionOverrides: { 'sub-1': { status: 'error' } },
    });
    const { context } = makeContext(state);
    expect(getActionKeyDefinition('cycle-failed-agents').isAvailable(context)).toBe(true);
  });

  it('in-progress and attention default to top-level only', () => {
    const cases = [
      ['cycle-in-progress-agents', {}, true],
      ['cycle-attention-agents', { attentionRequestKind: 'blocker', status: 'Completed' }, false],
    ] as const;
    for (const [id, overrides, inProgress] of cases) {
      const state = makeState({
        agentsByWorkspace: { 'ws-1': { ids: [], subAgentIds: ['sub-1'], activeAgentId: null } },
        inProgressAgentIds: inProgress ? ['sub-1'] : [],
        sessionOverrides: { 'sub-1': { ...overrides } },
      });
      const { context } = makeContext(state);
      expect(getActionKeyDefinition(id).isAvailable(context), id).toBe(false);
    }
  });

  it("a family set to 'all' includes sub-agents in its walk", () => {
    const cases = [
      ['cycle-in-progress-agents', {}, true],
      ['cycle-attention-agents', { attentionRequestKind: 'blocker', status: 'Completed' }, false],
    ] as const;
    for (const [id, overrides, inProgress] of cases) {
      const state = makeState({
        agentsByWorkspace: { 'ws-1': { ids: [], subAgentIds: ['sub-1'], activeAgentId: null } },
        inProgressAgentIds: inProgress ? ['sub-1'] : [],
        sessionOverrides: { 'sub-1': { ...overrides } },
        cycleScopes: { [id]: 'all' },
      });
      const { context } = makeContext(state);
      expect(getActionKeyDefinition(id).isAvailable(context), id).toBe(true);
    }
  });

  it('idle defaults to top-level only', () => {
    const state = makeState({
      agentsByWorkspace: { 'ws-1': { ids: [], subAgentIds: ['sub-1'], activeAgentId: null } },
    });
    const { context } = makeContext(state);
    expect(getActionKeyDefinition('cycle-idle-agents').isAvailable(context)).toBe(false);
  });

  it("a family set to 'top-level' excludes sub-agents from its walk", () => {
    const state = makeState({
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1'], subAgentIds: ['sub-1'], activeAgentId: null },
      },
      inProgressAgentIds: ['a-1', 'sub-1'],
      cycleScopes: { 'cycle-in-progress-agents': 'top-level' },
    });
    const { context, dispatch } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-in-progress-agents');
    definition.execute(context);
    definition.execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([
      ['ws-1', 'a-1'],
      ['ws-1', 'a-1'],
    ]);
  });

  it("an 'all'-scoped family cycles into a sub-agent and focuses its tab + composer", () => {
    const state = makeState({
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1'], subAgentIds: ['sub-1'], activeAgentId: 'a-1' },
      },
      sessionOverrides: {
        'a-1': { status: 'error' },
        'sub-1': { status: 'error' },
      },
    });
    const { context, dispatch, focusComposer } = makeContext(state);
    getActionKeyDefinition('cycle-failed-agents').execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([['ws-1', 'sub-1']]);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'appLayout/openAgentTabRequested',
        payload: ['ws-1', { agentId: 'sub-1' }],
      }),
    );
    expect(focusComposer).toHaveBeenCalledWith('sub-1');
  });

  it('cycle-workspace-agents stays top-level regardless of the scope settings', () => {
    const state = makeState({
      agentsByWorkspace: { 'ws-1': { ids: [], subAgentIds: ['sub-1'], activeAgentId: null } },
    });
    const { context } = makeContext(state);
    expect(getActionKeyDefinition('cycle-workspace-agents').isAvailable(context)).toBe(false);
  });
});

describe('round-robin across presses', () => {
  it('two in-progress agents in one workspace alternate press after press', () => {
    const state = makeState({
      agentsByWorkspace: { 'ws-1': { ids: ['a-1', 'a-2'], activeAgentId: null } },
      inProgressAgentIds: ['a-1', 'a-2'],
      sessionOverrides: {
        'a-1': { stopReasonTimestamp: '2026-08-01T12:00:00.000Z' },
        'a-2': { stopReasonTimestamp: '2026-08-01T10:00:00.000Z' },
      },
    });
    const { context, dispatch } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-in-progress-agents');
    // The state anchor (activeAgentId) never updates in this mock —
    // exactly the lag that trapped the walk. The cursor must advance anyway.
    definition.execute(context);
    definition.execute(context);
    definition.execute(context);
    definition.execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([
      ['ws-1', 'a-1'],
      ['ws-1', 'a-2'],
      ['ws-1', 'a-1'],
      ['ws-1', 'a-2'],
    ]);
  });

  it('walks in-progress agents across all workspaces and wraps', () => {
    const state = makeState({
      workspaces: ['ws-1', 'ws-2'],
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1'], activeAgentId: 'a-1' },
        'ws-2': { ids: ['b-1'] },
      },
      inProgressAgentIds: ['a-1', 'b-1'],
      sessionOverrides: {
        'a-1': { stopReasonTimestamp: '2026-08-01T12:00:00.000Z' },
        'b-1': { stopReasonTimestamp: '2026-08-01T10:00:00.000Z' },
      },
    });
    const { context, dispatch, showWorkspace } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-in-progress-agents');
    definition.execute(context);
    expect(showWorkspace).toHaveBeenCalledWith('ws-2');
    // Second press: the store still says ws-1/a-1 is active (navigation is
    // async), but the cursor knows the walk is at b-1 → wrap back to a-1.
    definition.execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([
      ['ws-2', 'b-1'],
      ['ws-1', 'a-1'],
    ]);
  });

  it('cycle-workspace-agents advances and never silently no-ops when agents exist', () => {
    const state = makeState({
      workspaces: ['ws-1', 'ws-2'],
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1'], activeAgentId: 'a-1' },
        'ws-2': { ids: ['b-1'] },
      },
    });
    const { context, dispatch, showWorkspace, showHint } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-workspace-agents');
    expect(definition.isAvailable(context)).toBe(true);
    definition.execute(context);
    definition.execute(context);
    expect(showHint).not.toHaveBeenCalled();
    expect(showWorkspace).toHaveBeenCalledWith('ws-2');
    expect(activeAgentDispatches(dispatch)).toEqual([
      ['ws-2', 'b-1'],
      ['ws-1', 'a-1'],
    ]);
  });

  it('cycle-workspace-agents works without an active workspace (global)', () => {
    const state = makeState({
      currentWorkspaceId: null,
      workspaces: ['ws-1'],
      agentsByWorkspace: { 'ws-1': { ids: ['a-1'] } },
    });
    const { context, dispatch, showWorkspace } = makeContext(state);
    getActionKeyDefinition('cycle-workspace-agents').execute(context);
    expect(showWorkspace).toHaveBeenCalledWith('ws-1');
    expect(activeAgentDispatches(dispatch)).toEqual([['ws-1', 'a-1']]);
  });

  it('a stale cursor no longer in the candidate list falls back to the focused anchor', () => {
    const state = makeState({
      agentsByWorkspace: { 'ws-1': { ids: ['a-1', 'a-2'], activeAgentId: null } },
      inProgressAgentIds: ['a-1', 'a-2'],
    });
    const { context, dispatch } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-in-progress-agents');
    definition.execute(context);
    // a-1 (the cursor) stops being in progress; a-3 joins.
    const next = makeState({
      agentsByWorkspace: { 'ws-1': { ids: ['a-1', 'a-2', 'a-3'], activeAgentId: null } },
      inProgressAgentIds: ['a-2', 'a-3'],
    });
    const second = makeContext(next);
    definition.execute(second.context);
    expect(activeAgentDispatches(dispatch)[0]).toEqual(['ws-1', 'a-1']);
    expect(activeAgentDispatches(second.dispatch)[0]).toEqual(['ws-1', 'a-2']);
  });
});

describe('cycling follows the top workspace tabs', () => {
  const FAMILY_MATCHERS: [ActionKeyActionId, Partial<StateOptions>][] = [
    ['cycle-workspace-agents', {}],
    ['cycle-in-progress-agents', { inProgressAgentIds: ['b-1'] }],
    [
      'cycle-attention-agents',
      { sessionOverrides: { 'b-1': { attentionRequestKind: 'blocker' } } },
    ],
    ['cycle-idle-agents', {}],
    ['cycle-failed-agents', { sessionOverrides: { 'b-1': { status: 'error' } } }],
    ['cycle-unread-agents', { unreadWorkspaceIds: ['ws-2'] }],
  ];

  it.each(FAMILY_MATCHERS)('%s ignores workspaces that are not open as tabs', (id, matcher) => {
    const build = (tabs: string[]) =>
      makeState({
        currentWorkspaceId: 'ws-1',
        workspaces: ['ws-1', 'ws-2'],
        tabs,
        agentsByWorkspace: { 'ws-2': { ids: ['b-1'] } },
        ...matcher,
      });
    const definition = getActionKeyDefinition(id);
    const closed = makeContext(build(['ws-1']));
    expect(definition.isAvailable(closed.context)).toBe(false);
    definition.execute(closed.context);
    expect(closed.showWorkspace).not.toHaveBeenCalled();

    const open = makeContext(build(['ws-1', 'ws-2']));
    expect(definition.isAvailable(open.context)).toBe(true);
  });

  it('walks workspaces in tab strip order, not workspace list order, and wraps', () => {
    const state = makeState({
      currentWorkspaceId: null,
      workspaces: ['ws-1', 'ws-2', 'ws-3'],
      tabs: ['ws-3', 'ws-1', 'ws-2'],
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1'] },
        'ws-2': { ids: ['b-1'] },
        'ws-3': { ids: ['c-1'] },
      },
      unreadWorkspaceIds: ['ws-1', 'ws-2', 'ws-3'],
    });
    const { context, dispatch } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-unread-agents');
    for (let press = 0; press < 4; press += 1) definition.execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([
      ['ws-3', 'c-1'],
      ['ws-1', 'a-1'],
      ['ws-2', 'b-1'],
      ['ws-3', 'c-1'],
    ]);
  });

  it('in-progress walks tabs in order even when a later tab idled more recently', () => {
    const state = makeState({
      currentWorkspaceId: null,
      workspaces: ['ws-1', 'ws-2'],
      agentsByWorkspace: { 'ws-1': { ids: ['a-1'] }, 'ws-2': { ids: ['b-1'] } },
      inProgressAgentIds: ['a-1', 'b-1'],
      sessionOverrides: {
        'a-1': { stopReasonTimestamp: '2026-08-01T10:00:00.000Z' },
        'b-1': { stopReasonTimestamp: '2026-08-01T12:00:00.000Z' },
      },
    });
    const { context, dispatch } = makeContext(state);
    getActionKeyDefinition('cycle-in-progress-agents').execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([['ws-1', 'a-1']]);
  });

  it('resumes at the next tab when the visited stop is read before the next press', () => {
    const workspaces = ['ws-1', 'ws-2', 'ws-3', 'ws-4'];
    const agentsByWorkspace = {
      'ws-1': { ids: ['a-1'] },
      'ws-2': { ids: ['b-1'] },
      'ws-3': { ids: ['c-1'], activeAgentId: 'c-1' },
      'ws-4': { ids: ['d-1'] },
    };
    const definition = getActionKeyDefinition('cycle-unread-agents');
    const first = makeContext(
      makeState({
        currentWorkspaceId: 'ws-1',
        workspaces,
        agentsByWorkspace,
        unreadWorkspaceIds: ['ws-3', 'ws-4'],
      }),
    );
    definition.execute(first.context);
    expect(activeAgentDispatches(first.dispatch)).toEqual([['ws-3', 'c-1']]);

    // Visiting ws-3 read it; ws-2 (an earlier tab) became unread meanwhile.
    const second = makeContext(
      makeState({
        currentWorkspaceId: 'ws-3',
        workspaces,
        agentsByWorkspace,
        unreadWorkspaceIds: ['ws-2', 'ws-4'],
      }),
    );
    definition.execute(second.context);
    expect(activeAgentDispatches(second.dispatch)).toEqual([['ws-4', 'd-1']]);

    const third = makeContext(
      makeState({
        currentWorkspaceId: 'ws-4',
        workspaces,
        agentsByWorkspace,
        unreadWorkspaceIds: ['ws-2'],
      }),
    );
    definition.execute(third.context);
    expect(activeAgentDispatches(third.dispatch)).toEqual([['ws-2', 'b-1']]);
  });

  it('flattens multi-workspace tab stacks in strip order', () => {
    const state = makeState({
      currentWorkspaceId: null,
      workspaces: ['ws-1', 'ws-2', 'ws-3'],
      tabStacks: [['ws-2', 'ws-1'], ['ws-3']],
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1'] },
        'ws-2': { ids: ['b-1'] },
        'ws-3': { ids: ['c-1'] },
      },
    });
    const { context, dispatch } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-workspace-agents');
    for (let press = 0; press < 3; press += 1) definition.execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([
      ['ws-2', 'b-1'],
      ['ws-1', 'a-1'],
      ['ws-3', 'c-1'],
    ]);
  });

  it('resumes after the dropped stop on the same tab, not at the tab start', () => {
    const agentsByWorkspace = { 'ws-1': { ids: ['a-1', 'a-2', 'a-3'] } };
    const definition = getActionKeyDefinition('cycle-in-progress-agents');
    const first = makeContext(
      makeState({
        currentWorkspaceId: null,
        agentsByWorkspace,
        inProgressAgentIds: ['a-1', 'a-2', 'a-3'],
      }),
    );
    definition.execute(first.context);
    definition.execute(first.context);
    // a-2 finished: the walk moves on to a-3, not back to a-1.
    const second = makeContext(
      makeState({
        currentWorkspaceId: null,
        agentsByWorkspace,
        inProgressAgentIds: ['a-1', 'a-3'],
      }),
    );
    definition.execute(second.context);
    expect(activeAgentDispatches(first.dispatch)).toEqual([
      ['ws-1', 'a-1'],
      ['ws-1', 'a-2'],
    ]);
    expect(activeAgentDispatches(second.dispatch)).toEqual([['ws-1', 'a-3']]);
  });

  it('a hydrated workspace-level unread cursor stays in the unread group', () => {
    const workspaces = ['ws-1', 'ws-2', 'ws-3'];
    const definition = getActionKeyDefinition('cycle-unread-agents');
    // ws-1 is unread with no hydrated sessions: a workspace-level stop.
    const first = makeContext(
      makeState({
        currentWorkspaceId: null,
        workspaces,
        agentsByWorkspace: { 'ws-2': { ids: ['u-2'] } },
        unreadWorkspaceIds: ['ws-1', 'ws-2'],
      }),
    );
    definition.execute(first.context);
    expect(first.showWorkspace).toHaveBeenCalledWith('ws-1');

    // ws-1 hydrated and was read, but holds a focused blocker; the walk
    // continues with the next unread tab instead of jumping to blockers.
    const second = makeContext(
      makeState({
        currentWorkspaceId: 'ws-1',
        workspaces,
        agentsByWorkspace: {
          'ws-1': { ids: ['b-1'], activeAgentId: 'b-1' },
          'ws-2': { ids: ['u-2'] },
          'ws-3': { ids: ['b-3'] },
        },
        unreadWorkspaceIds: ['ws-2'],
        sessionOverrides: {
          'b-1': { attentionRequestKind: 'blocker' },
          'b-3': { attentionRequestKind: 'blocker' },
        },
      }),
    );
    definition.execute(second.context);
    expect(activeAgentDispatches(second.dispatch)).toEqual([['ws-2', 'u-2']]);
  });

  it('the first press starts at the current tab and wraps', () => {
    const state = makeState({
      currentWorkspaceId: 'ws-2',
      workspaces: ['ws-1', 'ws-2', 'ws-3'],
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1'] },
        'ws-2': { ids: ['b-1'] },
        'ws-3': { ids: ['c-1'] },
      },
      unreadWorkspaceIds: ['ws-1', 'ws-3'],
    });
    const { context, dispatch } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-unread-agents');
    definition.execute(context);
    definition.execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([
      ['ws-3', 'c-1'],
      ['ws-1', 'a-1'],
    ]);
  });

  it('the first unread press keeps blockers first, wrapping to an earlier blocker tab', () => {
    const state = makeState({
      currentWorkspaceId: 'ws-2',
      workspaces: ['ws-1', 'ws-2', 'ws-3'],
      agentsByWorkspace: {
        'ws-1': { ids: ['b-1'] },
        'ws-2': { ids: ['x-2'] },
        'ws-3': { ids: ['u-3'] },
      },
      unreadWorkspaceIds: ['ws-3'],
      sessionOverrides: { 'b-1': { attentionRequestKind: 'blocker' } },
    });
    const { context, dispatch } = makeContext(state);
    getActionKeyDefinition('cycle-unread-agents').execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([['ws-1', 'b-1']]);
  });

  it('finishes a priority group round the strip before the next group', () => {
    const state = makeState({
      currentWorkspaceId: 'ws-2',
      workspaces: ['ws-1', 'ws-2', 'ws-3', 'ws-4'],
      agentsByWorkspace: {
        'ws-1': { ids: ['b-1'] },
        'ws-2': { ids: ['x-2'] },
        'ws-3': { ids: ['b-3'] },
        'ws-4': { ids: ['u-4'] },
      },
      unreadWorkspaceIds: ['ws-4'],
      sessionOverrides: {
        'b-1': { attentionRequestKind: 'blocker' },
        'b-3': { attentionRequestKind: 'blocker' },
      },
    });
    const { context, dispatch } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-unread-agents');
    for (let press = 0; press < 4; press += 1) definition.execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([
      ['ws-3', 'b-3'],
      ['ws-1', 'b-1'],
      ['ws-4', 'u-4'],
      ['ws-3', 'b-3'],
    ]);
  });

  it('a walk started mid-strip keeps going round from that tab', () => {
    const state = makeState({
      currentWorkspaceId: 'ws-3',
      workspaces: ['ws-1', 'ws-2', 'ws-3', 'ws-4'],
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1'] },
        'ws-2': { ids: ['b-1'] },
        'ws-3': { ids: ['c-1'], activeAgentId: 'c-1' },
        'ws-4': { ids: ['d-1'] },
      },
    });
    const { context, dispatch } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-workspace-agents');
    for (let press = 0; press < 5; press += 1) definition.execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([
      ['ws-4', 'd-1'],
      ['ws-1', 'a-1'],
      ['ws-2', 'b-1'],
      ['ws-3', 'c-1'],
      ['ws-4', 'd-1'],
    ]);
  });

  it('a round started off the strip keeps its left-edge order after navigating', () => {
    const options = {
      workspaces: ['ws-1', 'ws-2', 'ws-3', 'ws-4'],
      agentsByWorkspace: {
        'ws-1': { ids: ['u-1'] },
        'ws-2': { ids: ['x-2'] },
        'ws-3': { ids: ['b-3'] },
        'ws-4': { ids: ['u-4'] },
      },
      unreadWorkspaceIds: ['ws-1', 'ws-4'],
      sessionOverrides: { 'b-3': { attentionRequestKind: 'blocker' } },
    };
    const definition = getActionKeyDefinition('cycle-unread-agents');
    const fromHome = makeContext(makeState({ ...options, currentWorkspaceId: null }));
    definition.execute(fromHome.context);
    expect(activeAgentDispatches(fromHome.dispatch)).toEqual([['ws-3', 'b-3']]);

    // Navigation landed on ws-3: the round keeps walking from the left edge.
    const onTab = makeContext(makeState({ ...options, currentWorkspaceId: 'ws-3' }));
    definition.execute(onTab.context);
    definition.execute(onTab.context);
    expect(activeAgentDispatches(onTab.dispatch)).toEqual([
      ['ws-1', 'u-1'],
      ['ws-4', 'u-4'],
    ]);
  });

  it('the first press skips the workspace-level stop of the current tab', () => {
    const state = makeState({
      currentWorkspaceId: 'ws-2',
      workspaces: ['ws-1', 'ws-2', 'ws-3'],
      agentsByWorkspace: { 'ws-3': { ids: ['c-1'] } },
      unreadWorkspaceIds: ['ws-2', 'ws-3'],
    });
    const { context, dispatch, showWorkspace } = makeContext(state);
    getActionKeyDefinition('cycle-unread-agents').execute(context);
    expect(showWorkspace).toHaveBeenCalledWith('ws-3');
    expect(activeAgentDispatches(dispatch)).toEqual([['ws-3', 'c-1']]);
  });

  it('continues from the current tab when the last visited tab was closed', () => {
    const workspaces = ['ws-1', 'ws-2', 'ws-3', 'ws-4'];
    const agentsByWorkspace = {
      'ws-1': { ids: ['a-1'] },
      'ws-2': { ids: ['b-1'] },
      'ws-3': { ids: ['c-1'], activeAgentId: 'c-1' },
      'ws-4': { ids: ['d-1'] },
    };
    const definition = getActionKeyDefinition('cycle-unread-agents');
    const first = makeContext(
      makeState({
        currentWorkspaceId: null,
        workspaces,
        agentsByWorkspace,
        unreadWorkspaceIds: ['ws-1', 'ws-2', 'ws-4'],
      }),
    );
    definition.execute(first.context);
    definition.execute(first.context);
    expect(activeAgentDispatches(first.dispatch)).toEqual([
      ['ws-1', 'a-1'],
      ['ws-2', 'b-1'],
    ]);

    // ws-2 was closed and the user moved to ws-3: the walk continues from
    // ws-3 rightwards (ws-4), not back at the leftmost unread tab.
    const second = makeContext(
      makeState({
        currentWorkspaceId: 'ws-3',
        workspaces,
        tabs: ['ws-1', 'ws-3', 'ws-4'],
        agentsByWorkspace,
        unreadWorkspaceIds: ['ws-1', 'ws-2', 'ws-4'],
      }),
    );
    definition.execute(second.context);
    expect(activeAgentDispatches(second.dispatch)).toEqual([['ws-4', 'd-1']]);
  });

  it('restarts at the first stop when the last visited tab was closed and no tab is current', () => {
    const workspaces = ['ws-1', 'ws-2', 'ws-3'];
    const agentsByWorkspace = {
      'ws-1': { ids: ['a-1'] },
      'ws-2': { ids: ['b-1'] },
      'ws-3': { ids: ['c-1'] },
    };
    const definition = getActionKeyDefinition('cycle-unread-agents');
    const first = makeContext(
      makeState({
        currentWorkspaceId: null,
        workspaces,
        agentsByWorkspace,
        unreadWorkspaceIds: workspaces,
      }),
    );
    definition.execute(first.context);
    definition.execute(first.context);
    const second = makeContext(
      makeState({
        currentWorkspaceId: null,
        workspaces,
        tabs: ['ws-1', 'ws-3'],
        agentsByWorkspace,
        unreadWorkspaceIds: workspaces,
      }),
    );
    definition.execute(second.context);
    expect(activeAgentDispatches(second.dispatch)).toEqual([['ws-1', 'a-1']]);
  });

  it('counts only open tabs in the unread HUD remaining count', () => {
    const state = makeState({
      currentWorkspaceId: null,
      workspaces: ['ws-1', 'ws-2', 'ws-3'],
      tabs: ['ws-1', 'ws-2'],
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1'] },
        'ws-2': { ids: ['b-1'] },
        'ws-3': { ids: ['c-1'] },
      },
      unreadWorkspaceIds: ['ws-1', 'ws-2', 'ws-3'],
    });
    const { context, dispatch } = makeContext(state);
    getActionKeyDefinition('cycle-unread-agents').execute(context);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'hardwareConsole/actionHudShown',
        payload: [m.hardwareConsole_actionKey_cycleUnreadAgents_hudRemaining_one({ count: 1 })],
      }),
    );
  });
});

describe('cycle step side-effect failures', () => {
  /** Three unread agents across three workspaces; the walk starts at a-1. */
  function makeUnreadState() {
    return makeState({
      workspaces: ['ws-1', 'ws-2', 'ws-3'],
      agentsByWorkspace: {
        'ws-1': { ids: ['a-1'], activeAgentId: 'a-1' },
        'ws-2': { ids: ['b-1'], activeAgentId: null },
        'ws-3': { ids: ['c-1'], activeAgentId: null },
      },
      unreadWorkspaceIds: ['ws-1', 'ws-2', 'ws-3'],
      sessionOverrides: {
        'a-1': { hasUnread: true, lastMessageId: 'm-a' },
        'b-1': { hasUnread: true, lastMessageId: 'm-b' },
        'c-1': { hasUnread: true, lastMessageId: 'm-c' },
      },
    });
  }

  function hudDispatches(dispatch: ReturnType<typeof vi.fn>): unknown[] {
    return dispatch.mock.calls
      .map(([action]) => action as { type: string })
      .filter((action) => action.type === 'hardwareConsole/actionHudShown');
  }

  it('a rejected navigate is logged as a warning and does not throw', async () => {
    const state = makeUnreadState();
    const { context, showWorkspace } = makeContext(state);
    const error = new Error('goto stalled');
    showWorkspace.mockImplementation(() => Promise.reject(error));
    const definition = getActionKeyDefinition('cycle-unread-agents');
    expect(() => definition.execute(context)).not.toThrow();
    expect(showWorkspace).toHaveBeenCalledWith('ws-2');
    await vi.waitFor(() => expect(loggerWarnMock).toHaveBeenCalled());
    expect(loggerWarnMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        actionId: 'cycle-unread-agents',
        workspaceId: 'ws-2',
        stopKey: 'b-1',
        error,
      }),
    );
  });

  it('a throwing focus leaves the cursor on the previous stop and shows no HUD', () => {
    const state = makeUnreadState();
    const { context, dispatch } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-unread-agents');
    const failure = new Error('dispatch failed');
    dispatch.mockImplementation((action: { type: string }) => {
      if (action.type === 'workspaceAgents/setActiveAgentId') throw failure;
      return undefined;
    });
    expect(() => definition.execute(context)).toThrow(failure);
    expect(hudDispatches(dispatch)).toEqual([]);
    // The next press retries the same stop rather than skipping past it.
    const second = makeContext(state);
    definition.execute(second.context);
    expect(activeAgentDispatches(second.dispatch)).toEqual([['ws-2', 'b-1']]);
    expect(hudDispatches(second.dispatch)).toHaveLength(1);
  });

  it('a successful step advances the cursor and shows the HUD after focusing', () => {
    const state = makeUnreadState();
    const { context, dispatch } = makeContext(state);
    const definition = getActionKeyDefinition('cycle-unread-agents');
    definition.execute(context);
    definition.execute(context);
    expect(activeAgentDispatches(dispatch)).toEqual([
      ['ws-2', 'b-1'],
      ['ws-3', 'c-1'],
    ]);
    const types = dispatch.mock.calls.map(([action]) => (action as { type: string }).type);
    expect(types.indexOf('hardwareConsole/actionHudShown')).toBeGreaterThan(
      types.indexOf('workspaceAgents/setActiveAgentId'),
    );
  });

  /**
   * Three unread agents in ONE workspace with a dispatch that reduces
   * `setActiveAgentId` into the state (like the real store) so a throw from a
   * later dispatch leaves the focused agent already moved.
   */
  function makeStatefulSameWorkspace() {
    const state = makeState({
      agentsByWorkspace: { 'ws-1': { ids: ['a-1', 'b-1', 'c-1'], activeAgentId: 'a-1' } },
      unreadWorkspaceIds: ['ws-1'],
      sessionOverrides: {
        'a-1': { hasUnread: true, lastMessageId: 'm-a' },
        'b-1': { hasUnread: true, lastMessageId: 'm-b' },
        'c-1': { hasUnread: true, lastMessageId: 'm-c' },
      },
    });
    const press = (failOnOpenTab: Error | null) => {
      const made = makeContext(state);
      made.dispatch.mockImplementation((action: { type: string; payload: unknown }) => {
        if (action.type === 'workspaceAgents/setActiveAgentId') {
          const [wsId, agentId] = action.payload as [string, string];
          state.workspaceAgents.byWorkspaceId[wsId].activeAgentId = agentId;
        }
        if (failOnOpenTab && action.type === 'appLayout/openAgentTabRequested') throw failOnOpenTab;
        return undefined;
      });
      return made;
    };
    return { state, press };
  }

  it('retries the stop whose tab open failed even though the focus already moved to it', () => {
    // Regression (PR #2315 review): setActiveAgentId(B) reduces into the
    // store, then openAgentTabRequested throws. Anchoring the next press on
    // the now-mutated focused agent (B) would select C and skip B.
    const { state, press } = makeStatefulSameWorkspace();
    const definition = getActionKeyDefinition('cycle-unread-agents');
    const failure = new Error('open tab failed');

    const first = press(failure);
    expect(() => definition.execute(first.context)).toThrow(failure);
    expect(activeAgentDispatches(first.dispatch)).toEqual([['ws-1', 'b-1']]);
    expect(state.workspaceAgents.byWorkspaceId['ws-1'].activeAgentId).toBe('b-1');
    expect(hudDispatches(first.dispatch)).toEqual([]);

    const second = press(null);
    definition.execute(second.context);
    expect(activeAgentDispatches(second.dispatch)).toEqual([['ws-1', 'b-1']]);
    expect(second.focusComposer).toHaveBeenCalledWith('b-1');
    expect(hudDispatches(second.dispatch)).toHaveLength(1);

    // The retry target is consumed by the successful step: the walk resumes.
    const third = press(null);
    definition.execute(third.context);
    expect(activeAgentDispatches(third.dispatch)).toEqual([['ws-1', 'c-1']]);
  });

  it('retries the failed stop even when it is the only candidate left', () => {
    // A and C get read elsewhere after the failed press: B is the sole
    // candidate AND already the focused agent, which would otherwise be the
    // "already there" hint path — but its tab never opened, so retry it.
    const { state, press } = makeStatefulSameWorkspace();
    const definition = getActionKeyDefinition('cycle-unread-agents');
    expect(() => definition.execute(press(new Error('open tab failed')).context)).toThrow();
    for (const agentId of ['a-1', 'c-1']) {
      state.agentSessions.byAgentId[agentId] = makeSession(agentId, false, {
        hasUnread: false,
        lastMessageId: `m-${agentId}`,
      });
    }
    const second = press(null);
    definition.execute(second.context);
    expect(activeAgentDispatches(second.dispatch)).toEqual([['ws-1', 'b-1']]);
    expect(second.showHint).not.toHaveBeenCalled();
    expect(hudDispatches(second.dispatch)).toHaveLength(1);
  });

  it('drops the retry target when the failed stop is no longer a candidate', () => {
    const { state, press } = makeStatefulSameWorkspace();
    const definition = getActionKeyDefinition('cycle-unread-agents');
    expect(() => definition.execute(press(new Error('open tab failed')).context)).toThrow();

    // B got read elsewhere before the retry press: the normal walk resumes
    // (the focused B is not a candidate, so it restarts at the first stop).
    state.agentSessions.byAgentId['b-1'] = makeSession('b-1', false, {
      hasUnread: false,
      lastMessageId: 'm-b',
    });
    const second = press(null);
    definition.execute(second.context);
    expect(activeAgentDispatches(second.dispatch)).toEqual([['ws-1', 'a-1']]);
    // ...and the stale target does not resurface once B is unread again.
    state.agentSessions.byAgentId['b-1'] = makeSession('b-1', false, {
      hasUnread: true,
      lastMessageId: 'm-b2',
    });
    const third = press(null);
    definition.execute(third.context);
    expect(activeAgentDispatches(third.dispatch)).toEqual([['ws-1', 'b-1']]);
  });

  it('a settled navigate rejection re-targets the failed stop on the next press', async () => {
    // Regression (PR #2315 review): navigate() is async, so the cursor and
    // HUD advance before the switch is known to fail. Once the rejection
    // settles, the next press must retry the stop that never mounted rather
    // than skipping past it.
    const state = makeUnreadState();
    const { context, showWorkspace } = makeContext(state);
    showWorkspace.mockImplementation(() => Promise.reject(new Error('goto stalled')));
    const definition = getActionKeyDefinition('cycle-unread-agents');
    definition.execute(context);
    expect(showWorkspace).toHaveBeenCalledWith('ws-2');
    await vi.waitFor(() => expect(loggerWarnMock).toHaveBeenCalled());

    const second = makeContext(state);
    definition.execute(second.context);
    expect(second.showWorkspace).toHaveBeenCalledWith('ws-2');
    expect(activeAgentDispatches(second.dispatch)).toEqual([['ws-2', 'b-1']]);
    expect(hudDispatches(second.dispatch)).toHaveLength(1);
  });

  it('a stale navigate rejection does not re-target once a later press moved on', async () => {
    // The first switch is still pending when the user presses again and the
    // second switch succeeds; the first rejection settling afterwards must
    // not drag the walk back to the stop the user has already moved past.
    const state = makeUnreadState();
    const definition = getActionKeyDefinition('cycle-unread-agents');
    let rejectFirst: (error: Error) => void = () => {};
    const first = makeContext(state);
    first.showWorkspace.mockImplementation(
      () =>
        new Promise<void>((_, reject) => {
          rejectFirst = reject;
        }),
    );
    definition.execute(first.context);
    expect(first.showWorkspace).toHaveBeenCalledWith('ws-2');

    const second = makeContext(state);
    definition.execute(second.context);
    expect(second.showWorkspace).toHaveBeenCalledWith('ws-3');
    expect(activeAgentDispatches(second.dispatch)).toEqual([['ws-3', 'c-1']]);

    rejectFirst(new Error('goto stalled'));
    await vi.waitFor(() => expect(loggerWarnMock).toHaveBeenCalled());

    const third = makeContext(state);
    definition.execute(third.context);
    expect(third.showWorkspace).not.toHaveBeenCalled();
    expect(activeAgentDispatches(third.dispatch)).toEqual([['ws-1', 'a-1']]);
  });

  /** A press whose navigate stays pending until the returned `reject` runs. */
  function pressWithPendingNavigate(state: TestActionKeyState) {
    let reject: (error: Error) => void = () => {};
    const made = makeContext(state);
    made.showWorkspace.mockImplementation(
      () =>
        new Promise<void>((_, rejectNavigate) => {
          reject = rejectNavigate;
        }),
    );
    return { ...made, reject: (error: Error) => reject(error) };
  }

  it('a stale navigate rejection does not override a later synchronous failure retry', async () => {
    // B's switch is pending; the next press steps to C, reduces the active
    // agent and then throws on the tab open (retry target = C, cursor still
    // B). When B's rejection settles the cursor key still equals B — but the
    // attempt is not current: the next press must retry C, not B.
    const state = makeUnreadState();
    const definition = getActionKeyDefinition('cycle-unread-agents');
    const first = pressWithPendingNavigate(state);
    definition.execute(first.context);
    expect(first.showWorkspace).toHaveBeenCalledWith('ws-2');

    const second = makeContext(state);
    const failure = new Error('open tab failed');
    second.dispatch.mockImplementation((action: { type: string; payload: unknown }) => {
      if (action.type === 'workspaceAgents/setActiveAgentId') {
        const [wsId, agentId] = action.payload as [string, string];
        state.workspaceAgents.byWorkspaceId[wsId].activeAgentId = agentId;
      }
      if (action.type === 'appLayout/openAgentTabRequested') throw failure;
      return undefined;
    });
    expect(() => definition.execute(second.context)).toThrow(failure);
    expect(activeAgentDispatches(second.dispatch)).toEqual([['ws-3', 'c-1']]);

    first.reject(new Error('goto stalled'));
    await vi.waitFor(() => expect(loggerWarnMock).toHaveBeenCalled());

    const third = makeContext(state);
    definition.execute(third.context);
    expect(activeAgentDispatches(third.dispatch)).toEqual([['ws-3', 'c-1']]);
    expect(hudDispatches(third.dispatch)).toHaveLength(1);
  });

  it('a stale navigate rejection does not re-target after the walk wrapped back to its stop', async () => {
    // B's switch is pending while the user keeps pressing: C, A, then B
    // again succeed, so the cursor key equals B once more. B's old rejection
    // settling now belongs to a superseded attempt — the next press must
    // continue to C rather than replay B.
    const state = makeUnreadState();
    const definition = getActionKeyDefinition('cycle-unread-agents');
    const first = pressWithPendingNavigate(state);
    definition.execute(first.context);
    expect(first.showWorkspace).toHaveBeenCalledWith('ws-2');

    const targets: Array<[string, string]> = [];
    for (let i = 0; i < 3; i += 1) {
      const press = makeContext(state);
      definition.execute(press.context);
      targets.push(...(activeAgentDispatches(press.dispatch) as Array<[string, string]>));
    }
    expect(targets).toEqual([
      ['ws-3', 'c-1'],
      ['ws-1', 'a-1'],
      ['ws-2', 'b-1'],
    ]);

    first.reject(new Error('goto stalled'));
    await vi.waitFor(() => expect(loggerWarnMock).toHaveBeenCalled());

    const next = makeContext(state);
    definition.execute(next.context);
    expect(activeAgentDispatches(next.dispatch)).toEqual([['ws-3', 'c-1']]);
  });
});

describe('single-candidate toast', () => {
  it('toasts instead of navigating when the only candidate is already focused', () => {
    const cases = [
      [
        'cycle-in-progress-agents',
        { inProgressAgentIds: ['a-1'] },
        m.hardwareConsole_actionKey_noOtherInProgressAgents_message(),
      ],
      [
        'cycle-attention-agents',
        { sessionOverrides: { 'a-1': { attentionRequestKind: 'blocker' } } },
        m.hardwareConsole_actionKey_noOtherAttentionAgents_message(),
      ],
      ['cycle-idle-agents', {}, m.hardwareConsole_actionKey_noOtherIdleAgents_message()],
      [
        'cycle-unread-agents',
        { unreadWorkspaceIds: ['ws-1'] },
        m.hardwareConsole_actionKey_noOtherUnreadAgents_message(),
      ],
      [
        'cycle-failed-agents',
        { sessionOverrides: { 'a-1': { status: 'error' } } },
        m.hardwareConsole_actionKey_noOtherFailedAgents_message(),
      ],
      ['cycle-workspace-agents', {}, m.hardwareConsole_actionKey_noOtherAgents_message()],
    ] as const;
    for (const [id, options, hint] of cases) {
      resetActionKeyCycleCursors();
      const state = makeState({
        agentsByWorkspace: { 'ws-1': { ids: ['a-1'], activeAgentId: 'a-1' } },
        ...options,
      });
      const { context, dispatch, showWorkspace, showHint } = makeContext(state);
      getActionKeyDefinition(id).execute(context);
      expect(showHint, id).toHaveBeenCalledExactlyOnceWith(hint);
      expect(dispatch, id).not.toHaveBeenCalled();
      expect(showWorkspace, id).not.toHaveBeenCalled();
    }
  });

  it('a single candidate that is NOT focused is a real switch — no toast', () => {
    const state = makeState({
      agentsByWorkspace: { 'ws-1': { ids: ['a-1', 'a-2'], activeAgentId: 'a-2' } },
      inProgressAgentIds: ['a-1'],
    });
    const { context, dispatch, showHint } = makeContext(state);
    getActionKeyDefinition('cycle-in-progress-agents').execute(context);
    expect(showHint).not.toHaveBeenCalled();
    expect(activeAgentDispatches(dispatch)).toEqual([['ws-1', 'a-1']]);
  });
});

describe('execute dispatch', () => {
  it('cycle-workspace-agents focuses the next foreground agent', () => {
    const { context, dispatch } = makeContext(
      makeState({
        agentsByWorkspace: { 'ws-1': { ids: ['a-1', 'a-2'], activeAgentId: 'a-1' } },
      }),
    );
    getActionKeyDefinition('cycle-workspace-agents').execute(context);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'workspaceAgents/setActiveAgentId',
        payload: ['ws-1', 'a-2'],
      }),
    );
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'appLayout/openAgentTabRequested',
        payload: ['ws-1', { agentId: 'a-2' }],
      }),
    );
  });

  it('cycle-in-progress-agents navigates cross-workspace to the next running agent', () => {
    const { context, dispatch, showWorkspace } = makeContext(
      makeState({
        workspaces: ['ws-1', 'ws-2'],
        agentsByWorkspace: {
          'ws-1': { ids: ['a-1'], activeAgentId: 'a-1' },
          'ws-2': { ids: ['a-2'] },
        },
        inProgressAgentIds: ['a-1', 'a-2'],
      }),
    );
    getActionKeyDefinition('cycle-in-progress-agents').execute(context);
    expect(showWorkspace).toHaveBeenCalledWith('ws-2');
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'workspaceAgents/setActiveAgentId',
        payload: ['ws-2', 'a-2'],
      }),
    );
  });

  it('stop-agent dispatches the stop-chat trigger and focuses the composer', () => {
    const { context, dispatch, focusComposer } = makeContext(
      makeState({
        agentsByWorkspace: { 'ws-1': { ids: ['a-1'], activeAgentId: 'a-1' } },
        inProgressAgentIds: ['a-1'],
      }),
    );
    getActionKeyDefinition('stop-agent').execute(context);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'agentSessions/stopChatRequested', payload: ['a-1'] }),
    );
    expect(focusComposer).toHaveBeenCalledWith('a-1');
  });

  it('see-spec opens the workspace spec note when no panel layout exists', () => {
    const { context, dispatch } = makeContext(makeState());
    getActionKeyDefinition('see-spec').execute(context);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'workspaceNavigation/openWorkspaceNote',
        payload: ['ws-1', 'spec'],
      }),
    );
  });

  it('see-spec splits the single open panel when opening the spec', () => {
    const { context, dispatch } = makeContext(
      makeState({
        panelLayout: {
          'ws-1': {
            panels: {
              default: {
                id: 'default',
                tabs: [{ id: 'tab-1', type: 'conversation' }],
                activeTabId: 'tab-1',
              },
            },
          },
        },
      }),
    );
    getActionKeyDefinition('see-spec').execute(context);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'workspaceNavigation/openWorkspaceNote',
        payload: ['ws-1', 'spec', { openInAdjacentPanel: true, sourcePanelId: 'default' }],
      }),
    );
  });

  it('see-spec opens in the default placement when multiple panels exist', () => {
    const { context, dispatch } = makeContext(
      makeState({
        panelLayout: {
          'ws-1': {
            panels: {
              'p-1': {
                id: 'p-1',
                tabs: [{ id: 'tab-1', type: 'conversation' }],
                activeTabId: 'tab-1',
              },
              'p-2': {
                id: 'p-2',
                tabs: [{ id: 'tab-2', type: 'note', noteId: 'other-note' }],
                activeTabId: 'tab-2',
              },
            },
          },
        },
      }),
    );
    getActionKeyDefinition('see-spec').execute(context);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'workspaceNavigation/openWorkspaceNote',
        payload: ['ws-1', 'spec'],
      }),
    );
  });

  it('see-spec closes the spec tab when it is the active tab of its panel', () => {
    const { context, dispatch } = makeContext(
      makeState({
        panelLayout: {
          'ws-1': {
            panels: {
              'p-1': {
                id: 'p-1',
                tabs: [{ id: 'tab-1', type: 'conversation' }],
                activeTabId: 'tab-1',
              },
              'p-2': {
                id: 'p-2',
                tabs: [{ id: 'tab-spec', type: 'note', noteId: 'spec' }],
                activeTabId: 'tab-spec',
              },
            },
          },
        },
      }),
    );
    getActionKeyDefinition('see-spec').execute(context);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'panelLayout/closeTab',
        payload: expect.objectContaining({ wsId: 'ws-1', tabId: 'tab-spec', panelId: 'p-2' }),
      }),
    );
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('see-spec reveals a background spec tab instead of closing it', () => {
    const { context, dispatch } = makeContext(
      makeState({
        panelLayout: {
          'ws-1': {
            panels: {
              'p-1': {
                id: 'p-1',
                tabs: [{ id: 'tab-1', type: 'conversation' }],
                activeTabId: 'tab-1',
              },
              'p-2': {
                id: 'p-2',
                tabs: [
                  { id: 'tab-spec', type: 'note', noteId: 'spec' },
                  { id: 'tab-2', type: 'note', noteId: 'other-note' },
                ],
                activeTabId: 'tab-2',
              },
            },
          },
        },
      }),
    );
    getActionKeyDefinition('see-spec').execute(context);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'workspaceNavigation/openWorkspaceNote',
        payload: ['ws-1', 'spec'],
      }),
    );
  });

  it('see-spec closes the active duplicate spec tab even when it is not the first', () => {
    const { context, dispatch } = makeContext(
      makeState({
        panelLayout: {
          'ws-1': {
            panels: {
              'p-1': {
                id: 'p-1',
                tabs: [
                  { id: 'tab-spec-a', type: 'note', noteId: 'spec' },
                  { id: 'tab-spec-b', type: 'note', noteId: 'spec' },
                ],
                activeTabId: 'tab-spec-b',
              },
            },
          },
        },
      }),
    );
    getActionKeyDefinition('see-spec').execute(context);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'panelLayout/closeTab',
        payload: expect.objectContaining({ wsId: 'ws-1', tabId: 'tab-spec-b', panelId: 'p-1' }),
      }),
    );
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('see-spec reveals a background spec tab in a single panel via the adjacent-split path', () => {
    // The reducer's openTabInAdjacentOrSplit finds the equivalent tab across
    // all panels before splitting, so this dispatch reveals the existing tab
    // rather than duplicating it.
    const { context, dispatch } = makeContext(
      makeState({
        panelLayout: {
          'ws-1': {
            panels: {
              'p-1': {
                id: 'p-1',
                tabs: [
                  { id: 'tab-spec', type: 'note', noteId: 'spec' },
                  { id: 'tab-1', type: 'conversation' },
                ],
                activeTabId: 'tab-1',
              },
            },
          },
        },
      }),
    );
    getActionKeyDefinition('see-spec').execute(context);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'workspaceNavigation/openWorkspaceNote',
        payload: ['ws-1', 'spec', { openInAdjacentPanel: true, sourcePanelId: 'p-1' }],
      }),
    );
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('toggle-sidebar-tabs cycles to the next single-selected tab', () => {
    const { context, dispatch } = makeContext(makeState({ selectedTabs: { 'ws-1': ['agents'] } }));
    getActionKeyDefinition('toggle-sidebar-tabs').execute(context);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'sidebarNav/setMultiSelectSidebarSelectedTabs',
        payload: ['ws-1', ['context']],
      }),
    );
  });

  it('new-agent dispatches implicit creation to restore workspace defaults', () => {
    const { context, dispatch } = makeContext(makeState());
    getActionKeyDefinition('new-agent').execute(context);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'workspaceAgents/createAgentRequested',
        payload: ['ws-1'],
      }),
    );
  });

  it('new-workspace opens the create-workspace modal when it is closed', () => {
    const state = makeState({ currentWorkspaceId: null });
    const { context, dispatch } = makeContext(state);
    expect(getActionKeyDefinition('new-workspace').isAvailable(context)).toBe(true);
    getActionKeyDefinition('new-workspace').execute(context);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'sidebarNav/setShowCreateModal', payload: [true] }),
    );
  });

  it('new-workspace closes the create-workspace modal when it is already open', () => {
    const state = makeState({ currentWorkspaceId: null, showCreateModal: true });
    const { context, dispatch } = makeContext(state);
    expect(getActionKeyDefinition('new-workspace').isAvailable(context)).toBe(true);
    getActionKeyDefinition('new-workspace').execute(context);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'sidebarNav/setShowCreateModal', payload: [false] }),
    );
  });

  it('switch-window-layouts cycles through the content presets per workspace', async () => {
    const applyContentPresetMock = applyContentPreset as ReturnType<typeof vi.fn>;
    applyContentPresetMock.mockClear();
    const { context } = makeContext(makeState({ agentsByWorkspace: { 'ws-1': { ids: ['a-1'] } } }));
    getActionKeyDefinition('switch-window-layouts').execute(context);
    await vi.waitFor(() => {
      expect(applyContentPresetMock).toHaveBeenCalledTimes(1);
    });
    getActionKeyDefinition('switch-window-layouts').execute(context);
    await vi.waitFor(() => {
      expect(applyContentPresetMock).toHaveBeenCalledTimes(2);
    });
    const presets = applyContentPresetMock.mock.calls.map(([presetId]) => presetId);
    expect(presets).toEqual(['planning', 'agents-row']);
    expect(applyContentPresetMock.mock.calls[0][1]).toEqual(
      expect.objectContaining({ workspaceId: 'ws-1' }),
    );
    expect(applyContentPresetMock.mock.calls[0][2]).toEqual(
      expect.objectContaining({ workspaceId: 'ws-1' }),
    );
  });

  it('switch-window-layouts walks all four presets when the workspace has agents', async () => {
    const applyContentPresetMock = applyContentPreset as ReturnType<typeof vi.fn>;
    applyContentPresetMock.mockClear();
    const { context } = makeContext(makeState({ agentsByWorkspace: { 'ws-1': { ids: ['a-1'] } } }));
    for (let press = 1; press <= 5; press++) {
      getActionKeyDefinition('switch-window-layouts').execute(context);
      await vi.waitFor(() => {
        expect(applyContentPresetMock).toHaveBeenCalledTimes(press);
      });
    }
    expect(applyContentPresetMock.mock.calls.map(([presetId]) => presetId)).toEqual([
      'planning',
      'agents-row',
      'changes',
      'review',
      'planning',
    ]);
  });

  it('switch-window-layouts skips agents-row when the workspace has no agents', async () => {
    const applyContentPresetMock = applyContentPreset as ReturnType<typeof vi.fn>;
    applyContentPresetMock.mockClear();
    const { context, showHint } = makeContext(makeState());
    for (let press = 1; press <= 4; press++) {
      getActionKeyDefinition('switch-window-layouts').execute(context);
      await vi.waitFor(() => {
        expect(applyContentPresetMock).toHaveBeenCalledTimes(press);
      });
    }
    // No dead press: the cycle is planning → changes → review → planning.
    expect(applyContentPresetMock.mock.calls.map(([presetId]) => presetId)).toEqual([
      'planning',
      'changes',
      'review',
      'planning',
    ]);
    expect(showHint).not.toHaveBeenCalled();
  });

  it('switch-window-layouts hints when the preset resolves false (race fallback)', async () => {
    const applyContentPresetMock = applyContentPreset as ReturnType<typeof vi.fn>;
    applyContentPresetMock.mockClear();
    applyContentPresetMock.mockResolvedValueOnce(false);
    const { context, showHint } = makeContext(makeState());
    getActionKeyDefinition('switch-window-layouts').execute(context);
    await vi.waitFor(() => {
      expect(showHint).toHaveBeenCalledExactlyOnceWith(
        m.hardwareConsole_actionKey_switchWindowLayouts_notApplicable_hint(),
      );
    });
  });

  it('switch-window-layouts catches and logs a rejected preset application', async () => {
    const applyContentPresetMock = applyContentPreset as ReturnType<typeof vi.fn>;
    applyContentPresetMock.mockClear();
    applyContentPresetMock.mockRejectedValueOnce(new Error('boom'));
    const { context } = makeContext(makeState());
    expect(() => getActionKeyDefinition('switch-window-layouts').execute(context)).not.toThrow();
    await vi.waitFor(() => {
      expect(applyContentPresetMock).toHaveBeenCalledTimes(1);
    });
  });

  it('none executes as a no-op', () => {
    const { context, dispatch, showWorkspace } = makeContext(makeState());
    getActionKeyDefinition('none').execute(context);
    expect(dispatch).not.toHaveBeenCalled();
    expect(showWorkspace).not.toHaveBeenCalled();
  });
});

describe('cycle-open-windows', () => {
  const invokeMock = invoke as ReturnType<typeof vi.fn>;
  const definition = () => getActionKeyDefinition('cycle-open-windows');

  it('availability follows the Electron platform gate', () => {
    const { context } = makeContext(makeState({ currentWorkspaceId: null }));
    expect(definition().isAvailable(context)).toBe(true);
    (isElectronPlatform as ReturnType<typeof vi.fn>).mockReturnValueOnce(false);
    expect(definition().isAvailable(context)).toBe(false);
  });

  it('invokes the window-cycle IPC and shows the action HUD on a cycled result', async () => {
    invokeMock.mockResolvedValueOnce({ cycled: true, windowCount: 2 });
    const { context, dispatch, showHint } = makeContext(makeState());
    definition().execute(context);
    await vi.waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'hardwareConsole/actionHudShown',
          payload: [m.hardwareConsole_actionKey_cycleOpenWindows_label()],
        }),
      );
    });
    expect(invokeMock).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS.WINDOW.CYCLE_FOCUS);
    expect(showHint).not.toHaveBeenCalled();
  });

  it('hints "no other open windows" when the result reports a single window', async () => {
    invokeMock.mockResolvedValueOnce({ cycled: false, windowCount: 1 });
    const { context, dispatch, showHint } = makeContext(makeState());
    definition().execute(context);
    await vi.waitFor(() => {
      expect(showHint).toHaveBeenCalledExactlyOnceWith(
        m.hardwareConsole_actionKey_noOtherOpenWindows_message(),
      );
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('hints when the bridge resolves undefined (browser dev build)', async () => {
    invokeMock.mockResolvedValueOnce(undefined);
    const { context, showHint } = makeContext(makeState());
    definition().execute(context);
    await vi.waitFor(() => {
      expect(showHint).toHaveBeenCalledExactlyOnceWith(
        m.hardwareConsole_actionKey_noOtherOpenWindows_message(),
      );
    });
  });

  describe('with the machine rail on', () => {
    const railState = (selectedId: string, machineIds = ['local', 'g1', 'b']) => ({
      ...makeState(),
      machineRail: { enabled: true, machineIds, selectedId },
      connections: {
        connections: createCollection('id', [
          { id: 'local', label: 'local', host: null, port: null, fingerprint: null, isLocal: true },
          {
            id: 'b',
            label: 'Build box',
            host: '10.0.0.2',
            port: 5181,
            fingerprint: null,
            isLocal: false,
          },
        ]),
      },
      guestSessions: { sessions: createCollection('id', [{ id: 'g1' }]) },
    });

    it('shows the next own machine, skipping guest hosts, instead of cycling windows', () => {
      const { context, dispatch, showHint } = makeContext(railState('local') as never);
      definition().execute(context);
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'machineRail/selectRequested', payload: ['b'] }),
      );
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'hardwareConsole/actionHudShown' }),
      );
      expect(invokeMock).not.toHaveBeenCalled();
      expect(showHint).not.toHaveBeenCalled();
    });

    it('loops back to the first machine', () => {
      const { context, dispatch } = makeContext(railState('b') as never);
      definition().execute(context);
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'machineRail/selectRequested', payload: ['local'] }),
      );
    });

    it('hints when there is no other own machine', () => {
      const { context, dispatch, showHint } = makeContext(
        railState('local', ['local', 'g1']) as never,
      );
      definition().execute(context);
      expect(showHint).toHaveBeenCalledExactlyOnceWith(
        m.hardwareConsole_actionKey_noOtherMachines_message(),
      );
      expect(dispatch).not.toHaveBeenCalled();
      expect(invokeMock).not.toHaveBeenCalled();
    });
  });

  it('catches and logs a rejected invoke without throwing', async () => {
    invokeMock.mockRejectedValueOnce(new Error('boom'));
    const { context, dispatch, showHint } = makeContext(makeState());
    expect(() => definition().execute(context)).not.toThrow();
    await vi.waitFor(() => {
      expect(invokeMock).toHaveBeenCalledTimes(1);
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(showHint).not.toHaveBeenCalled();
  });
});

describe('close-tab', () => {
  const cascadeMock = closeActiveTabCascade as ReturnType<typeof vi.fn>;
  const hasCapabilityMock = hasCapability as ReturnType<typeof vi.fn>;
  const invokeMock = invoke as ReturnType<typeof vi.fn>;
  const definition = () => getActionKeyDefinition('close-tab');

  it('is labelled Close and always available', () => {
    expect(definition().label).toBe(m.hardwareConsole_actionKey_closeTab_label());
    expect(
      definition().isAvailable(makeContext(makeState({ currentWorkspaceId: null })).context),
    ).toBe(true);
  });

  it('runs the Cmd+W cascade against the app store, current path, navigate and a window close', async () => {
    cascadeMock.mockReturnValueOnce('panel');
    const { context, navigate, showHint } = makeContext(makeState());
    definition().execute(context);
    await vi.waitFor(() => {
      expect(cascadeMock).toHaveBeenCalledTimes(1);
    });
    const [store, currentPath, options] = cascadeMock.mock.calls[0];
    expect(store).toBe(appStore);
    expect(currentPath).toBe(window.location.pathname);
    expect(options.navigate).toBe(navigate);
    expect(hasCapabilityMock).toHaveBeenCalledWith('windowChrome');
    options.closeWindow();
    expect(invokeMock).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS.WINDOW.CLOSE);
    expect(showHint).not.toHaveBeenCalled();
  });

  it('omits closeWindow on builds without window chrome (web)', async () => {
    hasCapabilityMock.mockReturnValueOnce(false);
    const { context } = makeContext(makeState());
    definition().execute(context);
    await vi.waitFor(() => {
      expect(cascadeMock).toHaveBeenCalledTimes(1);
    });
    expect(cascadeMock.mock.calls[0][2]).not.toHaveProperty('closeWindow');
  });

  it('passes the path captured at press time even when the location changes before the import resolves', async () => {
    const originalPath = window.location.pathname;
    window.history.pushState({}, '', '/workspace/ws-1');
    try {
      const { context } = makeContext(makeState());
      definition().execute(context);
      window.history.pushState({}, '', '/workspace/ws-2');
      await vi.waitFor(() => {
        expect(cascadeMock).toHaveBeenCalledTimes(1);
      });
      expect(cascadeMock.mock.calls[0][1]).toBe('/workspace/ws-1');
    } finally {
      window.history.pushState({}, '', originalPath);
    }
  });

  it('hints "nothing to close" when the cascade has nothing closable', async () => {
    cascadeMock.mockReturnValueOnce(null);
    const { context, showHint } = makeContext(makeState());
    definition().execute(context);
    await vi.waitFor(() => {
      expect(showHint).toHaveBeenCalledExactlyOnceWith(
        m.hardwareConsole_actionKey_closeTab_nothingToClose_hint(),
      );
    });
  });

  it('catches and logs a throwing cascade without throwing', async () => {
    const error = new Error('boom');
    cascadeMock.mockImplementationOnce(() => {
      throw error;
    });
    const { context, showHint } = makeContext(makeState());
    expect(() => definition().execute(context)).not.toThrow();
    await vi.waitFor(() => {
      expect(loggerErrorMock).toHaveBeenCalledExactlyOnceWith(
        expect.any(String),
        expect.objectContaining({ error }),
      );
    });
    expect(cascadeMock).toHaveBeenCalledTimes(1);
    expect(showHint).not.toHaveBeenCalled();
  });
});

describe('push-to-talk (hold-capable)', () => {
  it('is the only hold-capable entry in the registry', () => {
    for (const entry of ACTION_KEY_REGISTRY) {
      expect(entry.executeUp !== undefined, entry.id).toBe(entry.id === 'push-to-talk');
    }
  });

  it('availability follows recording support, with a specific hint', () => {
    const { context } = makeContext(makeState());
    const definition = getActionKeyDefinition('push-to-talk');
    expect(definition.isAvailable(context)).toBe(true);
    (isVoiceRecordingSupported as ReturnType<typeof vi.fn>).mockReturnValueOnce(false);
    expect(definition.isAvailable(context)).toBe(false);
    expect(definition.getUnavailableHint?.(context)).toBe(
      m.hardwareConsole_ptt_unavailable_message(),
    );
  });

  it('execute feeds the gesture keydown; executeUp the keyup', () => {
    const { context } = makeContext(makeState());
    const definition = getActionKeyDefinition('push-to-talk');
    definition.execute(context);
    expect(handleVoiceKeyDown).toHaveBeenCalledWith(context);
    expect(handleVoiceKeyUp).not.toHaveBeenCalled();
    definition.executeUp?.(context);
    expect(handleVoiceKeyUp).toHaveBeenCalledWith(context);
  });

  it('gates keydown with the setup toast when no engine can transcribe', () => {
    const { context } = makeContext(
      makeState({ voiceSettings: { keyConfigured: { elevenlabs: false, openai: false } } }),
    );
    const definition = getActionKeyDefinition('push-to-talk');
    definition.execute(context);
    expect(showVoiceSetupToast).toHaveBeenCalledTimes(1);
    expect(handleVoiceKeyDown).not.toHaveBeenCalled();
  });

  it('does not gate when the missing key falls back to the OS engine', () => {
    const { context } = makeContext(
      makeState({
        voiceSettings: {
          keyConfigured: { elevenlabs: false, openai: false },
          osEngineAvailable: true,
        },
      }),
    );
    getActionKeyDefinition('push-to-talk').execute(context);
    expect(showVoiceSetupToast).not.toHaveBeenCalled();
    expect(handleVoiceKeyDown).toHaveBeenCalledWith(context);
  });

  it('never gates a live (latched) session — the stop-tap must land', () => {
    (isPttRecordingActive as ReturnType<typeof vi.fn>).mockReturnValueOnce(true);
    const { context } = makeContext(
      makeState({ voiceSettings: { keyConfigured: { elevenlabs: false, openai: false } } }),
    );
    getActionKeyDefinition('push-to-talk').execute(context);
    expect(showVoiceSetupToast).not.toHaveBeenCalled();
    expect(handleVoiceKeyDown).toHaveBeenCalledWith(context);
  });
});

describe('actionSlotIcons', () => {
  it('resolves each assigned action to its registry icon and label, in slot order', () => {
    const mapping = DEFAULT_ACTION_MAPPINGS['creator-micro-2'];
    expect(actionSlotIcons(mapping)).toEqual(
      mapping.map((actionId) => ({
        icon: getActionKeyDefinition(actionId).icon,
        label: getActionKeyDefinition(actionId).label,
      })),
    );
  });

  it('maps none to a null icon and label', () => {
    expect(actionSlotIcons(['none', 'new-agent', 'none'])).toEqual([
      { icon: null, label: null },
      {
        icon: getActionKeyDefinition('new-agent').icon,
        label: getActionKeyDefinition('new-agent').label,
      },
      { icon: null, label: null },
    ]);
  });

  it('exposes label as a getter delegating to the registry so it re-evaluates on locale change', () => {
    const [slot] = actionSlotIcons(['new-agent']);
    const descriptor = Object.getOwnPropertyDescriptor(slot, 'label');
    expect(descriptor?.get).toBeTypeOf('function');

    const definition = getActionKeyDefinition('new-agent');
    const spy = vi.spyOn(definition, 'label', 'get').mockReturnValue('Nouvel agent');
    try {
      expect(slot.label).toBe('Nouvel agent');
    } finally {
      spy.mockRestore();
    }
    expect(slot.label).toBe(definition.label);
  });
});
