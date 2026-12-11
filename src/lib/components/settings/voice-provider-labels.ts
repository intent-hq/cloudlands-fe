import { m } from '$shared/paraglide/messages.js';
import { formatNumber } from '$lib/i18n/format';
import type {
  VoiceFalModel,
  VoiceKeyProvider,
  VoiceWhisperModel,
  VoiceWhisperModelId,
} from '$features/voice/voice-settings-service';

// Provider, model and Whisper release names are brand or model names, not translated.
// i18n-ignore (brand names)
export const VOICE_KEY_PROVIDER_NAMES: Record<VoiceKeyProvider, string> = {
  elevenlabs: 'ElevenLabs',
  openai: 'OpenAI',
  fal: 'fal.ai',
};

// i18n-ignore (API key formats)
export const VOICE_KEY_PLACEHOLDERS: Record<VoiceKeyProvider, string> = {
  elevenlabs: 'sk_...',
  openai: 'sk-...',
  fal: '',
};

export const VOICE_FAL_MODEL_NAMES: Record<VoiceFalModel, string> = {
  'fal-ai/elevenlabs/speech-to-text/scribe-v2': 'ElevenLabs Scribe v2', // i18n-ignore (model name)
  'fal-ai/cohere-transcribe': 'Cohere Transcribe', // i18n-ignore (model name)
  'fal-ai/elevenlabs/speech-to-text': 'ElevenLabs Scribe v1', // i18n-ignore (model name)
  'fal-ai/speech-to-text': 'NVIDIA Canary',
  'fal-ai/speech-to-text/turbo': 'NVIDIA Canary Turbo',
  'fal-ai/wizper': 'Wizper (experimental)',
};

// i18n-ignore (model names)
const WHISPER_MODEL_NAMES: Record<VoiceWhisperModelId, string> = {
  tiny: 'Tiny',
  base: 'Base',
  'base.en': 'Base',
  small: 'Small',
  'small.en': 'Small',
  'large-v3-turbo-q5_0': 'Large v3 Turbo',
};

export function whisperModelName(model: Pick<VoiceWhisperModel, 'id' | 'englishOnly'>): string {
  const name = WHISPER_MODEL_NAMES[model.id] ?? model.id;
  return model.englishOnly ? m.settings_voice_whisper_englishModel({ name }) : name;
}

/** Download progress of a Whisper model as a percentage string. */
export function whisperDownloadProgress(model: VoiceWhisperModel): string {
  const ratio = model.sizeBytes > 0 ? model.downloadedBytes / model.sizeBytes : 0;
  return formatNumber(Math.min(1, Math.max(0, ratio)), {
    style: 'percent',
    maximumFractionDigits: 0,
  });
}
