/**
 * Effective transcription engine resolution — the single source of truth
 * for "which engine will actually transcribe right now", shared by every
 * dictation trigger (hardware push-to-talk, composer mic button) and the
 * transcription routing itself.
 *
 * The selected engine (voice-settings slice) is a *preference*; this
 * resolves it against configuration reality:
 *
 * - `os` selected → `os`. The explicit choice is always honored — never a
 *   silent fallback to the cloud path — so an unavailable OS engine fails
 *   clearly at transcribe time (os-transcription-service's error toasts).
 * - `daemon` selected with the provider configured → `daemon`. A cloud
 *   provider is configured when its API key is stored; local Whisper when
 *   the selected model is downloaded (`ready`).
 * - `daemon` selected, not configured, OS engine available → `os` (graceful
 *   fallback: dictation keeps working locally instead of failing).
 * - `daemon` selected, not configured, no OS engine → `unavailable` (triggers
 *   gate the gesture and surface an actionable setup hint).
 *
 * `unavailable` therefore only exists on hosts with no OS dictation at all:
 * Windows/Linux, or a mac whose speech helper is missing (the
 * `osEngineAvailable` probe is macOS + helper presence — voice-local.ipc.ts).
 * A mac with the helper resolves to `os` even before speech authorization
 * has been granted: the OS path is attempted so the permission prompt can
 * fire, and a denial surfaces at transcribe time as an actionable failure
 * toast — never a blocked entry point.
 *
 * While the initial daemon read is still loading, `daemon` resolves to
 * `daemon` (key presence unknown — never gate a press on unsettled state).
 * The same holds for Whisper before its model list has loaded.
 *
 * Dependency-light utility per src/lib AGENTS.md — no stores or services.
 */

import type {
  VoiceKeyConfiguration,
  VoiceProvider,
  VoiceWhisperModel,
  VoiceWhisperModelId,
} from './voice-settings-service';
import type { VoiceEngine } from './voice-engine-preference';
import { getItem, type Collection } from '@themislib/themis/utils/collections/collection-utils';

/** What a dictation trigger will actually use: an engine, or nothing. */
export type EffectiveVoiceEngine = VoiceEngine | 'unavailable';

/** The slice of voice-settings state the resolution reads (structurally
 *  satisfied by `VoiceSettingsSliceState`). */
export interface EffectiveVoiceEngineInputs {
  /** True until the initial daemon read settles. */
  isLoading: boolean;
  engine: VoiceEngine;
  osEngineAvailable: boolean;
  provider: VoiceProvider;
  keyConfigured: VoiceKeyConfiguration;
  /** `voice.whisperModels.list` rows; absent/`null` until loaded (or without the capability). */
  whisperModels?: Collection<VoiceWhisperModel, 'id'> | null;
  /** The `voice.whisper.model` selection; absent/`null` until loaded. */
  whisperModel?: VoiceWhisperModelId | null;
}

/**
 * Whether the selected provider can transcribe now: a stored key for a cloud
 * provider, the selected model downloaded for local Whisper. `null` while
 * the Whisper model list is unknown.
 */
function isVoiceProviderConfigured(
  inputs: Pick<
    EffectiveVoiceEngineInputs,
    'provider' | 'keyConfigured' | 'whisperModels' | 'whisperModel'
  >,
): boolean | null {
  if (inputs.provider !== 'whisper') return inputs.keyConfigured[inputs.provider] === true;
  if (!inputs.whisperModels || !inputs.whisperModel) return null;
  return getItem(inputs.whisperModels, inputs.whisperModel)?.state === 'ready';
}

/** Resolve the engine preference against configuration reality. */
export function resolveEffectiveVoiceEngine(
  inputs: EffectiveVoiceEngineInputs,
): EffectiveVoiceEngine {
  // An OS selection only counts while the OS engine can run; otherwise the
  // daemon provider (or nothing) applies, so dictation never fails every time.
  if (inputs.engine === 'os' && inputs.osEngineAvailable) return 'os';
  if (inputs.isLoading) return 'daemon';
  if (isVoiceProviderConfigured(inputs) !== false) return 'daemon';
  return inputs.osEngineAvailable ? 'os' : 'unavailable';
}
