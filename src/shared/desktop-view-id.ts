// Keep the IPC contract usable by preload without importing localized view labels.
export const desktopViewIds = { default: 'default' } as const;
export type DesktopViewId = (typeof desktopViewIds)[keyof typeof desktopViewIds];
