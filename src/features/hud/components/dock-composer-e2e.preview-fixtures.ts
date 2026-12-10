import { catalogNow } from '$lib/component-catalog/catalog-clock';
/**
 * Synthetic native boundary for the dock composer walkthrough. Everything above
 * the native adapter (controller, sagas, slice, editor, send) is production code;
 * this replaces only the helper process: no screen capture, microphone or
 * recording happens. Pixels are a drawn fake app window, speech is scripted text.
 */
import type {
  DockCapturedPixels,
  DockEvidenceNativeEvent,
  DockEvidenceNativeService,
  DockMarkElement,
  DockMarkGeometry,
  DockMarkTool,
} from '$shared/dock-evidence';
import { DOCK_CAPTURE_MODES } from '$shared/dock-evidence';
import type { DockSpeechCapability, DockSpeechEvent } from '$shared/dock-speech';
import { SYNTHETIC_ELEMENTS } from './dock-composer-e2e-geometry.fixtures';
import {
  configureDockNativeFactory,
  type DockNativeAdapter,
} from '$store/renderer/slices/dock-conversation/sagas/dock-native-session-saga';

const SYNTHETIC_SCREEN = { width: 1440, height: 900 } as const;

interface SyntheticNativeLog {
  captures: number;
  captureModes: string[];
  annotations: { id: string; tool: DockMarkTool; mode: string; still: boolean }[];
  tools: { id: string; tool: DockMarkTool }[];
  /** Sessions switched to mouse mode (the screen stays usable). */
  mouse: string[];
  synced: { id: string; marks: number[] }[];
  ended: string[];
  clips: { started: string[]; stopped: string[]; released: string[] };
  speech: { started: string[]; stopped: string[]; marks: string[] };
  markAnswers: { markId: string; accepted: boolean }[];
  /** Media export jobs (no video is rendered: synthetic output paths only). */
  exports: string[];
  jobEvents: { action: string; id: string }[];
}

/** A fake app window, drawn once: deterministic pixels for tiles, composites and hashes. */
function drawScreen(): DockCapturedPixels {
  const canvas = document.createElement('canvas');
  canvas.width = SYNTHETIC_SCREEN.width;
  canvas.height = SYNTHETIC_SCREEN.height;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#e9ebef';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, canvas.width, 64);
  g.fillStyle = '#1f2937';
  g.font = '600 26px system-ui, sans-serif';
  // i18n-ignore (synthetic pixels)
  g.fillText('Synthetic settings', 32, 42);
  const { card, save, cancel } = SYNTHETIC_ELEMENTS;
  g.shadowColor = 'rgba(0,0,0,0.35)';
  g.shadowBlur = 40;
  g.shadowOffsetY = 18;
  g.fillStyle = '#ffffff';
  g.fillRect(card.x, card.y, card.w, card.h);
  g.shadowColor = 'transparent';
  g.fillStyle = '#111827';
  g.font = '600 30px system-ui, sans-serif';
  // i18n-ignore (synthetic pixels)
  g.fillText('Workspace name', card.x + 40, card.y + 70);
  g.strokeStyle = '#cbd5e1';
  g.lineWidth = 2;
  g.strokeRect(card.x + 40, card.y + 110, card.w - 80, 64);
  g.fillStyle = '#64748b';
  g.font = '24px system-ui, sans-serif';
  // i18n-ignore (synthetic pixels)
  g.fillText('Make workspace navigation feel effortless', card.x + 60, card.y + 152);
  g.fillStyle = '#e5e7eb';
  g.fillRect(cancel.x, cancel.y, cancel.w, cancel.h);
  g.fillStyle = '#2563eb';
  g.fillRect(save.x, save.y, save.w, save.h);
  g.font = '600 22px system-ui, sans-serif';
  g.fillStyle = '#111827';
  // i18n-ignore (synthetic pixels)
  g.fillText('Cancel', cancel.x + 56, cancel.y + 34);
  g.fillStyle = '#ffffff';
  // i18n-ignore (synthetic pixels)
  g.fillText('Save', save.x + 66, save.y + 34);
  const base64 = canvas.toDataURL('image/png').split(',')[1];
  return {
    base64,
    mimeType: 'image/png',
    width: canvas.width,
    height: canvas.height,
    displayScale: 2,
    capturedAt: '2026-10-29T23:30:00.000Z',
  };
}

function createSyntheticNative(warmMedia = false) {
  const completedExports = new Set<string>();
  const screen = drawScreen();
  const log: SyntheticNativeLog = {
    captures: 0,
    captureModes: [],
    annotations: [],
    tools: [],
    mouse: [],
    synced: [],
    ended: [],
    clips: { started: [], stopped: [], released: [] },
    speech: { started: [], stopped: [], marks: [] },
    markAnswers: [],
    exports: [],
    jobEvents: [],
  };
  const evidenceListeners = new Set<(event: DockEvidenceNativeEvent) => void>();
  const speechListeners = new Set<
    (payload: { speechId: string; event: DockSpeechEvent }) => void
  >();
  let session: { id: string; captured: boolean } | null = null;
  // Held annotate starts (the overlay "opening"), released by the test in order.
  let holdCaptures = false;
  // Opt-in: finished recordings describe a canonical original (as native placement does),
  // so the dock can build a media source and open the recording editor.
  let recordingOriginal = false;
  const heldCaptures: Array<() => void> = [];
  let holdStarts = false;
  const heldStarts: Array<() => void> = [];
  let clip: { id: string; startedAt: number } | null = null;
  let holdClipStops = false;
  let holdClipPauses = false;
  let failNextClipPause = false;
  let failNextClipStop = false;
  const heldClipStops: Array<() => void> = [];
  const heldClipPauses: Array<() => void> = [];
  // Held speech stops (the recognizer "finalizing"), released by the test.
  let holdStops = false;
  const heldStops: Array<() => void> = [];
  // Speech runs on a virtual clock so chip placement does not depend on wall time.
  let speech: {
    id: string;
    clock: number;
    words: { text: string; startMs: number; endMs: number }[];
    levels: ReturnType<typeof setInterval>;
  } | null = null;

  const emitSpeech = (event: DockSpeechEvent) => {
    if (!speech) return;
    for (const listener of speechListeners) listener({ speechId: speech.id, event });
  };
  const emitEvidence = (event: DockEvidenceNativeEvent) => {
    for (const listener of evidenceListeners) listener(event);
  };
  const transcript = (isFinal: boolean): DockSpeechEvent => {
    const words = speech?.words ?? [];
    return {
      type: 'transcript',
      utterance: 0,
      revision: (speech?.clock ?? 0) + (isFinal ? 1 : 0),
      isFinal,
      text: words.map((word) => word.text).join(''),
      startMs: words[0]?.startMs ?? 0,
      endMs: isFinal ? (speech?.clock ?? 0) : null,
      segments: words.map((word) => ({ ...word })),
    };
  };

  const service: DockEvidenceNativeService = {
    capabilities: { capture: true, captureModes: DOCK_CAPTURE_MODES, annotate: true, record: true },
    captureDisplay: async (mode = 'fullscreen') => {
      log.captureModes.push(mode);
      log.captures += 1;
      if (holdCaptures) await new Promise<void>((resolve) => heldCaptures.push(resolve));
      return { ok: true, value: { ...screen } };
    },
    startAnnotation: async ({ id, tool, mode, still }) => {
      log.annotations.push({ id, tool, mode, still: !!still });
      // Like main: a new start replaces the previous session at once.
      session = { id, captured: !!still };
      if (holdStarts) await new Promise<void>((resolve) => heldStarts.push(resolve));
      // Ended or replaced while opening: the start is refused, as in main.
      if (session?.id !== id) return { ok: false, error: 'unavailable' };
      return { ok: true, value: undefined };
    },
    setAnnotationTool: async (id, tool) => {
      // Production's command() rejects a session native no longer has.
      if (session?.id !== id) throw new Error('unavailable');
      log.tools.push({ id, tool });
    },
    setAnnotationMouse: async (id) => {
      if (session?.id !== id) throw new Error('unavailable');
      log.mouse.push(id);
    },
    syncMarks: async (id, marks) => {
      log.synced.push({ id, marks: marks.map((mark) => mark.n) });
    },
    endAnnotation: async (id) => {
      log.ended.push(id);
      // Production's command() rejects ending a session native already ended.
      if (session?.id !== id) throw new Error('unavailable');
      session = null;
    },
    startClip: async (clipId) => {
      log.clips.started.push(clipId);
      clip = { id: clipId, startedAt: catalogNow() };
      return { ok: true, value: undefined };
    },
    pauseClip: async (clipId, paused) => {
      if (failNextClipPause) {
        failNextClipPause = false;
        throw new Error('Synthetic pause transport failure');
      }
      if (holdClipPauses) await new Promise<void>((resolve) => heldClipPauses.push(resolve));
      if (clip?.id !== clipId) return { ok: false, error: 'unavailable' };
      return { ok: true, value: { paused } };
    },
    stopClip: async (clipId) => {
      log.clips.stopped.push(clipId);
      if (failNextClipStop) {
        failNextClipStop = false;
        // Like the production adapter: resolved failure, no native termination/event.
        return { ok: false, error: 'transport' };
      }
      if (holdClipStops) await new Promise<void>((resolve) => heldClipStops.push(resolve));
      const durationMs = clip?.id === clipId ? catalogNow() - clip.startedAt : 0;
      clip = null;
      const result = {
        ok: true as const,
        value: {
          sourcePath: `/synthetic/dock-clips/${clipId}.mp4`,
          mimeType: 'video/mp4' as const,
          size: 48_000,
          durationMs,
          hasMicAudio: false,
          ...(recordingOriginal
            ? {
                original: {
                  sourcePath: `/synthetic/dock-clips/${clipId}-original.mp4`,
                  size: 48_000,
                  width: 1280,
                  height: 720,
                  clearAtMs: [],
                  hasMicAudio: false,
                },
              }
            : {}),
        },
      };
      emitEvidence({ type: 'clip-ended', clipId, result });
      return result;
    },
    releaseClip: async (clipId) => {
      log.clips.released.push(clipId);
      return { ok: true, value: undefined };
    },
    // An edited recording's export: one video plus a frame per included edit mark.
    exportMedia: async (request) => {
      log.exports.push(request.jobId);
      log.jobEvents.push({ action: 'export', id: request.jobId });
      completedExports.add(request.jobId);
      const marks = request.media.saved?.marks.filter((mark) => mark.included) ?? [];
      return {
        ok: true as const,
        value: {
          jobId: request.jobId,
          video: {
            sourcePath: `/synthetic/exports/${request.jobId}.mp4`,
            mimeType: 'video/mp4',
            size: 48_000,
          },
          // Tests may set the exported frames' byte size (as measured on real exports).
          frames: marks.map((mark) => ({
            markId: mark.id,
            sourcePath: `/synthetic/exports/${request.jobId}-${mark.id}.jpg`,
            // Main fits exported frames to bounded JPEGs and certifies their exact prompt
            // bytes; tests may drop the certificate (an older or unfitted export).
            mimeType: 'image/jpeg',
            size: (globalThis as { __syntheticFrameBytes?: number }).__syntheticFrameBytes ?? 4_000,
            ...((globalThis as { __syntheticFrameUncertified?: boolean })
              .__syntheticFrameUncertified
              ? {}
              : {
                  promptBase64Bytes:
                    Math.ceil(
                      ((globalThis as { __syntheticFrameBytes?: number }).__syntheticFrameBytes ??
                        4_000) / 3,
                    ) * 4,
                }),
          })),
        },
      };
    },
    releaseMediaJob: async (jobId) => {
      log.jobEvents.push({ action: 'release', id: jobId });
      completedExports.delete(jobId);
      return { ok: true as const, value: undefined };
    },
    reportMarkAcceptance: async (_annotationId, markId, accepted) => {
      log.markAnswers.push({ markId, accepted });
      return { ok: true, value: undefined };
    },
    subscribe: (listener) => {
      evidenceListeners.add(listener);
      return () => evidenceListeners.delete(listener);
    },
  };

  const initialized = () => ({
    ok: true as const,
    value: {
      capture: true,
      captureModes: DOCK_CAPTURE_MODES,
      annotate: true,
      record: true,
      speech: capability,
    },
  });
  const capability: DockSpeechCapability = {
    available: true,
    engine: 'analyzer',
    speech: 'authorized',
    microphone: 'authorized',
    locale: 'en-US',
    onDevice: true,
  } as DockSpeechCapability;

  const adapter = {
    // Opt-in: refuse the next N probes (as main refuses a session on a hidden dock).
    initialize: async () => {
      const probe = globalThis as {
        __syntheticNativeRefusals?: number;
        __syntheticNativeProbes?: number;
      };
      probe.__syntheticNativeProbes = (probe.__syntheticNativeProbes ?? 0) + 1;
      if ((probe.__syntheticNativeRefusals ?? 0) > 0) {
        probe.__syntheticNativeRefusals! -= 1;
        return { ok: false as const, error: 'unavailable' as const };
      }
      return initialized();
    },
    cancel: async () => {
      if (speech) clearInterval(speech.levels);
      speech = null;
      session = null;
      clip = null;
    },
    openSettings: async () => ({ ok: true as const, value: undefined }),
    service,
    speech: {
      start: async (speechId: string) => {
        log.speech.started.push(speechId);
        let tick = 0;
        speech = {
          id: speechId,
          clock: 0,
          words: [],
          // Deterministic synthetic input level; no microphone is opened.
          levels: setInterval(() => {
            tick += 1;
            emitSpeech({
              type: 'level',
              elapsedMs: tick * 33,
              level: 0.2 + 0.75 * Math.abs(Math.sin(tick * 0.45) * Math.cos(tick * 0.13)),
            });
          }, 33),
        };
        queueMicrotask(() =>
          emitSpeech({
            type: 'ready',
            sessionId: speechId,
            engine: 'analyzer',
            locale: 'en-US',
            onDevice: true,
            startedAtEpochMs: catalogNow(),
          }),
        );
        return { ok: true as const, value: undefined };
      },
      stop: async (speechId: string) => {
        log.speech.stopped.push(speechId);
        if (holdStops) await new Promise<void>((resolve) => heldStops.push(resolve));
        const live = speech;
        if (!live || live.id !== speechId)
          return {
            ok: true as const,
            value: { type: 'ended' as const, reason: 'stopped' as const, elapsedMs: 0 },
          };
        clearInterval(live.levels);
        emitSpeech(transcript(true));
        const ended = { type: 'ended' as const, reason: 'stopped' as const, elapsedMs: live.clock };
        emitSpeech(ended);
        speech = null;
        return { ok: true as const, value: ended };
      },
      mark: async (speechId: string, markId: string) => {
        if (!speech || speech.id !== speechId) return;
        log.speech.marks.push(markId);
        speech.clock += 10;
        emitSpeech({ type: 'mark', markId, elapsedMs: speech.clock });
        speech.clock += 10;
      },
      subscribe: (listener: (payload: { speechId: string; event: DockSpeechEvent }) => void) => {
        speechListeners.add(listener);
        return () => speechListeners.delete(listener);
      },
    },
  };

  return {
    log,
    factory: () =>
      ({
        ...adapter,
        service: {
          ...service,
          ...(warmMedia
            ? {
                adoptMediaJob: async (jobId: string) => {
                  log.jobEvents.push({ action: 'adopt', id: jobId });
                  return { ok: true, value: completedExports.has(jobId) };
                },
              }
            : {}),
        },
      }) as unknown as DockNativeAdapter,
    holdClipStops(value: boolean) {
      holdClipStops = value;
      if (!value) for (const resolve of heldClipStops.splice(0)) resolve();
    },
    failNextClipStop() {
      failNextClipStop = true;
    },
    failNextClipPause() {
      failNextClipPause = true;
    },
    holdClipPauses(value: boolean) {
      holdClipPauses = value;
      if (!value) for (const resolve of heldClipPauses.splice(0)) resolve();
    },
    emitEvidence,
    /** Finished recordings carry a canonical original (opt-in; see `recordingOriginal`). */
    recordingOriginal(value: boolean) {
      recordingOriginal = value;
    },
    /** The recording ends by itself (a native limit): the dock is told, nobody pressed Stop. */
    endClip(clipId: string, failed = false) {
      if (failed) {
        if (clip?.id === clipId) clip = null;
        const result = { ok: false as const, error: 'failed' as const, detail: 'helper-ended' };
        emitEvidence({ type: 'clip-ended', clipId, result });
        return Promise.resolve(result);
      }
      return service.stopClip!(clipId);
    },
    holdCaptures(value: boolean) {
      holdCaptures = value;
      if (!value) for (const resolve of heldCaptures.splice(0)) resolve();
    },
    /** One gesture in the open annotate/dictation session; the first carries the session screenshot. */
    gesture(tool: DockMarkTool, geometry: DockMarkGeometry, element: DockMarkElement | null) {
      if (!session) throw new Error('No synthetic annotation session');
      const capture = session.captured ? undefined : { ...screen };
      session.captured = true;
      emitEvidence({
        type: 'mark',
        sessionId: session.id,
        tool,
        geometry,
        element,
        ...(capture ? { capture } : {}),
        ...(clip ? { clipMs: catalogNow() - clip.startedAt } : {}),
      });
    },
    /** Interim speech: each word advances the virtual audio clock. */
    say(text: string) {
      if (!speech) throw new Error('No synthetic speech session');
      for (const word of text.match(/\s*\S+/g) ?? []) {
        speech.words.push({ text: word, startMs: speech.clock, endMs: speech.clock + 250 });
        speech.clock += 300;
      }
      emitSpeech(transcript(false));
    },
    get sessionId() {
      return session?.id ?? null;
    },
    /** Hold (true) or resume (false) annotate starts; held starts resolve in order. */
    holdStarts(value: boolean) {
      holdStarts = value;
      if (!value) for (const resolve of heldStarts.splice(0)) resolve();
    },
    /** Hold (true) or release (false) speech stops; a released stop then finalizes. */
    holdSpeechStops(value: boolean) {
      holdStops = value;
      if (!value) for (const resolve of heldStops.splice(0)) resolve();
    },
    /** Native ends the session by itself (overlay X, display change) and says so. */
    endNatively() {
      const id = session?.id;
      if (!id) return;
      session = null;
      emitEvidence({ type: 'annotation-ended', sessionId: id });
    },
    /** Native lost the session but its end event has not arrived yet (a real race). */
    dropSilently() {
      session = null;
    },
  };
}

/** Install a synthetic native for the next dock pair; returns its controls and an uninstall. */
export function installSyntheticNative(warmMedia = false, recordingCompletionFixture = false) {
  const native = createSyntheticNative(warmMedia);
  // The root native-session saga reads the factory when the pair opens.
  configureDockNativeFactory(native.factory);
  const completion = {
    audio: false as false | undefined,
    probes: [] as Array<{ sourceId: string; sourceRevision: number }>,
  };
  if (recordingCompletionFixture) {
    configureDockNativeFactory(() => {
      const adapter = native.factory();
      return {
        ...adapter,
        service: {
          ...adapter.service,
          stopClip: async (clipId: string) => {
            native.log.clips.stopped.push(clipId);
            const result = {
              ok: true as const,
              value: {
                sourcePath: `/synthetic/dock-clips/${clipId}.mp4`,
                mimeType: 'video/mp4' as const,
                size: 48_000,
                durationMs: 1000,
                hasMicAudio: true,
                original: {
                  sourcePath: `/synthetic/dock-clips/${clipId}-original.mp4`,
                  size: 48_000,
                  width: 1280,
                  height: 720,
                  clearAtMs: [],
                  hasMicAudio: completion.audio,
                },
              },
            };
            native.emitEvidence({ type: 'clip-ended', clipId, result });
            return result;
          },
          probeMediaAudio: async ({ media }) => {
            const identity = { sourceId: media.source.id, sourceRevision: media.source.revision };
            completion.probes.push(identity);
            return {
              ok: true as const,
              value: { ...identity, trackCount: 0, populatedTrackCount: 0 },
            };
          },
        },
      };
    });
  }
  return { native, completion, uninstall: () => configureDockNativeFactory(null) };
}
