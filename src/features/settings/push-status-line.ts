import { m } from '$shared/paraglide/messages.js';
import type { PushStatus } from '$lib/client';

type PushStatusFacts = Pick<PushStatus, 'enabled' | 'linkedDevices' | 'publishing'>;

/**
 * The problem to show under the push switch; null while the relay is off or
 * working. Only a confirmed zero phone count says no phone is linked: not
 * publishing also covers a relay that is unreachable or still starting.
 */
export function pushStatusLine(status: PushStatusFacts): string | null {
  if (!status.enabled) return null;
  if (status.linkedDevices === 0) return m.settings_push_notLinked();
  return status.publishing ? null : m.settings_push_paused();
}
