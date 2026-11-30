import { describe, expect, it } from 'vitest';
import { m } from '$shared/paraglide/messages.js';
import { defaultConfigLabel } from './provider-default-label';

describe('defaultConfigLabel', () => {
  it('uses a custom name first', () => {
    expect(defaultConfigLabel('Personal', 'me@example.com')).toBe('Personal');
  });

  it.each([['Default'], ['default'], [' '], [undefined]])(
    'treats %s as unrenamed and uses the signed-in account',
    (name) => {
      expect(defaultConfigLabel(name, 'me@example.com')).toBe('me@example.com');
    },
  );

  it('falls back to Your own setup with no custom name or account', () => {
    expect(defaultConfigLabel('Default', undefined)).toBe(
      m.settings_providerProfiles_defaultOwnSetup_name(),
    );
  });
});
