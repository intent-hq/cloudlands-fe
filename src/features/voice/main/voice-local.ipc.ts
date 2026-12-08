/**
 * Local OS transcription IPC — macOS Speech.framework via the bundled
 * `intent-speech-helper` CLI (resources/speech/transcribe.swift).
 *
 * `voice:local-available` reports whether the engine can run on this host
 * (macOS, helper binary present, and the app's Info.plist declares
 * NSSpeechRecognitionUsageDescription, without which macOS kills the helper
 * on its first Speech call) — fs reads only, it never spawns the helper. `voice:transcribe-local` writes the renderer's recorded audio to a
 * temp file, spawns the helper, and returns its JSON result.
 * `voice:request-local-authorization` spawns the helper in its
 * authorization-only mode (`--request-authorization`) so the macOS speech
 * recognition TCC prompt fires when the user ENABLES the OS engine, not
 * mid-dictation. Responses are shaped `{ success, ... }` (safe-handler
 * idiom) so renderer callers surface typed error codes instead of opaque
 * IPC rejections. Error codes mirror the helper's:
 *   unsupported-platform | helper-missing | authorization-denied |
 *   recognizer-unavailable | audio-unreadable | recognition-failed, plus
 *   helper-crashed when the helper is killed by a signal (e.g. the TCC abort).
 */
import { app, ipcMain } from 'electron';
import { execFile } from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { VOICE_CHANNELS } from '../../../shared/ipc/channels';
import {
  VoiceLocalAvailableSchema,
  VoiceRequestLocalAuthorizationSchema,
  VoiceTranscribeLocalSchema,
} from '../../../main/ipc-schemas';
import { createValidatedHandler } from '../../../main/ipc-validation-middleware';
import { Logger } from '../../../shared/logger';

const logger = new Logger('VoiceLocalIPC');

/**
 * Helper exit ceiling: the helper's own per-attempt watchdogs cap at
 * 30s (on-device) + 60s (server fallback) = 90s worst case.
 */
const HELPER_TIMEOUT_MS = 120_000;

const KNOWN_ERROR_CODES = new Set([
  'authorization-denied',
  'recognizer-unavailable',
  'audio-unreadable',
  'recognition-failed',
  'bad-arguments',
]);

export interface VoiceTranscribeLocalSuccess {
  success: true;
  text: string;
  durationMs: number | null;
}

export interface VoiceTranscribeLocalFailure {
  success: false;
  error: { code: string; message: string };
}

/** SFSpeechRecognizer authorization statuses reported by the helper. */
type OsSpeechAuthorizationStatus = 'authorized' | 'denied' | 'restricted' | 'notDetermined';

const AUTHORIZATION_STATUSES = new Set<string>([
  'authorized',
  'denied',
  'restricted',
  'notDetermined',
]);

export interface VoiceRequestLocalAuthorizationSuccess {
  success: true;
  status: OsSpeechAuthorizationStatus;
}

/**
 * Where the helper binary may live. Packaged: mac extraResources. Dev: the
 * staging dir from build-speech-helper.cjs at the project root — the dev
 * launcher starts Electron with `dist/main/index.js`, so app.getAppPath()
 * is `<root>/dist/main` and the root sits two levels up (same resolution as
 * system.ipc.ts's CLI install path); the appPath-relative candidate covers
 * `electron .` launches where appPath IS the project root.
 */
function helperPathCandidates(): string[] {
  if (app.isPackaged) {
    return [path.join(process.resourcesPath, 'speech-helper', 'intent-speech-helper')];
  }
  return [
    path.join(app.getAppPath(), '..', '..', 'resources', 'speech-helper', 'intent-speech-helper'),
    path.join(app.getAppPath(), 'resources', 'speech-helper', 'intent-speech-helper'),
  ];
}

const SPEECH_USAGE_KEY = 'NSSpeechRecognitionUsageDescription';

/**
 * Whether the app bundle macOS holds responsible for the helper declares the
 * speech usage description. A dev Electron.app whose plist lost the key (see
 * scripts/patch-dev-electron-plist.cjs) aborts every transcription. Binary and
 * XML plists both store the key as plain bytes. Outside an app bundle the
 * check cannot tell, so it does not hide the engine.
 */
async function appDeclaresSpeechUsage(): Promise<boolean> {
  const marker = '.app/Contents/';
  const index = process.execPath.indexOf(marker);
  if (index < 0) return true;
  const plistPath = path.join(process.execPath.slice(0, index + marker.length), 'Info.plist');
  try {
    return (await fs.readFile(plistPath)).includes(SPEECH_USAGE_KEY);
  } catch {
    return true;
  }
}

/**
 * Set once the helper is killed by a signal: it fails the same way until the
 * app restarts, so later availability probes (a reopened Settings page, a
 * reloaded window) keep the engine hidden.
 */
let helperCrashedThisSession = false;

/** Whether OS dictation can run here: macOS, helper present, usage description declared. */
export async function isOsTranscriptionUsable(): Promise<boolean> {
  if (process.platform !== 'darwin') return false;
  if (helperCrashedThisSession) return false;
  if ((await resolveHelperPath()) === null) return false;
  if (!(await appDeclaresSpeechUsage())) {
    logger.warn(`OS dictation hidden: the app Info.plist lacks ${SPEECH_USAGE_KEY}`);
    return false;
  }
  return true;
}

/** A helper killed by a signal it did not get from our timeout (e.g. the TCC abort). */
function isHelperCrash(error: unknown): boolean {
  const failure = error as { signal?: unknown; killed?: unknown };
  return typeof failure?.signal === 'string' && failure.killed !== true;
}

/** First existing candidate, or null when the helper is not built/bundled. */
async function resolveHelperPath(): Promise<string | null> {
  for (const candidate of helperPathCandidates()) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Not here — try the next candidate.
    }
  }
  return null;
}

const MIME_EXTENSIONS: ReadonlyArray<[RegExp, string]> = [
  [/audio\/wav|audio\/x-wav|audio\/wave/i, '.wav'],
  [/audio\/mp4|audio\/m4a|audio\/x-m4a|audio\/aac/i, '.m4a'],
  [/audio\/mpeg|audio\/mp3/i, '.mp3'],
  [/audio\/webm/i, '.webm'],
  [/audio\/ogg/i, '.ogg'],
];

function extensionForMime(mimeType: string): string {
  for (const [pattern, ext] of MIME_EXTENSIONS) {
    if (pattern.test(mimeType)) return ext;
  }
  return '.dat';
}

function runHelper(
  helperPath: string,
  args: string[],
): Promise<{ stdout: string; exitCode: number }> {
  return new Promise((resolve, reject) => {
    execFile(
      helperPath,
      args,
      { timeout: HELPER_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (typeof stderr === 'string' && stderr.trim().length > 0) {
          // The helper's diagnostics (e.g. requested-locale resolution or the
          // system-locale fallback) go to stderr — surface them in the main
          // log so a "wrong language" report has a trail.
          logger.warn('speech helper stderr', { stderr: stderr.trim() });
        }
        if (error && typeof error.code !== 'number') {
          // Spawn failure or timeout kill — no parseable helper output.
          reject(error);
          return;
        }
        resolve({ stdout, exitCode: error && typeof error.code === 'number' ? error.code : 0 });
      },
    );
  });
}

export async function transcribeWithOsHelper(
  audioBase64: string,
  mimeType: string,
  contextualStrings?: string[],
  locale?: string,
): Promise<VoiceTranscribeLocalSuccess | VoiceTranscribeLocalFailure> {
  if (process.platform !== 'darwin') {
    return {
      success: false,
      error: { code: 'unsupported-platform', message: 'OS dictation requires macOS' },
    };
  }
  const helperPath = await resolveHelperPath();
  if (helperPath === null) {
    return {
      success: false,
      error: {
        code: 'helper-missing',
        message: `speech helper not found (checked ${helperPathCandidates().join(', ')})`,
      },
    };
  }

  const tempFile = path.join(
    os.tmpdir(),
    `intent-dictation-${Date.now()}-${Math.random().toString(36).slice(2)}${extensionForMime(mimeType)}`,
  );
  try {
    // Recorded speech is sensitive — owner-only perms for the transcription window.
    await fs.writeFile(tempFile, Buffer.from(audioBase64, 'base64'), { mode: 0o600 });
    const args = [tempFile];
    if (contextualStrings && contextualStrings.length > 0) {
      args.push('--contextual-strings', JSON.stringify(contextualStrings));
    }
    if (locale && locale.trim().length > 0) {
      args.push('--locale', locale.trim());
    }
    const { stdout, exitCode } = await runHelper(helperPath, args);
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(stdout.trim());
    } catch {
      logger.error('speech helper produced unparseable output', { exitCode });
      return {
        success: false,
        error: { code: 'recognition-failed', message: 'speech helper produced no result' },
      };
    }
    if (exitCode !== 0 || typeof parsed.error === 'string') {
      const code = KNOWN_ERROR_CODES.has(parsed.error as string)
        ? (parsed.error as string)
        : 'recognition-failed';
      const message = typeof parsed.message === 'string' ? parsed.message : 'transcription failed';
      logger.warn('speech helper reported an error', { code, message });
      return { success: false, error: { code, message } };
    }
    return {
      success: true,
      text: typeof parsed.text === 'string' ? parsed.text : '',
      durationMs: typeof parsed.durationMs === 'number' ? parsed.durationMs : null,
    };
  } catch (error) {
    logger.error('speech helper invocation failed', { error });
    if (isHelperCrash(error)) {
      helperCrashedThisSession = true;
      return {
        success: false,
        error: {
          code: 'helper-crashed',
          message: `speech helper was terminated (${String((error as { signal: string }).signal)})`,
        },
      };
    }
    return {
      success: false,
      error: {
        code: 'recognition-failed',
        message: error instanceof Error ? error.message : 'speech helper invocation failed',
      },
    };
  } finally {
    await fs.unlink(tempFile).catch(() => undefined);
  }
}

/**
 * Spawn the helper in authorization-only mode: triggers the macOS speech
 * recognition TCC prompt (when not yet determined) and reports the resulting
 * status without touching any audio. Same platform/helper-missing guards as
 * the transcribe path.
 */
export async function requestOsSpeechAuthorization(): Promise<
  VoiceRequestLocalAuthorizationSuccess | VoiceTranscribeLocalFailure
> {
  if (process.platform !== 'darwin') {
    return {
      success: false,
      error: { code: 'unsupported-platform', message: 'OS dictation requires macOS' },
    };
  }
  const helperPath = await resolveHelperPath();
  if (helperPath === null) {
    return {
      success: false,
      error: {
        code: 'helper-missing',
        message: `speech helper not found (checked ${helperPathCandidates().join(', ')})`,
      },
    };
  }
  try {
    const { stdout, exitCode } = await runHelper(helperPath, ['--request-authorization']);
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(stdout.trim());
    } catch {
      logger.error('speech helper produced unparseable authorization output', { exitCode });
      return {
        success: false,
        error: { code: 'authorization-failed', message: 'speech helper produced no status' },
      };
    }
    if (typeof parsed.status === 'string' && AUTHORIZATION_STATUSES.has(parsed.status)) {
      return { success: true, status: parsed.status as OsSpeechAuthorizationStatus };
    }
    logger.warn('speech helper reported an unknown authorization status', { parsed });
    return {
      success: false,
      error: { code: 'authorization-failed', message: 'unknown authorization status' },
    };
  } catch (error) {
    logger.error('speech helper authorization request failed', { error });
    return {
      success: false,
      error: {
        code: 'authorization-failed',
        message: error instanceof Error ? error.message : 'authorization request failed',
      },
    };
  }
}

/** Register the local transcription IPC handlers. */
export function registerVoiceLocalHandlers(): void {
  ipcMain.handle(
    VOICE_CHANNELS.LOCAL_AVAILABLE,
    createValidatedHandler(
      VoiceLocalAvailableSchema,
      async () => ({
        success: true,
        available: await isOsTranscriptionUsable(),
      }),
      VOICE_CHANNELS.LOCAL_AVAILABLE,
    ),
  );

  ipcMain.handle(
    VOICE_CHANNELS.TRANSCRIBE_LOCAL,
    createValidatedHandler(
      VoiceTranscribeLocalSchema,
      async (_event, request) =>
        transcribeWithOsHelper(
          request.audioBase64,
          request.mimeType,
          request.contextualStrings,
          request.locale,
        ),
      VOICE_CHANNELS.TRANSCRIBE_LOCAL,
    ),
  );

  ipcMain.handle(
    VOICE_CHANNELS.REQUEST_LOCAL_AUTHORIZATION,
    createValidatedHandler(
      VoiceRequestLocalAuthorizationSchema,
      async () => requestOsSpeechAuthorization(),
      VOICE_CHANNELS.REQUEST_LOCAL_AUTHORIZATION,
    ),
  );
}
