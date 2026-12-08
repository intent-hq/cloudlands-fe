/**
 * Whether the person at this computer stepped away: no keyboard or mouse
 * input for {@link USER_IDLE_SECONDS}, or the screen is locked or asleep.
 * Presence sends it so the daemon can let phones buzz again (Live
 * Activities and alerts) once nobody is at the desk.
 */

/** No input for this long counts as away. */
export const USER_IDLE_SECONDS = 120;
const POLL_MS = 15_000;

/** Structural subset of Electron's powerMonitor. */
export interface IdleMonitorLike {
  getSystemIdleTime(): number;
  on(event: 'lock-screen' | 'unlock-screen' | 'suspend' | 'resume', listener: () => void): unknown;
}

/** Calls `onChange` on every idle transition. Returns a stop function. */
export function watchUserIdle(
  monitor: IdleMonitorLike,
  onChange: (idle: boolean) => void,
): () => void {
  let idle = false;
  let locked = false;
  const update = () => {
    const next = locked || monitor.getSystemIdleTime() >= USER_IDLE_SECONDS;
    if (next === idle) return;
    idle = next;
    onChange(idle);
  };
  const away = () => {
    locked = true;
    update();
  };
  const back = () => {
    locked = false;
    update();
  };
  monitor.on('lock-screen', away);
  monitor.on('suspend', away);
  monitor.on('unlock-screen', back);
  monitor.on('resume', back);
  const timer = setInterval(update, POLL_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}
