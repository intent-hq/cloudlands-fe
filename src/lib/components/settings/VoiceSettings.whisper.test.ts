/**
 * Local Whisper in the Voice settings provider list: it is offered only with
 * `server.capabilities.localWhisper`, and its ⋯ menu and Edit dialog dispatch
 * the download / delete / set-default flows for the selected model.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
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
const whisperName = () => m.settings_voice_whisper_label();

async function openActions() {
  await fireEvent.click(
    screen.getByRole('button', {
      name: m.settings_voice_providers_actions_ariaLabel({ name: whisperName() }),
    }),
  );
  return screen.findByRole('menu');
}

async function openEditDialog() {
  const menu = await openActions();
  await fireEvent.click(
    within(menu).getByRole('menuitem', { name: m.settings_voice_providers_edit() }),
  );
  return screen.findByRole('dialog');
}

describe('Local Whisper voice provider', () => {
  it('is not offered on daemons without the localWhisper capability', async () => {
    mocks.localWhisper = false;
    render(VoiceSettings);
    expect(document.querySelector('[data-provider="whisper"]')).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: m.settings_voice_providers_add() }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: whisperName() })).toBeNull();
  });

  it('downloads the selected model from the Edit dialog when it is absent', async () => {
    render(VoiceSettings);
    // A model that is not ready cannot become the default.
    const menu = await openActions();
    expect(
      within(menu).queryByRole('menuitem', { name: m.settings_voice_setDefault() }),
    ).toBeNull();
    await fireEvent.click(
      within(menu).getByRole('menuitem', { name: m.settings_voice_providers_edit() }),
    );
    const dialog = await screen.findByRole('dialog');
    expect(modelPicker()).not.toBeNull();
    await fireEvent.click(
      within(dialog).getByRole('button', { name: m.settings_voice_whisper_download() }),
    );
    expect(mocks.dispatch).toHaveBeenCalledWith(downloadVoiceWhisperModel('base'));
  });

  it('cancels a running download through delete', async () => {
    mocks.voice.whisperModels = createCollection('id', [model('base', 'downloading')]);
    render(VoiceSettings);
    const dialog = await openEditDialog();
    await fireEvent.click(within(dialog).getByRole('button', { name: m.settings_voice_cancel() }));
    expect(mocks.dispatch).toHaveBeenCalledWith(deleteVoiceWhisperModel('base'));
  });

  it('makes a ready model the default daemon provider', async () => {
    mocks.voice.whisperModel = 'tiny';
    render(VoiceSettings);
    const menu = await openActions();
    await fireEvent.click(
      within(menu).getByRole('menuitem', { name: m.settings_voice_setDefault() }),
    );
    expect(mocks.dispatch).toHaveBeenCalledWith(changeVoiceProvider('whisper'));
    expect(mocks.dispatch).toHaveBeenCalledWith(changeVoiceEngine('daemon'));

    const dialog = await openEditDialog();
    await fireEvent.click(
      within(dialog).getByRole('button', { name: m.settings_voice_whisper_delete() }),
    );
    expect(mocks.dispatch).toHaveBeenCalledWith(deleteVoiceWhisperModel('tiny'));
  });
});
