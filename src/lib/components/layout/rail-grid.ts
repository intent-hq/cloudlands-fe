// The machine rail and the collapsed workspace sidebar rail share one row grid: 32px
// buttons every 40px, the first level with the panel tops (13px below the frame top).
// Group separators sit inside the gap so rows stay aligned.
export const RAIL_SEPARATOR_CLASS =
  'relative h-0 w-5 shrink-0 -my-1 before:absolute before:inset-x-0 before:h-px before:-translate-y-1/2 before:bg-border';
