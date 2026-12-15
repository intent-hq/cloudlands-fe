/**
 * Real Electron regression test for embedded browser dialog suppression and
 * focus/input isolation (<webview> visible + inert offscreen, and WebContentsView).
 */
import { _electron as electron, expect, test } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'vite';

const HOST_HTML = `<!doctype html><html><body>
  <textarea id="editor">hello world</textarea>
  <div id="rich" contenteditable="true">draft text</div>
  <div id="visible-slot" style="width:320px;height:220px"></div>
  <div id="inert-slot" inert style="width:1px;height:1px;overflow:hidden"></div>
  <script>
    const ed = document.getElementById('editor');
    const rich = document.getElementById('rich');
    window.__edBlurs = 0;
    window.__wvFocusEvents = 0;
    ed.addEventListener('blur', () => { window.__edBlurs++; });
    window.focusEditor = () => {
      ed.focus();
      ed.value = 'hello world';
      ed.setSelectionRange(5, 5);
      window.__edBlurs = 0;
      window.__wvFocusEvents = 0;
      return document.activeElement === ed;
    };
    window.editorState = () => ({
      isEditor: document.activeElement === ed,
      activeTag: document.activeElement ? document.activeElement.tagName + '#' + document.activeElement.id : 'null',
      value: ed.value,
      sel: [ed.selectionStart, ed.selectionEnd],
      blurs: window.__edBlurs,
      wvFocusEvents: window.__wvFocusEvents,
    });
    window.focusRich = () => {
      rich.focus();
      const range = document.createRange();
      range.setStart(rich.firstChild, 5);
      range.collapse(true);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      return document.activeElement === rich;
    };
    window.richState = () => ({
      isRich: document.activeElement === rich,
      text: rich.textContent,
    });
  </script>
</body></html>`;

test('embedded browsers suppress JS dialogs and never steal focus or leak keystrokes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'intent-browser-dialogs-focus-'));
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (req.url === '/child') {
      res.end(`<!doctype html><script>
        alert('iframe-alert');
        const c = confirm('iframe-confirm');
        const p = prompt('iframe-prompt', 'x');
        window.parent.postMessage({ childConfirm: c, childPrompt: p }, '*');
      </script>`);
      return;
    }
    if (req.url === '/next') {
      res.end('<!doctype html><title>navigated</title><p>ok</p>');
      return;
    }
    res.end(`<!doctype html><title>guest</title>
      <style>body{margin:0;font:14px sans-serif}</style>
      <form id="form">
        <input id="guarded" autocomplete="off" style="width:180px;height:32px">
        <button id="submit" style="width:80px;height:32px">Submit</button>
      </form>
      <select id="select"><option value="a">Alpha</option><option value="b">Beta</option></select>
      <iframe id="child" src="/child"></iframe>
      <script>
        window.__dialogResults = {
          alertRet: window.alert('main-alert'),
          confirmRet: window.confirm('main-confirm'),
          promptRet: window.prompt('main-prompt', 'default'),
        };
        window.addEventListener('message', (e) => { window.__iframeDialogResults = e.data; });
        window.addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; });
        window.__log = [];
        const guarded = document.getElementById('guarded');
        guarded.addEventListener('beforeinput', (e) => {
          if (!e.isTrusted) e.preventDefault();
          window.__log.push({ ev: 'beforeinput', trusted: e.isTrusted, data: e.data });
        });
        document.getElementById('form').addEventListener('submit', (e) => {
          e.preventDefault();
          window.__log.push({ ev: 'submit', trusted: e.isTrusted });
        });
        document.getElementById('submit').addEventListener('click', (e) => {
          window.__log.push({ ev: 'click', trusted: e.isTrusted });
        });
        document.getElementById('select').addEventListener('change', (e) => {
          window.__log.push({ ev: 'change', value: e.target.value });
        });
      </script>`);
  });

  try {
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    const guestUrl = `http://127.0.0.1:${port}/`;
    const nextUrl = `http://127.0.0.1:${port}/next`;

    const bundleCjs = async (entry: string, outName: string) => {
      await build({
        configFile: false,
        logLevel: 'error',
        build: {
          ssr: resolve(entry),
          outDir: root,
          emptyOutDir: false,
          minify: false,
          rollupOptions: {
            external: ['electron'],
            output: { format: 'cjs', entryFileNames: outName },
          },
        },
      });
    };

    await bundleCjs('src/preload/browser-dialog-suppressor.ts', 'browser-dialog-suppressor.cjs');
    await bundleCjs('src/features/browser/main/browser-webview-input.ts', 'input.cjs');

    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          !key.startsWith('DD_') && !['NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE'].includes(key),
      ),
    );
    app = await electron.launch({
      args: [
        resolve('test/fixtures/browser-dialogs-and-focus/main.cjs'),
        join(root, 'profile'),
        join(root, 'browser-dialog-suppressor.cjs'),
        join(root, 'input.cjs'),
      ],
      env: { ...env, DD_TRACE_ENABLED: 'false' },
    });

    await expect
      .poll(() => app!.evaluate(() => !!(globalThis as any).dialogFocusFixture))
      .toBe(true);

    const evidence = await app.evaluate(
      async (_electron, { hostHtml, guestUrl: url, nextUrl: navUrl }) => {
        const { win, webContents, WebContentsView, inputMod, BROWSER_PANEL_PARTITION } = (
          globalThis as any
        ).dialogFocusFixture;
        const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
        await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(hostHtml));
        win.focus();
        await sleep(150);

        async function runGuestSuite(slotId: string) {
          await win.webContents.executeJavaScript('window.focusEditor()');
          const wcId: number = await win.webContents.executeJavaScript(`new Promise((resolve) => {
            const slot = document.getElementById(${JSON.stringify(slotId)});
            slot.innerHTML = '';
            const wv = document.createElement('webview');
            wv.setAttribute('partition', ${JSON.stringify(BROWSER_PANEL_PARTITION)});
            wv.style.width = '300px';
            wv.style.height = '200px';
            wv.addEventListener('focus', () => { window.__wvFocusEvents++; });
            wv.addEventListener('did-finish-load', () => resolve(wv.getWebContentsId()), { once: true });
            wv.src = ${JSON.stringify(url)};
            slot.appendChild(wv);
          })`);
          await sleep(250);
          const guest = webContents.fromId(wcId);
          guest.debugger.attach('1.3');
          const send = (method: string, params?: Record<string, unknown>) =>
            guest.debugger.sendCommand(method, params);

          const dialogResults = await guest.executeJavaScript(`({
            main: window.__dialogResults,
            iframe: window.__iframeDialogResults,
            blankIframe: (() => {
              const f = document.createElement('iframe');
              document.body.appendChild(f);
              return {
                alertRet: f.contentWindow.alert('blank-alert'),
                confirmRet: f.contentWindow.confirm('blank-confirm'),
                promptRet: f.contentWindow.prompt('blank-prompt'),
              };
            })(),
          })`);

          // Focus editor at caret 5 and run agent click + type + clear + insert + press + selectOption.
          await win.webContents.executeJavaScript('window.focusEditor()');
          await sleep(50);

          await inputMod.runWebviewIsolatedInput(guest, send, {
            action: 'click',
            selector: '#submit',
          });
          await inputMod.runWebviewIsolatedInput(guest, send, {
            action: 'type',
            selector: '#guarded',
            text: 'Hi',
          });
          await inputMod.runWebviewIsolatedInput(guest, send, {
            action: 'type',
            selector: '#guarded',
            text: '42',
            clear: true,
          });
          await inputMod.runWebviewIsolatedInput(guest, send, {
            action: 'type',
            selector: '#guarded',
            text: '!',
            mode: 'insert',
          });
          await inputMod.runWebviewIsolatedInput(guest, send, { action: 'press', key: 'Enter' });
          await inputMod.runWebviewIsolatedInput(guest, send, {
            action: 'selectOption',
            selector: '#select',
            value: 'Beta',
          });
          await sleep(100);

          // User types '!' into the host editor — must land at caret 5 ('hello! world').
          win.webContents.sendInputEvent({ type: 'keyDown', keyCode: '!' });
          win.webContents.sendInputEvent({ type: 'char', keyCode: '!' });
          win.webContents.sendInputEvent({ type: 'keyUp', keyCode: '!' });
          await sleep(100);

          const hostAfter = await win.webContents.executeJavaScript('window.editorState()');
          const guestAfter = await guest.executeJavaScript(`({
            value: document.getElementById('guarded').value,
            select: document.getElementById('select').value,
            log: window.__log,
          })`);

          // Also verify contenteditable focus preservation on click and clean guard teardown.
          await win.webContents.executeJavaScript('window.focusRich()');
          await inputMod.runWebviewIsolatedInput(guest, send, {
            action: 'click',
            selector: '#submit',
          });
          await sleep(80);
          const richAfter = await win.webContents.executeJavaScript('window.richState()');
          const suppressCountAfter = await win.webContents.executeJavaScript(
            'window.__intentSuppressWebviewFocusCount || 0',
          );

          // Verify user typing during an in-flight click keeps the updated caret (never snaps back).
          await win.webContents.executeJavaScript('window.focusEditor()');
          await sleep(40);
          const slowSend = async (method: string, params?: Record<string, unknown>) => {
            if (method === 'Input.dispatchMouseEvent' && params?.type === 'mousePressed') {
              await win.webContents.executeJavaScript(`(() => {
                const ed = document.getElementById('editor');
                ed.value = 'helloXYZ world';
                ed.setSelectionRange(8, 8);
                ed.dispatchEvent(new Event('input', { bubbles: true }));
              })()`);
            }
            return send(method, params);
          };
          await inputMod.runWebviewIsolatedInput(guest, slowSend, {
            action: 'click',
            selector: '#submit',
          });
          await sleep(80);
          const typingDuringClickAfter =
            await win.webContents.executeJavaScript('window.editorState()');

          // Verify beforeunload does not block navigation.
          await guest.loadURL(navUrl);
          const navigatedUrl = guest.getURL();

          guest.debugger.detach();
          return {
            dialogResults,
            hostAfter,
            guestAfter,
            richAfter,
            suppressCountAfter,
            typingDuringClickAfter,
            navigatedUrl,
          };
        }

        const visibleWebview = await runGuestSuite('visible-slot');
        const inertWebview = await runGuestSuite('inert-slot');

        // Also verify main-owned WebContentsView dialog suppression + unload.
        const view = new WebContentsView({
          webPreferences: {
            partition: BROWSER_PANEL_PARTITION,
            nodeIntegration: false,
            nodeIntegrationInWorker: false,
            nodeIntegrationInSubFrames: true,
            contextIsolation: true,
            sandbox: true,
            webSecurity: true,
            webviewTag: false,
          },
        });
        view.webContents.on('will-prevent-unload', (event: Electron.Event) => {
          event.preventDefault();
        });
        await view.webContents.loadURL(url);
        await sleep(250);
        const wcvDialogs = await view.webContents.executeJavaScript(`({
          main: window.__dialogResults,
          iframe: window.__iframeDialogResults,
        })`);
        await view.webContents.loadURL(navUrl);
        const wcvNavigatedUrl = view.webContents.getURL();
        view.webContents.close({ waitForBeforeUnload: false });

        return { visibleWebview, inertWebview, wcvDialogs, wcvNavigatedUrl };
      },
      { hostHtml: HOST_HTML, guestUrl, nextUrl },
    );

    await test.info().attach('browser-dialogs-and-focus-evidence.json', {
      body: JSON.stringify(evidence, null, 2),
      contentType: 'application/json',
    });

    for (const suite of [evidence.visibleWebview, evidence.inertWebview]) {
      expect(suite.dialogResults.main).toEqual({
        alertRet: undefined,
        confirmRet: false,
        promptRet: null,
      });
      expect(suite.dialogResults.iframe).toEqual({
        childConfirm: false,
        childPrompt: null,
      });
      expect(suite.dialogResults.blankIframe).toEqual({
        alertRet: undefined,
        confirmRet: false,
        promptRet: null,
      });
      expect(suite.hostAfter).toEqual({
        isEditor: true,
        activeTag: 'TEXTAREA#editor',
        value: 'hello! world',
        sel: [6, 6],
        blurs: 0,
        wvFocusEvents: 0,
      });
      expect(suite.guestAfter.value).toBe('42!');
      expect(suite.guestAfter.select).toBe('b');
      expect(
        suite.guestAfter.log.some(
          (e: { ev: string; trusted?: boolean }) => e.ev === 'click' && e.trusted,
        ),
      ).toBe(true);
      expect(
        suite.guestAfter.log.some(
          (e: { ev: string; trusted?: boolean }) => e.ev === 'submit' && e.trusted,
        ),
      ).toBe(true);
      expect(suite.richAfter).toEqual({ isRich: true, text: 'draft text' });
      expect(suite.suppressCountAfter).toBe(0);
      expect(suite.typingDuringClickAfter).toMatchObject({
        isEditor: true,
        value: 'helloXYZ world',
        sel: [8, 8],
        blurs: 0,
      });
      expect(suite.navigatedUrl).toBe(nextUrl);
    }

    expect(evidence.wcvDialogs.main).toEqual({
      alertRet: undefined,
      confirmRet: false,
      promptRet: null,
    });
    expect(evidence.wcvDialogs.iframe).toEqual({
      childConfirm: false,
      childPrompt: null,
    });
    expect(evidence.wcvNavigatedUrl).toBe(nextUrl);
  } finally {
    await app?.close();
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
