import { buffers, END, eventChannel, type EventChannel } from 'redux-saga';
import {
  all,
  call,
  delay,
  fork,
  join,
  put,
  takeEvery,
  takeLatest,
  type SagaGenerator,
} from 'typed-redux-saga';

import {
  isOsTranscriptionAvailable,
  requestOsSpeechAuthorization,
} from '$features/voice/os-transcription-service';
import {
  loadVoiceEnginePreference,
  onVoiceEnginePreferenceChange,
  saveVoiceEnginePreference,
} from '$features/voice/voice-engine-preference';
import {
  loadVoiceInputDevicePreference,
  onVoiceInputDevicePreferenceChange,
  saveVoiceInputDevicePreference,
} from '$features/voice/voice-input-device-preference';
import { followSharedPreference } from '$store/renderer/utils/shared-preference-saga';
import {
  clearVoiceApiKey,
  deleteWhisperModel,
  downloadWhisperModel,
  listWhisperModels,
  loadVoiceSettings,
  saveVoiceApiKey,
  setVoiceLanguage,
  setVoiceOpenAiModel,
  setVoiceFalModel,
  setVoiceProvider,
  setVoiceVocabulary,
  setVoiceWhisperModel,
  setVoiceWorkspaceVocabularyMaxTerms,
} from '$features/voice/voice-settings-service';
import { principalReceived } from '../../principal/principal-slice';
import { selectLocalWhisperSupported } from '../../principal/principal-selectors';
import { resetWorkspaceVocabularyCache } from '$features/voice/workspace-vocabulary-service';
import { createLogger } from '$lib/utils/client-logger';
import { m } from '$shared/paraglide/messages.js';
import {
  addVoiceVocabularyTerm,
  changeVoiceEngine,
  changeVoiceInputDevice,
  changeVoiceLanguage,
  changeVoiceOpenAiModel,
  changeVoiceFalModel,
  changeVoiceProvider,
  changeVoiceWhisperModel,
  changeVoiceWorkspaceVocabularyMaxTerms,
  clearVoiceKey,
  deleteVoiceWhisperModel,
  downloadVoiceWhisperModel,
  initializeVoiceSettings,
  refreshVoiceWhisperModels,
  removeVoiceVocabularyTerm,
  saveVoiceKey,
  setVoiceBusyProvider,
  setVoiceEngineValue,
  setVoiceInputDevices,
  setVoiceInputDeviceValue,
  setVoiceKeyConfigured,
  setVoiceLanguageValue,
  setVoiceOpenAiModelValue,
  setVoiceFalModelValue,
  setVoiceOsEngineAvailable,
  setVoiceProviderValue,
  setVoiceSettingsError,
  setVoiceSettingsSnapshot,
  setVoiceVocabularyValue,
  setVoiceWhisperBusyModel,
  setVoiceWhisperModelPending,
  setVoiceWhisperModels,
  setVoiceWhisperModelValue,
  setVoiceWorkspaceVocabularyMaxTermsValue,
} from '../voice-settings-slice';
import {
  selectVoiceEngine,
  selectVoiceInputDeviceId,
  selectVoiceLanguage,
  selectVoiceOpenAiModel,
  selectVoiceFalModel,
  selectVoiceOsEngineAvailable,
  selectVoiceProvider,
  selectVoiceVocabulary,
  selectVoiceWhisperModel,
  selectVoiceWhisperModelList,
  selectVoiceWhisperModels,
  selectVoiceWorkspaceVocabularyMaxTerms,
} from '../voice-settings-selectors';

const logger = createLogger('VoiceSettingsSaga');

/** How often `voice.whisperModels.list` is re-read while a model downloads. */
const WHISPER_DOWNLOAD_POLL_MS = 1_000;

/** Longest wait between list retries after failures during a download. */
const WHISPER_POLL_BACKOFF_MAX_MS = 8_000;

/** Consecutive failed list reads tolerated during a download before giving up. */
const WHISPER_POLL_MAX_FAILURES = 6;

type VocabularySnapshot = { previous: string[] | null };

function* hydrateVoiceEngineWorker(): SagaGenerator<void> {
  const available = yield* call(isOsTranscriptionAvailable);
  yield* put(setVoiceOsEngineAvailable(available));
  yield* put(setVoiceEngineValue(yield* call(loadVoiceEnginePreference)));
}

function* refreshVoiceInputDevicesWorker(): SagaGenerator<void> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return;
  try {
    const devices = yield* call([navigator.mediaDevices, navigator.mediaDevices.enumerateDevices]);
    yield* put(
      setVoiceInputDevices(
        devices
          .filter((device) => device.kind === 'audioinput' && device.deviceId !== '')
          .map((device) => ({ deviceId: device.deviceId, label: device.label })),
      ),
    );
  } catch (error) {
    logger.error('input device enumeration error', error);
  }
}

function* hydrateVoiceInputDeviceWorker(): SagaGenerator<void> {
  yield* put(setVoiceInputDeviceValue(yield* call(loadVoiceInputDevicePreference)));
  yield* call(refreshVoiceInputDevicesWorker);
}

function* initializeVoiceSettingsWorker(): SagaGenerator<void> {
  yield* all([call(hydrateVoiceEngineWorker), call(hydrateVoiceInputDeviceWorker)]);
  try {
    const snapshot = yield* call(loadVoiceSettings);
    yield* put(
      setVoiceSettingsSnapshot(
        snapshot.available,
        snapshot.provider,
        snapshot.keyConfigured,
        snapshot.vocabulary,
        snapshot.openaiModel,
        snapshot.language,
        snapshot.workspaceVocabularyMaxTerms,
        snapshot.falModel,
      ),
    );
  } catch (error) {
    yield* put(
      setVoiceSettingsSnapshot(
        false,
        'elevenlabs',
        { elevenlabs: false, openai: false },
        null,
        null,
        null,
        null,
      ),
    );
    yield* put(setVoiceSettingsError(m.settings_voice_loadFailed_error()));
    logger.error('initialize error', error);
  }
  yield* put(refreshVoiceWhisperModels());
}

/**
 * Read the local Whisper models, then keep re-reading about once a second
 * while any model is downloading (the daemon reports progress only through
 * `list`). `takeLatest` cancels a running poll when a new refresh starts, so
 * at most one loop runs. Without the capability the list is cleared and no
 * request is sent.
 */
function* refreshWhisperModelsWorker(): SagaGenerator<void> {
  let failures = 0;
  for (;;) {
    if (!(yield* selectLocalWhisperSupported.effect())) {
      if ((yield* selectVoiceWhisperModels.effect()) !== null) {
        yield* put(setVoiceWhisperModels(null));
      }
      return;
    }
    let result;
    try {
      result = yield* call(listWhisperModels);
      // A malformed reply must fail here, inside the guard: an error thrown
      // later escapes the worker and restarts the whole saga tree.
      if (!Array.isArray(result?.models)) {
        // i18n-ignore (log-only; the panel shows the localized load error)
        throw new Error('voice.whisperModels.list returned no models array');
      }
    } catch (error) {
      logger.error('whisper model list error', error);
      // A download still runs on the daemon: retry with a bounded backoff so
      // the stale "downloading" row does not outlive it.
      const known = yield* selectVoiceWhisperModelList.effect();
      failures += 1;
      if (
        failures < WHISPER_POLL_MAX_FAILURES &&
        known?.some((model) => model.state === 'downloading')
      ) {
        yield* delay(
          Math.min(WHISPER_DOWNLOAD_POLL_MS * 2 ** failures, WHISPER_POLL_BACKOFF_MAX_MS),
        );
        continue;
      }
      yield* put(setVoiceSettingsError(m.settings_voice_whisper_loadFailed_error()));
      return;
    }
    failures = 0;
    yield* put(setVoiceWhisperModels(result));
    if (!result.models.some((model) => model.state === 'downloading')) return;
    yield* delay(WHISPER_DOWNLOAD_POLL_MS);
  }
}

/** The capability arrives with the principal snapshot, possibly after the first read. */
function* followLocalWhisperCapability(): SagaGenerator<void> {
  const supported = yield* selectLocalWhisperSupported.effect();
  const loaded = (yield* selectVoiceWhisperModels.effect()) !== null;
  if (supported !== loaded) yield* put(refreshVoiceWhisperModels());
}

function* downloadWhisperModelWorker(
  action: ReturnType<typeof downloadVoiceWhisperModel>,
): SagaGenerator<void> {
  const [model] = action.payload;
  yield* put(setVoiceSettingsError(null));
  yield* put(setVoiceWhisperBusyModel(model));
  try {
    yield* call(downloadWhisperModel, model);
  } catch (error) {
    yield* put(setVoiceSettingsError(m.settings_voice_whisper_downloadFailed_error()));
    logger.error('whisper model download error', error);
  } finally {
    yield* put(setVoiceWhisperBusyModel(null));
  }
  yield* put(refreshVoiceWhisperModels());
}

function* deleteWhisperModelWorker(
  action: ReturnType<typeof deleteVoiceWhisperModel>,
): SagaGenerator<void> {
  const [model] = action.payload;
  yield* put(setVoiceSettingsError(null));
  yield* put(setVoiceWhisperBusyModel(model));
  try {
    yield* call(deleteWhisperModel, model);
  } catch (error) {
    yield* put(setVoiceSettingsError(m.settings_voice_whisper_deleteFailed_error()));
    logger.error('whisper model delete error', error);
  } finally {
    yield* put(setVoiceWhisperBusyModel(null));
  }
  yield* put(refreshVoiceWhisperModels());
}

function* changeVoiceWhisperModelWorker(
  action: ReturnType<typeof changeVoiceWhisperModel>,
): SagaGenerator<void> {
  const [model] = action.payload;
  const previous = yield* selectVoiceWhisperModel.effect();
  if (previous === null || model === previous) return;
  yield* put(setVoiceSettingsError(null));
  yield* put(setVoiceWhisperModelValue(model));
  // A list read that started before the write would carry the old selection.
  yield* put(setVoiceWhisperModelPending(true));
  try {
    yield* call(setVoiceWhisperModel, model);
  } catch (error) {
    yield* put(setVoiceWhisperModelValue(previous));
    yield* put(setVoiceSettingsError(m.settings_voice_modelSaveFailed_error()));
    logger.error('whisper model change error', error);
    return;
  } finally {
    yield* put(setVoiceWhisperModelPending(false));
  }
  yield* put(refreshVoiceWhisperModels());
}

function* requestOsSpeechAuthorizationWorker(): SagaGenerator<void> {
  try {
    const status = yield* call(requestOsSpeechAuthorization);
    if (status === 'denied' || status === 'restricted') {
      yield* put(setVoiceSettingsError(m.hardwareConsole_voice_osAuthDenied_error()));
    }
  } catch (error) {
    logger.error('speech authorization request error', error);
  }
}

function* changeVoiceEngineWorker(
  action: ReturnType<typeof changeVoiceEngine>,
): SagaGenerator<void> {
  const [engine] = action.payload;
  if (engine === (yield* selectVoiceEngine.effect())) return;
  if (engine === 'os' && !(yield* selectVoiceOsEngineAvailable.effect())) {
    yield* put(setVoiceSettingsError(m.settings_voice_osEngineUnavailable_error()));
    return;
  }
  yield* put(setVoiceSettingsError(null));
  yield* put(setVoiceEngineValue(engine));
  yield* call(saveVoiceEnginePreference, engine);
  if (engine === 'os') yield* call(requestOsSpeechAuthorizationWorker);
}

function* changeVoiceInputDeviceWorker(
  action: ReturnType<typeof changeVoiceInputDevice>,
): SagaGenerator<void> {
  const [deviceId] = action.payload;
  if (deviceId === (yield* selectVoiceInputDeviceId.effect())) return;
  yield* put(setVoiceInputDeviceValue(deviceId));
  yield* call(saveVoiceInputDevicePreference, deviceId);
}

function* changeVoiceProviderWorker(
  action: ReturnType<typeof changeVoiceProvider>,
): SagaGenerator<void> {
  const [provider] = action.payload;
  const previous = yield* selectVoiceProvider.effect();
  if (provider === previous) return;
  yield* put(setVoiceSettingsError(null));
  yield* put(setVoiceProviderValue(provider));
  try {
    yield* call(setVoiceProvider, provider);
  } catch (error) {
    yield* put(setVoiceProviderValue(previous));
    yield* put(setVoiceSettingsError(m.settings_voice_providerSaveFailed_error()));
    logger.error('provider change error', error);
  }
}

function* changeVoiceOpenAiModelWorker(
  action: ReturnType<typeof changeVoiceOpenAiModel>,
): SagaGenerator<void> {
  const [model] = action.payload;
  const previous = yield* selectVoiceOpenAiModel.effect();
  if (previous === null || model === previous) return;
  yield* put(setVoiceSettingsError(null));
  yield* put(setVoiceOpenAiModelValue(model));
  try {
    yield* call(setVoiceOpenAiModel, model);
  } catch (error) {
    yield* put(setVoiceOpenAiModelValue(previous));
    yield* put(setVoiceSettingsError(m.settings_voice_modelSaveFailed_error()));
    logger.error('openai model change error', error);
  }
}

function* changeVoiceFalModelWorker(
  action: ReturnType<typeof changeVoiceFalModel>,
): SagaGenerator<void> {
  const [model] = action.payload;
  const previous = yield* selectVoiceFalModel.effect();
  if (previous === undefined || model === previous) return;
  yield* put(setVoiceSettingsError(null));
  yield* put(setVoiceFalModelValue(model));
  try {
    yield* call(setVoiceFalModel, model);
  } catch (error) {
    yield* put(setVoiceFalModelValue(previous));
    yield* put(setVoiceSettingsError(m.settings_voice_modelSaveFailed_error()));
    logger.error('fal model change error', error);
  }
}

function* changeVoiceLanguageWorker(
  action: ReturnType<typeof changeVoiceLanguage>,
): SagaGenerator<void> {
  const [language] = action.payload;
  const previous = yield* selectVoiceLanguage.effect();
  if (previous === null || language === previous) return;
  yield* put(setVoiceSettingsError(null));
  yield* put(setVoiceLanguageValue(language));
  try {
    yield* call(setVoiceLanguage, language);
  } catch (error) {
    yield* put(setVoiceLanguageValue(previous));
    yield* put(setVoiceSettingsError(m.settings_voice_languageSaveFailed_error()));
    logger.error('language change error', error);
  }
}

function* saveVoiceKeyWorker(action: ReturnType<typeof saveVoiceKey>): SagaGenerator<void> {
  const [provider, apiKey] = action.payload;
  yield* put(setVoiceSettingsError(null));
  yield* put(setVoiceBusyProvider(provider));
  try {
    yield* call(saveVoiceApiKey, provider, apiKey);
    yield* put(setVoiceKeyConfigured(provider, true));
  } catch (error) {
    yield* put(setVoiceSettingsError(m.settings_voice_keySaveFailed_error()));
    logger.error('key save error', error);
  } finally {
    yield* put(setVoiceBusyProvider(null));
  }
}

function* clearVoiceKeyWorker(action: ReturnType<typeof clearVoiceKey>): SagaGenerator<void> {
  const [provider] = action.payload;
  yield* put(setVoiceSettingsError(null));
  yield* put(setVoiceBusyProvider(provider));
  try {
    yield* call(clearVoiceApiKey, provider);
    yield* put(setVoiceKeyConfigured(provider, false));
  } catch (error) {
    yield* put(setVoiceSettingsError(m.settings_voice_keyClearFailed_error()));
    logger.error('key clear error', error);
  } finally {
    yield* put(setVoiceBusyProvider(null));
  }
}

function createVoiceDeviceChangeChannel(): EventChannel<true> {
  return eventChannel<true>((emit) => {
    if (
      typeof navigator === 'undefined' ||
      typeof navigator.mediaDevices?.addEventListener !== 'function'
    ) {
      emit(END);
      return () => {};
    }
    const mediaDevices = navigator.mediaDevices;
    const handler = () => emit(true);
    mediaDevices.addEventListener('devicechange', handler);
    return () => mediaDevices.removeEventListener('devicechange', handler);
  }, buffers.sliding(1));
}

function* watchVoiceDeviceChanges(): SagaGenerator<void> {
  const deviceChanges = createVoiceDeviceChangeChannel();
  try {
    const watcher = yield* takeLatest(deviceChanges, refreshVoiceInputDevicesWorker);
    yield* join(watcher);
  } finally {
    deviceChanges.close();
  }
}

function* captureVocabularySnapshot(snapshot: VocabularySnapshot): SagaGenerator<void> {
  snapshot.previous = yield* selectVoiceVocabulary.effect();
}

function* persistVocabularyEdit(snapshot: VocabularySnapshot): SagaGenerator<void> {
  const previous = snapshot.previous;
  const next = yield* selectVoiceVocabulary.effect();
  snapshot.previous = next;
  if (previous === null || next === null || next === previous) return;
  yield* put(setVoiceSettingsError(null));
  try {
    yield* call(setVoiceVocabulary, next);
  } catch (error) {
    yield* put(setVoiceVocabularyValue(previous));
    yield* put(setVoiceSettingsError(m.settings_voice_vocabulary_saveFailed_error()));
    logger.error('vocabulary save error', error);
  }
}

function* persistWorkspaceVocabularyMaxTerms(
  action: ReturnType<typeof changeVoiceWorkspaceVocabularyMaxTerms>,
): SagaGenerator<void> {
  const [next] = action.payload;
  const previous = yield* selectVoiceWorkspaceVocabularyMaxTerms.effect();
  if (previous === null || next === previous) return;
  yield* put(setVoiceSettingsError(null));
  yield* put(setVoiceWorkspaceVocabularyMaxTermsValue(next));
  try {
    yield* call(setVoiceWorkspaceVocabularyMaxTerms, next);
    yield* call(resetWorkspaceVocabularyCache);
  } catch (error) {
    yield* put(setVoiceWorkspaceVocabularyMaxTermsValue(previous));
    yield* put(setVoiceSettingsError(m.settings_voice_workspaceVocabulary_saveFailed_error()));
    logger.error('workspace vocabulary max terms change error', error);
  }
}

/** Another host view of this app changed the engine or the microphone. */
function* followVoicePreferences(): SagaGenerator<void> {
  yield* fork(function* () {
    yield* followSharedPreference(onVoiceEnginePreferenceChange, setVoiceEngineValue);
  });
  yield* fork(function* () {
    yield* followSharedPreference(onVoiceInputDevicePreferenceChange, setVoiceInputDeviceValue);
  });
}

export function* voiceSettingsSaga(): SagaGenerator<void> {
  const vocabularySnapshot: VocabularySnapshot = {
    previous: yield* selectVoiceVocabulary.effect(),
  };
  yield* all([
    call(initializeVoiceSettingsWorker),
    takeEvery(initializeVoiceSettings, initializeVoiceSettingsWorker),
    takeEvery(changeVoiceProvider, changeVoiceProviderWorker),
    takeEvery(changeVoiceEngine, changeVoiceEngineWorker),
    takeEvery(changeVoiceInputDevice, changeVoiceInputDeviceWorker),
    takeEvery(changeVoiceOpenAiModel, changeVoiceOpenAiModelWorker),
    takeEvery(changeVoiceFalModel, changeVoiceFalModelWorker),
    takeEvery(changeVoiceLanguage, changeVoiceLanguageWorker),
    takeLatest(refreshVoiceWhisperModels, refreshWhisperModelsWorker),
    takeEvery(principalReceived, followLocalWhisperCapability),
    takeEvery(downloadVoiceWhisperModel, downloadWhisperModelWorker),
    takeEvery(deleteVoiceWhisperModel, deleteWhisperModelWorker),
    takeEvery(changeVoiceWhisperModel, changeVoiceWhisperModelWorker),
    takeEvery(saveVoiceKey, saveVoiceKeyWorker),
    takeEvery(clearVoiceKey, clearVoiceKeyWorker),
    takeEvery(
      [setVoiceSettingsSnapshot, setVoiceVocabularyValue],
      captureVocabularySnapshot,
      vocabularySnapshot,
    ),
    takeLatest(
      [addVoiceVocabularyTerm, removeVoiceVocabularyTerm],
      persistVocabularyEdit,
      vocabularySnapshot,
    ),
    takeLatest(changeVoiceWorkspaceVocabularyMaxTerms, persistWorkspaceVocabularyMaxTerms),
    call(watchVoiceDeviceChanges),
    call(followVoicePreferences),
  ]);
}
