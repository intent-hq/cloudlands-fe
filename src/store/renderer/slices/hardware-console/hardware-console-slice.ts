import { createAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';
import {
  AGENT_KEY_COUNT,
  keyPinsEqual,
  normalizeExcludedWorkspaceIds,
  normalizeKeyPins,
  UNASSIGNED_KEY_PIN,
} from '$features/hardware-console/assignment/key-assignment';
import {
  clampPromptPickerLimit,
  DEFAULT_PROMPT_PICKER_LIMIT,
  recordPromptUsage as applyPromptUsage,
  type PromptUsageEntry,
} from '$features/hardware-console/prompt-picker/curation';
import {
  normalizeActionMapping,
  normalizeActionMappingsByModel,
  type ActionKeyActionId,
} from '$features/hardware-console/actions/action-mapping';
import {
  normalizeCycleScopeByFamily,
  type CycleScope,
  type CycleScopeFamilyId,
} from '$features/hardware-console/actions/cycle-scope';
import type {
  HardwareDeviceModel,
  PhysicalKnobDirection,
} from '$features/hardware-console/input/types';
import type { PttRecordingFinishedPayload } from '$features/hardware-console/voice/ptt-controller';
import type {
  EncoderEffortFeedback,
  HardwareConsoleEncoderBehavior,
  HardwareConsoleState,
  PttRecordingSource,
  RadialPromptPickerState,
} from './hardware-console-types';

const closedRadialPrompt: RadialPromptPickerState = {
  open: false,
  suggestions: [],
  prompts: [],
  sector: null,
};

export const initialState: HardwareConsoleState = {
  enabled: true,
  enabledHydrated: false,
  enabledHydrationSucceeded: false,
  encoderBehavior: 'agent-effort',
  encoderBehaviorHydrated: false,
  encoderBehaviorSaveFailed: false,
  isConsoleOwner: true,
  keyPins: new Array<string | null>(AGENT_KEY_COUNT).fill(null),
  hydrated: false,
  excludedWorkspaceIds: [],
  promptUsage: [],
  promptPickerLimit: DEFAULT_PROMPT_PICKER_LIMIT,
  promptsHydrated: false,
  radialPrompt: closedRadialPrompt,
  encoderHudWorkspaceId: null,
  encoderEffortFeedback: null,
  actionHudLabel: null,
  pttRecording: false,
  pttRecordingSource: null,
  pttRecordingStartedAt: null,
  pttInputLevels: [],
  pttInputSilent: false,
  voiceTranscribing: false,
  actionMappingByModel: normalizeActionMappingsByModel(undefined),
  actionMappingHydrated: false,
  actionMappingHydrationSucceeded: false,
  cycleScopeByFamily: normalizeCycleScopeByFamily(undefined),
};

/** Boot-time hydration from the `hardwareConsole.state` daemon settings bag. */
export const hydrateHardwareConsoleKeyPins = createAction<
  [keyPins: (string | null)[], excludedWorkspaceIds?: string[]]
>('hardwareConsole/hydrateKeyPins');
/**
 * Sticky write-back from the persistence middleware: auto-filled slots
 * promoted into pins / vanished workspaces released (see `reconcileKeyPins`
 * in `$features/hardware-console/assignment/key-assignment`). The
 * middleware persists the reconciled array itself.
 */
export const keyPinsReconciled = createAction<[keyPins: (string | null)[]]>(
  'hardwareConsole/keyPinsReconciled',
);
/** Boot-time hydration of the integration-enabled flag from the daemon settings bag. */
export const hydrateHardwareConsoleEnabled = createAction<[enabled: boolean, succeeded?: boolean]>(
  'hardwareConsole/hydrateEnabled',
);
/** A new admitted owner lifetime must not publish the preceding lifetime's settings. */
export const hardwareConsoleSettingsHydrationStarted = createAction(
  'hardwareConsole/settingsHydrationStarted',
);
/** Enable/disable the hardware-console integration (device panel toggle). */
export const setHardwareConsoleEnabled = createAction<[enabled: boolean]>(
  'hardwareConsole/setEnabled',
);
/** Hydrate the shared left-encoder preference without changing other hardware settings. */
export const hydrateHardwareConsoleEncoderBehavior = createAction<
  [behavior: HardwareConsoleEncoderBehavior]
>('hardwareConsole/hydrateEncoderBehavior');
/** Apply a user choice immediately; the preference saga persists it. */
export const setHardwareConsoleEncoderBehavior = createAction<
  [behavior: HardwareConsoleEncoderBehavior]
>('hardwareConsole/setEncoderBehavior');
/** Restore the last confirmed preference after a failed save with no newer choice. */
export const hardwareConsoleEncoderBehaviorSaveFailed = createAction<
  [behavior: HardwareConsoleEncoderBehavior]
>('hardwareConsole/encoderBehaviorSaveFailed');
/**
 * This window's console ownership changed (initial query result or an
 * `owner-changed` push from main, intent-hq/monorepo#1928).
 */
export const consoleOwnerChanged = createAction<[isOwner: boolean]>(
  'hardwareConsole/consoleOwnerChanged',
);
/** Set the radial picker's top-N surface (device panel setting; clamped 1–12). */
export const setPromptPickerLimit = createAction<[limit: number]>(
  'hardwareConsole/setPromptPickerLimit',
);
/**
 * Pin a workspace to an agent-key slot (0-based). Clears the workspace from
 * any other slot and from the auto-fill exclusion list.
 */
export const pinWorkspaceToKey = createAction<[slot: number, workspaceId: string]>(
  'hardwareConsole/pinWorkspaceToKey',
);
/**
 * Mark a slot sticky-unassigned (0-based): it stays empty and never
 * auto-fills. The evicted workspace (if any) joins the exclusion list.
 */
export const markKeySlotUnassigned = createAction<[slot: number]>(
  'hardwareConsole/markKeySlotUnassigned',
);
/** Boot-time hydration of the prompt tracker + picker limit from the daemon settings bag. */
export const hydrateHardwareConsolePrompts = createAction<
  [promptUsage: PromptUsageEntry[], promptPickerLimit: number]
>('hardwareConsole/hydratePrompts');
/** Record one composer submission in the prompt-usage tracker. */
export const promptUsageRecorded = createAction(
  'hardwareConsole/promptUsageRecorded',
  (text: string, timestamp = Date.now()) => ({
    text,
    atIso: new Date(timestamp).toISOString(),
  }),
);
/** Joystick deflected past the dead-zone: open the radial picker overlay. */
export const radialPromptPickerOpened = createAction<
  [suggestions: string[], prompts: string[], sector: number | null]
>('hardwareConsole/radialPromptPickerOpened');
/** Joystick moved to another sector (`null` = centered, release cancels). */
export const radialPromptPickerSectorChanged = createAction<[sector: number | null]>(
  'hardwareConsole/radialPromptPickerSectorChanged',
);
/** Joystick released (or device disconnected): close the overlay. */
export const radialPromptPickerClosed = createAction('hardwareConsole/radialPromptPickerClosed');
/** Encoder rotation targeted a workspace: show the small cycling HUD. */
export const encoderHudShown = createAction<[workspaceId: string]>(
  'hardwareConsole/encoderHudShown',
);
/** Decoded detent, with the workspace captured at input time. */
export const encoderEffortRotated = createAction<
  [direction: PhysicalKnobDirection, workspaceId: string | null]
>('hardwareConsole/encoderEffortRotated');
/** Drop queued effort writes when the decoder disconnects or is disposed. */
export const encoderInputStopped = createAction('hardwareConsole/encoderInputStopped');
export const encoderEffortHudShown = createAction<[feedback: EncoderEffortFeedback]>(
  'hardwareConsole/encoderEffortHudShown',
);
/** Cycling HUD timed out (or device disconnected): hide it. */
export const encoderHudHidden = createAction('hardwareConsole/encoderHudHidden');
/** A cycle action key stepped the walk: show the action HUD with its label. */
export const actionHudShown = createAction<[label: string]>('hardwareConsole/actionHudShown');
/** Action HUD timed out: hide it. */
export const actionHudHidden = createAction('hardwareConsole/actionHudHidden');
/**
 * A push-to-talk recording began (live meter + LED indicators on). The session names the
 * surface that started it; an unlabeled start is the hardware voice key.
 */
export const pttRecordingStarted = createAction<
  [session?: { source: PttRecordingSource; startedAt: number }]
>('hardwareConsole/pttRecordingStarted');
/** Newest microphone bar levels of the live push-to-talk recording. */
export const pttInputLevelsChanged = createAction<[levels: number[]]>(
  'hardwareConsole/pttInputLevelsChanged',
);
/** The live recording's microphone went silent (`true`) or picked up audio again (`false`). */
export const pttInputSilenceChanged = createAction<[silent: boolean]>(
  'hardwareConsole/pttInputSilenceChanged',
);
/** Push-to-talk recording ended (release, auto-stop, error, or cancel): indicators off. */
export const pttRecordingStopped = createAction('hardwareConsole/pttRecordingStopped');
/**
 * Push-to-talk recording finished with captured audio plus the gesture
 * outcome (`stopReason`, `autoSend`). Seam for the transcription flow
 * (separate task) — the payload's Blob is consumed by middleware/services
 * and never stored in state (no reducer case).
 */
export const pttRecordingFinished = createAction<[audio: PttRecordingFinishedPayload]>(
  'hardwareConsole/pttRecordingFinished',
);
/**
 * A voice-key send gesture fired without transcribable audio (double press
 * while idle, or captured audio below the minimum duration): send the
 * composer as-is. Seam for the composer/transcription side (no reducer
 * case).
 */
export const pttSendRequested = createAction('hardwareConsole/pttSendRequested');
/** A `voice.transcribe` request is in flight (spinner on voice surfaces). */
export const voiceTranscriptionStarted = createAction('hardwareConsole/voiceTranscriptionStarted');
/** The in-flight `voice.transcribe` settled (success or failure). */
export const voiceTranscriptionFinished = createAction(
  'hardwareConsole/voiceTranscriptionFinished',
);
/** Boot-time hydration of the per-model action-key mappings from the daemon settings bag. */
export const hydrateHardwareConsoleActionMapping = createAction<
  [
    actionMappingByModel: Partial<Record<HardwareDeviceModel, ActionKeyActionId[]>>,
    succeeded?: boolean,
  ]
>('hardwareConsole/hydrateActionMapping');
/** Assign an action to a model's action-key slot (0-based; `none` = unassigned). */
export const setActionKeyMapping = createAction<
  [model: HardwareDeviceModel, slot: number, actionId: ActionKeyActionId]
>('hardwareConsole/setActionKeyMapping');
/** Boot-time hydration of the per-family cycle scopes from the daemon settings bag. */
export const hydrateHardwareConsoleCycleScopes = createAction<
  [cycleScopeByFamily: Partial<Record<CycleScopeFamilyId, CycleScope>>]
>('hardwareConsole/hydrateCycleScopes');
/** Set one cycle family's scope (Settings checkbox: include sub-agents or not). */
export const setCycleScope = createAction<[familyId: CycleScopeFamilyId, scope: CycleScope]>(
  'hardwareConsole/setCycleScope',
);

function isValidSlot(slot: number): boolean {
  return Number.isInteger(slot) && slot >= 0 && slot < AGENT_KEY_COUNT;
}

export const hardwareConsoleReducer = createReducer<HardwareConsoleState>(initialState);
hardwareConsoleReducer.with(
  hydrateHardwareConsoleKeyPins,
  (state, { payload: [keyPins, excludedWorkspaceIds] }) => {
    return {
      ...state,
      keyPins: normalizeKeyPins(keyPins),
      excludedWorkspaceIds: normalizeExcludedWorkspaceIds(excludedWorkspaceIds),
      hydrated: true,
    };
  },
);
hardwareConsoleReducer.with(keyPinsReconciled, (state, { payload: [keyPins] }) => {
  const normalized = normalizeKeyPins(keyPins);
  if (keyPinsEqual(state.keyPins, normalized)) return state;
  return { ...state, keyPins: normalized };
});
hardwareConsoleReducer.with(hardwareConsoleSettingsHydrationStarted, (state) => ({
  ...state,
  enabledHydrationSucceeded: false,
  actionMappingHydrationSucceeded: false,
}));
hardwareConsoleReducer.with(
  hydrateHardwareConsoleEnabled,
  (state, { payload: [enabled, succeeded = true] }) => {
    return {
      ...state,
      enabled: enabled !== false,
      enabledHydrated: true,
      enabledHydrationSucceeded: succeeded,
    };
  },
);
hardwareConsoleReducer.with(setHardwareConsoleEnabled, (state, { payload: [enabled] }) => {
  if (state.enabled === enabled) return state;
  return { ...state, enabled };
});
hardwareConsoleReducer.with(
  hydrateHardwareConsoleEncoderBehavior,
  (state, { payload: [encoderBehavior] }) => ({
    ...state,
    encoderBehavior,
    encoderBehaviorHydrated: true,
  }),
);
hardwareConsoleReducer.with(
  setHardwareConsoleEncoderBehavior,
  (state, { payload: [encoderBehavior] }) => ({
    ...state,
    encoderBehavior,
    encoderBehaviorSaveFailed: false,
  }),
);
hardwareConsoleReducer.with(
  hardwareConsoleEncoderBehaviorSaveFailed,
  (state, { payload: [encoderBehavior] }) => ({
    ...state,
    encoderBehavior,
    encoderBehaviorSaveFailed: true,
  }),
);
hardwareConsoleReducer.with(consoleOwnerChanged, (state, { payload: [isOwner] }) => {
  if (state.isConsoleOwner === isOwner) return state;
  return { ...state, isConsoleOwner: isOwner };
});
hardwareConsoleReducer.with(setPromptPickerLimit, (state, { payload: [limit] }) => {
  const promptPickerLimit = clampPromptPickerLimit(limit);
  if (state.promptPickerLimit === promptPickerLimit) return state;
  return { ...state, promptPickerLimit };
});
hardwareConsoleReducer.with(pinWorkspaceToKey, (state, { payload: [slot, workspaceId] }) => {
  if (!isValidSlot(slot) || !workspaceId) return state;
  const excludedWorkspaceIds = state.excludedWorkspaceIds.includes(workspaceId)
    ? state.excludedWorkspaceIds.filter((id) => id !== workspaceId)
    : state.excludedWorkspaceIds;
  if (state.keyPins[slot] === workspaceId) {
    if (excludedWorkspaceIds === state.excludedWorkspaceIds) return state;
    return { ...state, excludedWorkspaceIds };
  }
  const keyPins = state.keyPins.map((pin) => (pin === workspaceId ? null : pin));
  keyPins[slot] = workspaceId;
  return { ...state, keyPins, excludedWorkspaceIds };
});
hardwareConsoleReducer.with(markKeySlotUnassigned, (state, { payload: [slot] }) => {
  if (!isValidSlot(slot) || state.keyPins[slot] === UNASSIGNED_KEY_PIN) return state;
  const evicted = state.keyPins[slot];
  const keyPins = state.keyPins.slice();
  keyPins[slot] = UNASSIGNED_KEY_PIN;
  const excludedWorkspaceIds =
    evicted !== null && !state.excludedWorkspaceIds.includes(evicted)
      ? [...state.excludedWorkspaceIds, evicted]
      : state.excludedWorkspaceIds;
  return { ...state, keyPins, excludedWorkspaceIds };
});
hardwareConsoleReducer.with(
  hydrateHardwareConsolePrompts,
  (state, { payload: [promptUsage, promptPickerLimit] }) => {
    return {
      ...state,
      promptUsage,
      promptPickerLimit: clampPromptPickerLimit(promptPickerLimit),
      promptsHydrated: true,
    };
  },
);
hardwareConsoleReducer.with(promptUsageRecorded, (state, { payload: { text, atIso } }) => {
  const promptUsage = applyPromptUsage(state.promptUsage, text, atIso);
  return promptUsage === null ? state : { ...state, promptUsage };
});
hardwareConsoleReducer.with(
  radialPromptPickerOpened,
  (state, { payload: [suggestions, prompts, sector] }) => {
    return { ...state, radialPrompt: { open: true, suggestions, prompts, sector } };
  },
);
hardwareConsoleReducer.with(radialPromptPickerSectorChanged, (state, { payload: [sector] }) => {
  if (!state.radialPrompt.open || state.radialPrompt.sector === sector) return state;
  return { ...state, radialPrompt: { ...state.radialPrompt, sector } };
});
hardwareConsoleReducer.with(radialPromptPickerClosed, (state) => {
  if (!state.radialPrompt.open) return state;
  return { ...state, radialPrompt: closedRadialPrompt };
});
hardwareConsoleReducer.with(encoderHudShown, (state, { payload: [workspaceId] }) => {
  if (!workspaceId || state.encoderHudWorkspaceId === workspaceId) return state;
  return { ...state, encoderHudWorkspaceId: workspaceId, encoderEffortFeedback: null };
});
hardwareConsoleReducer.with(encoderEffortHudShown, (state, { payload: [feedback] }) => ({
  ...state,
  encoderHudWorkspaceId: null,
  encoderEffortFeedback: feedback,
}));
hardwareConsoleReducer.with(encoderHudHidden, (state) => {
  if (state.encoderHudWorkspaceId === null && state.encoderEffortFeedback === null) return state;
  return { ...state, encoderHudWorkspaceId: null, encoderEffortFeedback: null };
});
hardwareConsoleReducer.with(actionHudShown, (state, { payload: [label] }) => {
  if (!label || state.actionHudLabel === label) return state;
  return { ...state, actionHudLabel: label };
});
hardwareConsoleReducer.with(actionHudHidden, (state) => {
  if (state.actionHudLabel === null) return state;
  return { ...state, actionHudLabel: null };
});
hardwareConsoleReducer.with(pttRecordingStarted, (state, { payload: [session] }) => {
  if (state.pttRecording) return state;
  return {
    ...state,
    pttRecording: true,
    pttRecordingSource: session?.source ?? 'key',
    pttRecordingStartedAt: session?.startedAt ?? null,
    pttInputLevels: [],
    pttInputSilent: false,
  };
});
hardwareConsoleReducer.with(pttInputSilenceChanged, (state, { payload: [silent] }) => {
  if (!state.pttRecording || state.pttInputSilent === silent) return state;
  return { ...state, pttInputSilent: silent };
});
hardwareConsoleReducer.with(pttInputLevelsChanged, (state, { payload: [levels] }) => {
  if (!state.pttRecording) return state;
  return { ...state, pttInputLevels: levels };
});
hardwareConsoleReducer.with(pttRecordingStopped, (state) => {
  if (!state.pttRecording) return state;
  return {
    ...state,
    pttRecording: false,
    pttRecordingSource: null,
    pttRecordingStartedAt: null,
    pttInputLevels: [],
    pttInputSilent: false,
  };
});
hardwareConsoleReducer.with(voiceTranscriptionStarted, (state) => {
  if (state.voiceTranscribing) return state;
  return { ...state, voiceTranscribing: true };
});
hardwareConsoleReducer.with(voiceTranscriptionFinished, (state) => {
  if (!state.voiceTranscribing) return state;
  return { ...state, voiceTranscribing: false };
});
hardwareConsoleReducer.with(
  hydrateHardwareConsoleActionMapping,
  (state, { payload: [actionMappingByModel, succeeded = true] }) => {
    return {
      ...state,
      actionMappingByModel: normalizeActionMappingsByModel(actionMappingByModel),
      actionMappingHydrated: true,
      actionMappingHydrationSucceeded: succeeded,
    };
  },
);
hardwareConsoleReducer.with(setActionKeyMapping, (state, { payload: [model, slot, actionId] }) => {
  const current = state.actionMappingByModel[model];
  if (!current) return state;
  if (!Number.isInteger(slot) || slot < 0 || slot >= current.length) return state;
  if (current[slot] === actionId) return state;
  const actionMapping = current.slice();
  actionMapping[slot] = actionId;
  const normalized = normalizeActionMapping(actionMapping, model);
  if (normalized[slot] === current[slot]) return state;
  return {
    ...state,
    actionMappingByModel: { ...state.actionMappingByModel, [model]: normalized },
  };
});
hardwareConsoleReducer.with(
  hydrateHardwareConsoleCycleScopes,
  (state, { payload: [cycleScopeByFamily] }) => {
    return { ...state, cycleScopeByFamily: normalizeCycleScopeByFamily(cycleScopeByFamily) };
  },
);
hardwareConsoleReducer.with(setCycleScope, (state, { payload: [familyId, scope] }) => {
  if (state.cycleScopeByFamily[familyId] === undefined) return state;
  if (state.cycleScopeByFamily[familyId] === scope) return state;
  return {
    ...state,
    cycleScopeByFamily: { ...state.cycleScopeByFamily, [familyId]: scope },
  };
});
