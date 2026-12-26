import { isElectronPlatform } from './platform-capabilities';

/**
 * The native File/Edit/View menu bar only exists on Linux desktop windows;
 * macOS uses the system menu bar and Windows integrates its menu into the tab bar.
 */
export function isMenuBarAutoHideAvailable(): boolean {
  if (!isElectronPlatform()) return false;
  const platform =
    typeof window !== 'undefined'
      ? (window as { electronAPI?: { platform?: string } }).electronAPI?.platform
      : undefined;
  if (platform) return platform === 'linux';
  if (typeof navigator === 'undefined') return false;
  const navPlatform = navigator.platform.toUpperCase();
  return !navPlatform.includes('MAC') && !navPlatform.startsWith('WIN');
}
