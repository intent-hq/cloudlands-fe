import { describe, expect, it, vi } from 'vitest';
import { createDictationTest } from './dictation-test';
import type { VoiceRecorderOptions } from '$features/hardware-console/voice/voice-recorder';

describe('Assistant dictation capture', () => {
  it('uses the Assistant source and ignores a transcript after cancellation', async () => {
    let options!: VoiceRecorderOptions;
    let resolveTranscript!: (value: { text: string }) => void;
    const transcribe = vi.fn(
      () =>
        new Promise<{ text: string }>((resolve) => {
          resolveTranscript = resolve;
        }),
    );
    const onState = vi.fn();
    const controller = createDictationTest({
      source: 'assistant',
      deviceId: () => 'selected-mic',
      isSupported: () => true,
      onState,
      transcribe,
      createRecorder: (value) => {
        options = value;
        return {
          requestId: 'capture',
          start: async () => 'recording' as const,
          stop: vi.fn(),
          cancel: vi.fn(),
        };
      },
    });
    controller.start();
    await Promise.resolve();
    expect(options.source).toBe('assistant');
    expect(options.deviceId).toBe('selected-mic');
    options.onFinished?.({ blob: new Blob(['audio']), mimeType: 'audio/webm', durationMs: 2000 });
    expect(controller.state.phase).toBe('transcribing');
    controller.cancel();
    resolveTranscript({ text: 'discard this' });
    await Promise.resolve();
    expect(controller.state.phase).toBe('idle');
    expect(onState.mock.calls.some(([state]) => state.phase === 'result')).toBe(false);
  });

  it('does not acquire the microphone after disposal', () => {
    const createRecorder = vi.fn();
    const controller = createDictationTest({
      deviceId: () => null,
      onState: vi.fn(),
      isSupported: () => true,
      createRecorder,
    });
    controller.dispose();
    controller.start();
    expect(createRecorder).not.toHaveBeenCalled();
  });
});
