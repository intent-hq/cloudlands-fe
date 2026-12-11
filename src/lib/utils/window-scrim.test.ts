/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { onWindowScrimChange, registerWindowScrim, windowScrimColors } from './window-scrim';

function scrim(color: string): HTMLElement {
  const element = document.createElement('div');
  element.style.backgroundColor = color;
  document.body.append(element);
  return element;
}

const releases: Array<() => void> = [];
const register = (element: Element) => {
  const release = registerWindowScrim(element);
  releases.push(release);
  return release;
};

afterEach(() => {
  for (const release of releases.splice(0)) release();
  document.body.replaceChildren();
});

describe('window scrim', () => {
  it('has no colour while no scrim is up', () => {
    expect(windowScrimColors()).toEqual([]);
  });

  it('reports the colour of the scrim that is up, until it is released', () => {
    const release = register(scrim('rgba(0, 0, 0, 0.4)'));
    expect(windowScrimColors()).toEqual(['rgba(0, 0, 0, 0.4)']);
    release();
    expect(windowScrimColors()).toEqual([]);
  });

  it('reports every stacked scrim, bottom first, in whatever order they close', () => {
    const releaseLower = register(scrim('rgba(0, 0, 0, 0.4)'));
    const releaseUpper = register(scrim('rgba(0, 0, 0, 0.8)'));
    expect(windowScrimColors()).toEqual(['rgba(0, 0, 0, 0.4)', 'rgba(0, 0, 0, 0.8)']);

    releaseLower();
    expect(windowScrimColors()).toEqual(['rgba(0, 0, 0, 0.8)']);
    releaseUpper();
    expect(windowScrimColors()).toEqual([]);
  });

  it('releases once, so a repeated release leaves a later scrim of the same element up', () => {
    const element = scrim('rgba(0, 0, 0, 0.4)');
    const release = register(element);
    release();
    register(element);
    release();
    expect(windowScrimColors()).toEqual(['rgba(0, 0, 0, 0.4)']);
  });

  it('tells listeners when a scrim opens or closes, until they unsubscribe', () => {
    const listener = vi.fn();
    const unsubscribe = onWindowScrimChange(listener);
    const release = register(scrim('rgba(0, 0, 0, 0.4)'));
    expect(listener).toHaveBeenCalledTimes(1);
    release();
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    register(scrim('rgba(0, 0, 0, 0.4)'));
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
