/**
 * A bordered card whose rows own their gutter, so dividers run edge to edge
 * like the Machines lists. Labelled settings rows get the gutter here; a
 * full-width custom row renders flush and lays out its own rows.
 */
export const SETTINGS_WELL_CLASS = [
  'min-w-0 overflow-visible divide-y divide-border rounded-xl border border-border bg-card empty:hidden',
  '[&_[data-slot=settings-field-row]:not([data-control-only])]:px-4',
  'sm:[&_[data-slot=settings-field-row]:not([data-control-only])]:px-5',
  '[&_[data-slot=settings-field-row][data-control-only]]:py-0',
].join(' ');

/** Horizontal gutter for custom rows inside a settings well. */
export const SETTINGS_WELL_GUTTER_CLASS = 'px-4 sm:px-5';
