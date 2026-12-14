import { setInstalledViews } from '$shared/desktop-views';
import { benchInstallation } from '$shared/bench-installation.fixture';
import type { MenuItemConstructorOptions } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { buildNativeEditMenu, buildNativeViewMenu } from '../native-menu-model';

function items(menu: MenuItemConstructorOptions): MenuItemConstructorOptions[] {
  if (!Array.isArray(menu.submenu)) throw new Error('Expected a native template');
  return menu.submenu;
}

function click(item: MenuItemConstructorOptions) {
  if (!item.click) throw new Error('Expected a native command');
  item.click({} as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent);
}

setInstalledViews([benchInstallation]);

describe('native menu model', () => {
  it('offers explicit window views only when custom views are available', () => {
    const actions = {
      reload: vi.fn(),
      toggleDevTools: vi.fn(),
      zoom: vi.fn(),
      websiteDarkMode: { enabled: false, setEnabled: vi.fn() },
    };
    expect(items(buildNativeViewMenu(true, actions)).some((item) => item.id === 'view-bench')).toBe(
      false,
    );
    const setView = vi.fn();
    const menu = items(
      buildNativeViewMenu(true, { ...actions, views: { viewId: 'bench', setView } }),
    );
    const bench = menu.find((item) => item.id === 'view-bench')!;
    const standard = menu.find((item) => item.id === 'view-default')!;
    expect(bench.checked).toBe(true);
    expect(standard.checked).toBe(false);
    click(standard);
    click(bench);
    expect(setView.mock.calls).toEqual([['default'], ['bench']]);
  });

  it.each([true, false])('preserves platform editing roles (macOS=%s)', (isMacOS) => {
    const edit = items(buildNativeEditMenu(isMacOS));
    const roles = edit.flatMap((item) => (item.role ? [item.role] : []));
    expect(roles).toEqual(
      isMacOS
        ? ['undo', 'redo', 'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'delete', 'selectAll']
        : ['undo', 'redo', 'cut', 'copy', 'paste', 'delete', 'selectAll'],
    );
    const submenus = edit.filter((item) => item.submenu);
    expect(submenus.flatMap(items).flatMap((item) => (item.role ? [item.role] : []))).toEqual(
      isMacOS
        ? [
            'showSubstitutions',
            'toggleSmartQuotes',
            'toggleSmartDashes',
            'toggleTextReplacement',
            'startSpeaking',
            'stopSpeaking',
          ]
        : [],
    );
  });

  it.each([true, false])(
    'routes view commands without stealing renderer reload (macOS=%s)',
    (isMacOS) => {
      const actions = {
        reload: vi.fn(),
        toggleDevTools: vi.fn(),
        zoom: vi.fn(),
        websiteDarkMode: { enabled: true, setEnabled: vi.fn() },
      };
      const view = items(buildNativeViewMenu(isMacOS, actions));
      const websiteDarkMode = view.find((item) => item.id === 'website-dark-mode')!;
      expect(websiteDarkMode.type).toBe('checkbox');
      expect(websiteDarkMode.checked).toBe(true);
      websiteDarkMode.click?.(
        { checked: false } as Electron.MenuItem,
        undefined,
        {} as Electron.KeyboardEvent,
      );
      expect(actions.websiteDarkMode.setEnabled).toHaveBeenCalledWith(false);
      const byShortcut = (accelerator: string) =>
        view.find((item) => item.accelerator === accelerator)!;
      const reload = byShortcut('CmdOrCtrl+R');
      expect(reload.registerAccelerator).toBe(false);
      click(reload);
      expect(actions.reload).toHaveBeenCalledTimes(1);
      const devtools = byShortcut(isMacOS ? 'Alt+Command+I' : 'Ctrl+Shift+I');
      expect(devtools.role).toBeUndefined();
      click(devtools);
      expect(actions.toggleDevTools).toHaveBeenCalledTimes(1);
      for (const shortcut of ['CmdOrCtrl+0', 'CmdOrCtrl+=', 'CmdOrCtrl+-'])
        click(byShortcut(shortcut));
      expect(actions.zoom.mock.calls).toEqual([
        ['menu:reset-zoom'],
        ['menu:zoom-in'],
        ['menu:zoom-out'],
      ]);
      expect(view.filter((item) => item.role).map((item) => item.role)).toEqual([
        'forceReload',
        'togglefullscreen',
      ]);
    },
  );
});
