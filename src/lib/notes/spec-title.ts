import { m } from '$shared/paraglide/messages.js';

/** The spec note's display title: its stored title, or "Spec" when empty. */
export function specDisplayTitle(title: string | null | undefined): string {
  const trimmed = title?.trim();
  return trimmed ? trimmed : m.chat_shared_spec_label();
}
