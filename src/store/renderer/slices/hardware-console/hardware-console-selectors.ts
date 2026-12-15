import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
import { buildLegacyReasoningEffortModelId } from '$features/agent/utils/legacy-reasoning-effort';
import { usesLegacyReasoningEffort } from '$features/agent/utils/reasoning-effort-protocol';
import { selectCurrentWorkspaceTabId } from '../tab-state/tab-state-selectors';
import { selectActiveTab } from '../panel-layout/panel-layout-selectors';
import { selectAgentProvider } from '../agent-session/agent-session-selectors';
import { selectAgentModelEffortLevels, selectSelectedModel } from '../model/model-selectors';
import type { EncoderEffortTarget } from './hardware-console-types';
import { ACTION_KEY_IDS } from '$features/hardware-console/actions/action-mapping';
import { selectHostRole } from '../principal/principal-selectors';

import { store } from '../../store';
import { buildHardwareLedSnapshot } from '$features/hardware-console/led/snapshot';
import {
  isKeyAssignableWorkspace,
  resolveKeySlots,
} from '$features/hardware-console/assignment/key-assignment';
import {
  selectIsWorkspaceCollaborator,
  selectWorkspaceItems,
} from '../workspace/workspace-selectors';

/** Shared windows may cycle desktop windows without gaining host administration. */
export const selectSharedWindowCycleActive = store.createSelector((state) => {
  const role = selectHostRole.select(state);
  return role === 'guest' || role === 'member';
});

/** Only the active owner's hydrated bindings may replace the desktop-local projection. */
export const selectWindowCyclePreference = store.createSelector((state): string | null => {
  const hardware = state.hardwareConsole;
  if (
    selectHostRole.select(state) !== 'owner' ||
    !hardware?.isConsoleOwner ||
    !hardware.enabledHydrationSucceeded ||
    !hardware.actionMappingHydrationSucceeded
  )
    return null;
  const cycleKeys = (model: 'creator-micro-2' | 'codex-micro') =>
    ACTION_KEY_IDS.filter(
      (_key, slot) => hardware.actionMappingByModel[model][slot] === 'cycle-open-windows',
    );
  return JSON.stringify({
    enabled: hardware.enabled,
    keysByModel: {
      'creator-micro-2': cycleKeys('creator-micro-2'),
      'codex-micro': cycleKeys('codex-micro'),
    },
  });
});

/** Whether the hardware-console integration is enabled (device panel toggle). */
export const selectHardwareConsoleEnabled = store.createSelector<[], boolean>(
  (state) => state.hardwareConsole.enabled,
);

/** Shared left-encoder behavior, read on each input so a choice applies immediately. */
export const selectHardwareConsoleEncoderBehavior = store.createSelector(
  (state) => state.hardwareConsole.encoderBehavior,
);

export const selectHardwareConsoleEncoderBehaviorSaveFailed = store.createSelector(
  (state) => state.hardwareConsole.encoderBehaviorSaveFailed,
);

/**
 * Whether this window owns the hardware console (last-focused non-HUD
 * window, intent-hq/monorepo#1928). Only the owner acts on decoded input.
 */
export const selectIsConsoleOwner = store.createSelector<[], boolean>(
  (state) => state.hardwareConsole.isConsoleOwner,
);

/** Top-N surface of the radial prompt picker (device panel setting; clamped 1–12). */
export const selectPromptPickerLimit = store.createSelector<[], number>(
  (state) => state.hardwareConsole.promptPickerLimit,
);

/** Per-model 7-slot action-key mappings (slot 0 = action key ACT06). */
export const selectHardwareConsoleActionMappingsByModel = store.createSelector(
  (state) => state.hardwareConsole.actionMappingByModel,
);

/** Per-family agent-cycle scopes (`all` includes sub-agents, `top-level` does not). */
export const selectHardwareConsoleCycleScopes = store.createSelector(
  (state) => state.hardwareConsole.cycleScopeByFamily,
);

/** Raw 6-slot pin array (slot 0 = agent key AG00). */
export const selectHardwareConsoleKeyPins = store.createSelector<[], (string | null)[]>(
  (state) => state.hardwareConsole.keyPins,
);

export const selectHardwareConsoleExcludedWorkspaceIds = store.createSelector<[], string[]>(
  (state) => state.hardwareConsole.excludedWorkspaceIds,
);

export const selectHardwareConsolePromptUsage = store.createSelector(
  (state) => state.hardwareConsole.promptUsage,
);

/**
 * Resolved 6-slot key assignment: pinned slots stable, unpinned slots
 * auto-filled with the most recently active assignable workspaces.
 */
export const selectHardwareConsoleKeySlots = store.createSelector<[], (string | null)[]>(
  (state) => {
    const workspaces = selectWorkspaceItems.select(state).filter(isKeyAssignableWorkspace);
    return resolveKeySlots(
      state.hardwareConsole.keyPins,
      workspaces,
      state.hardwareConsole.excludedWorkspaceIds,
    );
  },
);

/** Slot index (0-based) a workspace is pinned to, or null when unpinned. */
export const selectWorkspacePinnedKeySlot = store.createSelector<
  [workspaceId: string],
  number | null
>((state, workspaceId) => {
  const slot = state.hardwareConsole.keyPins.indexOf(workspaceId);
  return slot === -1 ? null : slot;
});

/**
 * Resolved slot index (0-based) a workspace currently occupies (pinned or
 * auto-filled), or null when it holds no slot.
 */
export const selectWorkspaceResolvedKeySlot = store.createSelector<
  [workspaceId: string],
  number | null
>((state, workspaceId) => {
  const slot = selectHardwareConsoleKeySlots.select(state).indexOf(workspaceId);
  return slot === -1 ? null : slot;
});

/** Joystick radial prompt picker overlay state (open flag, prompts, sector). */
export const selectHardwareConsoleRadialPrompt = store.createSelector(
  (state) => state.hardwareConsole.radialPrompt,
);

/** Workspace targeted by the encoder-rotate HUD; `null` = HUD hidden. */
export const selectEncoderHudWorkspaceId = store.createSelector(
  (state) => state.hardwareConsole.encoderHudWorkspaceId,
);

/** Title for the encoder-rotate HUD's current workspace target. */
export const selectEncoderHudWorkspaceTitle = store.createSelector((state): string | null => {
  const workspaceId = state.hardwareConsole.encoderHudWorkspaceId;
  if (workspaceId === null) return null;
  return (
    selectWorkspaceItems.select(state).find((workspace) => workspace.id === workspaceId)?.title ??
    null
  );
});

/** Label of the last-fired cycle action key shown by the action HUD; `null` = HUD hidden. */
export const selectActionHudLabel = store.createSelector(
  (state) => state.hardwareConsole.actionHudLabel,
);

/** True while a push-to-talk recording is in progress ("Listening…" indicator). */
export const selectPttRecording = store.createSelector(
  (state) => state.hardwareConsole.pttRecording,
);

/** True while the hardware voice key's own recording is live (the floating HUD meter). */
export const selectPttKeyRecording = store.createSelector(
  (state) =>
    state.hardwareConsole.pttRecording && state.hardwareConsole.pttRecordingSource === 'key',
);

/** Start time of the live push-to-talk recording; `null` while idle. */
export const selectPttRecordingStartedAt = store.createSelector(
  (state) => state.hardwareConsole.pttRecordingStartedAt,
);

/** Newest microphone bar levels of the live push-to-talk recording. */
export const selectPttInputLevels = store.createSelector(
  (state) => state.hardwareConsole.pttInputLevels,
);

/** True while the live recording's microphone delivers only digital silence. */
export const selectPttInputSilent = store.createSelector(
  (state) => state.hardwareConsole.pttInputSilent,
);

/** True while a `voice.transcribe` request is in flight (mic-button spinner). */
export const selectVoiceTranscribing = store.createSelector(
  (state) => state.hardwareConsole.voiceTranscribing,
);

let cachedHardwareLedSnapshot: {
  daemonHealth: unknown;
  workspaces: unknown;
  keyPins: unknown;
  excludedWorkspaceIds: unknown;
  pttRecording: unknown;
  workspaceAgentsById: unknown;
  agentSessionsById: unknown;
  workspaceStacks: unknown;
  result: ReturnType<typeof buildHardwareLedSnapshot>;
} | null = null;

/** Derived six-key and ambient LED state for hardware-console device wiring. */
export const selectHardwareLedSnapshot = store.createSelector((state) => {
  const daemonHealth = state.daemonHealth?.health;
  const workspaces = state.workspace?.workspaces;
  const keyPins = state.hardwareConsole?.keyPins;
  const excludedWorkspaceIds = state.hardwareConsole?.excludedWorkspaceIds;
  const pttRecording = state.hardwareConsole?.pttRecording;
  const workspaceAgentsById = state.workspaceAgents?.byWorkspaceId;
  const agentSessionsById = state.agentSessions?.byAgentId;
  const workspaceStacks = state.tabState?.workspaceStacks;
  if (
    cachedHardwareLedSnapshot &&
    cachedHardwareLedSnapshot.daemonHealth === daemonHealth &&
    cachedHardwareLedSnapshot.workspaces === workspaces &&
    cachedHardwareLedSnapshot.keyPins === keyPins &&
    cachedHardwareLedSnapshot.excludedWorkspaceIds === excludedWorkspaceIds &&
    cachedHardwareLedSnapshot.pttRecording === pttRecording &&
    cachedHardwareLedSnapshot.workspaceAgentsById === workspaceAgentsById &&
    cachedHardwareLedSnapshot.agentSessionsById === agentSessionsById &&
    cachedHardwareLedSnapshot.workspaceStacks === workspaceStacks
  ) {
    return cachedHardwareLedSnapshot.result;
  }
  const result = buildHardwareLedSnapshot(state);
  cachedHardwareLedSnapshot = {
    daemonHealth,
    workspaces,
    keyPins,
    excludedWorkspaceIds,
    pttRecording,
    workspaceAgentsById,
    agentSessionsById,
    workspaceStacks,
    result,
  };
  return result;
});

/** Identity for local reconciliation, independent of permission to send new writes. */
export const selectEncoderAgentIdentity = store.createSelector(
  (state, workspaceId: string, agentId: string): EncoderEffortTarget | null => {
    const session = state.agentSessions.byAgentId[agentId];
    if (!session || session.workspaceId !== workspaceId) return null;
    const levels = selectAgentModelEffortLevels.select(state, agentId);
    if (!levels?.length) return null;
    const provider = selectAgentProvider.select(state, agentId);
    const model = session.model ?? selectSelectedModel.select(state, provider);
    const protocolVersion = state.daemonHealth.stats?.protocolVersion;
    // Legacy effort echoes change the suffix, not the selected base model.
    const modelIdentity = usesLegacyReasoningEffort(protocolVersion)
      ? buildLegacyReasoningEffortModelId(model, null, levels)
      : model;
    return {
      key: JSON.stringify([workspaceId, agentId, provider, modelIdentity, levels]),
      workspaceId,
      agentId,
      levels,
    };
  },
);

/** Target the conversation selected in the focused panel, as the chat controls do. */
export const selectEncoderEffortTarget = store.createSelector(
  (state): EncoderEffortTarget | null => {
    const hardware = state.hardwareConsole;
    if (
      !hardware.enabled ||
      !hardware.isConsoleOwner ||
      !hardware.encoderBehaviorHydrated ||
      hardware.encoderBehavior !== 'agent-effort'
    )
      return null;
    const workspaceId = selectCurrentWorkspaceTabId.select(state);
    if (!workspaceId || workspaceId === CHIEF_WORKSPACE_ID) return null;
    if (selectIsWorkspaceCollaborator.select(state, workspaceId)) return null;
    // Conversation tab clicks update panelLayout, not workspaceAgents.activeAgentId.
    // Falling back to that loader-owned field can silently edit another conversation.
    const tab = selectActiveTab.select(state, workspaceId);
    if (tab?.type !== 'agent' || !tab.agentId) return null;
    if (tab.workspaceId && tab.workspaceId !== workspaceId) return null;
    return selectEncoderAgentIdentity.select(state, workspaceId, tab.agentId);
  },
);

/** Never announce a failed write, another agent, or a replaced model's value. */
export const selectEncoderEffortFeedback = store.createSelector((state) => {
  const feedback = state.hardwareConsole.encoderEffortFeedback;
  if (!feedback || selectEncoderEffortTarget.select(state)?.key !== feedback.target.key)
    return null;
  const effort = state.agentSessions.byAgentId[feedback.target.agentId]?.reasoningEffort ?? null;
  return effort === feedback.effort ? feedback : null;
});
