import { setInstalledViews } from '$shared/desktop-views';
import { benchInstallation } from '$shared/bench-installation.fixture';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BrowserWindow } from 'electron';
import { getWindowViewId, setWindowViewId, hasWorkspaceSidebar } from '../machine-rail-state';

beforeEach(() => setInstalledViews([benchInstallation]));
afterEach(() => setInstalledViews([]));

describe('desktop window identity', () => {
  it('keeps view identity independent for each frame', () => {
    const first = {} as BrowserWindow;
    const second = {} as BrowserWindow;
    expect(getWindowViewId(first)).toBe('default');
    setWindowViewId(first, 'bench');
    expect(hasWorkspaceSidebar(first)).toBe(true);
    expect(getWindowViewId(second)).toBe('default');
    setWindowViewId(first, 'default');
    expect(hasWorkspaceSidebar(first)).toBe(false);
  });
});
