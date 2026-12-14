import { desktopViews, type DesktopViewId, routeForView } from '../shared/desktop-views';
import type { FrameMachineSession, FrameSession } from '../shared/types/machine-rail';

export type StartupView = 'restore' | DesktopViewId;
export function startupView(value: unknown): StartupView {
  return desktopViews.find((view) => view.id === value)?.id ?? 'restore';
}

// Apply the startup preference once, leaving unrelated saved windows intact.
export function startupFrames(frames: FrameSession[], view: StartupView): FrameSession[] {
  if (view === 'restore') return frames;
  const regular = (frame: FrameSession) =>
    !frame.tabWindow && !frame.machines[0]?.route?.startsWith('/hud');
  const index = frames.findIndex(regular);
  if (index < 0) return frames;
  const first = frames[index];
  const result = frames.slice();
  result[index] = {
    ...first,
    machines: first.machines.map((machine) => ({
      ...machine,
      route: routeForView(machine.route ?? '/workspace/new', view),
    })),
  };
  return result;
}

export function visibleFrameMachines(machines: FrameMachineSession[], enabled = false) {
  if (enabled) return machines;
  return machines.map((machine) =>
    machine.route ? { ...machine, route: routeForView(machine.route, 'default') } : machine,
  );
}
