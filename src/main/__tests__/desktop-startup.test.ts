import { expect, it } from 'vitest';
import { startupFrames, startupView } from '../desktop-startup';

it('restores unknown preferences and clears custom routes only on the first regular window', () => {
  const frame = {
    bounds: { x: 0, y: 0, width: 1200, height: 800 },
    selectedId: 'local',
    machines: [{ id: 'local', route: '/workspace/a?desktopView=other' }],
  };
  const frames = [frame, frame];
  expect(startupFrames(frames, startupView('invalid'))).toBe(frames);
  const result = startupFrames(frames, 'default');
  expect(result[0].machines[0].route).toBe('/workspace/a');
  expect(result[1]).toBe(frame);
});
