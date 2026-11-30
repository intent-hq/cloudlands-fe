import { m } from '$shared/paraglide/messages.js';

/**
 * The Default configuration's label in Settings → Providers (its row and the
 * provider menu's "Default (…)" heading): the custom name, else the account it
 * signs in with when the last check reported one, else "Your own setup". The
 * daemon stores an unrenamed Default as "Default" (any case) or blank.
 */
export function defaultConfigLabel(
  savedName: string | undefined,
  identity: string | undefined,
): string {
  const name = savedName?.trim() ?? '';
  if (name !== '' && name.toLowerCase() !== 'default') return name;
  return identity ?? m.settings_providerProfiles_defaultOwnSetup_name();
}
