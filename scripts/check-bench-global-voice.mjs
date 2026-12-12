// Linux only. Unset DISPLAY and WAYLAND_DISPLAY so headless-electron owns a private Xvfb.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { XVFB_MARKER } from './headless-electron-lib.mjs';
import { withBrowserFixture, loadBrowserDraft } from './check-bench-tools.mjs';
import checkRestore from './check-bench-restore.mjs';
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

export default async function checkGlobalVoice({ app, page, route }) {
  assert.equal(process.env[XVFB_MARKER], '1');
  if (process.env.BENCH_VOICE_DUAL === '1') {
    await checkRestore({ app, page, route });
    const second = app
      .context()
      .pages()
      .find(
        (candidate) =>
          candidate !== page &&
          new URL(candidate.url()).pathname === route &&
          new URL(candidate.url()).searchParams.get('bench') === '1',
      );
    assert(second);
    for (const view of [page, second]) await denyMicrophone(view);
    for (const [view, other] of [
      [second, page],
      [page, second],
    ]) {
      await app.evaluate(async ({ BrowserWindow }, url) => {
        const frame = BrowserWindow.getAllWindows().find((win) =>
          win.contentView.children.some(
            (child) => child.getVisible() && child.webContents?.getURL() === url,
          ),
        );
        if (!frame) throw new Error('Missing workspace frame');
        if (frame.isFocused()) return;
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Frame focus timeout')), 5000);
          frame.once('focus', () => {
            clearTimeout(timer);
            resolve();
          });
          frame.focus();
        });
      }, view.url());
      const workspace = view.locator('[data-retained-workspace-active=true]');
      if (view === page) {
        await view.keyboard.press('ControlOrMeta+Alt+b');
        await workspace
          .locator('[data-browser-address-surface]:visible')
          .first()
          .waitFor({ timeout: 8000 });
      } else
        await workspace
          .getByRole('tab', { name: /Coordinator/ })
          .first()
          .click({ timeout: 8000 });
      await checkShortcut(app, view, view.locator('body'), view === page);
      assert.equal(await other.getByRole('region', { name: 'Talk to Assistant' }).count(), 0);
      console.log('Dual voice targeted only', view === page ? 'Default' : 'Bench');
    }
    return;
  }
  await openMockBench(page);
  const bench = page.locator('[data-retained-workspace-active=true] [data-bench]');
  await bench
    .getByRole('tab', { name: /Coordinator/ })
    .first()
    .click({ timeout: 15000 });
  await denyMicrophone(page);
  if (process.env.BENCH_VOICE_BROWSER === '1') {
    return withBrowserFixture(page, async (url) => {
      await page.keyboard.press('ControlOrMeta+Alt+b');
      const active = bench
        .locator('.tab-content-wrapper[aria-hidden=false]')
        .filter({ has: page.locator('[data-browser-address-surface]') })
        .first();
      const read = await loadBrowserDraft(active, url);
      const origin = await read(true);
      const browser = active.locator('webview:visible');
      await browser.focus();
      const focused = await browser.evaluate((view) =>
        view.executeJavaScript(`
        const field=document.querySelector('input');
        field.focus({preventScroll:true});
        field.setSelectionRange(2,6);
        document.activeElement===field && document.hasFocus()
      `),
      );
      assert(focused);
      await checkShortcut(app, page, bench, true);
      assert.deepEqual(await read(false), ['Unsent browser draft', 620, origin]);
      assert.deepEqual(
        await browser.evaluate((view) =>
          view.executeJavaScript(`
        [document.activeElement.selectionStart,document.activeElement.selectionEnd]
      `),
        ),
        [2, 6],
      );
      console.log('X11 browser review preserved the document, form selection and scroll.');
    });
  }
  await checkShortcut(app, page, bench, false);
}

async function checkShortcut(app, page, bench, fromBrowser) {
  const configure = (accelerator) =>
    page.evaluate(
      (accelerator) => window.electronAPI.invoke('assistant-voice:settings', { accelerator }),
      accelerator,
    );
  const fromInbox = !fromBrowser && process.env.BENCH_VOICE_INBOX === '1';
  const inbox = bench
    .locator('aside')
    .first()
    .getByRole('button', { name: /^Inbox\b/ });
  if (fromInbox) {
    await inbox.click({ timeout: 5000 });
    assert.equal(await inbox.getAttribute('aria-current'), 'page');
  }
  const fromShell = !fromInbox && !fromBrowser && process.env.BENCH_VOICE_TERMINAL === '1';
  const terminal = bench
    .locator('.tab-content-wrapper[aria-hidden=false] .xterm-helper-textarea:visible')
    .first();
  if (fromShell) {
    const shell = bench.locator('[data-workspace-sidebar-shell]');
    await shell
      .locator('[data-sidebar-section-tab="shell"]:visible')
      .first()
      .hover({ timeout: 8000 });
    await shell
      .getByRole('button', { name: 'New Terminal', exact: true })
      .first()
      .click({ timeout: 8000 });
    await terminal.focus({ timeout: 15000 });
    await terminal.evaluate((node) => {
      if (document.activeElement !== node) throw new Error('Terminal did not receive focus');
      for (const event of ['keydown', 'beforeinput', 'input']) {
        node.addEventListener(event, () => {
          node.dataset.voiceLeak = event;
        });
      }
    });
  }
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
    await review
      .getByText(fromInbox ? /No workspace context/ : /Last active context/)
      .waitFor({ timeout: 8000 });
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
    if (fromInbox) {
      assert.equal(await review.getByText(/Coordinator/).count(), 0);
      assert.equal(await review.getByRole('button', { name: 'Use current tab' }).count(), 0);
    } else
      assert(
        await review
          .getByText(fromBrowser ? /· browser$/ : fromShell ? /· terminal$/ : /Coordinator/)
          .isVisible(),
      );
    if (fromShell || fromBrowser || fromInbox) {
      const field = review.locator('textarea');
      assert(await field.evaluate((node) => document.activeElement === node));
      await page.keyboard.type('review only');
      assert.equal(await field.inputValue(), 'review only');
      if (fromShell) assert.equal(await terminal.getAttribute('data-voice-leak'), null);
    }
    await review.getByRole('button', { name: 'Cancel' }).click();
    if (fromInbox) {
      assert.equal(await inbox.getAttribute('aria-current'), 'page');
      console.log(
        'X11 Inbox review excluded hidden workspace context and Cancel kept Inbox selected.',
      );
    }
    if (fromShell) {
      assert(await terminal.evaluate((node) => document.activeElement === node));
      console.log(
        'X11 terminal review kept typing out of xterm and restored shell focus on Cancel.',
      );
    }
    console.log(
      'X11 conflict preserved the previous shortcut and opened one review from another window.',
    );
  } finally {
    other.stdin.end();
    await configure(null);
  }
}

async function denyMicrophone(page) {
  await page.evaluate(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async () => {
        throw new window.DOMException('Mock denial', 'NotAllowedError');
      },
    });
  });
}
