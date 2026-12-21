/**
 * Tests for the push-to-talk transcription flow (`voice.transcribe`,
 * PROTOCOL §5.41): context gathering off store state, the exact wire request
 * through the AppClient seam (channel + params), HUD lifecycle, composer
 * insertion (insert-for-review, never auto-send), and the error toasts
 * (no-key hint → Settings, provider failure).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCollection } from '@themislib/themis/utils/collections/collection-utils';
import { IPC_CHANNELS } from '$shared/ipc-registry';
import { m } from '$shared/paraglide/messages.js';

interface MockVoiceState {
  tabState: { currentTabId: string | null };
  workspace: { workspaces: ReturnType<typeof createCollection> };
  workspaceAgents: {
    byWorkspaceId: Record<string, { foregroundAgentIds: string[]; activeAgentId: string | null }>;
  };
  agentSessions: { byAgentId: Record<string, { name?: string }> };
  voiceSettings?: {
    engine?: string;
    vocabulary?: string[] | null;
    isLoading?: boolean;
    available?: boolean;
    osEngineAvailable?: boolean;
    provider?: string;
    keyConfigured?: Record<string, boolean>;
    whisperModels?: ReturnType<typeof createCollection> | null;
    whisperModel?: string | null;
  };
}

function baseState(): MockVoiceState {
  return {
    tabState: { currentTabId: 'ws-1' },
    workspace: {
      workspaces: createCollection('id', [
        { id: 'ws-1', title: 'Feature add', branch: 'feature-add' } as never,
      ]),
    },
    workspaceAgents: {
      byWorkspaceId: {
        'ws-1': { foregroundAgentIds: ['agent-a', 'agent-b'], activeAgentId: 'agent-a' },
      },
    },
    agentSessions: {
      byAgentId: { 'agent-a': { name: 'Coordinator' }, 'agent-b': { name: 'PTT hold action' } },
    },
  };
}

let mockState: MockVoiceState = baseState();
const dispatched: { type: string; payload?: unknown }[] = [];

vi.mock('$store/renderer/store', async () =>
  (await import('$store/renderer/utils/test-helpers/store-mock')).createAppStoreMockModule({
    state: () => mockState,
    dispatch: (action: { type: string }) => {
      dispatched.push(action);
      return action;
    },
  }),
);

const toastError = vi.fn();
const toastInfo = vi.fn();
const toastWarning = vi.fn();
const toastDismiss = vi.fn();
vi.mock('$lib/components/patterns/notify', () => ({
  notify: { error: toastError, warning: toastWarning, dismiss: toastDismiss, info: toastInfo },
}));

const transcribeWithOsMock = vi.fn();
vi.mock('$features/voice/os-transcription-service', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('$features/voice/os-transcription-service')>();
  return {
    ...original,
    transcribeWithOs: (...args: unknown[]) =>
      (transcribeWithOsMock as (...a: unknown[]) => Promise<unknown>)(...args),
  };
});

/** [4,5] stands in for the WAV the encoder produces ("BAU" in base64). */
const blobToWavMock = vi.fn<(blob: Blob) => Promise<ArrayBuffer>>(() =>
  Promise.resolve(new Uint8Array([4, 5]).buffer),
);
vi.mock('$features/voice/utils/wav-encoder', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$features/voice/utils/wav-encoder')>()),
  blobToWav: (blob: Blob) => blobToWavMock(blob),
}));

const getWorkspaceVocabularyTermsMock = vi.fn<(workspaceId: string) => Promise<string[]>>(() =>
  Promise.resolve([]),
);
vi.mock('$features/voice/workspace-vocabulary-service', () => ({
  getWorkspaceVocabularyTerms: (workspaceId: string) =>
    getWorkspaceVocabularyTermsMock(workspaceId),
}));

import {
  actionHudHidden,
  actionHudShown,
  voiceTranscriptionFinished,
  voiceTranscriptionStarted,
} from '$store/renderer/slices/hardware-console/hardware-console-slice';
import { setVoiceOsEngineAvailable } from '$store/renderer/slices/voice-settings/voice-settings-slice';
import {
  gatherTranscriptionContext,
  handleFinishedRecording,
  mergeOsContextualStrings,
  TRANSCRIBE_RETRY_DELAYS_MS,
  TRANSCRIBE_RETRY_MAX_ATTEMPT_MS,
  resolveTargetAgentId,
  runTranscriptionFlow,
} from '../transcription-service';
import {
  clearPromptDictationTarget,
  hasPromptDictationTarget,
  setPromptDictationTarget,
} from '../prompt-dictation-target';
import {
  clearComposerDictationTarget,
  hasComposerDictationTarget,
  setComposerDictationTarget,
} from '../composer-dictation-target';
import {
  cancelActiveTranscription,
  hasActiveTranscriptionSession,
  resetTranscriptionCancellation,
} from '../transcription-cancellation';

/** [1,2,3] encodes to "AQID" in standard padded base64. */
const RECORDING = {
  blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' }),
  mimeType: 'audio/webm',
  durationMs: 1800,
  requestId: 'dict-0123456789ab',
};

/** Diagnostics the flow passes to the transcribe seam on the first attempt. */
const FIRST_CALL = { requestId: RECORDING.requestId, attempt: 1 };

/** Daemon-canonical `voice.transcribe` result (PROTOCOL §5.41). */
const TRANSCRIBE_RESULT = {
  text: 'Bump the cloudlands-fe submodule and rerun clippy.',
  provider: 'elevenlabs' as const,
  durationMs: 3200,
};

beforeEach(() => {
  // The current workspace tab is on screen unless a scenario opens Home.
  window.history.replaceState(null, '', '/workspace/ws-1');
  mockState = baseState();
  dispatched.length = 0;
  getWorkspaceVocabularyTermsMock.mockResolvedValue([]);
});

afterEach(() => {
  clearPromptDictationTarget();
  clearComposerDictationTarget();
  resetTranscriptionCancellation();
  document.body.innerHTML = '';
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Mount a `[role="dialog"]` overlay with a focused textarea (modal focus). */
function focusEditableInDialog(): HTMLTextAreaElement {
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  const textarea = document.createElement('textarea');
  dialog.appendChild(textarea);
  document.body.appendChild(dialog);
  textarea.focus();
  return textarea;
}

describe('gatherTranscriptionContext', () => {
  it('composes keyterms from workspace title, branch, and visible agent names', () => {
    const context = gatherTranscriptionContext(mockState as never, 'ws-1');
    expect(context).toEqual({
      keyterms: ['Feature add', 'feature-add', 'Coordinator', 'PTT hold action'],
      prompt: 'Dictation in the "Feature add" workspace on branch feature-add.',
    });
  });

  it('dedupes keyterms case-insensitively and skips blank names', () => {
    mockState.agentSessions.byAgentId = {
      'agent-a': { name: 'FEATURE ADD' },
      'agent-b': { name: '  ' },
    };
    const context = gatherTranscriptionContext(mockState as never, 'ws-1');
    expect(context?.keyterms).toEqual(['Feature add', 'feature-add']);
  });

  it('returns undefined without an active workspace (context omitted per §5.41)', () => {
    mockState.tabState.currentTabId = null;
    expect(gatherTranscriptionContext(mockState as never, null)).toBeUndefined();
  });
});

describe('mergeOsContextualStrings', () => {
  it('merges in the §5.41 parity order: vocabulary → workspace terms → keyterms', () => {
    expect(
      mergeOsContextualStrings(['intentd', 'clippy'], ['TOON', 'cloudlands-fe'], ['Feature add']),
    ).toEqual(['intentd', 'clippy', 'TOON', 'cloudlands-fe', 'Feature add']);
  });

  it('dedupes case-insensitively (first spelling wins) and drops blank terms', () => {
    expect(
      mergeOsContextualStrings(
        ['Cloudlands', '  ', 'intentd'],
        ['INTENTD', 'toon'],
        ['CLOUDLANDS', ' intentd ', 'TOON', 'x'],
      ),
    ).toEqual(['Cloudlands', 'intentd', 'toon', 'x']);
  });

  it('handles a null vocabulary, null workspace terms, and missing keyterms', () => {
    expect(mergeOsContextualStrings(null, null, ['a'])).toEqual(['a']);
    expect(mergeOsContextualStrings(['b'], undefined, undefined)).toEqual(['b']);
    expect(mergeOsContextualStrings(null, ['ws'], undefined)).toEqual(['ws']);
    expect(mergeOsContextualStrings(null, null, undefined)).toEqual([]);
  });
});

describe('resolveTargetAgentId', () => {
  it('resolves the active workspace active agent', () => {
    expect(resolveTargetAgentId(mockState as never, 'ws-1')).toBe('agent-a');
  });

  it('is null without an active workspace', () => {
    mockState.tabState.currentTabId = null;
    expect(resolveTargetAgentId(mockState as never, null)).toBeNull();
  });
});

describe('handleFinishedRecording', () => {
  it('uses the route workspace for transcription when Redux active workspace is stale', async () => {
    mockState.tabState.currentTabId = 'ws-a';
    mockState.workspace.workspaces = createCollection('id', [
      { id: 'ws-a', title: 'Redux workspace', branch: 'redux-a' } as never,
      { id: 'ws-b', title: 'Route workspace', branch: 'route-b' } as never,
    ]);
    mockState.workspaceAgents.byWorkspaceId = {
      'ws-a': { foregroundAgentIds: ['agent-a'], activeAgentId: 'agent-a' },
      'ws-b': { foregroundAgentIds: ['agent-b'], activeAgentId: 'agent-b' },
    };
    mockState.agentSessions.byAgentId = {
      'agent-a': { name: 'Redux agent' },
      'agent-b': { name: 'Route agent' },
    };
    const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
    const focusComposer = vi.fn();
    const insertText = vi.fn().mockReturnValue(true);

    await handleFinishedRecording(RECORDING, {
      transcribe,
      focusComposer,
      insertText,
      getCurrentWorkspaceId: () => 'ws-b',
    });

    expect(transcribe).toHaveBeenCalledWith(
      RECORDING.blob,
      RECORDING.mimeType,
      {
        keyterms: ['Route workspace', 'route-b', 'Route agent'],
        prompt: 'Dictation in the "Route workspace" workspace on branch route-b.',
      },
      'ws-b',
      FIRST_CALL,
    );
    expect(focusComposer).toHaveBeenCalledWith('agent-b');
  });

  it('sends the exact §5.41 wire request through the AppClient seam and inserts the transcript', async () => {
    // Real LiveVoiceClient path: stub the electron bridge under the transport.
    const mockInvoke = vi.fn().mockResolvedValue({ ok: true, result: TRANSCRIBE_RESULT });
    vi.stubGlobal('window', { electronAPI: { invoke: mockInvoke, on: vi.fn(), offById: vi.fn() } });

    const focusComposer = vi.fn();
    const insertText = vi.fn().mockReturnValue(true);
    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, { focusComposer, insertText });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    expect(mockInvoke).toHaveBeenCalledWith(IPC_CHANNELS.BACKEND.REQUEST, {
      method: 'voice.transcribe',
      params: {
        audio: 'AQID',
        mimeType: 'audio/webm',
        context: {
          keyterms: ['Feature add', 'feature-add', 'Coordinator', 'PTT hold action'],
          prompt: 'Dictation in the "Feature add" workspace on branch feature-add.',
        },
        workspaceId: 'ws-1',
        requestId: 'dict-0123456789ab',
      },
      timeoutMs: 120_000,
    });
    expect(focusComposer).toHaveBeenCalledWith('agent-a');
    expect(insertText).toHaveBeenCalledWith(TRANSCRIBE_RESULT.text);
    expect(toastError).not.toHaveBeenCalled();
  });

  it('converts the recording to WAV and sends audio/wav when local Whisper is selected', async () => {
    mockState.voiceSettings = {
      engine: 'daemon',
      isLoading: false,
      available: true,
      osEngineAvailable: true,
      provider: 'whisper',
      keyConfigured: { elevenlabs: false, openai: false },
      whisperModels: createCollection('id', [{ id: 'base', state: 'ready' }]),
      whisperModel: 'base',
    };
    const mockInvoke = vi
      .fn()
      .mockResolvedValue({ ok: true, result: { ...TRANSCRIBE_RESULT, provider: 'whisper' } });
    vi.stubGlobal('window', { electronAPI: { invoke: mockInvoke, on: vi.fn(), offById: vi.fn() } });

    const insertText = vi.fn().mockReturnValue(true);
    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, { focusComposer: vi.fn(), insertText });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    expect(blobToWavMock).toHaveBeenCalledWith(RECORDING.blob);
    expect(mockInvoke).toHaveBeenCalledWith(
      IPC_CHANNELS.BACKEND.REQUEST,
      expect.objectContaining({
        method: 'voice.transcribe',
        params: expect.objectContaining({
          audio: 'BAU=',
          mimeType: 'audio/wav',
          provider: 'whisper',
        }),
      }),
    );
    expect(transcribeWithOsMock).not.toHaveBeenCalled();
    expect(insertText).toHaveBeenCalledWith(TRANSCRIBE_RESULT.text);
  });

  it('keeps the original recording format for cloud providers', async () => {
    mockState.voiceSettings = {
      engine: 'daemon',
      isLoading: false,
      available: true,
      osEngineAvailable: false,
      provider: 'openai',
      keyConfigured: { elevenlabs: false, openai: true },
    };
    const mockInvoke = vi.fn().mockResolvedValue({ ok: true, result: TRANSCRIBE_RESULT });
    vi.stubGlobal('window', { electronAPI: { invoke: mockInvoke, on: vi.fn(), offById: vi.fn() } });

    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      focusComposer: vi.fn(),
      insertText: vi.fn().mockReturnValue(true),
    });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    expect(blobToWavMock).not.toHaveBeenCalled();
    expect(mockInvoke).toHaveBeenCalledWith(
      IPC_CHANNELS.BACKEND.REQUEST,
      expect.objectContaining({
        params: expect.objectContaining({ mimeType: 'audio/webm', provider: 'openai' }),
      }),
    );
  });

  it('leaves the provider out when the daemon has no voice catalog', async () => {
    mockState.voiceSettings = {
      engine: 'daemon',
      isLoading: false,
      available: false,
      osEngineAvailable: false,
      provider: 'elevenlabs',
      keyConfigured: { elevenlabs: true, openai: false },
    };
    const mockInvoke = vi.fn().mockResolvedValue({ ok: true, result: TRANSCRIBE_RESULT });
    vi.stubGlobal('window', { electronAPI: { invoke: mockInvoke, on: vi.fn(), offById: vi.fn() } });

    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      focusComposer: vi.fn(),
      insertText: vi.fn().mockReturnValue(true),
    });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    const request = mockInvoke.mock.calls.find(
      ([, payload]) => (payload as { method?: string })?.method === 'voice.transcribe',
    )?.[1] as { params: Record<string, unknown> } | undefined;
    expect(request?.params).toBeDefined();
    expect('provider' in (request?.params ?? {})).toBe(false);
  });

  it('falls back to the OS engine when the Whisper model is not downloaded', async () => {
    mockState.voiceSettings = {
      engine: 'daemon',
      isLoading: false,
      osEngineAvailable: true,
      provider: 'whisper',
      keyConfigured: { elevenlabs: true, openai: true },
      whisperModels: createCollection('id', [{ id: 'base', state: 'absent' }]),
      whisperModel: 'base',
    };
    transcribeWithOsMock.mockResolvedValue({ text: 'os transcript', durationMs: 900 });
    const mockInvoke = vi.fn();
    vi.stubGlobal('window', { electronAPI: { invoke: mockInvoke, on: vi.fn(), offById: vi.fn() } });

    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      focusComposer: vi.fn(),
      insertText: vi.fn().mockReturnValue(true),
    });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    expect(mockInvoke).not.toHaveBeenCalled();
    expect(transcribeWithOsMock).toHaveBeenCalled();
  });

  it('does not retry an unreadable recording for local Whisper', async () => {
    mockState.voiceSettings = {
      engine: 'daemon',
      isLoading: false,
      available: true,
      osEngineAvailable: false,
      provider: 'whisper',
      whisperModels: createCollection('id', [{ id: 'base', state: 'ready' }]),
      whisperModel: 'base',
      keyConfigured: { elevenlabs: false, openai: false },
    };
    blobToWavMock.mockRejectedValueOnce(new Error('EncodingError: unable to decode'));
    const mockInvoke = vi.fn();
    vi.stubGlobal('window', { electronAPI: { invoke: mockInvoke, on: vi.fn(), offById: vi.fn() } });

    await handleFinishedRecording(RECORDING, { focusComposer: vi.fn(), insertText: vi.fn() });

    expect(blobToWavMock).toHaveBeenCalledTimes(1);
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(toastWarning).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith(
      m.hardwareConsole_voice_transcribeFailed_error(),
      expect.anything(),
    );
  });

  it('routes to the OS engine (context keyterms as contextual strings) when engine="os"', async () => {
    mockState.voiceSettings = { engine: 'os', osEngineAvailable: true };
    transcribeWithOsMock.mockResolvedValue({ text: 'local transcript', durationMs: 900 });
    const mockInvoke = vi.fn();
    vi.stubGlobal('window', { electronAPI: { invoke: mockInvoke, on: vi.fn(), offById: vi.fn() } });

    const focusComposer = vi.fn();
    const insertText = vi.fn().mockReturnValue(true);
    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, { focusComposer, insertText });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    expect(transcribeWithOsMock).toHaveBeenCalledWith(
      RECORDING.blob,
      ['Feature add', 'feature-add', 'Coordinator', 'PTT hold action'],
      undefined,
    );
    // The daemon wire path must not be touched by the OS engine.
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(insertText).toHaveBeenCalledWith('local transcript');
    expect(toastError).not.toHaveBeenCalled();
  });

  it('forwards the hydrated voice.language to the OS engine as the recognizer locale', async () => {
    mockState.voiceSettings = { engine: 'os', osEngineAvailable: true, language: 'de' };
    transcribeWithOsMock.mockResolvedValue({ text: 'hallo welt', durationMs: 900 });
    vi.stubGlobal('window', { electronAPI: { invoke: vi.fn(), on: vi.fn(), offById: vi.fn() } });

    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      focusComposer: vi.fn(),
      insertText: vi.fn().mockReturnValue(true),
    });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    expect(transcribeWithOsMock).toHaveBeenCalledWith(RECORDING.blob, expect.any(Array), 'de');
  });

  it('omits the OS engine locale when voice.language is blank or unset (system locale)', async () => {
    mockState.voiceSettings = { engine: 'os', osEngineAvailable: true, language: '  ' };
    transcribeWithOsMock.mockResolvedValue({ text: 'ok', durationMs: 900 });
    vi.stubGlobal('window', { electronAPI: { invoke: vi.fn(), on: vi.fn(), offById: vi.fn() } });

    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      focusComposer: vi.fn(),
      insertText: vi.fn().mockReturnValue(true),
    });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    expect(transcribeWithOsMock).toHaveBeenCalledWith(RECORDING.blob, expect.any(Array), undefined);
  });

  it('biases the hydrated voice.vocabulary into the OS engine contextual strings (vocabulary first, deduped)', async () => {
    mockState.voiceSettings = {
      engine: 'os',
      osEngineAvailable: true,
      vocabulary: ['intentd', 'Cloudlands', 'feature-add'],
    };
    transcribeWithOsMock.mockResolvedValue({ text: 'local transcript', durationMs: 900 });
    vi.stubGlobal('window', { electronAPI: { invoke: vi.fn(), on: vi.fn(), offById: vi.fn() } });

    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      focusComposer: vi.fn(),
      insertText: vi.fn().mockReturnValue(true),
    });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    expect(transcribeWithOsMock).toHaveBeenCalledWith(
      RECORDING.blob,
      ['intentd', 'Cloudlands', 'feature-add', 'Feature add', 'Coordinator', 'PTT hold action'],
      undefined,
    );
  });

  it('merges the workspace vocabulary between user vocabulary and keyterms on the OS path (§5.41 parity)', async () => {
    mockState.voiceSettings = { engine: 'os', osEngineAvailable: true, vocabulary: ['intentd'] };
    getWorkspaceVocabularyTermsMock.mockResolvedValue(['TOON', 'clippy', 'intentd']);
    transcribeWithOsMock.mockResolvedValue({ text: 'local transcript', durationMs: 900 });
    vi.stubGlobal('window', { electronAPI: { invoke: vi.fn(), on: vi.fn(), offById: vi.fn() } });

    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      focusComposer: vi.fn(),
      insertText: vi.fn().mockReturnValue(true),
    });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    expect(getWorkspaceVocabularyTermsMock).toHaveBeenCalledWith('ws-1');
    expect(transcribeWithOsMock).toHaveBeenCalledWith(
      RECORDING.blob,
      // user vocabulary → workspace terms (deduped) → dynamic keyterms
      ['intentd', 'TOON', 'clippy', 'Feature add', 'feature-add', 'Coordinator', 'PTT hold action'],
      undefined,
    );
  });

  it('proceeds without workspace terms when the vocabulary fetch degrades to [] (resilient fallback)', async () => {
    mockState.voiceSettings = { engine: 'os', osEngineAvailable: true, vocabulary: ['intentd'] };
    // The service seam folds fetch failures to [] — the flow never rejects.
    getWorkspaceVocabularyTermsMock.mockResolvedValue([]);
    transcribeWithOsMock.mockResolvedValue({ text: 'local transcript', durationMs: 900 });
    vi.stubGlobal('window', { electronAPI: { invoke: vi.fn(), on: vi.fn(), offById: vi.fn() } });

    const insertText = vi.fn().mockReturnValue(true);
    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, { focusComposer: vi.fn(), insertText });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    expect(transcribeWithOsMock).toHaveBeenCalledWith(
      RECORDING.blob,
      ['intentd', 'Feature add', 'feature-add', 'Coordinator', 'PTT hold action'],
      undefined,
    );
    expect(insertText).toHaveBeenCalledWith('local transcript');
    expect(toastError).not.toHaveBeenCalled();
  });

  it('skips the workspace vocabulary fetch without an active workspace', async () => {
    mockState.tabState.currentTabId = null;
    mockState.voiceSettings = { engine: 'os', osEngineAvailable: true, vocabulary: ['intentd'] };
    transcribeWithOsMock.mockResolvedValue({ text: 'local transcript', durationMs: 900 });
    vi.stubGlobal('window', { electronAPI: { invoke: vi.fn(), on: vi.fn(), offById: vi.fn() } });

    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      focusComposer: vi.fn(),
      insertText: vi.fn().mockReturnValue(true),
    });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    expect(getWorkspaceVocabularyTermsMock).not.toHaveBeenCalled();
    expect(transcribeWithOsMock).toHaveBeenCalledWith(RECORDING.blob, ['intentd'], undefined);
  });

  it('falls back to the OS engine when the daemon provider key is missing and OS is available', async () => {
    mockState.voiceSettings = {
      engine: 'daemon',
      isLoading: false,
      osEngineAvailable: true,
      provider: 'elevenlabs',
      keyConfigured: { elevenlabs: false, openai: false },
    };
    transcribeWithOsMock.mockResolvedValue({ text: 'fallback transcript', durationMs: 900 });
    const mockInvoke = vi.fn();
    vi.stubGlobal('window', { electronAPI: { invoke: mockInvoke, on: vi.fn(), offById: vi.fn() } });

    const insertText = vi.fn().mockReturnValue(true);
    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, { focusComposer: vi.fn(), insertText });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    // The daemon wire path must not be touched — the missing key would fail.
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(transcribeWithOsMock).toHaveBeenCalled();
    expect(insertText).toHaveBeenCalledWith('fallback transcript');
    expect(toastError).not.toHaveBeenCalled();
  });

  it('stays on the daemon when the selected provider key is configured (no OS detour)', async () => {
    mockState.voiceSettings = {
      engine: 'daemon',
      isLoading: false,
      osEngineAvailable: true,
      provider: 'elevenlabs',
      keyConfigured: { elevenlabs: true, openai: false },
    };
    const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
    const insertText = vi.fn().mockReturnValue(true);
    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      transcribe,
      focusComposer: vi.fn(),
      insertText,
    });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    expect(transcribe).toHaveBeenCalled();
    expect(transcribeWithOsMock).not.toHaveBeenCalled();
  });

  it('surfaces helper-missing from the OS engine as the unavailable toast — never a silent cloud fallback', async () => {
    mockState.voiceSettings = { engine: 'os', osEngineAvailable: true };
    const { OsTranscriptionError } = await import('$features/voice/os-transcription-service');
    transcribeWithOsMock.mockRejectedValue(
      new OsTranscriptionError('helper-missing', 'speech helper not found'),
    );
    const mockInvoke = vi.fn();
    vi.stubGlobal('window', { electronAPI: { invoke: mockInvoke, on: vi.fn(), offById: vi.fn() } });

    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      focusComposer: vi.fn(),
      insertText: vi.fn().mockReturnValue(true),
    });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    expect(mockInvoke).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith(
      m.hardwareConsole_voice_osUnavailable_error(),
      expect.objectContaining({
        description: 'speech helper not found',
        action: expect.objectContaining({
          label: m.hardwareConsole_voice_openSettings_label(),
        }),
      }),
    );
  });

  it('stops offering the OS engine when its helper crashes (TCC SIGABRT regression)', async () => {
    // voice-local.ipc.ts reports a signal-killed helper as helper-crashed. It
    // fails the same way every time, so the flow settles at once (no retries,
    // never a stuck "Transcribing…"), points at another provider, and marks
    // the OS engine unavailable so the next dictation uses the daemon.
    mockState.voiceSettings = { engine: 'os', osEngineAvailable: true };
    const { OsTranscriptionError } = await import('$features/voice/os-transcription-service');
    transcribeWithOsMock.mockRejectedValue(
      new OsTranscriptionError('helper-crashed', 'speech helper was terminated (SIGABRT)'),
    );
    vi.stubGlobal('window', { electronAPI: { invoke: vi.fn(), on: vi.fn(), offById: vi.fn() } });

    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      focusComposer: vi.fn(),
      insertText: vi.fn().mockReturnValue(true),
    });
    await vi.advanceTimersByTimeAsync(10_000);
    await flow;

    expect(transcribeWithOsMock).toHaveBeenCalledTimes(1);
    expect(dispatched.some((action) => action.type === voiceTranscriptionFinished.type)).toBe(true);
    expect(dispatched.some((action) => action.type === actionHudHidden.type)).toBe(true);
    expect(
      dispatched.some(
        (action) =>
          action.type === setVoiceOsEngineAvailable.type &&
          JSON.stringify(action.payload) === JSON.stringify([false]),
      ),
    ).toBe(true);
    expect(toastError).toHaveBeenCalledWith(
      m.hardwareConsole_voice_osUnavailable_error(),
      expect.objectContaining({ description: 'speech helper was terminated (SIGABRT)' }),
    );
  });

  it('clears the transcribing state even when the post-transcription insertion throws', async () => {
    // The finally-backed settle: an unexpected throw after a successful
    // transcription (e.g. insertion machinery) must still reset the state.
    // No active workspace → the insertion runs synchronously, so its throw
    // propagates into the flow instead of a timer callback.
    mockState.tabState.currentTabId = null;
    window.history.replaceState(null, '', '/');
    const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
    const insertText = vi.fn(() => {
      throw new Error('boom');
    });
    await handleFinishedRecording(RECORDING, {
      transcribe,
      insertText,
      focusComposer: vi.fn(),
    });
    expect(dispatched.some((action) => action.type === voiceTranscriptionFinished.type)).toBe(true);
    expect(dispatched.some((action) => action.type === actionHudHidden.type)).toBe(true);
    expect(toastError).toHaveBeenCalledWith(
      m.hardwareConsole_voice_transcribeFailed_error(),
      expect.objectContaining({ description: 'boom' }),
    );
  });

  it('surfaces authorization-denied from the OS engine as the System Settings toast', async () => {
    mockState.voiceSettings = { engine: 'os', osEngineAvailable: true };
    const { OsTranscriptionError } = await import('$features/voice/os-transcription-service');
    transcribeWithOsMock.mockRejectedValue(
      new OsTranscriptionError(
        'authorization-denied',
        'speech recognition authorization status: 1',
      ),
    );
    vi.stubGlobal('window', { electronAPI: { invoke: vi.fn(), on: vi.fn(), offById: vi.fn() } });

    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      focusComposer: vi.fn(),
      insertText: vi.fn().mockReturnValue(true),
    });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    expect(toastError).toHaveBeenCalledWith(
      m.hardwareConsole_voice_osAuthDenied_error(),
      expect.objectContaining({
        description: 'speech recognition authorization status: 1',
        action: expect.objectContaining({
          label: m.hardwareConsole_voice_openSettings_label(),
        }),
      }),
    );
  });

  it('shows the Transcribing… HUD while in flight and hides it after settle', async () => {
    const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
    const insertText = vi.fn().mockReturnValue(true);
    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      transcribe,
      insertText,
      focusComposer: vi.fn(),
    });
    expect(dispatched).toContainEqual(
      expect.objectContaining({
        type: actionHudShown.type,
        payload: [m.hardwareConsole_voice_transcribing_label()],
      }),
    );
    expect(dispatched.some((action) => action.type === voiceTranscriptionStarted.type)).toBe(true);
    expect(dispatched.some((action) => action.type === voiceTranscriptionFinished.type)).toBe(
      false,
    );
    await vi.advanceTimersByTimeAsync(1000);
    await flow;
    expect(dispatched.some((action) => action.type === actionHudHidden.type)).toBe(true);
    expect(dispatched.some((action) => action.type === voiceTranscriptionFinished.type)).toBe(true);
  });

  it('surfaces the structured no-API-key error (data.code, PROTOCOL §5.41) as a Settings hint toast', async () => {
    const transcribe = vi.fn().mockRejectedValue(
      Object.assign(new Error('Internal error'), {
        data: {
          code: 'voice-no-api-key',
          detail:
            'voice: no API key found for elevenlabs (set voice.elevenlabs.apiKey or ELEVENLABS_API_KEY)',
        },
      }),
    );
    await handleFinishedRecording(RECORDING, {
      transcribe,
      insertText: vi.fn(),
      focusComposer: vi.fn(),
    });
    expect(toastError).toHaveBeenCalledWith(
      m.hardwareConsole_voice_noKey_error(),
      expect.objectContaining({
        description:
          'voice: no API key found for elevenlabs (set voice.elevenlabs.apiKey or ELEVENLABS_API_KEY)',
      }),
    );
    expect(dispatched.some((action) => action.type === actionHudHidden.type)).toBe(true);
    expect(dispatched.some((action) => action.type === voiceTranscriptionFinished.type)).toBe(true);
  });

  it('surfaces the plain-string no-API-key error (older daemons) via the message sniff fallback', async () => {
    const transcribe = vi.fn().mockRejectedValue(
      Object.assign(new Error('Internal error'), {
        data: 'voice: no API key found for elevenlabs (set voice.elevenlabs.apiKey or ELEVENLABS_API_KEY)',
      }),
    );
    await handleFinishedRecording(RECORDING, {
      transcribe,
      insertText: vi.fn(),
      focusComposer: vi.fn(),
    });
    expect(toastError).toHaveBeenCalledWith(
      m.hardwareConsole_voice_noKey_error(),
      expect.objectContaining({ description: expect.stringMatching(/no API key/) }),
    );
    expect(dispatched.some((action) => action.type === actionHudHidden.type)).toBe(true);
    expect(dispatched.some((action) => action.type === voiceTranscriptionFinished.type)).toBe(true);
  });

  it('surfaces voice-whisper-model-missing as a download-in-Settings toast without retrying', async () => {
    const transcribe = vi.fn().mockRejectedValue(
      Object.assign(new Error('Internal error'), {
        data: {
          code: 'voice-whisper-model-missing',
          detail: 'local Whisper model base is not downloaded',
        },
      }),
    );
    await handleFinishedRecording(RECORDING, {
      transcribe,
      insertText: vi.fn(),
      focusComposer: vi.fn(),
    });
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(toastWarning).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith(
      m.hardwareConsole_voice_whisperModelMissing_error(),
      expect.objectContaining({
        description: 'local Whisper model base is not downloaded',
        action: expect.objectContaining({ onClick: expect.any(Function) }),
      }),
    );
  });

  it('does not show the no-key toast for a structured error with a different data.code', async () => {
    const transcribe = vi.fn().mockRejectedValue(
      Object.assign(new Error('Invalid params'), {
        data: { code: 'invalid-params', detail: 'audio must be non-empty base64' },
      }),
    );
    await handleFinishedRecording(RECORDING, {
      transcribe,
      insertText: vi.fn(),
      focusComposer: vi.fn(),
    });
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(toastError).toHaveBeenCalledWith(
      m.hardwareConsole_voice_transcribeFailed_error(),
      expect.objectContaining({ description: 'audio must be non-empty base64' }),
    );
  });

  it('surfaces provider failures as an error toast with the daemon detail', async () => {
    const transcribe = vi.fn().mockRejectedValue(
      Object.assign(new Error('Internal error'), {
        data: 'elevenlabs returned 401 Unauthorized: invalid key',
      }),
    );
    await handleFinishedRecording(RECORDING, {
      transcribe,
      insertText: vi.fn(),
      focusComposer: vi.fn(),
    });
    // A rejected key fails the same way on every attempt: no retry.
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(toastWarning).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith(
      m.hardwareConsole_voice_transcribeFailed_error(),
      expect.objectContaining({ description: 'elevenlabs returned 401 Unauthorized: invalid key' }),
    );
  });

  it('retries insertion after composer focus, copies to the clipboard, and toasts (with the text) when it never lands', async () => {
    const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
    const insertText = vi.fn().mockReturnValue(false);
    const copyToClipboard = vi.fn().mockResolvedValue(undefined);
    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      transcribe,
      insertText,
      focusComposer: vi.fn(),
      copyToClipboard,
    });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;
    expect(insertText).toHaveBeenCalledTimes(2);
    expect(copyToClipboard).toHaveBeenCalledWith(TRANSCRIBE_RESULT.text);
    expect(toastError).toHaveBeenCalledWith(
      m.hardwareConsole_voice_insertFailedCopied_error(),
      expect.objectContaining({ description: TRANSCRIBE_RESULT.text }),
    );
  });

  it('falls back to the original insert-failed toast when the clipboard write also fails', async () => {
    const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
    const insertText = vi.fn().mockReturnValue(false);
    const copyToClipboard = vi.fn().mockRejectedValue(new Error('clipboard unavailable'));
    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      transcribe,
      insertText,
      focusComposer: vi.fn(),
      copyToClipboard,
    });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;
    expect(copyToClipboard).toHaveBeenCalledWith(TRANSCRIBE_RESULT.text);
    expect(toastError).toHaveBeenCalledWith(
      m.hardwareConsole_voice_insertFailed_error(),
      expect.objectContaining({ description: TRANSCRIBE_RESULT.text }),
    );
  });

  it('skips insertion for an empty transcript and tells the user no speech was heard', async () => {
    const transcribe = vi.fn().mockResolvedValue({ ...TRANSCRIBE_RESULT, text: '  ' });
    const insertText = vi.fn();
    toastInfo.mockClear();
    await handleFinishedRecording(RECORDING, {
      transcribe,
      insertText,
      focusComposer: vi.fn(),
    });
    await vi.waitFor(() => expect(toastInfo).toHaveBeenCalledTimes(1));
    expect(insertText).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it('with autoSend, triggers the composer send after a successful insertion', async () => {
    const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
    const insertText = vi.fn().mockReturnValue(true);
    const sendComposer = vi.fn().mockReturnValue(true);
    vi.useFakeTimers();
    const flow = handleFinishedRecording(
      RECORDING,
      { transcribe, insertText, sendComposer, focusComposer: vi.fn() },
      { autoSend: true },
    );
    await vi.advanceTimersByTimeAsync(1000);
    await flow;
    expect(insertText).toHaveBeenCalledWith(TRANSCRIBE_RESULT.text);
    expect(sendComposer).toHaveBeenCalledTimes(1);
  });

  it('without autoSend, never triggers the composer send', async () => {
    const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
    const sendComposer = vi.fn();
    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      transcribe,
      insertText: vi.fn().mockReturnValue(true),
      sendComposer,
      focusComposer: vi.fn(),
    });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;
    expect(sendComposer).not.toHaveBeenCalled();
  });

  it('with autoSend, does not send when insertion never lands (transcript preserved in toast)', async () => {
    const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
    const sendComposer = vi.fn();
    const copyToClipboard = vi.fn().mockResolvedValue(undefined);
    vi.useFakeTimers();
    const flow = handleFinishedRecording(
      RECORDING,
      {
        transcribe,
        insertText: vi.fn().mockReturnValue(false),
        sendComposer,
        focusComposer: vi.fn(),
        copyToClipboard,
      },
      { autoSend: true },
    );
    await vi.advanceTimersByTimeAsync(1000);
    await flow;
    expect(sendComposer).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith(
      m.hardwareConsole_voice_insertFailedCopied_error(),
      expect.objectContaining({ description: TRANSCRIBE_RESULT.text }),
    );
  });
});

describe('handleFinishedRecording transcription retries', () => {
  const transientError = () =>
    Object.assign(new Error('Internal error'), { data: 'elevenlabs request timed out' });
  const retryToast = (attempt: number) =>
    m.hardwareConsole_voice_transcribeRetrying_warning({
      attempt,
      max: TRANSCRIBE_RETRY_DELAYS_MS.length,
    });

  it('retries a transient failure three times, toasting each retry, then shows the failure toast', async () => {
    const transcribe = vi.fn().mockRejectedValue(transientError());
    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      transcribe,
      insertText: vi.fn(),
      focusComposer: vi.fn(),
    });
    await vi.advanceTimersByTimeAsync(10_000);
    await flow;

    expect(TRANSCRIBE_RETRY_DELAYS_MS).toHaveLength(3);
    expect(transcribe).toHaveBeenCalledTimes(4);
    expect(toastWarning.mock.calls.map(([message]) => message)).toEqual([
      retryToast(1),
      retryToast(2),
      retryToast(3),
    ]);
    expect(toastWarning).toHaveBeenCalledWith(
      retryToast(1),
      expect.objectContaining({ description: 'elevenlabs request timed out' }),
    );
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastError).toHaveBeenCalledWith(
      m.hardwareConsole_voice_transcribeFailed_error(),
      expect.objectContaining({ description: 'elevenlabs request timed out' }),
    );
    // Retry toasts share one id, so each replaces the previous one; the
    // retry toast is cleared before the final failure toast appears.
    const retryIds = new Set(toastWarning.mock.calls.map(([, opts]) => opts.id));
    expect(retryIds.size).toBe(1);
    const [retryId] = retryIds;
    expect(toastDismiss).toHaveBeenCalledWith(retryId);
    expect(toastDismiss.mock.invocationCallOrder[0]).toBeLessThan(
      toastError.mock.invocationCallOrder[0],
    );
  });

  it('keeps the Transcribing… state until the retries finish', async () => {
    const transcribe = vi.fn().mockRejectedValue(transientError());
    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      transcribe,
      insertText: vi.fn(),
      focusComposer: vi.fn(),
    });
    await vi.advanceTimersByTimeAsync(TRANSCRIBE_RETRY_DELAYS_MS[0]);
    expect(dispatched.some((action) => action.type === voiceTranscriptionFinished.type)).toBe(
      false,
    );
    await vi.advanceTimersByTimeAsync(10_000);
    await flow;
    expect(dispatched.some((action) => action.type === voiceTranscriptionFinished.type)).toBe(true);
  });

  it('inserts the transcript and clears the retry toast when a retry succeeds', async () => {
    const transcribe = vi
      .fn()
      .mockRejectedValueOnce(transientError())
      .mockResolvedValueOnce(TRANSCRIBE_RESULT);
    const insertText = vi.fn().mockReturnValue(true);
    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      transcribe,
      insertText,
      focusComposer: vi.fn(),
    });
    await vi.advanceTimersByTimeAsync(10_000);
    await flow;

    expect(transcribe).toHaveBeenCalledTimes(2);
    expect(toastWarning).toHaveBeenCalledTimes(1);
    expect(toastDismiss).toHaveBeenCalledWith(toastWarning.mock.calls[0][1].id);
    expect(toastError).not.toHaveBeenCalled();
    expect(insertText).toHaveBeenCalledWith(TRANSCRIBE_RESULT.text);
  });

  it('does not retry a missing API key (retrying cannot fix configuration)', async () => {
    const transcribe = vi.fn().mockRejectedValue(
      Object.assign(new Error('Internal error'), {
        data: { code: 'voice-no-api-key', detail: 'voice: no API key found for elevenlabs' },
      }),
    );
    await handleFinishedRecording(RECORDING, {
      transcribe,
      insertText: vi.fn(),
      focusComposer: vi.fn(),
    });
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(toastWarning).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith(
      m.hardwareConsole_voice_noKey_error(),
      expect.anything(),
    );
  });

  it('does not retry OS engine failures that repeat on every attempt', async () => {
    const { OsTranscriptionError } = await import('$features/voice/os-transcription-service');
    for (const code of [
      'authorization-denied',
      'authorization-failed',
      'helper-missing',
      'unsupported-platform',
      'recognizer-unavailable',
      'audio-unreadable',
      'bad-arguments',
    ]) {
      const transcribe = vi.fn().mockRejectedValue(new OsTranscriptionError(code, code));
      await handleFinishedRecording(RECORDING, {
        transcribe,
        insertText: vi.fn(),
        focusComposer: vi.fn(),
      });
      expect(transcribe).toHaveBeenCalledTimes(1);
    }
    expect(toastWarning).not.toHaveBeenCalled();
  });

  it('stops retrying when the user cancels during the retry wait', async () => {
    const transcribe = vi.fn().mockRejectedValue(transientError());
    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      transcribe,
      insertText: vi.fn(),
      focusComposer: vi.fn(),
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(toastWarning).toHaveBeenCalledTimes(1);
    expect(cancelActiveTranscription()).toBe(true);
    // The retry toast clears at cancel time, not when the backoff ends.
    expect(toastDismiss).toHaveBeenCalledWith(toastWarning.mock.calls[0][1].id);
    await flow;

    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(toastError).not.toHaveBeenCalled();
  });

  it('does not retry an attempt that failed slowly (likely a timeout)', async () => {
    const transcribe = vi.fn(
      () =>
        new Promise<{ text: string }>((_, reject) =>
          setTimeout(() => reject(transientError()), TRANSCRIBE_RETRY_MAX_ATTEMPT_MS + 1),
        ),
    );
    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      transcribe,
      insertText: vi.fn(),
      focusComposer: vi.fn(),
    });
    await vi.advanceTimersByTimeAsync(TRANSCRIBE_RETRY_MAX_ATTEMPT_MS + 10_000);
    await flow;

    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(toastWarning).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it('a cancelled run never dismisses the next dictation\u2019s toast', async () => {
    let rejectSecondAttempt!: (error: unknown) => void;
    const first = vi
      .fn()
      .mockRejectedValueOnce(transientError())
      .mockReturnValueOnce(
        new Promise<{ text: string }>((_, reject) => {
          rejectSecondAttempt = reject;
        }),
      );
    vi.useFakeTimers();
    const firstFlow = handleFinishedRecording(RECORDING, {
      transcribe: first,
      insertText: vi.fn(),
      focusComposer: vi.fn(),
    });
    await vi.advanceTimersByTimeAsync(TRANSCRIBE_RETRY_DELAYS_MS[0] + 100);
    expect(first).toHaveBeenCalledTimes(2);
    const firstRetryToastId = toastWarning.mock.calls[0][1].id;

    // Cancel while the retry request is in flight: its toast clears now.
    expect(cancelActiveTranscription()).toBe(true);
    expect(toastDismiss).toHaveBeenCalledWith(firstRetryToastId);

    // The next dictation ends with its own failure toast …
    const second = vi.fn().mockRejectedValue(
      Object.assign(new Error('Internal error'), {
        data: { code: 'voice-no-api-key', detail: 'no API key found for elevenlabs' },
      }),
    );
    await handleFinishedRecording(RECORDING, {
      transcribe: second,
      insertText: vi.fn(),
      focusComposer: vi.fn(),
    });
    const secondToastId = toastError.mock.calls[0][1].id;
    expect(secondToastId).not.toBe(firstRetryToastId);
    toastDismiss.mockClear();

    // … which the first run's late failure must leave alone.
    rejectSecondAttempt(transientError());
    await vi.advanceTimersByTimeAsync(10_000);
    await firstFlow;
    expect(toastDismiss).not.toHaveBeenCalledWith(secondToastId);
    expect(first).toHaveBeenCalledTimes(2);
    expect(toastError).toHaveBeenCalledTimes(1);
  });
});

describe('handleFinishedRecording with a prompt dictation target', () => {
  it('routes the transcript into the prompt editor, not the agent composer', async () => {
    const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
    const insertText = vi.fn().mockReturnValue(true);
    const focusComposer = vi.fn();
    const promptFocus = vi.fn();
    setPromptDictationTarget({ focus: promptFocus });

    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, { transcribe, insertText, focusComposer });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    // The agent-composer focus path is never touched; the prompt's editor
    // is focused and receives the caret insertion instead.
    expect(focusComposer).not.toHaveBeenCalled();
    expect(promptFocus).toHaveBeenCalled();
    expect(insertText).toHaveBeenCalledWith(TRANSCRIBE_RESULT.text);
    expect(toastError).not.toHaveBeenCalled();
  });

  it('consumes the target (one-shot): the next dictation routes to the composer again', async () => {
    const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
    const insertText = vi.fn().mockReturnValue(true);
    const focusComposer = vi.fn();
    setPromptDictationTarget({ focus: vi.fn() });

    vi.useFakeTimers();
    let flow = handleFinishedRecording(RECORDING, { transcribe, insertText, focusComposer });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;
    expect(hasPromptDictationTarget()).toBe(false);

    flow = handleFinishedRecording(RECORDING, { transcribe, insertText, focusComposer });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;
    expect(focusComposer).toHaveBeenCalledWith('agent-a');
  });

  it('never auto-sends into a prompt target (workspace creation is explicit)', async () => {
    const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
    const insertText = vi.fn().mockReturnValue(true);
    const sendComposer = vi.fn();
    setPromptDictationTarget({ focus: vi.fn() });

    vi.useFakeTimers();
    const flow = handleFinishedRecording(
      RECORDING,
      { transcribe, insertText, sendComposer, focusComposer: vi.fn() },
      { autoSend: true },
    );
    await vi.advanceTimersByTimeAsync(1000);
    await flow;
    expect(insertText).toHaveBeenCalledWith(TRANSCRIBE_RESULT.text);
    expect(sendComposer).not.toHaveBeenCalled();
  });

  it('copies to the clipboard and toasts (with the text) when the prompt insertion never lands', async () => {
    const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
    const insertText = vi.fn().mockReturnValue(false);
    const promptFocus = vi.fn();
    const copyToClipboard = vi.fn().mockResolvedValue(undefined);
    setPromptDictationTarget({ focus: promptFocus });

    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      transcribe,
      insertText,
      focusComposer: vi.fn(),
      copyToClipboard,
    });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;
    expect(insertText).toHaveBeenCalledTimes(2);
    expect(copyToClipboard).toHaveBeenCalledWith(TRANSCRIBE_RESULT.text);
    expect(toastError).toHaveBeenCalledWith(
      m.hardwareConsole_voice_insertFailedCopied_error(),
      expect.objectContaining({ description: TRANSCRIBE_RESULT.text }),
    );
  });
});

describe('handleFinishedRecording with focus inside a modal dialog', () => {
  // Regression for intent-hq/monorepo#1461: dictating with the New Space
  // modal open must land in the modal's editor, never steal focus into the
  // chat composer behind it.
  it('inserts at the focused editable without focusing the agent composer', async () => {
    focusEditableInDialog();
    const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
    const insertText = vi.fn().mockReturnValue(true);
    const focusComposer = vi.fn();

    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, { transcribe, insertText, focusComposer });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    expect(focusComposer).not.toHaveBeenCalled();
    expect(insertText).toHaveBeenCalledWith(TRANSCRIBE_RESULT.text);
    expect(toastError).not.toHaveBeenCalled();
  });

  it('captures the dialog focus synchronously at recording-finish time', async () => {
    // Focus is inside the dialog when the recording finishes but moves away
    // before the transcription resolves — the routing decision must stick.
    focusEditableInDialog();
    let resolve!: (value: { text: string }) => void;
    const transcribe = vi.fn().mockReturnValue(
      new Promise<{ text: string }>((res) => {
        resolve = res;
      }),
    );
    const insertText = vi.fn().mockReturnValue(true);
    const focusComposer = vi.fn();

    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, { transcribe, insertText, focusComposer });
    document.body.innerHTML = '';
    resolve(TRANSCRIBE_RESULT);
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    expect(focusComposer).not.toHaveBeenCalled();
    expect(insertText).toHaveBeenCalledWith(TRANSCRIBE_RESULT.text);
  });

  it('suppresses autoSend (a synthetic Enter must not submit the modal form)', async () => {
    focusEditableInDialog();
    const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
    const insertText = vi.fn().mockReturnValue(true);
    const sendComposer = vi.fn();

    vi.useFakeTimers();
    const flow = handleFinishedRecording(
      RECORDING,
      { transcribe, insertText, sendComposer, focusComposer: vi.fn() },
      { autoSend: true },
    );
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    expect(insertText).toHaveBeenCalledWith(TRANSCRIBE_RESULT.text);
    expect(sendComposer).not.toHaveBeenCalled();
  });

  it('suppresses the empty-transcript autoSend send as well', async () => {
    focusEditableInDialog();
    const transcribe = vi.fn().mockResolvedValue({ ...TRANSCRIBE_RESULT, text: '  ' });
    const sendComposer = vi.fn().mockReturnValue(true);

    vi.useFakeTimers();
    const flow = handleFinishedRecording(
      RECORDING,
      { transcribe, insertText: vi.fn(), sendComposer, focusComposer: vi.fn() },
      { autoSend: true },
    );
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    expect(sendComposer).not.toHaveBeenCalled();
  });

  it('a registered prompt dictation target still wins over the dialog focus', async () => {
    focusEditableInDialog();
    const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
    const insertText = vi.fn().mockReturnValue(true);
    const promptFocus = vi.fn();
    setPromptDictationTarget({ focus: promptFocus });

    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      transcribe,
      insertText,
      focusComposer: vi.fn(),
    });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    expect(promptFocus).toHaveBeenCalled();
    expect(insertText).toHaveBeenCalledWith(TRANSCRIBE_RESULT.text);
  });

  it('keeps the agent-composer routing when focus is outside any dialog', async () => {
    const textarea = document.createElement('textarea');
    document.body.appendChild(textarea);
    textarea.focus();
    const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
    const insertText = vi.fn().mockReturnValue(true);
    const focusComposer = vi.fn();
    const sendComposer = vi.fn().mockReturnValue(true);

    vi.useFakeTimers();
    const flow = handleFinishedRecording(
      RECORDING,
      { transcribe, insertText, focusComposer, sendComposer },
      { autoSend: true },
    );
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    expect(focusComposer).toHaveBeenCalledWith('agent-a');
    expect(insertText).toHaveBeenCalledWith(TRANSCRIBE_RESULT.text);
    expect(sendComposer).toHaveBeenCalledTimes(1);
  });
});

describe('handleFinishedRecording with a composer dictation target', () => {
  it('routes the transcript to the captured composer, not the active agent', async () => {
    // The store's active agent is 'agent-a'; the mic button that started
    // this dictation belonged to a different composer.
    setComposerDictationTarget('agent-b');
    const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
    const insertText = vi.fn().mockReturnValue(true);
    const focusComposer = vi.fn();

    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, { transcribe, insertText, focusComposer });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    expect(focusComposer).toHaveBeenCalledWith('agent-b');
    expect(insertText).toHaveBeenCalledWith(TRANSCRIBE_RESULT.text);
    expect(toastError).not.toHaveBeenCalled();
  });

  it('consumes the capture (one-shot): the next dictation falls back to the active agent', async () => {
    setComposerDictationTarget('agent-b');
    const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
    const insertText = vi.fn().mockReturnValue(true);
    const focusComposer = vi.fn();

    vi.useFakeTimers();
    let flow = handleFinishedRecording(RECORDING, { transcribe, insertText, focusComposer });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;
    expect(hasComposerDictationTarget()).toBe(false);

    flow = handleFinishedRecording(RECORDING, { transcribe, insertText, focusComposer });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;
    expect(focusComposer).toHaveBeenLastCalledWith('agent-a');
  });

  it('a prompt dictation target wins, and the capture is still consumed', async () => {
    setComposerDictationTarget('agent-b');
    const promptFocus = vi.fn();
    setPromptDictationTarget({ focus: promptFocus });
    const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
    const insertText = vi.fn().mockReturnValue(true);
    const focusComposer = vi.fn();

    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, { transcribe, insertText, focusComposer });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    expect(promptFocus).toHaveBeenCalled();
    expect(focusComposer).not.toHaveBeenCalled();
    // Consumed even though the prompt route won — this session's capture
    // must never leak into a later session.
    expect(hasComposerDictationTarget()).toBe(false);
  });

  it('a focused modal dialog wins, and the capture is still consumed', async () => {
    setComposerDictationTarget('agent-b');
    focusEditableInDialog();
    const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
    const insertText = vi.fn().mockReturnValue(true);
    const focusComposer = vi.fn();

    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, { transcribe, insertText, focusComposer });
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    expect(focusComposer).not.toHaveBeenCalled();
    expect(insertText).toHaveBeenCalledWith(TRANSCRIBE_RESULT.text);
    expect(hasComposerDictationTarget()).toBe(false);
  });

  it('the default focus path dispatches dictation-flagged requests, so a mid-dictation panel switch cannot misroute', async () => {
    // The mic button that started the dictation belonged to agent-b; by
    // finish time the user focused another panel, so ChatPanel's plain
    // panel-navigation guard would reject the focus request for agent-b's
    // (now unfocused) panel. The dictation flow must dispatch the seam
    // with `source: 'dictation'` so the originating composer still accepts.
    setComposerDictationTarget('agent-b');
    const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
    const insertText = vi.fn().mockReturnValue(true);
    const focusRequests: unknown[] = [];
    const onFocusContent = (event: Event) =>
      focusRequests.push((event as CustomEvent<unknown>).detail);
    window.addEventListener('panel:focus-content', onFocusContent);

    try {
      vi.useFakeTimers();
      // No focusComposer dep: the real default (focusAgentComposer with the
      // dictation flag) dispatches the panel:focus-content window events.
      const flow = handleFinishedRecording(RECORDING, { transcribe, insertText });
      await vi.advanceTimersByTimeAsync(1000);
      await flow;
    } finally {
      window.removeEventListener('panel:focus-content', onFocusContent);
    }

    expect(focusRequests.length).toBeGreaterThan(0);
    for (const detail of focusRequests) {
      expect(detail).toEqual({ tabType: 'agent', agentId: 'agent-b', source: 'dictation' });
    }
    expect(insertText).toHaveBeenCalledWith(TRANSCRIBE_RESULT.text);
    expect(toastError).not.toHaveBeenCalled();
  });

  it('with autoSend, the send lands on the captured composer', async () => {
    setComposerDictationTarget('agent-b');
    const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
    const insertText = vi.fn().mockReturnValue(true);
    const sendComposer = vi.fn().mockReturnValue(true);
    const focusComposer = vi.fn();

    vi.useFakeTimers();
    const flow = handleFinishedRecording(
      RECORDING,
      { transcribe, insertText, sendComposer, focusComposer },
      { autoSend: true },
    );
    await vi.advanceTimersByTimeAsync(1000);
    await flow;

    expect(focusComposer).toHaveBeenCalledWith('agent-b');
    expect(sendComposer).toHaveBeenCalledTimes(1);
  });
});

describe('cancelActiveTranscription during an in-flight transcription', () => {
  /** A transcribe seam that stays pending until the test resolves/rejects it. */
  function deferredTranscribe() {
    let resolve!: (value: { text: string }) => void;
    let reject!: (error: unknown) => void;
    const transcribe = vi.fn().mockReturnValue(
      new Promise<{ text: string }>((res, rej) => {
        resolve = res;
        reject = rej;
      }),
    );
    return {
      transcribe,
      resolve: (value: { text: string }) => resolve(value),
      reject: (error: unknown) => reject(error),
    };
  }

  it('clears the transcribing state immediately and discards the late result', async () => {
    const { transcribe, resolve } = deferredTranscribe();
    const insertText = vi.fn().mockReturnValue(true);
    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      transcribe,
      insertText,
      focusComposer: vi.fn(),
    });
    expect(hasActiveTranscriptionSession()).toBe(true);
    expect(dispatched.some((action) => action.type === voiceTranscriptionStarted.type)).toBe(true);

    // Cancel while the RPC is hung: the in-flight state settles right away
    // (spinner returns to idle, a new recording can start) …
    expect(cancelActiveTranscription()).toBe(true);
    expect(hasActiveTranscriptionSession()).toBe(false);
    expect(dispatched.some((action) => action.type === voiceTranscriptionFinished.type)).toBe(true);
    expect(dispatched.some((action) => action.type === actionHudHidden.type)).toBe(true);

    // … and the eventually-arriving result is DISCARDED, never inserted.
    resolve(TRANSCRIBE_RESULT);
    await vi.advanceTimersByTimeAsync(1000);
    await flow;
    expect(insertText).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it('discards a late transcript from a cancelled session even for a prompt target', async () => {
    const { transcribe, resolve } = deferredTranscribe();
    const insertText = vi.fn().mockReturnValue(true);
    const promptFocus = vi.fn();
    setPromptDictationTarget({ focus: promptFocus });
    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      transcribe,
      insertText,
      focusComposer: vi.fn(),
    });
    expect(cancelActiveTranscription()).toBe(true);
    resolve(TRANSCRIBE_RESULT);
    await vi.advanceTimersByTimeAsync(1000);
    await flow;
    expect(promptFocus).not.toHaveBeenCalled();
    expect(insertText).not.toHaveBeenCalled();
  });

  it('swallows a late failure from a cancelled session (no error toast)', async () => {
    const { transcribe, reject } = deferredTranscribe();
    vi.useFakeTimers();
    const flow = handleFinishedRecording(RECORDING, {
      transcribe,
      insertText: vi.fn(),
      focusComposer: vi.fn(),
    });
    expect(cancelActiveTranscription()).toBe(true);
    reject(new Error('provider timed out'));
    await vi.advanceTimersByTimeAsync(1000);
    await flow;
    expect(toastError).not.toHaveBeenCalled();
    // The cancel already settled the state; the late failure adds nothing.
    expect(
      dispatched.filter((action) => action.type === voiceTranscriptionFinished.type),
    ).toHaveLength(1);
  });

  it('a superseding dictation is unaffected by the cancelled session\u2019s late result', async () => {
    const first = deferredTranscribe();
    const insertText = vi.fn().mockReturnValue(true);
    vi.useFakeTimers();
    const firstFlow = handleFinishedRecording(RECORDING, {
      transcribe: first.transcribe,
      insertText,
      focusComposer: vi.fn(),
    });
    expect(cancelActiveTranscription()).toBe(true);

    // A new dictation starts and completes normally …
    const second = vi.fn().mockResolvedValue({ ...TRANSCRIBE_RESULT, text: 'second dictation' });
    const secondFlow = handleFinishedRecording(RECORDING, {
      transcribe: second,
      insertText,
      focusComposer: vi.fn(),
    });
    await vi.advanceTimersByTimeAsync(1000);
    await secondFlow;
    expect(insertText).toHaveBeenCalledWith('second dictation');

    // … while the cancelled session's late result is still discarded.
    first.resolve(TRANSCRIBE_RESULT);
    await vi.advanceTimersByTimeAsync(1000);
    await firstFlow;
    expect(insertText).not.toHaveBeenCalledWith(TRANSCRIBE_RESULT.text);
  });

  it('returns false when nothing is in flight', () => {
    expect(hasActiveTranscriptionSession()).toBe(false);
    expect(cancelActiveTranscription()).toBe(false);
  });
});

describe('explicit discussion draft targets', () => {
  it('inserts into the captured draft without changing focus or sending', async () => {
    const insertText = vi.fn();
    const focusComposer = vi.fn();
    const sendComposer = vi.fn();
    const transcribe = vi.fn().mockResolvedValue({ text: 'Discussion draft' });
    await runTranscriptionFlow(
      RECORDING,
      {
        autoSend: true,
        target: {
          workspaceId: 'discussion-workspace',
          isActive: () => true,
          insertText,
          onStarted: vi.fn(),
        },
      },
      { transcribe, focusComposer, sendComposer },
    );
    expect(transcribe).toHaveBeenCalledWith(
      RECORDING.blob,
      RECORDING.mimeType,
      undefined,
      'discussion-workspace',
      FIRST_CALL,
    );
    expect(insertText).toHaveBeenCalledExactlyOnceWith('Discussion draft');
    expect(focusComposer).not.toHaveBeenCalled();
    expect(sendComposer).not.toHaveBeenCalled();
  });
  it('discards a late result after its composer unmounts', async () => {
    let finish!: (result: { text: string }) => void;
    let active = true;
    const insertText = vi.fn();
    const run = runTranscriptionFlow(
      RECORDING,
      {
        target: { workspaceId: 'ws-1', isActive: () => active, insertText, onStarted: vi.fn() },
      },
      {
        transcribe: () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      },
    );
    active = false;
    finish({ text: 'late text' });
    await run;
    expect(insertText).not.toHaveBeenCalled();
    expect(hasActiveTranscriptionSession()).toBe(false);
  });
  it('cancels only its own transcription and cannot cancel a later session', async () => {
    let finishFirst!: (result: { text: string }) => void;
    let finishSecond!: (result: { text: string }) => void;
    let cancelFirst!: () => void;
    const firstInsert = vi.fn();
    const secondInsert = vi.fn();
    const first = runTranscriptionFlow(
      RECORDING,
      {
        target: {
          workspaceId: 'ws-1',
          isActive: () => true,
          insertText: firstInsert,
          onStarted: (cancel) => {
            cancelFirst = cancel;
          },
        },
      },
      {
        transcribe: () =>
          new Promise((resolve) => {
            finishFirst = resolve;
          }),
      },
    );
    cancelFirst();
    expect(hasActiveTranscriptionSession()).toBe(false);
    const second = runTranscriptionFlow(
      RECORDING,
      {
        target: {
          workspaceId: 'ws-1',
          isActive: () => true,
          insertText: secondInsert,
          onStarted: vi.fn(),
        },
      },
      {
        transcribe: () =>
          new Promise((resolve) => {
            finishSecond = resolve;
          }),
      },
    );
    cancelFirst();
    expect(hasActiveTranscriptionSession()).toBe(true);
    finishFirst({ text: 'cancelled' });
    finishSecond({ text: 'current' });
    await Promise.all([first, second]);
    expect(firstInsert).not.toHaveBeenCalled();
    expect(secondInsert).toHaveBeenCalledExactlyOnceWith('current');
  });
});

describe('runTranscriptionFlow', () => {
  it('without a recording and with autoSend, sends the composer content as-is', async () => {
    const transcribe = vi.fn();
    const sendComposer = vi.fn().mockReturnValue(true);
    const focusComposer = vi.fn();
    vi.useFakeTimers();
    const flow = runTranscriptionFlow(
      null,
      { autoSend: true },
      {
        transcribe,
        sendComposer,
        focusComposer,
      },
    );
    await vi.advanceTimersByTimeAsync(1000);
    await flow;
    expect(transcribe).not.toHaveBeenCalled();
    expect(focusComposer).toHaveBeenCalledWith('agent-a');
    expect(sendComposer).toHaveBeenCalled();
  });

  it('without a recording and with autoSend, suppresses the send when focus is inside a dialog', async () => {
    // Regression for the intent-hq/monorepo#1461 follow-up: a send gesture
    // with no transcribable audio must not focus/send the chat composer
    // behind a focused modal dialog — the send is simply suppressed.
    focusEditableInDialog();
    const sendComposer = vi.fn().mockReturnValue(true);
    const focusComposer = vi.fn();
    vi.useFakeTimers();
    const flow = runTranscriptionFlow(
      null,
      { autoSend: true },
      {
        sendComposer,
        focusComposer,
      },
    );
    await vi.advanceTimersByTimeAsync(1000);
    await flow;
    expect(focusComposer).not.toHaveBeenCalled();
    expect(sendComposer).not.toHaveBeenCalled();
  });

  it('without a recording and without autoSend, does nothing', async () => {
    const transcribe = vi.fn();
    const sendComposer = vi.fn();
    await runTranscriptionFlow(null, {}, { transcribe, sendComposer, focusComposer: vi.fn() });
    expect(transcribe).not.toHaveBeenCalled();
    expect(sendComposer).not.toHaveBeenCalled();
  });

  it('with a recording, runs the full transcribe → insert flow (autoSend carried through)', async () => {
    const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
    const insertText = vi.fn().mockReturnValue(true);
    const sendComposer = vi.fn().mockReturnValue(true);
    vi.useFakeTimers();
    const flow = runTranscriptionFlow(
      RECORDING,
      { autoSend: true },
      {
        transcribe,
        insertText,
        sendComposer,
        focusComposer: vi.fn(),
      },
    );
    await vi.advanceTimersByTimeAsync(1000);
    await flow;
    expect(insertText).toHaveBeenCalledWith(TRANSCRIBE_RESULT.text);
    expect(sendComposer).toHaveBeenCalledTimes(1);
  });
});

describe('transcription from Home or Settings', () => {
  // Home and Settings keep the last workspace (ws-1) as the current tab; its
  // chat composer is not mounted, so the transcript must not be routed there.
  it.each(['/', '/settings'])(
    'inserts into the focused editable without workspace context on %s',
    async (path) => {
      window.history.replaceState(null, '', path);
      const transcribe = vi.fn().mockResolvedValue(TRANSCRIBE_RESULT);
      const focusComposer = vi.fn();
      const insertText = vi.fn().mockReturnValue(true);

      await handleFinishedRecording(RECORDING, { transcribe, focusComposer, insertText });

      expect(transcribe).toHaveBeenCalledWith(
        RECORDING.blob,
        RECORDING.mimeType,
        undefined,
        undefined,
        FIRST_CALL,
      );
      expect(focusComposer).not.toHaveBeenCalled();
      expect(insertText).toHaveBeenCalledWith(TRANSCRIBE_RESULT.text);
    },
  );

  it('sends the focused composer for a no-audio send gesture from Home', async () => {
    window.history.replaceState(null, '', '/');
    const sendComposer = vi.fn().mockReturnValue(true);
    const focusComposer = vi.fn();
    await runTranscriptionFlow(null, { autoSend: true }, { sendComposer, focusComposer });
    expect(focusComposer).not.toHaveBeenCalled();
    expect(sendComposer).toHaveBeenCalledTimes(1);
  });
});

describe('retrying a failed dictation from the toast', () => {
  const failure = Object.assign(new Error('rejected'), { data: { code: 'invalid-params' } });

  async function failThenRetry(
    afterFailure: () => void,
    deps: Parameters<typeof handleFinishedRecording>[1],
  ): Promise<void> {
    vi.useFakeTimers();
    await handleFinishedRecording(RECORDING, deps, { autoSend: true });
    const action = toastError.mock.calls.at(-1)?.[1]?.action as { onClick: () => void };
    expect(action.onClick).toBeTypeOf('function');
    afterFailure();
    action.onClick();
    await vi.advanceTimersByTimeAsync(1000);
  }

  it('never inserts into an agent the user switched to after the failure', async () => {
    const transcribe = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(TRANSCRIBE_RESULT);
    const insertText = vi.fn().mockReturnValue(true);
    const focusComposer = vi.fn();
    const sendComposer = vi.fn();
    const copyToClipboard = vi.fn().mockResolvedValue(undefined);

    await failThenRetry(
      () => {
        mockState.workspaceAgents.byWorkspaceId['ws-1'].activeAgentId = 'agent-b';
      },
      {
        transcribe,
        insertText,
        focusComposer,
        sendComposer,
        copyToClipboard,
        getCurrentWorkspaceId: () => 'ws-1',
      },
    );

    expect(transcribe).toHaveBeenCalledTimes(2);
    expect(insertText).not.toHaveBeenCalled();
    expect(sendComposer).not.toHaveBeenCalled();
    expect(copyToClipboard).toHaveBeenCalledWith(TRANSCRIBE_RESULT.text);
  });

  it('inserts into the original agent while it is still active, without auto-sending', async () => {
    const transcribe = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(TRANSCRIBE_RESULT);
    const insertText = vi.fn().mockReturnValue(true);
    const focusComposer = vi.fn();
    const sendComposer = vi.fn();

    await failThenRetry(() => {}, {
      transcribe,
      insertText,
      focusComposer,
      sendComposer,
      getCurrentWorkspaceId: () => 'ws-1',
    });

    expect(focusComposer).toHaveBeenLastCalledWith('agent-a');
    expect(insertText).toHaveBeenCalledWith(TRANSCRIBE_RESULT.text);
    expect(sendComposer).not.toHaveBeenCalled();
  });
});
