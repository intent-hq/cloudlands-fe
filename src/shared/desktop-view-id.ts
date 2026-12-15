// Keep the IPC contract usable by preload without importing localized view labels.
export const desktopViewIds = { default: 'default', bench: 'bench' } as const;
export type DesktopViewId = string;
