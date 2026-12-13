export const WINDOW_TITLEBAR_HEIGHT_PX = 35;

export function windowsTitleBarOverlay(dark: boolean) {
  return {
    height: WINDOW_TITLEBAR_HEIGHT_PX,
    color: '#00000000',
    symbolColor: dark ? '#ffffff' : '#000000',
  };
}
