import { m } from '$shared/paraglide/messages.js';

/** Title the daemon seeds on a new workspace's root note. */
export const DEFAULT_SPEC_TITLE = 'Spec';

/** The spec note's display title: its stored title, or "Spec" when empty. */
export function specDisplayTitle(title: string | null | undefined): string {
  const trimmed = title?.trim();
  return trimmed ? trimmed : m.chat_shared_spec_label();
}

/** A renamed spec keeps a small "Spec" badge so the root note stays easy to find. */
export function hasCustomSpecTitle(title: string | null | undefined): boolean {
  const trimmed = title?.trim();
  return !!trimmed && trimmed !== DEFAULT_SPEC_TITLE;
}
