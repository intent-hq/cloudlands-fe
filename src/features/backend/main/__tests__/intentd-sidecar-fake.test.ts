// @verify-changed-triggers: src/features/backend/main/intentd-sidecar.ts
import { describe, expect, it, vi } from 'vitest';
import { createIntentdSidecarFake } from './intentd-sidecar-fake';

describe('createIntentdSidecarFake', () => {
  // A new sidecar export must get a default here, not in every hand-written
  // fake (cloudlands-fe#5257 edited 11 files for two exports).
  it('fills every runtime export of the real sidecar module', async () => {
    const real = await vi.importActual<Record<string, unknown>>('../intentd-sidecar');
    const fake: Record<string, unknown> = createIntentdSidecarFake();
    const missing = Object.keys(real).filter((name) => !(name in fake));
    expect(missing, 'add a default for these exports to intentd-sidecar-fake.ts').toEqual([]);
    for (const name of Object.keys(real)) {
      expect(typeof fake[name], name).toBe(typeof real[name]);
    }
  });

  it('returns the overrides themselves so tests can drive their mocks', () => {
    const getLocalDaemonProtocolVersion = vi.fn(() => '10.4');
    const fake = createIntentdSidecarFake({ getLocalDaemonProtocolVersion });
    expect(fake.getLocalDaemonProtocolVersion).toBe(getLocalDaemonProtocolVersion);
    expect(fake.isSidecarStarting()).toBe(false);
  });

  it('rejects an override for an export the module does not have', () => {
    // @ts-expect-error misspelled export names fail type checking
    createIntentdSidecarFake({ onSidecarGaveup: vi.fn() });
  });
});
