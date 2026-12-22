/**
 * Settings "Test dictation" controller: records with the same VoiceRecorder,
 * selected microphone and level meter as real dictation, then transcribes with
 * the same engine routing (`transcribeWithSelectedEngine`). The transcript is
 * only reported back to the caller, never inserted into a composer or draft.
 *
 * One controller per mounted test area. `dispose()` (unmount, navigation)
 * releases the microphone and discards any late transcription result.
 */
import {
  classifyTranscriptionError,
  errorDetail,
  transcribeWithSelectedEngine,
  type TranscribeCallOptions,
  type TranscriptionErrorKind,
} from '$features/hardware-console/voice/transcription-service';
import { PTT_MIN_RECORDING_MS } from '$features/hardware-console/voice/ptt-controller';
import {
  VoiceRecorder,
  isVoiceRecordingSupported,
  type VoiceRecorderOptions,
  type VoiceRecordingResult,
} from '$features/hardware-console/voice/voice-recorder';
import { logDictationEvent, sanitizeDictationErrorDetail } from './dictation-diagnostics';

/** Waveform history length (one sample per level-meter tick). */
export const DICTATION_TEST_WAVEFORM_SAMPLES = 128;
/** Shorter than the PTT cap: a test clip only needs a sentence or two. */
const DICTATION_TEST_MAX_RECORDING_MS = 30_000;
/** No input above {@link SILENT_INPUT_LEVEL} for this long flags a silent microphone. */
const SILENT_INPUT_AFTER_MS = 1_500;
const SILENT_INPUT_LEVEL = 0.04;

export type DictationTestErrorKind =
  | 'unsupported'
  | 'mic-denied'
  | 'mic-missing'
  | 'mic-failed'
  | 'too-short'
  | TranscriptionErrorKind;

export type DictationTestState =
  | { phase: 'idle' }
  | { phase: 'starting' }
  | {
      phase: 'recording';
      startedAt: number;
      waveform: readonly number[];
      /** No sound reached the meter yet: wrong or muted microphone. */
      silent: boolean;
    }
  | { phase: 'transcribing'; requestId: string; recordedMs: number }
  | {
      phase: 'result';
      requestId: string;
      text: string;
      provider?: string;
      recordedMs: number;
      elapsedMs: number;
    }
  | { phase: 'empty'; requestId: string; provider?: string; recordedMs: number }
  | { phase: 'error'; kind: DictationTestErrorKind; detail?: string; requestId?: string };

export interface DictationTestDeps {
  /** Selected input device; read at start so a new selection applies to the next test. */
  deviceId: () => string | null;
  onState: (state: DictationTestState) => void;
  /** Calling surface; Assistant capture is not a settings diagnostic test. */
  source?: 'settings-test' | 'assistant';
  transcribe?: typeof transcribeWithSelectedEngine;
  createRecorder?: (
    options: VoiceRecorderOptions,
  ) => Pick<VoiceRecorder, 'start' | 'stop' | 'cancel' | 'requestId'>;
  isSupported?: () => boolean;
  now?: () => number;
}

function micErrorKind(error: unknown): DictationTestErrorKind {
  const name = (error as { name?: unknown })?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'mic-denied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'mic-missing';
  return 'mic-failed';
}

/** Overall loudness of one meter sample (0–1). */
function sampleLevel(levels: readonly number[]): number {
  let peak = 0;
  for (const level of levels) if (Number.isFinite(level) && level > peak) peak = level;
  return Math.min(1, peak);
}

export function createDictationTest(deps: DictationTestDeps) {
  const transcribe = deps.transcribe ?? transcribeWithSelectedEngine;
  const now = deps.now ?? Date.now;
  const createRecorder =
    deps.createRecorder ?? ((options: VoiceRecorderOptions) => new VoiceRecorder(options));
  let state: DictationTestState = { phase: 'idle' };
  let recorder: ReturnType<typeof createRecorder> | null = null;
  /** Bumped by cancel/dispose/start; stale callbacks compare against it. */
  let generation = 0;
  let disposed = false;

  function set(next: DictationTestState) {
    state = next;
    if (!disposed) deps.onState(next);
  }

  async function finish(
    attempt: number,
    result: VoiceRecordingResult,
    requestId: string,
    engine: TranscribeCallOptions['engine'],
  ) {
    if (attempt !== generation) return;
    recorder = null;
    if (result.durationMs < PTT_MIN_RECORDING_MS) {
      logDictationEvent('capture.discarded', {
        requestId,
        source: deps.source ?? 'settings-test',
        reason: 'too-short',
        durationMs: result.durationMs,
      });
      set({ phase: 'error', kind: 'too-short', requestId });
      return;
    }
    set({ phase: 'transcribing', requestId, recordedMs: result.durationMs });
    const startedAt = now();
    try {
      const transcript = await transcribe(result.blob, result.mimeType, undefined, undefined, {
        requestId,
        attempt: 1,
        engine,
      });
      if (attempt !== generation) return;
      const text = typeof transcript.text === 'string' ? transcript.text.trim() : '';
      set(
        text.length === 0
          ? {
              phase: 'empty',
              requestId,
              provider: transcript.provider,
              recordedMs: result.durationMs,
            }
          : {
              phase: 'result',
              requestId,
              text,
              provider: transcript.provider,
              recordedMs: result.durationMs,
              elapsedMs: now() - startedAt,
            },
      );
    } catch (error) {
      if (attempt !== generation) return;
      const detail = errorDetail(error);
      set({
        phase: 'error',
        kind: classifyTranscriptionError(error),
        detail: detail === undefined ? undefined : sanitizeDictationErrorDetail(detail),
        requestId,
      });
    }
  }

  /** Record and transcribe; `engine` tests one provider instead of the selected one. */
  function start(engine?: TranscribeCallOptions['engine']) {
    if (
      disposed ||
      state.phase === 'starting' ||
      state.phase === 'recording' ||
      state.phase === 'transcribing'
    )
      return;
    if (!(deps.isSupported ?? isVoiceRecordingSupported)()) {
      set({ phase: 'error', kind: 'unsupported' });
      return;
    }
    const attempt = ++generation;
    let waveform: number[] = [];
    let peak = 0;
    let startedAt = 0;
    const next = createRecorder({
      deviceId: deps.deviceId(),
      source: deps.source ?? 'settings-test',
      maxDurationMs: DICTATION_TEST_MAX_RECORDING_MS,
      onLevels: (levels) => {
        if (attempt !== generation || state.phase !== 'recording') return;
        const level = sampleLevel(levels);
        peak = Math.max(peak, level);
        waveform = [...waveform, level].slice(-DICTATION_TEST_WAVEFORM_SAMPLES);
        set({
          phase: 'recording',
          startedAt,
          waveform,
          silent: peak < SILENT_INPUT_LEVEL && now() - startedAt >= SILENT_INPUT_AFTER_MS,
        });
      },
      onFinished: (result) => void finish(attempt, result, next.requestId, engine),
      onError: (error) => {
        if (attempt !== generation) return;
        recorder = null;
        const detail = (error as { message?: unknown })?.message;
        set({
          phase: 'error',
          kind: micErrorKind(error),
          detail: typeof detail === 'string' ? sanitizeDictationErrorDetail(detail) : undefined,
          requestId: next.requestId,
        });
      },
    });
    recorder = next;
    set({ phase: 'starting' });
    next.start().then(
      (outcome) => {
        if (attempt !== generation || outcome !== 'recording') return;
        startedAt = now();
        set({ phase: 'recording', startedAt, waveform, silent: false });
      },
      () => {
        if (attempt !== generation) return;
        recorder = null;
        set({ phase: 'error', kind: 'mic-failed', requestId: next.requestId });
      },
    );
  }

  /** Finish recording and transcribe what was captured. */
  function stop() {
    if (state.phase !== 'recording' && state.phase !== 'starting') return;
    if (state.phase === 'starting') {
      cancel();
      return;
    }
    recorder?.stop();
  }

  /** Discard the recording or abandon the transcription in flight. */
  function cancel() {
    generation += 1;
    const live = recorder;
    recorder = null;
    live?.cancel();
    if (state.phase === 'transcribing') {
      logDictationEvent('transcribe.cancelled', {
        requestId: state.requestId,
        source: deps.source ?? 'settings-test',
        outcome: 'user-cancelled',
      });
    }
    set({ phase: 'idle' });
  }

  /** Release the microphone and ignore late results (unmount, navigation). */
  function dispose() {
    disposed = true;
    if (state.phase !== 'idle') cancel();
  }

  return {
    start,
    stop,
    cancel,
    dispose,
    get state() {
      return state;
    },
  };
}
