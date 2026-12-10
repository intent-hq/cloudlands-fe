/**
 * Local Whisper in the Voice settings panel: the row exists only with
 * `server.capabilities.localWhisper`, and its controls dispatch the
 * download / delete / set-default flows for the selected model.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import type { VoiceSettingsSliceState } from '$store/renderer/slices/voice-settings/voice-settings-types';
import type { VoiceWhisperModel } from '$lib/client';
import { createCollection } from '@themislib/themis/utils/collections/collection-utils';
import { m } from '$shared/paraglide/messages.js';

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  voice: {} as VoiceSettingsSliceState,
  localWhisper: false,
}));
vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  return createAppStoreMockModule({
    state: () => ({ voiceSettings: mocks.voice }),
    dispatch: mocks.dispatch,
  });
});
vi.mock('$store/renderer/slices/principal/principal-selectors', async (importOriginal) => {
  const { readable } = await import('svelte/store');
  return {
    ...(await importOriginal<
      typeof import('$store/renderer/slices/principal/principal-selectors')
    >()),
    selectLocalWhisperSupported: () => readable(mocks.localWhisper),
  };
});

import VoiceSettings from './VoiceSettings.svelte';
import {
  changeVoiceEngine,
  changeVoiceProvider,
  deleteVoiceWhisperModel,
  downloadVoiceWhisperModel,
  initialState,
} from '$store/renderer/slices/voice-settings/voice-settings-slice';

function model(id: VoiceWhisperModel['id'], state: VoiceWhisperModel['state']): VoiceWhisperModel {
  return {
    id,
    sizeBytes: 147_951_465,
    englishOnly: id.endsWith('.en'),
    state,
    downloadedBytes: state === 'downloading' ? 73_975_732 : 0,
    error: null,
  };
}

beforeEach(() => {
  mocks.dispatch.mockClear();
  mocks.localWhisper = true;
  mocks.voice = {
    ...initialState,
    isLoading: false,
    available: true,
    whisperModels: createCollection('id', [model('tiny', 'ready'), model('base', 'absent')]),
    whisperModel: 'base',
  };
});
afterEach(cleanup);

const modelPicker = () =>
  screen.queryByRole('combobox', { name: m.settings_voice_whisper_model_ariaLabel() });

describe('Local Whisper voice provider', () => {
  it('is hidden entirely on daemons without the localWhisper capability', () => {
    mocks.localWhisper = false;
    render(VoiceSettings);
    expect(modelPicker()).toBeNull();
    expect(screen.queryByRole('button', { name: m.settings_voice_whisper_download() })).toBeNull();
  });

  it('downloads the selected model when it is absent', async () => {
    render(VoiceSettings);
    expect(modelPicker()).not.toBeNull();
    // A model that is not ready cannot become the default.
    expect(
      screen
        .queryAllByRole('button', { name: m.settings_voice_setDefault() })
        .some((button) => button.closest('[data-testid="voice-whisper-provider"]')),
    ).toBe(false);

    await fireEvent.click(
      screen.getByRole('button', { name: m.settings_voice_whisper_download() }),
    );
    expect(mocks.dispatch).toHaveBeenCalledWith(downloadVoiceWhisperModel('base'));
  });

  it('cancels a running download through delete', async () => {
    mocks.voice.whisperModels = createCollection('id', [model('base', 'downloading')]);
    render(VoiceSettings);
    await fireEvent.click(screen.getByRole('button', { name: m.settings_voice_cancel() }));
    expect(mocks.dispatch).toHaveBeenCalledWith(deleteVoiceWhisperModel('base'));
  });

  it('makes a ready model the default daemon provider', async () => {
    mocks.voice.whisperModel = 'tiny';
    render(VoiceSettings);
    const row = screen.getByTestId('voice-whisper-provider');
    const setDefault = Array.from(row.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === m.settings_voice_setDefault(),
    );
    if (!setDefault) throw new Error('Set as default is missing for a ready model');
    await fireEvent.click(setDefault);
    expect(mocks.dispatch).toHaveBeenCalledWith(changeVoiceProvider('whisper'));
    expect(mocks.dispatch).toHaveBeenCalledWith(changeVoiceEngine('daemon'));

    await fireEvent.click(screen.getByRole('button', { name: m.settings_voice_whisper_delete() }));
    expect(mocks.dispatch).toHaveBeenCalledWith(deleteVoiceWhisperModel('tiny'));
  });
});
