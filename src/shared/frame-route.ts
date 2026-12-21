import type { TrustedShell } from './installed-views';
import type {
  FrameRailSnapshot,
  FrameRailTooltipPayload,
  MachineRailBackdrop,
} from './types/machine-rail';
import type { FrameBenchAction, FrameBenchSnapshot } from './types/bench';

/**
 * The frame page: what an app window's own web contents loads. It paints the
 * shell backdrop under the window's machine views and hosts the standalone
 * machine rail strip on the left edge (see main/frames.ts), booting without
 * the app store or a backend connection.
 */
export const FRAME_ROUTE = '/frame';

export function isFrameRoute(pathname: string): boolean {
  return pathname === FRAME_ROUTE || pathname === `${FRAME_ROUTE}/`;
}

/**
 * The frame page's whole bridge (preload/frame.ts): backdrop/theme, the
 * main-projected machine rail snapshot, and narrow rail actions. No general
 * app IPC or backend access.
 */
export interface FrameBridge {
  trustedShell(digest: string): Promise<Omit<TrustedShell, 'js'>>;
  getBackdrop(): Promise<MachineRailBackdrop | null>;
  /** Follow backdrop and theme changes; returns the unsubscribe. */
  onBackdrop(callback: (backdrop: MachineRailBackdrop | null) => void): () => void;
  getRail(): Promise<FrameRailSnapshot | null>;
  /** Follow main-owned rail snapshot changes; returns the unsubscribe. */
  onRail(callback: (rail: FrameRailSnapshot) => void): () => void;
  selectMachine(id: string): Promise<void>;
  reorderMachines(machineIds: string[]): Promise<void>;
  openAddMenu(y: number): Promise<void>;
  openItemMenu(id: string, y: number): Promise<void>;
  setTooltip(tooltip: FrameRailTooltipPayload | null): Promise<void>;
  closePopups(): Promise<void>;
  focusShown(): Promise<void>;
  onMenuVisible(callback: (visible: boolean) => void): () => void;
  openApplicationMenu(): Promise<void>;
  getBench(): Promise<FrameBenchSnapshot | null>;
  /** Follow main-owned Bench sidebar snapshot changes; returns the unsubscribe. */
  onBench(callback: (bench: FrameBenchSnapshot) => void): () => void;
  benchAction(action: FrameBenchAction): Promise<void>;
}
