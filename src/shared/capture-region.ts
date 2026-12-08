/**
 * Region screenshot selection on platforms without a native selection UI (Windows, Linux):
 * main freezes one display, an isolated overlay shows that frame, and the person drags the
 * area to keep. The overlay never receives app IPC, backend access or credentials.
 */

export const CAPTURE_REGION_ROUTE = '/capture-region';
export function isCaptureRegionRoute(pathname: string): boolean {
  return pathname === CAPTURE_REGION_ROUTE;
}

export const CAPTURE_REGION_CHANNELS = {
  FRAME: 'capture-region:frame',
  READY: 'capture-region:ready',
  DONE: 'capture-region:done',
} as const;

/** The frozen display frame the overlay paints edge to edge. */
export interface CaptureRegionFrame {
  dataUrl: string;
  /** Pixel size of the frame, for the size readout. */
  width: number;
  height: number;
}

/** A selection in overlay CSS pixels, with the viewport it was measured in. */
export interface CaptureRegionSelection {
  x: number;
  y: number;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
}

export interface CaptureRegionBridge {
  frame(): Promise<CaptureRegionFrame | null>;
  /** The frame is painted: main may show the overlay. */
  ready(): void;
  /** `null` cancels (Escape, right click). */
  done(selection: CaptureRegionSelection | null): void;
}

export interface CaptureRegionRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Smaller drags are stray clicks, not selections. */
export const CAPTURE_REGION_MIN_SIZE = 4;

/** The rectangle spanned by two drag points, clamped to the viewport. */
export function captureRegionRect(
  from: { x: number; y: number },
  to: { x: number; y: number },
  viewport: { width: number; height: number },
): CaptureRegionRect {
  const clampX = (value: number) => Math.min(Math.max(value, 0), viewport.width);
  const clampY = (value: number) => Math.min(Math.max(value, 0), viewport.height);
  const x0 = clampX(Math.min(from.x, to.x));
  const y0 = clampY(Math.min(from.y, to.y));
  const x1 = clampX(Math.max(from.x, to.x));
  const y1 = clampY(Math.max(from.y, to.y));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/**
 * Maps an overlay selection onto the frame's pixels. The overlay paints the frame to fill its
 * viewport, so the viewport-to-frame ratio is exact even when the window's DIP size drifts
 * from the display bounds (mixed-DPI Windows). Edges round outward, so nothing selected is lost.
 */
export function captureRegionPixels(
  selection: CaptureRegionSelection,
  frame: { width: number; height: number },
): CaptureRegionRect | null {
  const values = Object.values(selection);
  if (
    values.some((value) => typeof value !== 'number' || !Number.isFinite(value)) ||
    selection.viewportWidth <= 0 ||
    selection.viewportHeight <= 0
  )
    return null;
  const sx = frame.width / selection.viewportWidth;
  const sy = frame.height / selection.viewportHeight;
  const x0 = Math.max(0, Math.floor(selection.x * sx));
  const y0 = Math.max(0, Math.floor(selection.y * sy));
  const x1 = Math.min(frame.width, Math.ceil((selection.x + selection.width) * sx));
  const y1 = Math.min(frame.height, Math.ceil((selection.y + selection.height) * sy));
  if (x1 - x0 < 1 || y1 - y0 < 1) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}
