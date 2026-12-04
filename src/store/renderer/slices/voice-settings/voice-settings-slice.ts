import type {
  VoiceFalModel,
  VoiceKeyConfiguration,
  VoiceKeyProvider,
  VoiceOpenAiModel,
  VoiceProvider,
  VoiceWhisperModelId,
  VoiceWhisperModelsListResult,
} from '$features/voice/voice-settings-service';
import { VOICE_VOCABULARY_TERM_MAX_LENGTH } from '$features/voice/voice-settings-constants';
import type { VoiceEngine } from '$features/voice/voice-engine-preference';
import { createAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';
import { createCollection } from '@themislib/themis/utils/collections/collection-utils';
import type { VoiceInputDevice, VoiceSettingsSliceState } from './voice-settings-types';

export const initialState: VoiceSettingsSliceState = {
  isLoading: true,
  available: false,
  engine: 'daemon',
  osEngineAvailable: false,
  provider: 'elevenlabs',
  keyConfigured: { elevenlabs: false, openai: false },
  whisperModels: null,
  whisperModel: null,
  whisperModelPending: false,
  whisperBusyModel: null,
  vocabulary: null,
  openaiModel: null,
  language: null,
  workspaceVocabularyMaxTerms: null,
  inputDeviceId: null,
  inputDevices: [],
  busyProvider: null,
  error: null,
};

// --- Actions ---

/** Trigger: load voice settings from the daemon (store-service reads the seam) */
export const initializeVoiceSettings = createAction('voiceSettings/initialize');

/** Trigger: persist the provider selection through `settings.update` */
export const changeVoiceProvider = createAction<[provider: VoiceProvider]>(
  'voiceSettings/changeProvider',
);

/** Trigger: switch the transcription engine (store-service persists locally) */
export const changeVoiceEngine = createAction<[engine: VoiceEngine]>('voiceSettings/changeEngine');

/** Set the (already persisted) engine value */
export const setVoiceEngineValue = createAction<[engine: VoiceEngine]>(
  'voiceSettings/setEngineValue',
);

/** Set whether the local OS dictation engine is available on this host */
export const setVoiceOsEngineAvailable = createAction<[available: boolean]>(
  'voiceSettings/setOsEngineAvailable',
);

/** Trigger: store a pasted API key under the provider's secrets-file path */
export const saveVoiceKey =
  createAction<[provider: VoiceKeyProvider, apiKey: string]>('voiceSettings/saveKey');

/** Trigger: clear a stored API key (`settings.reset` deletes the secrets-file entry) */
export const clearVoiceKey = createAction<[provider: VoiceKeyProvider]>('voiceSettings/clearKey');

/**
 * Trigger: re-read `voice.whisperModels.list` (capability-gated). The saga
 * keeps polling about once a second while any model is downloading.
 */
export const refreshVoiceWhisperModels = createAction('voiceSettings/refreshWhisperModels');

/** Hydrate the local Whisper model list (`null` clears it: no capability or a failed read) */
export const setVoiceWhisperModels = createAction<[result: VoiceWhisperModelsListResult | null]>(
  'voiceSettings/setWhisperModels',
);

/** Trigger: persist the local Whisper model through `settings.update` */
export const changeVoiceWhisperModel = createAction<[model: VoiceWhisperModelId]>(
  'voiceSettings/changeWhisperModel',
);

/** Set the selected Whisper model directly (optimistic apply or rollback) */
export const setVoiceWhisperModelValue = createAction<[model: VoiceWhisperModelId | null]>(
  'voiceSettings/setWhisperModelValue',
);

/** Mark a `voice.whisper.model` write as in flight */
export const setVoiceWhisperModelPending = createAction<[pending: boolean]>(
  'voiceSettings/setWhisperModelPending',
);

/** Trigger: start downloading a local Whisper model */
export const downloadVoiceWhisperModel = createAction<[model: VoiceWhisperModelId]>(
  'voiceSettings/downloadWhisperModel',
);

/** Trigger: delete a local Whisper model (also cancels a running download) */
export const deleteVoiceWhisperModel = createAction<[model: VoiceWhisperModelId]>(
  'voiceSettings/deleteWhisperModel',
);

/** Set the Whisper model with an in-flight download/delete request */
export const setVoiceWhisperBusyModel = createAction<[model: VoiceWhisperModelId | null]>(
  'voiceSettings/setWhisperBusyModel',
);

/**
 * Trigger + optimistic reducer: append a vocabulary term. Trimmed; blank,
 * over-length, and duplicate (case-insensitive) terms are ignored. The
 * store-service persists the resulting array through `settings.update`.
 */
export const addVoiceVocabularyTerm = createAction<[term: string]>(
  'voiceSettings/addVocabularyTerm',
);

/** Trigger + optimistic reducer: remove a vocabulary term (exact match). */
export const removeVoiceVocabularyTerm = createAction<[term: string]>(
  'voiceSettings/removeVocabularyTerm',
);

/** Set the vocabulary value directly (hydrate or rollback after a failed write) */
export const setVoiceVocabularyValue = createAction<[vocabulary: string[] | null]>(
  'voiceSettings/setVocabularyValue',
);

/** Hydrate from the daemon snapshot */
export const setVoiceSettingsSnapshot = createAction(
  'voiceSettings/setSnapshot',
  (
    available: boolean,
    provider: VoiceProvider,
    keyConfigured: VoiceKeyConfiguration,
    vocabulary: string[] | null,
    openaiModel: VoiceOpenAiModel | null,
    language: string | null,
    workspaceVocabularyMaxTerms: number | null = null,
    falModel?: VoiceFalModel,
  ) => ({
    available,
    provider,
    keyConfigured,
    vocabulary,
    openaiModel,
    falModel,
    language,
    workspaceVocabularyMaxTerms,
  }),
);

/** Trigger: persist the OpenAI transcription model through `settings.update` */
export const changeVoiceOpenAiModel = createAction<[model: VoiceOpenAiModel]>(
  'voiceSettings/changeOpenAiModel',
);

/** Set the OpenAI model value directly (optimistic apply or rollback) */
export const setVoiceOpenAiModelValue = createAction<[model: VoiceOpenAiModel | null]>(
  'voiceSettings/setOpenAiModelValue',
);
export const changeVoiceFalModel = createAction<[model: VoiceFalModel]>(
  'voiceSettings/changeFalModel',
);

/** Set the fal.ai model value directly (optimistic apply or rollback) */
export const setVoiceFalModelValue = createAction<[model: VoiceFalModel | undefined]>(
  'voiceSettings/setFalModelValue',
);

/** Trigger: persist the language hint through `settings.update` (`""` = auto-detect) */
export const changeVoiceLanguage = createAction<[language: string]>('voiceSettings/changeLanguage');

/** Set the language value directly (optimistic apply or rollback) */
export const setVoiceLanguageValue = createAction<[language: string | null]>(
  'voiceSettings/setLanguageValue',
);

/** Trigger: persist the workspace-vocabulary cap through `settings.update` (0..=100, `0` = off) */
export const changeVoiceWorkspaceVocabularyMaxTerms = createAction<[maxTerms: number]>(
  'voiceSettings/changeWorkspaceVocabularyMaxTerms',
);

/** Set the workspace-vocabulary cap value directly (optimistic apply or rollback) */
export const setVoiceWorkspaceVocabularyMaxTermsValue = createAction<[maxTerms: number | null]>(
  'voiceSettings/setWorkspaceVocabularyMaxTermsValue',
);

/** Set the (already persisted) provider value */
export const setVoiceProviderValue = createAction<[provider: VoiceProvider]>(
  'voiceSettings/setProviderValue',
);

/** Trigger: switch the microphone input device (store-service persists locally) */
export const changeVoiceInputDevice = createAction<[deviceId: string | null]>(
  'voiceSettings/changeInputDevice',
);

/** Set the (already persisted) input-device value (`null` = system default) */
export const setVoiceInputDeviceValue = createAction<[deviceId: string | null]>(
  'voiceSettings/setInputDeviceValue',
);

/** Hydrate the enumerated audio-input device list */
export const setVoiceInputDevices = createAction<[devices: VoiceInputDevice[]]>(
  'voiceSettings/setInputDevices',
);

/** Set one provider's key-configured flag */
export const setVoiceKeyConfigured = createAction<
  [provider: VoiceKeyProvider, configured: boolean]
>('voiceSettings/setKeyConfigured');

/** Set the provider with an in-flight key operation */
export const setVoiceBusyProvider = createAction<[provider: VoiceKeyProvider | null]>(
  'voiceSettings/setBusyProvider',
);

/** Set the surfaced error */
export const setVoiceSettingsError = createAction<[error: string | null]>('voiceSettings/setError');

// --- Reducer ---

export const voiceSettingsReducer = createReducer<VoiceSettingsSliceState>(initialState);
voiceSettingsReducer.with(setVoiceSettingsSnapshot, (state, { payload }) => ({
  ...state,
  isLoading: false,
  available: payload.available,
  provider: payload.provider,
  keyConfigured: payload.keyConfigured,
  vocabulary: payload.vocabulary,
  openaiModel: payload.openaiModel,
  falModel: payload.falModel,
  language: payload.language,
  workspaceVocabularyMaxTerms: payload.workspaceVocabularyMaxTerms,
}));
voiceSettingsReducer.with(setVoiceOpenAiModelValue, (state, { payload: [model] }) => ({
  ...state,
  openaiModel: model,
}));
voiceSettingsReducer.with(setVoiceFalModelValue, (state, { payload: [model] }) => ({
  ...state,
  falModel: model,
}));
voiceSettingsReducer.with(setVoiceLanguageValue, (state, { payload: [language] }) => ({
  ...state,
  language,
}));
voiceSettingsReducer.with(
  setVoiceWorkspaceVocabularyMaxTermsValue,
  (state, { payload: [maxTerms] }) => ({
    ...state,
    workspaceVocabularyMaxTerms: maxTerms,
  }),
);
voiceSettingsReducer.with(setVoiceProviderValue, (state, { payload: [provider] }) => ({
  ...state,
  provider,
}));
voiceSettingsReducer.with(setVoiceInputDeviceValue, (state, { payload: [deviceId] }) => ({
  ...state,
  inputDeviceId: deviceId,
}));
voiceSettingsReducer.with(setVoiceInputDevices, (state, { payload: [devices] }) => ({
  ...state,
  inputDevices: devices,
}));
voiceSettingsReducer.with(setVoiceEngineValue, (state, { payload: [engine] }) => ({
  ...state,
  engine,
}));
voiceSettingsReducer.with(setVoiceOsEngineAvailable, (state, { payload: [available] }) => ({
  ...state,
  osEngineAvailable: available,
}));
voiceSettingsReducer.with(addVoiceVocabularyTerm, (state, { payload: [term] }) => {
  if (state.vocabulary === null) return state;
  const trimmed = term.trim();
  if (!trimmed || trimmed.length > VOICE_VOCABULARY_TERM_MAX_LENGTH) return state;
  const lower = trimmed.toLowerCase();
  if (state.vocabulary.some((existing) => existing.toLowerCase() === lower)) return state;
  return { ...state, vocabulary: [...state.vocabulary, trimmed] };
});
voiceSettingsReducer.with(removeVoiceVocabularyTerm, (state, { payload: [term] }) => {
  if (state.vocabulary === null || !state.vocabulary.includes(term)) return state;
  return { ...state, vocabulary: state.vocabulary.filter((entry) => entry !== term) };
});
voiceSettingsReducer.with(setVoiceVocabularyValue, (state, { payload: [vocabulary] }) => ({
  ...state,
  vocabulary,
}));
voiceSettingsReducer.with(setVoiceKeyConfigured, (state, { payload: [provider, configured] }) => ({
  ...state,
  keyConfigured: { ...state.keyConfigured, [provider]: configured },
}));
voiceSettingsReducer.with(setVoiceBusyProvider, (state, { payload: [provider] }) => ({
  ...state,
  busyProvider: provider,
}));
voiceSettingsReducer.with(setVoiceWhisperModels, (state, { payload: [result] }) => ({
  ...state,
  whisperModels: result ? createCollection('id', result.models) : null,
  whisperModel: state.whisperModelPending ? state.whisperModel : (result?.selected ?? null),
}));
voiceSettingsReducer.with(setVoiceWhisperModelPending, (state, { payload: [pending] }) => ({
  ...state,
  whisperModelPending: pending,
}));
voiceSettingsReducer.with(setVoiceWhisperModelValue, (state, { payload: [model] }) => ({
  ...state,
  whisperModel: model,
}));
voiceSettingsReducer.with(setVoiceWhisperBusyModel, (state, { payload: [model] }) => ({
  ...state,
  whisperBusyModel: model,
}));
voiceSettingsReducer.with(setVoiceSettingsError, (state, { payload: [error] }) => ({
  ...state,
  error,
}));
