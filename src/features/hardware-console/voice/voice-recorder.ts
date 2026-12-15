/**
 * Push-to-talk microphone recorder: getUserMedia + MediaRecorder
 * (webm/opus) with a hard max-duration auto-stop. Handles the
 * keyup-before-media-ready race: a stop/cancel requested while the
 * microphone is still being acquired discards the session (nothing was
 * captured yet). Single-use — one instance per recording.
 *
 * Pure web code — no Electron imports, no store imports.
 */

import {
  createDictationRequestId,
  describeDictationError,
  logDictationEvent,
  type DictationSource,
} from '$features/voice/dictation-diagnostics';
import { startInputLevelMeter } from './input-level-meter';

/** Hard recording cap: the recorder auto-stops after this long. */
export const PTT_MAX_RECORDING_MS = 120_000;

/** Waveform peak at or below this is digital silence (about -80 dBFS): no audio reaches us. */
export const SILENT_INPUT_PEAK = 1e-4;

/** How long a recording may receive only digital silence before it is flagged. */
export const SILENT_INPUT_WARN_MS = 2_000;

/** Preferred container/codec, most-specific first. */
const PTT_PREFERRED_MIME_TYPES = ['audio/webm;codecs=opus', 'audio/webm'] as const;

export interface VoiceRecordingResult {
  blob: Blob;
  durationMs: number;
  mimeType: string;
  /** Correlates this recording's capture, upload, daemon and insertion log lines. */
  requestId?: string;
}

export interface VoiceRecorderCallbacks {
  /** Recording finished (release or auto-stop) with the captured audio. */
  onFinished(result: VoiceRecordingResult): void;
  /** Microphone acquisition or recording failed. */
  onError(error: unknown): void;
}

export interface VoiceRecorderOptions extends VoiceRecorderCallbacks {
  /** Hard cap; the recorder stops itself when reached. Defaults to {@link PTT_MAX_RECORDING_MS}. */
  maxDurationMs?: number;
  /** Clock, injectable for tests. Defaults to Date.now. */
  now?: () => number;
  /**
   * Preferred audio-input device id; `null`/undefined captures from the
   * system default. Applied as an `ideal` constraint so a missing/unplugged
   * device degrades to the default instead of failing the recording.
   */
  deviceId?: string | null;
  /** Live microphone bar levels (0–1, low → high frequency) while recording. */
  onLevels?: (levels: number[]) => void;
  /** Surface that started the recording, for diagnostics. */
  source?: DictationSource;
  /**
   * The input went silent (`true`: only digital silence for
   * {@link SILENT_INPUT_WARN_MS}) or recovered (`false`). Needs Web Audio;
   * without it the recorder never reports silence.
   */
  onSilentInput?: (silent: boolean) => void;
}

export type VoiceRecorderState = 'idle' | 'starting' | 'recording' | 'stopped';

/**
 * How `start()` settled: `recording` = capture is live, `discarded` =
 * stop/cancel won the race against the mic acquisition (no callbacks
 * fired), `error` = acquisition failed (`onError` fired).
 */
export type VoiceRecorderStartOutcome = 'recording' | 'discarded' | 'error';

/** Whether this environment can record (mic access + MediaRecorder). */
export function isVoiceRecordingSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    typeof MediaRecorder !== 'undefined'
  );
}

/**
 * getUserMedia constraints for the recorder: an `ideal` device constraint
 * when a device is selected (graceful fallback to the default when the
 * device is gone), plain `audio: true` otherwise.
 */
export function buildRecorderConstraints(deviceId?: string | null): MediaStreamConstraints {
  return deviceId ? { audio: { deviceId: { ideal: deviceId } } } : { audio: true };
}

/** The most specific supported mime type, or undefined for the browser default. */
export function pickRecorderMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return undefined;
  }
  return PTT_PREFERRED_MIME_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
}

export class VoiceRecorder {
  private readonly maxDurationMs: number;
  private readonly now: () => number;
  private readonly callbacks: VoiceRecorderCallbacks;
  private readonly deviceId: string | null;
  private readonly onLevels: ((levels: number[]) => void) | undefined;
  private readonly onSilentInput: ((silent: boolean) => void) | undefined;
  private lastSignalAt = 0;
  private silentInput = false;
  private stopMeter: (() => void) | null = null;
  private readonly source: DictationSource | undefined;
  /** Log correlation ID, fixed for the recorder's single session. */
  readonly requestId = createDictationRequestId();

  private currentState: VoiceRecorderState = 'idle';
  private recorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private chunks: BlobPart[] = [];
  private startedAt = 0;
  private maxTimer: ReturnType<typeof setTimeout> | null = null;
  /** stop()/cancel() arrived while the mic was still being acquired. */
  private discardRequested = false;
  /** cancel(): the onstop handler drops the audio instead of finishing. */
  private cancelRequested = false;

  constructor(options: VoiceRecorderOptions) {
    this.maxDurationMs = options.maxDurationMs ?? PTT_MAX_RECORDING_MS;
    this.now = options.now ?? Date.now;
    this.callbacks = { onFinished: options.onFinished, onError: options.onError };
    this.deviceId = options.deviceId ?? null;
    this.onLevels = options.onLevels;
    this.onSilentInput = options.onSilentInput;
    this.source = options.source;
  }

  get state(): VoiceRecorderState {
    return this.currentState;
  }

  async start(): Promise<VoiceRecorderStartOutcome> {
    if (this.currentState !== 'idle') return 'discarded';
    this.currentState = 'starting';
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(buildRecorderConstraints(this.deviceId));
    } catch (error) {
      const discarded = this.discardRequested;
      this.currentState = 'stopped';
      if (discarded) {
        this.logDiscarded('stopped-before-capture');
      } else {
        logDictationEvent('capture.failed', {
          requestId: this.requestId,
          source: this.source,
          stage: 'microphone',
          deviceSelected: this.deviceId !== null,
          ...describeDictationError(error),
        });
        this.callbacks.onError(error);
      }
      return discarded ? 'discarded' : 'error';
    }
    if (this.discardRequested) {
      for (const track of stream.getTracks()) track.stop();
      this.currentState = 'stopped';
      this.logDiscarded('stopped-before-capture');
      return 'discarded';
    }
    this.stream = stream;
    const mimeType = pickRecorderMimeType();
    let recorder: MediaRecorder;
    try {
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      this.recorder = recorder;
      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) this.chunks.push(event.data);
      };
      recorder.onstop = () => this.handleRecorderStop();
      recorder.onerror = (event) => this.handleRecorderError(event);
      recorder.start();
    } catch (error) {
      // The microphone is already open: release it before reporting.
      this.teardown();
      logDictationEvent('capture.failed', {
        requestId: this.requestId,
        source: this.source,
        stage: 'recorder-start',
        ...describeDictationError(error),
      });
      this.callbacks.onError(error);
      return 'error';
    }
    this.startedAt = this.now();
    this.currentState = 'recording';
    this.maxTimer = setTimeout(() => this.stop(), this.maxDurationMs);
    this.lastSignalAt = this.startedAt;
    if (this.onLevels || this.onSilentInput) {
      this.stopMeter = startInputLevelMeter(
        stream,
        (levels) => this.onLevels?.(levels),
        this.onSilentInput ? (peak) => this.handlePeak(peak) : undefined,
      );
    }
    logDictationEvent('capture.started', {
      requestId: this.requestId,
      source: this.source,
      mimeType: recorder.mimeType || mimeType || 'default',
      deviceSelected: this.deviceId !== null,
      deviceMatched: this.deviceMatches(stream),
    });
    return 'recording';
  }

  /** Keyup: finish the recording and deliver the captured audio. */
  stop(): void {
    if (this.currentState === 'starting') {
      this.discardRequested = true;
      return;
    }
    if (this.currentState !== 'recording') return;
    this.recorder?.stop();
  }

  /** Discard: stop capture, deliver nothing (device disconnect mid-hold). */
  cancel(): void {
    if (this.currentState === 'starting') {
      this.discardRequested = true;
      return;
    }
    if (this.currentState !== 'recording') return;
    this.cancelRequested = true;
    this.recorder?.stop();
  }

  private handlePeak(peak: number): void {
    const now = this.now();
    if (peak > SILENT_INPUT_PEAK) {
      this.lastSignalAt = now;
      if (this.silentInput) {
        this.silentInput = false;
        this.onSilentInput?.(false);
      }
      return;
    }
    if (!this.silentInput && now - this.lastSignalAt >= SILENT_INPUT_WARN_MS) {
      this.silentInput = true;
      logDictationEvent('capture.silent', {
        requestId: this.requestId,
        source: this.source,
        deviceSelected: this.deviceId !== null,
        silentMs: now - this.lastSignalAt,
      });
      this.onSilentInput?.(true);
    }
  }

  private handleRecorderStop(): void {
    const durationMs = this.now() - this.startedAt;
    const mimeType = this.recorder?.mimeType || 'audio/webm';
    const chunks = this.chunks;
    const cancelled = this.cancelRequested;
    this.teardown();
    if (cancelled) {
      this.logDiscarded('cancelled', durationMs);
      return;
    }
    const blob = new Blob(chunks, { type: mimeType });
    logDictationEvent('capture.finished', {
      requestId: this.requestId,
      source: this.source,
      durationMs,
      mimeType,
      bytes: blob.size,
      chunks: chunks.length,
    });
    this.callbacks.onFinished({ blob, durationMs, mimeType, requestId: this.requestId });
  }

  private handleRecorderError(event: unknown): void {
    const error = (event as { error?: unknown })?.error ?? event;
    const durationMs = this.now() - this.startedAt;
    const mimeType = this.recorder?.mimeType || 'audio/webm';
    const chunks = this.chunks;
    const cancelled = this.cancelRequested;
    this.teardown();
    logDictationEvent('capture.failed', {
      requestId: this.requestId,
      source: this.source,
      stage: 'recorder',
      salvagedChunks: cancelled ? 0 : chunks.length,
      ...describeDictationError(error),
    });
    // Keep what was captured before the failure: a long dictation that dies
    // near the end should still reach transcription.
    if (!cancelled && chunks.length > 0) {
      const blob = new Blob(chunks, { type: mimeType });
      this.callbacks.onFinished({ blob, durationMs, mimeType, requestId: this.requestId });
      return;
    }
    this.callbacks.onError(error);
  }

  private logDiscarded(reason: string, durationMs?: number): void {
    logDictationEvent('capture.discarded', {
      requestId: this.requestId,
      source: this.source,
      reason,
      durationMs,
    });
  }

  /** Whether the live track is the selected device (null when none was selected or unknown). */
  private deviceMatches(stream: MediaStream): boolean | null {
    if (this.deviceId === null) return null;
    const settings = stream.getAudioTracks?.()[0]?.getSettings?.();
    return typeof settings?.deviceId === 'string' ? settings.deviceId === this.deviceId : null;
  }

  private teardown(): void {
    if (this.maxTimer !== null) clearTimeout(this.maxTimer);
    this.maxTimer = null;
    this.stopMeter?.();
    this.stopMeter = null;
    if (this.recorder) {
      this.recorder.ondataavailable = null;
      this.recorder.onstop = null;
      this.recorder.onerror = null;
    }
    this.recorder = null;
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = null;
    this.chunks = [];
    this.currentState = 'stopped';
  }
}
