import type { FrameMachineSession, FrameSession } from '../shared/types/machine-rail';
import { routeForFrameMode } from './frame-sessions';

export type StartupView = 'restore' | 'default' | 'bench' | 'both';
export function startupView(value: unknown): StartupView {
  return value === 'default' || value === 'bench' || value === 'both' ? value : 'restore';
}

// Apply the startup preference once, leaving unrelated saved windows intact.
export function startupFrames(frames: FrameSession[], view: StartupView): FrameSession[] {
  if (view === 'restore') return frames;
  const regular = (frame: FrameSession) =>
    !frame.tabWindow && !frame.machines[0]?.route?.startsWith('/hud');
  const index = frames.findIndex(regular);
  if (index < 0) return frames;
  const first = frames[index];
  const route = (frame: FrameSession) =>
    frame.machines.find((m) => m.id === frame.selectedId)?.route ?? '/workspace/new';
  const isBench = (frame: FrameSession) =>
    new URLSearchParams(route(frame).split('?')[1]).get('bench') === '1';
  const result = frames.slice();
  if (view !== 'both') {
    result[index] = {
      ...first,
      machines: first.machines.map((machine) => ({
        ...machine,
        route: routeForFrameMode(machine.route ?? '/workspace/new', view === 'bench'),
      })),
    };
  } else if (
    !frames.some(
      (frame) =>
        regular(frame) &&
        frame.selectedId === first.selectedId &&
        isBench(frame) !== isBench(first),
    )
  ) {
    result.splice(index + 1, 0, {
      bounds: { ...first.bounds, x: first.bounds.x + 24, y: first.bounds.y + 24 },
      selectedId: first.selectedId,
      machines: [{ id: first.selectedId, route: routeForFrameMode(route(first), !isBench(first)) }],
    });
  }
  return result;
}

export function visibleFrameMachines(machines: FrameMachineSession[], enabled = false) {
  if (enabled) return machines;
  return machines.map((machine) =>
    machine.route ? { ...machine, route: routeForFrameMode(machine.route, false) } : machine,
  );
}
