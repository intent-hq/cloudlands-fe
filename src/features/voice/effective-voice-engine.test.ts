import { describe, expect, it } from 'vitest';
import { createCollection } from '@themislib/themis/utils/collections/collection-utils';
import type { VoiceWhisperModel } from './voice-settings-service';
import {
  resolveEffectiveVoiceEngine,
  type EffectiveVoiceEngineInputs,
} from './effective-voice-engine';

function inputs(overrides: Partial<EffectiveVoiceEngineInputs> = {}): EffectiveVoiceEngineInputs {
  return {
    isLoading: false,
    engine: 'daemon',
    osEngineAvailable: false,
    provider: 'elevenlabs',
    keyConfigured: { elevenlabs: false, openai: false },
    whisperModels: null,
    whisperModel: null,
    ...overrides,
  };
}

describe('resolveEffectiveVoiceEngine', () => {
  it('honors an os selection only while the OS engine can run', () => {
    expect(resolveEffectiveVoiceEngine(inputs({ engine: 'os', osEngineAvailable: true }))).toBe(
      'os',
    );
    // Unusable OS engine: the daemon provider applies, else nothing does.
    expect(resolveEffectiveVoiceEngine(inputs({ engine: 'os' }))).toBe('unavailable');
    expect(
      resolveEffectiveVoiceEngine(
        inputs({ engine: 'os', keyConfigured: { elevenlabs: true, openai: false } }),
      ),
    ).toBe('daemon');
  });

  it("resolves daemon when the selected provider's key is configured", () => {
    expect(
      resolveEffectiveVoiceEngine(inputs({ keyConfigured: { elevenlabs: true, openai: false } })),
    ).toBe('daemon');
  });

  it('keys on the SELECTED provider, not any configured provider', () => {
    expect(
      resolveEffectiveVoiceEngine(
        inputs({
          provider: 'openai',
          keyConfigured: { elevenlabs: true, openai: false },
        }),
      ),
    ).toBe('unavailable');
  });

  it('falls back to os when the daemon key is missing and the OS engine is available', () => {
    expect(resolveEffectiveVoiceEngine(inputs({ osEngineAvailable: true }))).toBe('os');
  });

  it('resolves os on a capable mac regardless of speech authorization (not an input)', () => {
    // osEngineAvailable is the macOS + helper-presence probe only — a
    // not-yet-authorized mac still resolves `os` so the attempt can fire
    // the permission prompt; a denial surfaces at transcribe time.
    const capableMac = inputs({ osEngineAvailable: true });
    expect(Object.keys(capableMac)).not.toContain('speechAuthorization');
    expect(resolveEffectiveVoiceEngine(capableMac)).toBe('os');
  });

  it('is unavailable only when no OS engine exists (non-mac or helper-missing mac)', () => {
    expect(resolveEffectiveVoiceEngine(inputs())).toBe('unavailable');
  });

  it('never gates on unsettled state: daemon while the initial read is loading', () => {
    expect(resolveEffectiveVoiceEngine(inputs({ isLoading: true }))).toBe('daemon');
  });
});

function whisperModel(
  id: VoiceWhisperModel['id'],
  state: VoiceWhisperModel['state'],
): VoiceWhisperModel {
  return {
    id,
    sizeBytes: 147_951_465,
    englishOnly: id.endsWith('.en'),
    state,
    downloadedBytes: state === 'ready' ? 147_951_465 : 0,
    error: null,
  };
}

describe('local Whisper configuration', () => {
  const whisper = (models: VoiceWhisperModel[] | null, selected: VoiceWhisperModel['id'] | null) =>
    inputs({
      provider: 'whisper',
      whisperModels: models === null ? null : createCollection('id', models),
      whisperModel: selected,
    });

  it('is configured only when the SELECTED model is ready', () => {
    const models = [whisperModel('tiny', 'ready'), whisperModel('base', 'absent')];
    expect(resolveEffectiveVoiceEngine(whisper(models, 'tiny'))).toBe('daemon');
    expect(resolveEffectiveVoiceEngine(whisper(models, 'base'))).toBe('unavailable');
  });

  it('treats a downloading model as not configured', () => {
    expect(
      resolveEffectiveVoiceEngine(whisper([whisperModel('base', 'downloading')], 'base')),
    ).toBe('unavailable');
  });

  it('ignores cloud API keys for whisper', () => {
    const resolved = resolveEffectiveVoiceEngine({
      ...whisper([whisperModel('base', 'absent')], 'base'),
      keyConfigured: { elevenlabs: true, openai: true },
    });
    expect(resolved).toBe('unavailable');
  });

  it('a missing model behaves like a missing key: OS fallback, else unavailable', () => {
    const missing = whisper([whisperModel('base', 'absent')], 'base');
    expect(resolveEffectiveVoiceEngine({ ...missing, osEngineAvailable: true })).toBe('os');
    expect(resolveEffectiveVoiceEngine(missing)).toBe('unavailable');
  });

  it('never gates before the model list has loaded', () => {
    expect(resolveEffectiveVoiceEngine(whisper(null, null))).toBe('daemon');
  });
});
