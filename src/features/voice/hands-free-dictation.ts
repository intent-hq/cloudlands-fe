/**
 * Hands-free dictation for the Assistant panel. One microphone stream stays
 * open; each pause in speech ends a segment, which is transcribed while the
 * next segment is already being recorded. Segments are transcribed in order.
 * Silence, noise and a failed segment do not end it: only `stop`, `cancel`, a
 * spoken "send" or a broken microphone or engine do.
 */
import {
  transcribeWithSelectedEngine,
  type TranscribeCallOptions,
} from '$features/hardware-console/voice/transcription-service';
import { startInputLevelMeter } from '$features/hardware-console/voice/input-level-meter';
import {
  buildRecorderConstraints,
  isVoiceRecordingSupported,
  pickRecorderMimeType,
} from '$features/hardware-console/voice/voice-recorder';
import {
  createDictationRequestId,
  describeDictationError,
  logDictationEvent,
} from './dictation-diagnostics';
import { DICTATION_TEST_WAVEFORM_SAMPLES } from './dictation-test';
import { createSpeechPauseDetector } from './speech-pause-detector';
import { parseVoiceCommand, type VoiceCommandPhrases } from './spoken-phrases';

/** Quiet time that ends a segment. */
const PAUSE_MS = 1_500;
/** Length of the one segment that is recorded when the input has no level meter. */
const UNMETERED_MS = 30_000;
/** After this long, the next short gap ends the segment. */
const LONG_SEGMENT_MS = 40_000;
const SHORT_GAP_MS = 400;
const MAX_SEGMENT_MS = 55_000;
const TRANSCRIBE_ATTEMPTS = 2;
/** This many failed segments in a row mean that the engine does not work. */
const MAX_FAILED_SEGMENTS = 2;

const LOG_SOURCE = 'assistant';

export type HandsFreeState =
  | { phase: 'idle' }
  | { phase: 'starting' }
  | {
      phase: 'listening';
      startedAt: number;
      waveform: readonly number[];
      /** Words that are not in the text yet: being spoken or transcribed. */
      speaking: boolean;
      transcribing: boolean;
      /** Some words could not be transcribed, so a spoken "send" does not act. */
      incomplete: boolean;
    }
  /** The microphone is off; the last words are on their way. */
  | { phase: 'transcribing' }
  /** Listening ended without any words. */
  | { phase: 'empty' }
  | { phase: 'error' };

export interface HandsFreeDictationOptions {
  /** Selected input device, read at start. */
  deviceId: () => string | null;
  phrases: () => VoiceCommandPhrases;
  /** The request so far, typed text included. */
  text: () => string;
  onState: (state: HandsFreeState) => void;
  onText: (text: string) => void;
  /** "send" arrives with the microphone off; after "cancel" listening goes on. */
  onCommand: (command: 'send' | 'cancel') => void;
}

interface Segment {
  recorder: MediaRecorder;
  requestId: string;
  startedAt: number;
  afterPause: boolean;
  audio: Promise<Blob>;
}

interface QueuedSegment {
  audio: Promise<Blob>;
  requestId: string;
  /** A pause came before and after it, so it can hold a command. */
  separate: boolean;
  /** A pause ended it, and a short one came before its last short phrase. */
  lastPhraseApart: boolean;
}

export function createHandsFreeDictation(options: HandsFreeDictationOptions) {
  const detector = createSpeechPauseDetector();
  let phase: HandsFreeState['phase'] = 'idle';
  /** Bumped by start and cancel; older callbacks compare against it. */
  let generation = 0;
  let stream: MediaStream | null = null;
  let stopMeter: (() => void) | null = null;
  let meterCheck: ReturnType<typeof setTimeout> | null = null;
  let metered = false;
  let segment: Segment | null = null;
  let queue: QueuedSegment[] = [];
  let draining = false;
  let waveform: number[] = [];
  let startedAt = 0;
  let anyWords = false;
  let failed = false;
  let incomplete = false;
  let failedSegments = 0;
  /** A "send" that more speech followed; that speech decides what it was. */
  let heldSend: string | null = null;

  function publish(next: HandsFreeState['phase'] = phase) {
    phase = next;
    if (next !== 'listening') return options.onState({ phase: next });
    options.onState({
      phase: next,
      startedAt,
      waveform,
      speaking: detector.lastSpeechAt !== null,
      transcribing: queue.length > 0,
      incomplete,
    });
  }

  function recordSegment(source: MediaStream, afterPause: boolean): Segment {
    const mimeType = pickRecorderMimeType();
    const recorder = new MediaRecorder(source, mimeType ? { mimeType } : undefined);
    const chunks: Blob[] = [];
    const requestId = createDictationRequestId();
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    const audio = new Promise<Blob>((resolve) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: recorder.mimeType }));
    });
    const attempt = generation;
    recorder.onerror = (event) => {
      if (attempt === generation) fail('recorder', event);
    };
    recorder.start();
    return { recorder, requestId, startedAt: Date.now(), afterPause, audio };
  }

  /** End the current segment; `keepListening` starts the next one first, so no sound is lost. */
  function cutSegment(byPause: boolean, keepListening: boolean) {
    const ended = segment;
    if (!ended) return;
    const now = Date.now();
    const hasSpeech = !metered || detector.lastSpeechAt !== null;
    const lastPhraseApart = byPause && detector.endsWithShortPhrase();
    segment = keepListening && stream ? recordSegment(stream, byPause) : null;
    detector.startSegment(now);
    if (ended.recorder.state !== 'inactive') ended.recorder.stop();
    if (!hasSpeech) {
      logDictationEvent('capture.discarded', {
        requestId: ended.requestId,
        source: LOG_SOURCE,
        reason: 'no-speech',
        durationMs: now - ended.startedAt,
      });
      return;
    }
    logDictationEvent('capture.finished', {
      requestId: ended.requestId,
      source: LOG_SOURCE,
      durationMs: now - ended.startedAt,
    });
    queue.push({
      audio: ended.audio,
      requestId: ended.requestId,
      separate: byPause && ended.afterPause,
      lastPhraseApart,
    });
    void drain(generation);
  }

  function releaseMicrophone() {
    if (meterCheck !== null) clearTimeout(meterCheck);
    meterCheck = null;
    stopMeter?.();
    stopMeter = null;
    for (const track of stream?.getTracks() ?? []) {
      track.onended = null;
      track.stop();
    }
    stream = null;
  }

  /** Close the microphone; words already spoken still arrive, but no command acts any more. */
  function finish() {
    cutSegment(false, false);
    releaseMicrophone();
    settle();
  }

  function settle() {
    if (stream) return publish();
    if (queue.length > 0) return publish('transcribing');
    releaseHeld();
    publish(failed ? 'error' : anyWords ? 'idle' : 'empty');
  }

  function fail(stage: string, error: unknown) {
    logDictationEvent('capture.failed', {
      requestId: segment?.requestId,
      source: LOG_SOURCE,
      stage,
      ...describeDictationError(error),
    });
    failed = true;
    finish();
  }

  function releaseHeld() {
    if (heldSend) options.onText(heldSend);
    heldSend = null;
  }

  function receive(spoken: string, { separate, lastPhraseApart }: QueuedSegment) {
    const listening = stream !== null && !failed;
    if (spoken) {
      releaseHeld();
      anyWords = true;
      const parsed =
        (separate || lastPhraseApart) && listening
          ? parseVoiceCommand(spoken, options.text(), options.phrases(), lastPhraseApart)
          : { command: null, text: spoken };
      if (parsed.command === 'cancel') {
        incomplete = false;
        options.onCommand('cancel');
        return;
      }
      if (parsed.text) options.onText(parsed.text);
      if (parsed.command === 'send' && options.text().trim() && !incomplete)
        heldSend = spoken.slice(parsed.text.length).trim();
    }
    // Words that follow "send" change its meaning: wait for them.
    if (heldSend && listening && queue.length === 0 && detector.lastSpeechAt === null) {
      cancel();
      options.onCommand('send');
    }
  }

  async function transcribe(segment: QueuedSegment, attempt: number): Promise<string> {
    const audio = await segment.audio;
    for (let count = 1; ; count += 1) {
      if (attempt !== generation) return '';
      const call: TranscribeCallOptions = { requestId: segment.requestId, attempt: count };
      try {
        const { text } = await transcribeWithSelectedEngine(
          audio,
          audio.type,
          undefined,
          undefined,
          call,
        );
        return typeof text === 'string' ? text.trim() : '';
      } catch (error) {
        if (count >= TRANSCRIBE_ATTEMPTS) throw error;
      }
    }
  }

  async function drain(attempt: number) {
    if (draining) return;
    draining = true;
    publish();
    while (attempt === generation && queue.length > 0) {
      const next = queue[0];
      let spoken = '';
      try {
        spoken = await transcribe(next, attempt);
        failedSegments = 0;
      } catch {
        // The engine logged the reason. Text with a missing part must not send itself.
        if (attempt !== generation) return;
        incomplete = true;
        failedSegments += 1;
      }
      if (attempt !== generation) return;
      queue.shift();
      receive(spoken, next);
      if (attempt !== generation) return;
      if (failedSegments >= MAX_FAILED_SEGMENTS || (failedSegments && !stream)) failed = true;
      if (failed && stream) {
        cutSegment(false, false);
        releaseMicrophone();
      }
      publish();
    }
    draining = false;
    settle();
  }

  function onLevels(levels: readonly number[]) {
    const now = Date.now();
    metered = true;
    const level = Math.min(1, Math.max(0, ...levels.filter(Number.isFinite)));
    waveform = [...waveform, level].slice(-DICTATION_TEST_WAVEFORM_SAMPLES);
    detector.push(level, now);
    if (!segment) return;
    const quietMs = detector.quietMs(now);
    const segmentMs = now - segment.startedAt;
    // The gap that ended a long segment went on to be a real pause.
    if (detector.lastSpeechAt === null && segmentMs >= PAUSE_MS) segment.afterPause = true;
    if (quietMs >= PAUSE_MS) cutSegment(true, true);
    else if (
      segmentMs >= MAX_SEGMENT_MS ||
      (segmentMs >= LONG_SEGMENT_MS && quietMs >= SHORT_GAP_MS)
    )
      cutSegment(false, true);
    publish();
  }

  async function start() {
    if (phase === 'starting' || phase === 'listening' || phase === 'transcribing') return;
    cancel();
    const attempt = generation;
    waveform = [];
    metered = false;
    anyWords = false;
    failed = false;
    incomplete = false;
    failedSegments = 0;
    if (!isVoiceRecordingSupported()) return publish('error');
    publish('starting');
    let opened: MediaStream;
    try {
      opened = await navigator.mediaDevices.getUserMedia(
        buildRecorderConstraints(options.deviceId()),
      );
    } catch (error) {
      if (attempt === generation) fail('microphone', error);
      return;
    }
    if (attempt !== generation) {
      for (const track of opened.getTracks()) track.stop();
      return;
    }
    stream = opened;
    startedAt = Date.now();
    detector.startSegment(startedAt);
    try {
      segment = recordSegment(opened, true);
    } catch (error) {
      fail('recorder-start', error);
      return;
    }
    for (const track of opened.getTracks())
      track.onended = () => {
        if (attempt === generation) fail('microphone-ended', new Error('Microphone ended'));
      };
    logDictationEvent('capture.started', { requestId: segment.requestId, source: LOG_SOURCE });
    stopMeter = startInputLevelMeter(opened, (levels) => {
      if (attempt === generation) onLevels(levels);
    });
    // Without a meter no pause can be found: record one segment, like a plain dictation.
    meterCheck = setTimeout(() => {
      if (attempt === generation && !metered) finish();
    }, UNMETERED_MS);
    publish('listening');
  }

  /** Stop listening and keep the words spoken so far for review. */
  function stop() {
    if (phase === 'starting') cancel();
    else if (phase === 'listening') finish();
  }

  /** Release the microphone and drop everything that has not reached the text. */
  function cancel() {
    generation += 1;
    queue = [];
    draining = false;
    heldSend = null;
    const ended = segment;
    segment = null;
    if (ended && ended.recorder.state !== 'inactive') ended.recorder.stop();
    releaseMicrophone();
    publish('idle');
  }

  return { start, stop, cancel };
}
