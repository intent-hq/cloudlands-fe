/**
 * Window scrims: the modal backdrops that dim a whole page. With the machine
 * rail on, the rail is drawn by the frame page beside this page, so the rail
 * saga reports the scrims' colours for the frame page to dim the rail with them.
 * Transient UI-only state, never canonical.
 */

const scrims: Element[] = [];
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of [...listeners]) listener();
}

/**
 * Mark `element` as a scrim over the whole page until the returned release
 * runs. The release is idempotent.
 */
export function registerWindowScrim(element: Element): () => void {
  scrims.push(element);
  changed();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    scrims.splice(scrims.lastIndexOf(element), 1);
    changed();
  };
}

/** The colours of the scrims that are up, bottom first: stacked scrims dim the page once each. */
export function windowScrimColors(): string[] {
  return scrims.map((scrim) => getComputedStyle(scrim).backgroundColor);
}

/** Call `listener` each time a scrim opens or closes; returns the unsubscribe. */
export function onWindowScrimChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
