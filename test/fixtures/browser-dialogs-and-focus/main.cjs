const { app, BrowserWindow, WebContentsView, session, webContents } = require('electron');

const [profile, dialogPreloadPath, inputBundlePath] = process.argv.slice(2);
if (!profile || !dialogPreloadPath || !inputBundlePath) {
  throw new Error('Profile, dialog preload, and input bundle paths are required');
}

app.setPath('userData', profile);
app.setPath('sessionData', profile);

const BROWSER_PANEL_PARTITION = 'persist:browser-panel';

app.whenReady().then(async () => {
  const inputMod = require(inputBundlePath);

  const browserSession = session.fromPartition(BROWSER_PANEL_PARTITION);
  browserSession.registerPreloadScript({
    id: 'intent-browser-dialogs',
    type: 'frame',
    filePath: dialogPreloadPath,
  });

  const win = new BrowserWindow({
    width: 960,
    height: 700,
    show: true,
    webPreferences: {
      webviewTag: true,
      contextIsolation: false,
      nodeIntegration: true,
    },
  });

  win.webContents.on('will-attach-webview', (_event, webPreferences) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.nodeIntegrationInWorker = false;
    webPreferences.nodeIntegrationInSubFrames = true;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.webSecurity = true;
    webPreferences.webviewTag = false;
  });

  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() === 'webview') {
      contents.on('will-prevent-unload', (event) => {
        event.preventDefault();
      });
    }
  });

  globalThis.dialogFocusFixture = {
    win,
    webContents,
    WebContentsView,
    inputMod,
    BROWSER_PANEL_PARTITION,
  };
});

app.on('window-all-closed', () => app.quit());
