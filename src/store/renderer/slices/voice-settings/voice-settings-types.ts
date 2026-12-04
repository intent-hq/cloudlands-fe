import type {
  VoiceFalModel,
  VoiceKeyConfiguration,
  VoiceKeyProvider,
  VoiceOpenAiModel,
  VoiceProvider,
  VoiceWhisperModel,
  VoiceWhisperModelId,
} from '$features/voice/voice-settings-service';
import type { Collection } from '@themislib/themis/utils/collections/collection-utils';
import type { VoiceEngine } from '$features/voice/voice-engine-preference';

/** Serializable projection of an audio-input MediaDeviceInfo. */
export interface VoiceInputDevice {
  deviceId: string;
  /** Empty until the user grants microphone permission (Web API behavior). */
  label: string;
}

export interface VoiceSettingsSliceState {
  /** True until the initial daemon read settles. */
  isLoading: boolean;
  /** Whether the connected daemon exposes the voice settings catalog. */
  available: boolean;
  /** Selected transcription engine: daemon cloud providers or local OS dictation. */
  engine: VoiceEngine;
  /** Whether the local OS dictation engine can run on this host (macOS + helper). */
  osEngineAvailable: boolean;
  /** Selected transcription provider (daemon default when unset). */
  provider: VoiceProvider;
  /** Presence of a stored API key per provider (redacted placeholder ⇒ configured). */
  keyConfigured: VoiceKeyConfiguration;
  /**
   * Local Whisper models (`voice.whisperModels.list`); `null` until loaded and
   * on daemons without `server.capabilities.localWhisper`.
   */
  whisperModels: Collection<VoiceWhisperModel, 'id'> | null;
  /** Selected local Whisper model (`voice.whisper.model`); `null` until loaded. */
  whisperModel: VoiceWhisperModelId | null;
  /** A `voice.whisper.model` write is in flight; list reads keep the local selection. */
  whisperModelPending: boolean;
  /** Model with an in-flight download/delete request, if any. */
  whisperBusyModel: VoiceWhisperModelId | null;
  /** Vocabulary terms biased into every transcription; `null` when the daemon predates the setting. */
  vocabulary: string[] | null;
  /** OpenAI transcription model; `null` when the daemon's catalog lacks the setting. */
  openaiModel: VoiceOpenAiModel | null;
  falModel?: VoiceFalModel;
  /** Language hint (ISO-639-1; `""` = auto-detect); `null` when the daemon's catalog lacks the setting. */
  language: string | null;
  /** Cap on the auto-derived workspace vocabulary (0..=100, `0` = off); `null` when the daemon's catalog lacks the setting. */
  workspaceVocabularyMaxTerms: number | null;
  /** Selected microphone device id; `null` = system default. */
  inputDeviceId: string | null;
  /** Enumerated audio-input devices (refreshed on `devicechange`). */
  inputDevices: VoiceInputDevice[];
  /** Provider with an in-flight key write/clear, if any. */
  busyProvider: VoiceKeyProvider | null;
  /** Localized error surfaced by the last failed operation. */
  error: string | null;
}
