/**
 * Voice transcription flow for the hardware console push-to-talk feature.
 *
 * Consumes the `pttRecordingFinished` seam (dispatched by the PTT controller
 * when a hold-to-record session stops with captured audio), calls the
 * daemon's `voice.transcribe` (PROTOCOL §5.41) through the AppClient seam,
 * and inserts the transcript at the caret of the target agent's chat
 * composer with dictation join semantics (see transcript-insertion.ts) —
 * insert-for-review by default; the double-press gestures pass
 * `autoSend: true` via {@link runTranscriptionFlow} to trigger the
 * composer's send after insertion (same path as pressing Enter).
 * `runTranscriptionFlow` is the trigger-agnostic entry point — a second
 * trigger (e.g. the composer mic latch button) calls it directly with a
 * finished recording, no hardware key events involved.
 *
 * While the RPC is in flight the bottom-center action HUD shows a
 * "Transcribing…" label (re-shown on an interval shorter than the HUD's
 * inactivity timeout so it stays visible for long transcriptions). A
 * transient failure is retried up to three times with backoff, each failed
 * attempt shown as a "retrying" toast. Final errors surface as toasts: the
 * daemon's no-API-key `-32603` becomes a hint pointing at Settings (the
 * daemon message names the provider), any other failure an error toast.
 *
 * The request carries lightweight dynamic context (workspace title, branch,
 * visible agent names) as `context.keyterms` + `context.prompt`, gathered
 * off `appStore.state` only — no extra RPCs — plus the active workspace id
 * (`workspaceId`, §5.41) so the daemon injects the workspace's
 * auto-derived vocabulary server-side; the OS-engine route fetches the same
 * terms via the cached workspace-vocabulary-service for parity.
 * The app-owned transcription saga owns action watching and cancellation;
 * this module retains the trigger-agnostic flow helpers.
 */
import { appClient } from '$lib/client';
import type { VoiceTranscribeContext, VoiceTranscribeProvider } from '$lib/client';
import { OsTranscriptionError, transcribeWithOs } from '$features/voice/os-transcription-service';
import { getWorkspaceVocabularyTerms } from '$features/voice/workspace-vocabulary-service';
import { blobToWav } from '$features/voice/utils/wav-encoder';
import { describeDictationError, logDictationEvent } from '$features/voice/dictation-diagnostics';
import {
  resolveEffectiveVoiceEngine,
  type EffectiveVoiceEngineInputs,
} from '$features/voice/effective-voice-engine';
import { store as appStore } from '$store/renderer/store';
import { createLogger } from '$lib/utils/client-logger';
import { writeTextToClipboard } from '$lib/utils/clipboard';
import { getItem, type Collection } from '@themislib/themis/utils/collections/collection-utils';
import { getVisibleWorkspaceId } from '$features/workspace/visible-workspace';
import { m } from '$shared/paraglide/messages.js';
import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
import type { Workspace } from '$shared/types';
import {
  actionHudHidden,
  actionHudShown,
  voiceTranscriptionFinished,
  voiceTranscriptionStarted,
} from '$store/renderer/slices/hardware-console/hardware-console-slice';
import { setVoiceOsEngineAvailable } from '$store/renderer/slices/voice-settings/voice-settings-slice';
import type { VoiceRecordingResult } from './voice-recorder';
import { voiceSettingsToastAction } from './voice-setup-toast';
import { focusAgentComposer } from '../actions/action-key-service';
import { consumeComposerDictationTarget } from './composer-dictation-target';
import {
  consumePromptDictationTarget,
  setPromptDictationTarget,
  type PromptDictationTarget,
} from './prompt-dictation-target';
import {
  beginTranscriptionSession,
  cancelActiveTranscription,
  endTranscriptionSession,
  isTranscriptionSessionCurrent,
} from './transcription-cancellation';
import {
  insertTranscriptText,
  isFocusInsideDialog,
  sendFocusedComposer,
} from './transcript-insertion';

const logger = createLogger('HardwareConsoleVoiceTranscription');

/** Re-show cadence for the in-flight HUD label (< ACTION_HUD_HIDE_MS). */
const TRANSCRIBING_HUD_REFRESH_MS = 800;

/**
 * Insertion retry delays after a successful transcription: the composer
 * focus dispatched via `focusAgentComposer` lands at 150/600ms, so the
 * insertion attempts trail each focus dispatch (immediate attempt first for
 * an already-focused composer).
 */
const TRANSCRIPT_INSERT_DELAYS_MS = [250, 800] as const;

/**
 * Default composer focus for the dictation flow: the `source: 'dictation'`
 * flag lets ChatPanel accept the request even when the user focused a
 * different panel mid-dictation (the plain panel-navigation guard rejects
 * unfocused panels, which would leave the insertion retries landing in
 * whatever editable holds focus). Limitation: when the agent's tab is no
 * longer the active tab in its panel the request still fails, and the
 * insert-failed toast fallback preserves the transcript.
 */
function focusDictationComposer(agentId: string): void {
  focusAgentComposer(agentId, { source: 'dictation' });
}

/**
 * Backoff before each transcription retry; its length is the retry count.
 * @internal Exported for tests.
 */
export const TRANSCRIBE_RETRY_DELAYS_MS = [500, 1_000, 2_000] as const;

/**
 * An attempt that fails after this long most likely timed out; retrying it
 * would hold "Transcribing…" for several more timeouts.
 * @internal Exported for tests.
 */
export const TRANSCRIBE_RETRY_MAX_ATTEMPT_MS = 30_000;

/** OS engine failures that repeat on every attempt with the same audio. */
const NON_RETRYABLE_OS_CODES = new Set([
  'authorization-denied',
  'helper-crashed',
  'authorization-failed',
  'helper-missing',
  'unsupported-platform',
  'recognizer-unavailable',
  'audio-unreadable',
  'bad-arguments',
]);

/** OS engine failures that mean it cannot run on this Mac at all. */
const OS_ENGINE_GONE_CODES = new Set(['helper-missing', 'helper-crashed', 'unsupported-platform']);

/** Provider rejections of the credentials (string `error.data` from the daemon). */
const AUTH_REJECTED_PATTERN = /\b(401|403)\b|unauthori[sz]ed|forbidden/i;

/** Shared id: transcription toasts replace one another instead of stacking. */
const TRANSCRIPTION_TOAST_ID = 'hardware-console-voice-transcription';

/**
 * Retry toasts get a per-run id so a cancelled run can only ever dismiss its
 * own toast, never the shared-id toast of a later dictation.
 */
let retryToastSequence = 0;

/** Lazily pull the toast lib so this service stays light. */
let toastPromise: Promise<(typeof import('$lib/components/patterns/notify'))['notify']> | null =
  null;
function getToast() {
  if (!toastPromise)
    toastPromise = import('$lib/components/patterns/notify').then((module) => module.notify);
  return toastPromise;
}

/** The narrow slice of the app store state the context gathering reads. */
interface VoiceContextState {
  workspace: {
    workspaces: Collection<Workspace, 'id'>;
  };
  workspaceAgents: {
    byWorkspaceId: Record<
      string,
      { foregroundAgentIds: readonly string[]; activeAgentId: string | null }
    >;
  };
  agentSessions: { byAgentId: Record<string, { name?: string }> };
}

function normalizedWorkspaceId(workspaceId: string | null): string | null {
  const wsId = workspaceId;
  if (typeof wsId !== 'string' || wsId.length === 0 || wsId === CHIEF_WORKSPACE_ID) return null;
  return wsId;
}

/** The insertion target: the active workspace's active agent, if any. */
export function resolveTargetAgentId(
  state: VoiceContextState,
  workspaceId: string | null,
): string | null {
  const wsId = normalizedWorkspaceId(workspaceId);
  if (wsId === null) return null;
  return state.workspaceAgents.byWorkspaceId[wsId]?.activeAgentId ?? null;
}

/**
 * Compose the request's domain-vocabulary context from store state only:
 * the active workspace's title and branch plus its visible (foreground)
 * agent names as keyterms, and a one-line prompt naming the workspace and
 * branch. Returns `undefined` when there is nothing to send (no active
 * workspace) so the request omits `context` per the documented shape.
 */
export function gatherTranscriptionContext(
  state: VoiceContextState,
  workspaceId: string | null,
): VoiceTranscribeContext | undefined {
  const wsId = normalizedWorkspaceId(workspaceId);
  if (wsId === null) return undefined;
  const workspace = getItem(state.workspace.workspaces, wsId as Workspace['id']);
  const keyterms: string[] = [];
  const seen = new Set<string>();
  const push = (term: string | undefined) => {
    const trimmed = term?.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    keyterms.push(trimmed);
  };
  push(workspace?.title);
  push(workspace?.branch);
  for (const agentId of state.workspaceAgents.byWorkspaceId[wsId]?.foregroundAgentIds ?? []) {
    push(state.agentSessions.byAgentId[agentId]?.name);
  }
  if (keyterms.length === 0) return undefined;
  const context: VoiceTranscribeContext = { keyterms };
  if (workspace?.title && workspace?.branch) {
    // Wire content forwarded to the transcription provider, not UI copy.
    // i18n-ignore (provider prompt sent over the wire)
    context.prompt = `Dictation in the "${workspace.title}" workspace on branch ${workspace.branch}.`;
  }
  return context;
}

/** Per-call diagnostics for one transcribe attempt. */
export interface TranscribeCallOptions {
  /** Log correlation ID, also sent to the daemon as `requestId`. */
  requestId?: string;
  /** 1-based attempt number (retries share the request ID). */
  attempt?: number;
  /** Use this engine instead of the selected one (a settings test of one provider). */
  engine?: 'os' | VoiceTranscribeProvider;
}

/** A transcript plus the serving provider when the daemon reports it. */
export interface SelectedEngineTranscript {
  text: string;
  provider?: string;
  durationMs?: number | null;
}

export interface TranscriptionDeps {
  /** Transcribe a finished recording. Defaults to the engine-routing seam
   * (`transcribeWithSelectedEngine`: daemon `voice.transcribe` or the local
   * OS engine per the voiceSettings engine selection). */
  transcribe?: (
    audio: Blob,
    mimeType: string,
    context?: VoiceTranscribeContext,
    workspaceId?: string,
    call?: TranscribeCallOptions,
  ) => Promise<{ text: string }>;
  /** Focus an agent tab's chat composer. Defaults to `focusAgentComposer`. */
  focusComposer?: (agentId: string) => void;
  /** Insert text at the focused editable's caret (dictation join semantics). Defaults to `insertTranscriptText`. */
  insertText?: (text: string) => boolean;
  /** Trigger the focused composer's send (Enter path). Defaults to `sendFocusedComposer`. */
  sendComposer?: () => boolean;
  /** Dispatch into the app store. Defaults to `appStore.dispatch`. */
  dispatch?: (action: unknown) => void;
  /**
   * Visible-workspace seam. Defaults to `getVisibleWorkspaceId`: null on Home
   * and Settings, so the transcript goes to the focused editable instead of
   * the unmounted composer of the hidden last workspace tab.
   */
  getCurrentWorkspaceId?: () => string | null;
  /** Copy text to the clipboard (insert-failed fallback). Defaults to `writeTextToClipboard`. */
  copyToClipboard?: (text: string) => Promise<void>;
}

/** The destination a dictation resolved on its first attempt, reused by Retry. */
interface PinnedRoute {
  workspaceId: string | null;
  targetAgentId: string | null;
  dialogFocused: boolean;
}

/** Per-run flow options (gesture-decided, orthogonal to the injected deps). */
export interface TranscriptionFlowOptions {
  /** Trigger the composer's send after insertion (double-press gestures). */
  autoSend?: boolean;
  /** Explicit draft destination for non-agent composers. Never auto-sends. */
  target?: {
    workspaceId: string;
    isActive: () => boolean;
    insertText: (text: string) => void;
    onStarted: (cancel: () => void) => void;
    onFinished?: () => void;
  };
}

/**
 * Merge the daemon-persisted `voice.vocabulary` terms, the auto-derived
 * workspace vocabulary, and the dynamic context keyterms — in that fixed
 * order (user vocabulary → workspace terms → keyterms, mirroring the
 * daemon's §5.41 injection order) — deduplicated case-insensitively (first
 * spelling wins): the OS engine's counterpart of the daemon's server-side
 * vocabulary biasing on the cloud path.
 */
export function mergeOsContextualStrings(
  vocabulary: readonly string[] | null | undefined,
  workspaceTerms: readonly string[] | null | undefined,
  keyterms: readonly string[] | undefined,
): string[] {
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const term of [...(vocabulary ?? []), ...(workspaceTerms ?? []), ...(keyterms ?? [])]) {
    const trimmed = term?.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(trimmed);
  }
  return merged;
}

/**
 * Default transcribe seam: routes by the EFFECTIVE engine (the voiceSettings
 * selection resolved against configuration reality — see
 * $features/voice/effective-voice-engine), so a daemon selection with a
 * missing provider key gracefully falls back to the local OS engine when it
 * is available. `os` runs the local macOS Speech.framework helper over IPC
 * with the hydrated `voice.vocabulary` terms, the workspace's auto-derived
 * vocabulary (`voice.getWorkspaceVocabulary`, cached/coalesced by
 * workspace-vocabulary-service; a failed fetch degrades to no terms), and
 * the context keyterms as contextual strings; `daemon` calls the cloud
 * `voice.transcribe` with the `workspaceId` so the daemon injects the same
 * workspace vocabulary server-side (§5.41). `unavailable` still goes
 * to the daemon — the triggers gate that case up front, and the daemon's
 * no-key error toast covers any race. State is read at call time so a
 * settings change applies to the next dictation without re-wiring the
 * saga. Local Whisper (`provider: "whisper"`) accepts only WAV, so the
 * recording is converted with `blobToWav` and sent as `audio/wav` (§5.41).
 */
export async function transcribeWithSelectedEngine(
  audio: Blob,
  mimeType: string,
  context?: VoiceTranscribeContext,
  workspaceId?: string,
  call: TranscribeCallOptions = {},
): Promise<SelectedEngineTranscript> {
  const startedAt = Date.now();
  const engine = resolveSelectedEngine(call.engine);
  const base = {
    requestId: call.requestId,
    attempt: call.attempt,
    engine: engine.kind,
    provider: engine.provider,
    workspaceScoped: workspaceId !== undefined,
    keyterms: context?.keyterms?.length,
  };
  try {
    const result = await transcribeWithEngine(engine, audio, mimeType, context, workspaceId, {
      ...call,
      onUpload: (upload) =>
        logDictationEvent('transcribe.started', {
          ...base,
          mimeType: upload.mimeType,
          bytes: upload.bytes,
          recordedBytes: audio.size,
          prepareMs: Date.now() - startedAt,
        }),
    });
    const text = typeof result.text === 'string' ? result.text : '';
    logDictationEvent('transcribe.succeeded', {
      ...base,
      servedBy: (result as SelectedEngineTranscript).provider,
      elapsedMs: Date.now() - startedAt,
      audioDurationMs: (result as SelectedEngineTranscript).durationMs ?? null,
      textChars: text.trim().length,
      empty: text.trim().length === 0,
    });
    return result;
  } catch (error) {
    logDictationEvent('transcribe.failed', {
      ...base,
      elapsedMs: Date.now() - startedAt,
      ...describeDictationError(error),
    });
    // Stop offering an engine that cannot run here; the next dictation uses
    // the daemon provider instead of failing the same way.
    if (error instanceof OsTranscriptionError && OS_ENGINE_GONE_CODES.has(error.code)) {
      appStore.dispatch(setVoiceOsEngineAvailable(false));
    }
    throw error;
  }
}

type VoiceSettingsView = EffectiveVoiceEngineInputs & {
  vocabulary?: string[] | null;
  language?: string | null;
  available?: boolean;
};

interface SelectedEngine {
  kind: 'os' | 'daemon';
  /** The provider pinned on the daemon request, `undefined` when the daemon setting decides. */
  provider?: VoiceTranscribeProvider;
  settings: VoiceSettingsView | undefined;
}

/** The engine and provider the next transcription uses, read from current settings. */
function resolveSelectedEngine(override?: 'os' | VoiceTranscribeProvider): SelectedEngine {
  const voiceSettings = (appStore.state as { voiceSettings?: VoiceSettingsView }).voiceSettings;
  if (override === 'os' && voiceSettings) return { kind: 'os', settings: voiceSettings };
  if (override && override !== 'os') {
    return { kind: 'daemon', provider: override, settings: voiceSettings };
  }
  if (voiceSettings && resolveEffectiveVoiceEngine(voiceSettings) === 'os') {
    return { kind: 'os', settings: voiceSettings };
  }
  // The provider the audio format is chosen for travels with the request, so
  // the daemon cannot pick a different one from its global setting. Before
  // the settings load, or when the daemon has no voice catalog, the local
  // value is only the default: leave it out.
  const provider =
    voiceSettings && !voiceSettings.isLoading && voiceSettings.available === true
      ? (voiceSettings.provider as VoiceTranscribeProvider)
      : undefined;
  return { kind: 'daemon', provider, settings: voiceSettings };
}

async function transcribeWithEngine(
  engine: SelectedEngine,
  audio: Blob,
  mimeType: string,
  context: VoiceTranscribeContext | undefined,
  workspaceId: string | undefined,
  call: TranscribeCallOptions & {
    onUpload: (upload: { mimeType: string; bytes: number }) => void;
  },
): Promise<SelectedEngineTranscript> {
  const voiceSettings = engine.settings;
  if (engine.kind === 'os' && voiceSettings) {
    // The hydrated `voice.language` setting is the OS-engine counterpart of
    // the daemon's server-side language resolution (§5.41): non-blank ⇒ the
    // recognizer locale; blank/null ⇒ system locale.
    const language = voiceSettings.language;
    // OS-engine parity with the daemon's workspace-vocabulary injection:
    // resilient by construction (the service resolves [] on failure).
    const workspaceTerms = workspaceId ? await getWorkspaceVocabularyTerms(workspaceId) : [];
    call.onUpload({ mimeType, bytes: audio.size });
    return transcribeWithOs(
      audio,
      mergeOsContextualStrings(voiceSettings.vocabulary, workspaceTerms, context?.keyterms),
      typeof language === 'string' && language.trim().length > 0 ? language.trim() : undefined,
    );
  }
  const provider = engine.provider;
  if (provider === 'whisper') {
    let wav: ArrayBuffer;
    try {
      wav = await blobToWav(audio);
    } catch (error) {
      throw new WhisperAudioConversionError(error);
    }
    call.onUpload({ mimeType: WHISPER_MIME_TYPE, bytes: wav.byteLength });
    return appClient.voice.transcribe(
      new Blob([wav], { type: WHISPER_MIME_TYPE }),
      WHISPER_MIME_TYPE,
      context,
      workspaceId,
      provider,
      call.requestId,
    );
  }
  call.onUpload({ mimeType, bytes: audio.size });
  return appClient.voice.transcribe(
    audio,
    mimeType,
    context,
    workspaceId,
    provider,
    call.requestId,
  );
}

/** Local Whisper decodes only WAV (PROTOCOL §5.41). */
const WHISPER_MIME_TYPE = 'audio/wav';

/** The recording could not be decoded to WAV for local Whisper; retrying cannot help. */
class WhisperAudioConversionError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'WhisperAudioConversionError';
  }
}

/** Local Whisper selected but its model is not downloaded (`voice-whisper-model-missing`, §5.41). */
function isWhisperModelMissingError(error: unknown): boolean {
  const data = (error as { data?: unknown })?.data;
  return (
    typeof data === 'object' &&
    data !== null &&
    (data as { code?: unknown }).code === 'voice-whisper-model-missing'
  );
}

/**
 * Matches the daemon's no-API-key failure (intent-voice registry). Daemons
 * whose `voice.transcribe` failure (PROTOCOL §5.41) carries a structured `error.data.code`
 * (`voice-no-api-key`, intent-hq/monorepo#1448), matched first; the
 * descriptive-message sniff is kept only as a fallback for older daemons
 * whose `error.data` is the plain string.
 */
function isNoApiKeyError(error: unknown): boolean {
  const data = (error as { data?: unknown })?.data;
  if (
    typeof data === 'object' &&
    data !== null &&
    (data as { code?: unknown }).code === 'voice-no-api-key'
  ) {
    return true;
  }
  const parts: unknown[] = [(error as { message?: unknown })?.message, data];
  return parts.some((part) => typeof part === 'string' && /no API key/i.test(part));
}

/**
 * Configuration failures (missing or rejected key, OS engine denied or
 * unavailable, unreadable audio) and rejected params fail the same way on
 * every attempt, so only other failures are retried.
 */
function isRetryableTranscriptionError(error: unknown): boolean {
  if (error instanceof OsTranscriptionError) return !NON_RETRYABLE_OS_CODES.has(error.code);
  if (error instanceof WhisperAudioConversionError) return false;
  if (isNoApiKeyError(error) || isWhisperModelMissingError(error)) return false;
  const data = (error as { data?: unknown })?.data;
  if (
    typeof data === 'object' &&
    data !== null &&
    (data as { code?: unknown }).code === 'invalid-params'
  ) {
    return false;
  }
  return !AUTH_REJECTED_PATTERN.test(errorDetail(error) ?? '');
}

/** What a failed transcription needs from the user, for toasts and the Settings test. */
export type TranscriptionErrorKind =
  | 'os-auth-denied'
  | 'os-unavailable'
  | 'whisper-model-missing'
  | 'whisper-audio-unreadable'
  | 'no-key'
  | 'key-rejected'
  | 'failed';

export function classifyTranscriptionError(error: unknown): TranscriptionErrorKind {
  if (error instanceof OsTranscriptionError) {
    if (error.code === 'authorization-denied') return 'os-auth-denied';
    if (OS_ENGINE_GONE_CODES.has(error.code)) return 'os-unavailable';
    return 'failed';
  }
  if (error instanceof WhisperAudioConversionError) return 'whisper-audio-unreadable';
  if (isWhisperModelMissingError(error)) return 'whisper-model-missing';
  if (isNoApiKeyError(error)) return 'no-key';
  if (AUTH_REJECTED_PATTERN.test(errorDetail(error) ?? '')) return 'key-rejected';
  return 'failed';
}

/** The provider's or engine's own failure text, when it has one. */
export function errorDetail(error: unknown): string | undefined {
  const data = (error as { data?: unknown })?.data;
  if (typeof data === 'object' && data !== null) {
    const detail = (data as { detail?: unknown }).detail;
    if (typeof detail === 'string' && detail.trim().length > 0) return detail;
  }
  if (typeof data === 'string' && data.trim().length > 0) return data;
  const message = (error as { message?: unknown })?.message;
  return typeof message === 'string' && message.trim().length > 0 ? message : undefined;
}

/**
 * Insert the transcript into the target agent's composer: focus the
 * composer (the existing `panel:focus-content` seam, dispatched at
 * 150/600ms) and attempt the insertion after each focus dispatch has had
 * time to land — never before, so the text cannot land in whatever
 * unrelated editable happens to hold focus. Without a target agent the
 * insertion goes straight into the currently focused editable (the radial
 * prompt picker semantics). Resolves `true` when some attempt inserted.
 */
function insertTranscript(
  text: string,
  targetAgentId: string | null,
  deps: TranscriptionDeps = {},
): Promise<boolean> {
  const focusComposer = deps.focusComposer ?? focusDictationComposer;
  const insertText = deps.insertText ?? ((value: string) => insertTranscriptText(value));
  if (targetAgentId === null) return Promise.resolve(insertText(text));
  focusComposer(targetAgentId);
  return new Promise((resolve) => {
    let remaining = TRANSCRIPT_INSERT_DELAYS_MS.length;
    let done = false;
    for (const delay of TRANSCRIPT_INSERT_DELAYS_MS) {
      setTimeout(() => {
        if (done) return;
        if (insertText(text)) {
          done = true;
          resolve(true);
          return;
        }
        remaining -= 1;
        if (remaining === 0) resolve(false);
      }, delay);
    }
  });
}

/**
 * Trigger the target composer's send: focus it (same retry cadence as the
 * insertion) and dispatch the synthetic Enter once focus has had time to
 * land. Without a target agent the send goes to the currently focused
 * editable. Resolves `true` when some attempt reached a focused editable.
 */
function triggerComposerSend(
  targetAgentId: string | null,
  deps: TranscriptionDeps = {},
): Promise<boolean> {
  const focusComposer = deps.focusComposer ?? focusDictationComposer;
  const send = deps.sendComposer ?? (() => sendFocusedComposer());
  if (targetAgentId === null) return Promise.resolve(send());
  focusComposer(targetAgentId);
  return new Promise((resolve) => {
    let remaining = TRANSCRIPT_INSERT_DELAYS_MS.length;
    let done = false;
    for (const delay of TRANSCRIPT_INSERT_DELAYS_MS) {
      setTimeout(() => {
        if (done) return;
        if (send()) {
          done = true;
          resolve(true);
          return;
        }
        remaining -= 1;
        if (remaining === 0) resolve(false);
      }, delay);
    }
  });
}

/**
 * Insert the transcript into a prompt surface's editor (the one-shot
 * prompt dictation target): focus it, then attempt the focused-editable
 * caret insertion on the same retry cadence as the composer path (an
 * immediate attempt would race the focus landing). Resolves `true` when
 * some attempt inserted.
 */
function insertTranscriptIntoPrompt(
  text: string,
  target: PromptDictationTarget,
  deps: TranscriptionDeps = {},
): Promise<boolean> {
  const insertText = deps.insertText ?? ((value: string) => insertTranscriptText(value));
  target.focus();
  return new Promise((resolve) => {
    let remaining = TRANSCRIPT_INSERT_DELAYS_MS.length;
    let done = false;
    for (const delay of TRANSCRIPT_INSERT_DELAYS_MS) {
      setTimeout(() => {
        if (done) return;
        target.focus();
        if (insertText(text)) {
          done = true;
          resolve(true);
          return;
        }
        remaining -= 1;
        if (remaining === 0) resolve(false);
      }, delay);
    }
  });
}

/**
 * Handle one finished recording end-to-end: show the "Transcribing…" HUD,
 * call `voice.transcribe` with the gathered context, insert the transcript
 * into the composer captured as the target at recording-finish time, and
 * surface failures as toasts. With `autoSend` the composer's send is
 * triggered after a successful insertion (the composer is focused at that
 * point, so the send lands there); an empty transcript with `autoSend`
 * still sends the composer's current content. Exported for tests.
 *
 * A registered prompt dictation target (a workspace-creation prompt started
 * this dictation) is consumed up front — synchronously, before any await —
 * and overrides the agent-composer routing: the transcript lands in that
 * prompt's editor instead, and `autoSend` never fires (creating a workspace
 * is an explicit act).
 *
 * Without a prompt target, focus inside a modal dialog overlay
 * (`[role="dialog"]`, e.g. the New Space modal) — captured synchronously at
 * recording-finish time — also bypasses the agent-composer routing: the
 * transcript is inserted at the focused editable's caret so focus is never
 * stolen from the modal, and `autoSend` is suppressed for the same reason
 * as the prompt target (intent-hq/monorepo#1461).
 *
 * The agent-composer routing itself prefers the composer dictation target —
 * the agentId of the composer whose mic button started the session, also
 * consumed one-shot up front — over the store-resolved active agent, so the
 * transcript lands in the composer that started the dictation even when
 * `activeAgentId` points elsewhere by finish time. Hardware-PTT sessions
 * register no capture and keep the `resolveTargetAgentId` fallback.
 *
 * The run registers itself with the cancellation seam
 * (transcription-cancellation): `cancelActiveTranscription` — the mic
 * buttons' cancel-while-transcribing affordance — settles the in-flight
 * state immediately and abandons the session, after which the resolved or
 * rejected transcribe result is discarded (never inserted, no toast).
 */
export async function handleFinishedRecording(
  recording: VoiceRecordingResult,
  deps: TranscriptionDeps = {},
  options: TranscriptionFlowOptions = {},
  /** @internal A retry reuses the first run's destination instead of re-resolving it. */
  pinnedRoute?: PinnedRoute,
): Promise<void> {
  const dispatch = deps.dispatch ?? ((action: unknown) => appStore.dispatch(action as never));
  const transcribe = deps.transcribe ?? transcribeWithSelectedEngine;
  const explicitTarget = options.target;
  if (explicitTarget && !explicitTarget.isActive()) return;
  const promptTarget = explicitTarget ? null : consumePromptDictationTarget();
  // Explicit destinations own their session; ordinary focus routing consumes
  // its one-shot agent capture even when a higher-precedence prompt wins.
  const composerAgentId = explicitTarget ? null : consumeComposerDictationTarget();
  // Captured synchronously at recording-finish time, before any await —
  // the modal is what holds focus right now, whatever happens later.
  const dialogFocused = pinnedRoute?.dialogFocused ?? isFocusInsideDialog();

  const state = appStore.state as unknown as VoiceContextState;
  const getCurrentWorkspaceId = deps.getCurrentWorkspaceId ?? getVisibleWorkspaceId;
  const routeWorkspaceId = pinnedRoute
    ? pinnedRoute.workspaceId
    : (explicitTarget?.workspaceId ?? getCurrentWorkspaceId());
  // A focused modal keeps the insertion: null target → focused-editable
  // caret path, never `focusAgentComposer` stealing focus from the modal.
  const targetAgentId = pinnedRoute
    ? pinnedRoute.targetAgentId
    : dialogFocused
      ? null
      : (composerAgentId ?? resolveTargetAgentId(state, routeWorkspaceId));
  const context = gatherTranscriptionContext(state, routeWorkspaceId);
  // The active workspace (chief excluded, same rule as the context) opts the
  // call into workspace-vocabulary biasing on both engines (§5.41
  // `voice.transcribe` `workspaceId`).
  const workspaceId = normalizedWorkspaceId(routeWorkspaceId) ?? undefined;

  const hudLabel = m.hardwareConsole_voice_transcribing_label();
  dispatch(voiceTranscriptionStarted());
  dispatch(actionHudShown(hudLabel));
  // The action-key saga hides the HUD after ~1.2s of inactivity;
  // re-dispatching the same label re-arms its timer without state churn.
  const hudRefresh = setInterval(
    () => dispatch(actionHudShown(hudLabel)),
    TRANSCRIBING_HUD_REFRESH_MS,
  );
  // Single idempotent reset for the in-flight state, guaranteed by the
  // finally below so no exit path (helper crash, insertion throw, toast
  // import failure) can leave the "Transcribing…" HUD stuck.
  let settled = false;
  const settle = () => {
    if (settled) return;
    settled = true;
    clearInterval(hudRefresh);
    dispatch(voiceTranscriptionFinished());
    dispatch(actionHudHidden());
    explicitTarget?.onFinished?.();
  };
  // Register the run as the cancellable in-flight session: the mic
  // buttons' cancel affordance runs `settle` immediately (spinner clears,
  // a new recording can start) and abandons the session, so the checks
  // below discard the late-arriving result instead of applying it.
  const retryToastId = `${TRANSCRIPTION_TOAST_ID}:retry:${++retryToastSequence}`;
  let retryToastNotify: Awaited<ReturnType<typeof getToast>> | null = null;
  const clearRetryToast = () => {
    retryToastNotify?.dismiss(retryToastId);
    retryToastNotify = null;
  };
  let wakeBackoff: (() => void) | null = null;
  const sessionToken = beginTranscriptionSession(() => {
    logDictationEvent('transcribe.cancelled', {
      requestId: recording.requestId,
      outcome: 'user-cancelled',
    });
    settle();
    clearRetryToast();
    wakeBackoff?.();
  });
  explicitTarget?.onStarted(() => {
    if (isTranscriptionSessionCurrent(sessionToken)) cancelActiveTranscription();
  });

  const isAbandoned = () =>
    !isTranscriptionSessionCurrent(sessionToken) ||
    (explicitTarget !== undefined && !explicitTarget.isActive());
  // A prompt that reports issues inline sits in a modal, whose scrim hides
  // toasts; its spinner covers the retries.
  const reportIssue = promptTarget?.onIssue;
  // Run the same audio again into the same destination. A retry never
  // auto-sends: the user may have moved on since the first attempt.
  const retry = () => {
    if (promptTarget) setPromptDictationTarget(promptTarget);
    void handleFinishedRecording(
      recording,
      deps,
      { ...options, autoSend: false },
      { workspaceId: routeWorkspaceId, targetAgentId, dialogFocused },
    );
  };
  const keptRecording = { blob: recording.blob, mimeType: recording.mimeType };
  const transcribeWithRetries = async (): Promise<{ text: string }> => {
    for (let attempt = 0; ; attempt += 1) {
      const attemptStartedAt = Date.now();
      try {
        return await transcribe(recording.blob, recording.mimeType, context, workspaceId, {
          requestId: recording.requestId,
          attempt: attempt + 1,
        });
      } catch (error) {
        const retryDelay = TRANSCRIBE_RETRY_DELAYS_MS[attempt];
        if (
          retryDelay === undefined ||
          isAbandoned() ||
          !isRetryableTranscriptionError(error) ||
          Date.now() - attemptStartedAt > TRANSCRIBE_RETRY_MAX_ATTEMPT_MS
        ) {
          throw error;
        }
        logger.warn('voice.transcribe failed; retrying', {
          requestId: recording.requestId,
          retry: attempt + 1,
          ...describeDictationError(error),
        });
        if (!reportIssue) {
          const notify = await getToast();
          if (isAbandoned()) throw error;
          notify.warning(
            m.hardwareConsole_voice_transcribeRetrying_warning({
              attempt: attempt + 1,
              max: TRANSCRIBE_RETRY_DELAYS_MS.length,
            }),
            { id: retryToastId, description: errorDetail(error) },
          );
          retryToastNotify = notify;
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, retryDelay);
          wakeBackoff = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        wakeBackoff = null;
        if (isAbandoned()) throw error;
      }
    }
  };

  try {
    const result = await transcribeWithRetries();
    clearRetryToast();
    if (isAbandoned()) {
      logDictationEvent('transcribe.cancelled', {
        requestId: recording.requestId,
        outcome: 'result-discarded',
      });
      return;
    }
    settle();
    const text = result.text;
    const insertTarget = explicitTarget
      ? 'explicit'
      : promptTarget
        ? 'prompt'
        : dialogFocused
          ? 'dialog'
          : targetAgentId !== null
            ? 'agent-composer'
            : 'focused-editable';
    if (typeof text !== 'string' || text.trim().length === 0) {
      logDictationEvent('insert.skipped', {
        requestId: recording.requestId,
        reason: 'empty-transcript',
        target: insertTarget,
        recordedMs: recording.durationMs,
        bytes: recording.blob.size,
        autoSend: options.autoSend === true,
      });
      if (reportIssue) {
        reportIssue({
          message: m.hardwareConsole_voice_noSpeech_message(),
          detail: m.hardwareConsole_voice_recordingKept_description(),
          recording: keptRecording,
          retry,
        });
      } else {
        void getToast().then((notify) =>
          notify.info(m.hardwareConsole_voice_noSpeech_message(), {
            id: TRANSCRIPTION_TOAST_ID,
            action: voiceSettingsToastAction(),
          }),
        );
      }
      if (options.autoSend && !explicitTarget && !promptTarget && !dialogFocused) {
        await triggerComposerSend(targetAgentId, deps);
      }
      return;
    }
    if (explicitTarget) {
      const active = explicitTarget.isActive();
      if (active) explicitTarget.insertText(text);
      logDictationEvent(active ? 'insert.succeeded' : 'insert.failed', {
        requestId: recording.requestId,
        target: insertTarget,
        textChars: text.trim().length,
        reason: active ? undefined : 'target-inactive',
      });
      return;
    }
    const insertStartedAt = Date.now();
    // A retry inserts only where the first attempt was headed: its prompt, or
    // its agent while that agent is still the visible active one. Anything
    // else (another agent, a focused editable that may have changed) falls
    // back to the clipboard below.
    const retryRouteGone =
      pinnedRoute !== undefined &&
      !promptTarget &&
      (targetAgentId === null ||
        getCurrentWorkspaceId() !== routeWorkspaceId ||
        resolveTargetAgentId(appStore.state as unknown as VoiceContextState, routeWorkspaceId) !==
          targetAgentId);
    const inserted = retryRouteGone
      ? false
      : promptTarget
        ? await insertTranscriptIntoPrompt(text, promptTarget, deps)
        : await insertTranscript(text, targetAgentId, deps);
    logDictationEvent(inserted ? 'insert.succeeded' : 'insert.failed', {
      requestId: recording.requestId,
      target: insertTarget,
      textChars: text.trim().length,
      waitedMs: Date.now() - insertStartedAt,
      reason: inserted ? undefined : retryRouteGone ? 'retry-target-gone' : 'no-focused-editable',
      autoSend: options.autoSend === true,
    });
    if (!inserted) {
      logger.warn('Transcript insertion failed: no focused composer after retries');
      // Fail-soft clipboard fallback so the transcript is never stranded in
      // the toast description alone: on a successful copy the toast says so;
      // a clipboard failure degrades to the original insert-failed toast.
      const copyToClipboard = deps.copyToClipboard ?? writeTextToClipboard;
      let copied = false;
      try {
        await copyToClipboard(text);
        copied = true;
      } catch (clipboardError) {
        logger.warn('Clipboard fallback for the failed insertion also failed', {
          error: clipboardError,
        });
      }
      const message = copied
        ? m.hardwareConsole_voice_insertFailedCopied_error()
        : m.hardwareConsole_voice_insertFailed_error();
      if (reportIssue) {
        reportIssue({ message, detail: text, recording: keptRecording, retry });
        return;
      }
      const notify = await getToast();
      notify.error(message, { id: TRANSCRIPTION_TOAST_ID, description: text });
      return;
    }
    // The successful insertion leaves the composer focused, so the send
    // lands on it directly — no focus retry cadence needed. A focused modal
    // suppresses the send like the prompt target: a synthetic Enter must
    // not submit the modal form.
    if (options.autoSend && !promptTarget && !dialogFocused) {
      const send = deps.sendComposer ?? (() => sendFocusedComposer());
      send();
    }
  } catch (error) {
    clearRetryToast();
    if (isAbandoned()) {
      logDictationEvent('transcribe.cancelled', {
        requestId: recording.requestId,
        outcome: 'failure-discarded',
        ...describeDictationError(error),
      });
      return;
    }
    settle();
    logger.error('voice.transcribe failed', {
      requestId: recording.requestId,
      ...describeDictationError(error),
    });
    let message: string;
    // Configuration failures point at Settings; everything else can retry
    // on the same audio, so the recording is never lost to a failed request.
    let settingsAction = true;
    if (error instanceof OsTranscriptionError && error.code === 'authorization-denied') {
      // The Settings Voice section explains the System Settings grant and
      // offers the engine/key alternatives.
      message = m.hardwareConsole_voice_osAuthDenied_error();
    } else if (error instanceof OsTranscriptionError && OS_ENGINE_GONE_CODES.has(error.code)) {
      // The user's explicit OS-engine choice is honored — never a silent
      // fallback to the cloud path — so an unavailable engine fails clearly.
      message = m.hardwareConsole_voice_osUnavailable_error();
    } else if (isWhisperModelMissingError(error)) {
      message = m.hardwareConsole_voice_whisperModelMissing_error();
    } else if (isNoApiKeyError(error)) {
      message = m.hardwareConsole_voice_noKey_error();
    } else {
      message = m.hardwareConsole_voice_transcribeFailed_error();
      settingsAction = false;
    }
    if (reportIssue) {
      reportIssue({
        message,
        detail: errorDetail(error),
        recording: keptRecording,
        retry,
        needsSettings: settingsAction,
      });
      return;
    }
    const notify = await getToast();
    notify.error(message, {
      id: TRANSCRIPTION_TOAST_ID,
      description: errorDetail(error),
      action: settingsAction
        ? voiceSettingsToastAction()
        : { label: m.hardwareConsole_voice_retry_label(), onClick: retry },
    });
  } finally {
    endTranscriptionSession(sessionToken);
    settle();
  }
}

/**
 * Trigger-agnostic entry point for a finished dictation: any trigger
 * (hardware gesture decoder, composer mic latch button) calls this with the
 * captured recording and the gesture-decided options. `recording: null` is
 * the degenerate case — nothing was captured (or the audio was discarded as
 * too short) but the gesture still asked to send, so the composer's current
 * content is sent as-is. Focus inside a modal dialog overlay suppresses
 * that send entirely — same rule as `handleFinishedRecording`: no composer
 * focus steal, no synthetic Enter into the modal form
 * (intent-hq/monorepo#1461).
 */
export async function runTranscriptionFlow(
  recording: VoiceRecordingResult | null,
  options: TranscriptionFlowOptions = {},
  deps: TranscriptionDeps = {},
): Promise<void> {
  if (recording === null) {
    if (!options.autoSend || isFocusInsideDialog()) return;
    const state = appStore.state as unknown as VoiceContextState;
    const workspaceId = (deps.getCurrentWorkspaceId ?? getVisibleWorkspaceId)();
    await triggerComposerSend(resolveTargetAgentId(state, workspaceId), deps);
    return;
  }
  await handleFinishedRecording(recording, deps, options);
}
