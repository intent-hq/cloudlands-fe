import { describe, expect, it } from 'vitest';
import { clampLineagePan, foldLineageScroll, lineagePressPans } from './home-lineage-pan';

describe('clampLineagePan', () => {
  const viewport = { width: 400, height: 300 };
  const world = { width: 1000, height: 800 };

  it('keeps the first column and row reachable at the top left', () => {
    expect(clampLineagePan({ x: 200, y: 200 }, viewport, world, 24)).toEqual({ x: 24, y: 24 });
  });

  it('keeps the last column and row reachable at the bottom right', () => {
    expect(clampLineagePan({ x: -5000, y: -5000 }, viewport, world, 24)).toEqual({
      x: 400 - 1000 - 24,
      y: 300 - 800 - 24,
    });
  });

  it('pins trees smaller than the viewport to the edge', () => {
    expect(clampLineagePan({ x: -50, y: -50 }, viewport, { width: 100, height: 100 }, 24)).toEqual({
      x: 24,
      y: 24,
    });
  });
});

describe('foldLineageScroll', () => {
  it('moves the scroll offset into the pan so the trees stay in place', () => {
    expect(foldLineageScroll({ x: 24, y: 24 }, { left: 300, top: 120 })).toEqual({
      x: -276,
      y: -96,
    });
  });

  it('keeps the far columns reachable after a focus scroll and a later pan back', () => {
    const viewport = { width: 400, height: 300 };
    const world = { width: 1000, height: 800 };
    const folded = clampLineagePan(
      foldLineageScroll({ x: 24, y: 24 }, { left: 500, top: 0 }),
      viewport,
      world,
      24,
    );
    expect(folded.x).toBe(-476);
    expect(clampLineagePan({ x: folded.x + 1000, y: 0 }, viewport, world, 24).x).toBe(24);
  });
});

describe('lineagePressPans', () => {
  const start = { x: 100, y: 100 };

  it('pans at once from the background', () => {
    expect(lineagePressPans({ onCard: false, start }, start)).toEqual({
      pans: true,
      swallowClick: false,
    });
  });

  it('keeps a press on a card that moves under the threshold as a click', () => {
    expect(lineagePressPans({ onCard: true, start }, { x: 102, y: 101 })).toEqual({
      pans: false,
      swallowClick: false,
    });
  });

  it('pans from a card past the threshold and swallows its closing click', () => {
    expect(lineagePressPans({ onCard: true, start }, { x: 104, y: 100 })).toEqual({
      pans: true,
      swallowClick: true,
    });
  });
});
