import { resolveEffectiveVoiceEngine } from '$features/voice/effective-voice-engine';
import { getItems } from '@themislib/themis/utils/collections/collection-utils';
import { store } from '../../store';
import { selectIsCollaboratorOnlyClient } from '../workspace/workspace-selectors';

export const selectVoiceSettingsIsLoading = store.createSelector(
  (state) => state.voiceSettings.isLoading,
);

export const selectVoiceSettingsAvailable = store.createSelector(
  (state) => state.voiceSettings.available,
);

export const selectVoiceProvider = store.createSelector((state) => state.voiceSettings.provider);

export const selectVoiceEngine = store.createSelector((state) => state.voiceSettings.engine);

export const selectVoiceOsEngineAvailable = store.createSelector(
  (state) => state.voiceSettings.osEngineAvailable,
);

export const selectVoiceKeyConfigured = store.createSelector(
  (state) => state.voiceSettings.keyConfigured,
);

export const selectVoiceWhisperModels = store.createSelector(
  (state) => state.voiceSettings.whisperModels,
);

/** The local Whisper models in daemon order; `null` until loaded or without the capability. */
export const selectVoiceWhisperModelList = store.createSelector((state) => {
  const models = selectVoiceWhisperModels.select(state);
  return models === null ? null : getItems(models);
});

export const selectVoiceWhisperModel = store.createSelector(
  (state) => state.voiceSettings.whisperModel,
);

export const selectVoiceWhisperBusyModel = store.createSelector(
  (state) => state.voiceSettings.whisperBusyModel,
);

export const selectVoiceVocabulary = store.createSelector(
  (state) => state.voiceSettings.vocabulary,
);

export const selectVoiceOpenAiModel = store.createSelector(
  (state) => state.voiceSettings.openaiModel,
);

export const selectVoiceFalModel = store.createSelector((state) => state.voiceSettings.falModel);

export const selectVoiceLanguage = store.createSelector((state) => state.voiceSettings.language);

export const selectVoiceWorkspaceVocabularyMaxTerms = store.createSelector(
  (state) => state.voiceSettings.workspaceVocabularyMaxTerms,
);

export const selectVoiceInputDeviceId = store.createSelector(
  (state) => state.voiceSettings.inputDeviceId,
);

export const selectVoiceInputDevices = store.createSelector(
  (state) => state.voiceSettings.inputDevices,
);

export const selectVoiceBusyProvider = store.createSelector(
  (state) => state.voiceSettings.busyProvider,
);

export const selectVoiceSettingsError = store.createSelector((state) => state.voiceSettings.error);

/**
 * The engine a dictation trigger will actually use right now — the selected
 * engine resolved against configuration reality (provider key presence, OS
 * engine availability), including the daemon→os graceful fallback. See
 * `resolveEffectiveVoiceEngine` for the resolution rules.
 *
 * A collaborator-only client (multiplayer w3) resolves to `unavailable`
 * regardless of preference: voice settings and daemon transcription are
 * administrator-owned, so the mic affordances are withheld rather than
 * surfacing refusals.
 */
export const selectEffectiveVoiceEngine = store.createSelector((state) =>
  selectIsCollaboratorOnlyClient.select(state)
    ? 'unavailable'
    : resolveEffectiveVoiceEngine(state.voiceSettings),
);

/**
 * The engine the configured settings resolve to, without the collaborator
 * gate: Settings names it for the dictation test, which an administrator runs.
 */
export const selectConfiguredVoiceEngine = store.createSelector((state) =>
  resolveEffectiveVoiceEngine(state.voiceSettings),
);
