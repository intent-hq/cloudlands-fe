// Linux only. Unset DISPLAY and WAYLAND_DISPLAY so headless-electron owns a private Xvfb.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { XVFB_MARKER } from './headless-electron-lib.mjs';
import { openMockBench } from './check-bench-drafts.mjs';

// A separate X11 client holds Ctrl+Shift+F9 and sends Ctrl+Shift+F8 from its own window.
const client = `
import ctypes as c
import sys
x = c.CDLL('libX11.so.6')
test = c.CDLL('libXtst.so.6')
x.XOpenDisplay.restype = c.c_void_p
d = c.c_void_p(x.XOpenDisplay(None))
assert d
root = x.XDefaultRootWindow(d)
w = x.XCreateSimpleWindow(d, root, 0, 0, 50, 50, 0, 0, 0)
x.XSelectInput(d, w, 1 << 17)
x.XMapWindow(d, w)
event = (c.c_long * 24)()
while x.XNextEvent(d, event) == 0:
    if c.c_int.from_buffer(event).value == 19:  # MapNotify
        break
x.XSetInputFocus(d, w, 1, 0)
def key(name):
    code = x.XKeysymToKeycode(d, x.XStringToKeysym(name.encode()))
    assert code
    return code
x.XGrabKey(d, key('F9'), 5, root, False, 1, 1)
x.XSync(d, False)
print('ready', flush=True)
if sys.stdin.readline().strip() == 'press':
    focused = c.c_ulong()
    x.XGetInputFocus(d, c.byref(focused), c.byref(c.c_int()))
    assert focused.value == w
    keys = [key(k) for k in ['Control_L', 'Shift_L', 'F8']]
    for down, codes in [(True, keys), (False, reversed(keys))]:
        for code in codes:
            assert test.XTestFakeKeyEvent(d, code, down, 0)
    x.XSync(d, False)
    sys.stdin.readline()
x.XCloseDisplay(d)
`;

export default async function checkGlobalVoice({ app, page }) {
  assert.equal(process.env[XVFB_MARKER], '1');
  await openMockBench(page);
  const bench = page.locator('[data-retained-workspace-active=true] [data-bench]');
  await bench
    .getByRole('tab', { name: /Coordinator/ })
    .first()
    .click({ timeout: 15000 });
  await page.evaluate(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async () => {
        throw new window.DOMException('Mock denial', 'NotAllowedError');
      },
    });
  });
  const configure = (accelerator) =>
    page.evaluate(
      (accelerator) => window.electronAPI.invoke('assistant-voice:settings', { accelerator }),
      accelerator,
    );
  const original = 'Control+Shift+F8';
  assert.equal((await configure(original)).accelerator, original);
  // Optional on a private Xvfb with a window manager. Bare Xvfb ignores minimize.
  const minimized = process.env.BENCH_MINIMIZE === '1';
  const frameId = minimized
    ? await app.evaluate(async ({ BrowserWindow }, url) => {
        const frame = BrowserWindow.getAllWindows().find((window) =>
          window.contentView.children.some(
            (child) => child.webContents?.getURL() === url && child.getVisible(),
          ),
        );
        if (!frame) throw new Error('Missing Bench window');
        await new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error('Window manager did not minimize Bench')),
            5000,
          );
          frame.once('minimize', () => {
            clearTimeout(timer);
            resolve();
          });
          frame.minimize();
        });
        return frame.id;
      }, page.url())
    : null;
  const other = spawn('python3', ['-c', client], { stdio: ['pipe', 'pipe', 'inherit'] });
  try {
    const [data] = await once(other.stdout, 'data', { signal: AbortSignal.timeout(5000) });
    assert.equal(data.toString().trim(), 'ready');
    const conflict = await configure('Control+Shift+F9');
    assert(conflict.error, JSON.stringify(conflict));
    assert.equal(conflict.accelerator, original);
    if (minimized)
      assert(
        await app.evaluate(
          ({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.isMinimized(),
          frameId,
        ),
      );
    other.stdin.write('press\n');
    const review = bench.getByRole('region', { name: 'Talk to Assistant' });
    await review.getByText(/Last active context/).waitFor({ timeout: 8000 });
    if (minimized) {
      assert(
        await app.evaluate(({ BrowserWindow }, id) => {
          const frame = BrowserWindow.fromId(id);
          return frame?.isVisible() && !frame.isMinimized() && frame.isFocused();
        }, frameId),
      );
      console.log('X11 shortcut restored and focused the same minimized Bench frame.');
    }
    assert.equal(await review.count(), 1);
    assert(await review.getByText(/Coordinator/).isVisible());
    await review.getByRole('button', { name: 'Cancel' }).click();
    console.log(
      'X11 conflict preserved the previous shortcut, which opened one Coordinator review from another window.',
    );
  } finally {
    other.stdin.end();
    await configure(null);
  }
}
