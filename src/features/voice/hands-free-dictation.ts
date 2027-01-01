/**
 * Hands-free dictation for the Assistant panel. One microphone stream stays
 * open; each pause in speech ends a segment, which is transcribed while the
 * next segment is already being recorded. Segments are transcribed in order.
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
/** Listening stops after this long without words. */
const NO_SPEECH_MS = 30_000;
/** After this long, the next short gap ends the segment. */
const LONG_SEGMENT_MS = 40_000;
const SHORT_GAP_MS = 400;
const MAX_SEGMENT_MS = 55_000;
/** Segments in a row without words before their sound counts as noise. */
const NOISE_SEGMENTS = 2;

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
  /** The microphone is already off when a command arrives. */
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
  spokenAt: number;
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
  let lastWordsAt = 0;
  let wordlessSegments = 0;
  let anyWords = false;
  let failed = false;
  /** A command that more speech followed; that speech decides what it was. */
  let held: { command: 'send' | 'cancel'; spoken: string } | null = null;

  function publish(next: HandsFreeState['phase'] = phase) {
    phase = next;
    if (next !== 'listening') return options.onState({ phase: next });
    options.onState({
      phase: next,
      startedAt,
      waveform,
      speaking: detector.lastSpeechAt !== null,
      transcribing: queue.length > 0,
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
    const spokenAt = metered ? detector.lastSpeechAt : now;
    const lastPhraseApart = byPause && detector.endsWithShortPhrase();
    segment = keepListening && stream ? recordSegment(stream, byPause) : null;
    detector.startSegment(now);
    if (ended.recorder.state !== 'inactive') ended.recorder.stop();
    if (spokenAt === null) {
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
      spokenAt,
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
    if (held) options.onText(held.spoken);
    held = null;
  }

  function run(command: 'send' | 'cancel') {
    cancel();
    options.onCommand(command);
  }

  function receive(spoken: string, { separate, lastPhraseApart, spokenAt }: QueuedSegment) {
    if (spoken) {
      releaseHeld();
      anyWords = true;
      wordlessSegments = 0;
      lastWordsAt = Math.max(lastWordsAt, spokenAt);
    } else {
      wordlessSegments += 1;
    }
    const listening = stream !== null && !failed;
    if (spoken) {
      const parsed =
        (separate || lastPhraseApart) && listening
          ? parseVoiceCommand(spoken, options.text(), options.phrases(), lastPhraseApart)
          : { command: null, text: spoken };
      if (parsed.text) options.onText(parsed.text);
      if (parsed.command === 'cancel' || (parsed.command === 'send' && options.text().trim()))
        held = {
          command: parsed.command,
          spoken: spoken.slice(parsed.text.length).trim(),
        };
    }
    // Words that follow a command change its meaning: wait for them.
    if (held && listening && queue.length === 0 && detector.lastSpeechAt === null)
      run(held.command);
  }

  async function drain(attempt: number) {
    if (draining) return;
    draining = true;
    publish();
    while (attempt === generation && queue.length > 0) {
      const next = queue[0];
      const call: TranscribeCallOptions = { requestId: next.requestId, attempt: 1 };
      let spoken = '';
      try {
        const audio = await next.audio;
        if (attempt !== generation) return;
        const result = await transcribeWithSelectedEngine(
          audio,
          audio.type,
          undefined,
          undefined,
          call,
        );
        spoken = typeof result.text === 'string' ? result.text.trim() : '';
      } catch {
        // The engine logged the reason. Text with a missing part must not send itself.
        if (attempt !== generation) return;
        failed = true;
      }
      if (attempt !== generation) return;
      queue.shift();
      receive(spoken, next);
      if (attempt !== generation) return;
      if (failed && stream) {
        cutSegment(false, false);
        releaseMicrophone();
      }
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
    const onlyNoise = wordlessSegments >= NOISE_SEGMENTS;
    if (
      now - lastWordsAt >= NO_SPEECH_MS &&
      queue.length === 0 &&
      (detector.lastSpeechAt === null || onlyNoise)
    )
      return finish();
    publish();
  }

  async function start() {
    if (phase === 'starting' || phase === 'listening' || phase === 'transcribing') return;
    cancel();
    const attempt = generation;
    waveform = [];
    metered = false;
    wordlessSegments = 0;
    anyWords = false;
    failed = false;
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
    startedAt = lastWordsAt = Date.now();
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
    }, NO_SPEECH_MS);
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
    held = null;
    const ended = segment;
    segment = null;
    if (ended && ended.recorder.state !== 'inactive') ended.recorder.stop();
    releaseMicrophone();
    publish('idle');
  }

  return { start, stop, cancel };
}
