import { beforeEach, describe, expect, it, vi } from 'vitest';

const { navigateToRouteMock } = vi.hoisted(() => ({
  navigateToRouteMock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('$lib/utils/navigation.client', () => ({
  navigateToRoute: navigateToRouteMock,
}));

const { notifyError, voiceState } = vi.hoisted(() => ({
  notifyError: vi.fn(),
  voiceState: { provider: 'elevenlabs' },
}));
vi.mock('$lib/components/patterns/notify', () => ({ notify: { error: notifyError } }));
vi.mock('$store/renderer/store', async () =>
  (await import('$store/renderer/utils/test-helpers/store-mock')).createAppStoreMockModule({
    state: () => ({ voiceSettings: voiceState }),
  }),
);

import { m } from '$shared/paraglide/messages.js';
import { showVoiceSetupToast, voiceSettingsToastAction } from './voice-setup-toast';

describe('voice setup toast', () => {
  beforeEach(() => {
    navigateToRouteMock.mockClear();
  });

  it('opens the canonical Connections voice settings route', async () => {
    voiceSettingsToastAction().onClick();
    await Promise.resolve();

    expect(navigateToRouteMock).toHaveBeenCalledWith('/settings?tab=connections#voice');
  });

  it.each([
    ['elevenlabs', () => m.hardwareConsole_voice_noKey_error()],
    ['whisper', () => m.hardwareConsole_voice_whisperModelMissing_error()],
  ])('points a gated %s dictation at the missing setup', async (provider, message) => {
    voiceState.provider = provider;
    notifyError.mockClear();

    showVoiceSetupToast();

    await vi.waitFor(() => expect(notifyError).toHaveBeenCalledTimes(1));
    expect(notifyError).toHaveBeenCalledWith(
      message(),
      expect.objectContaining({
        action: expect.objectContaining({ onClick: expect.any(Function) }),
      }),
    );
  });
});
