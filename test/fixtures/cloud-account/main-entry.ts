/**
 * Electron main for the Intent account E2E (test/electron-cloud-account.spec.ts):
 * the real cloud-account IPC, session, token store (Electron safeStorage) and
 * loopback sign-in, against the fake account API at `INTENT_ACCOUNTS_URL`. Not
 * the whole Intent app: the spec drives the IPC channels from a test window.
 * `open-external` is replaced by `open-external.ts` here, a "browser" that
 * follows the account API's redirects.
 */
import { app, BrowserWindow, safeStorage } from 'electron';
import { registerCloudAccountHandlers } from '../../../src/features/cloud-accounts/main/cloud-account.ipc';

// Headless hosts (xvfb) have no GPU and no keyring: use Chromium's basic store.
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('password-store', 'basic');
if (process.env.CLOUD_ACCOUNT_E2E_PROFILE)
  app.setPath('userData', process.env.CLOUD_ACCOUNT_E2E_PROFILE);

app.on('window-all-closed', () => {
  // The spec closes the app itself.
});

void app.whenReady().then(async () => {
  // xvfb has no keyring, so Chromium picks the `basic_text` backend, which the
  // app refuses (encryption unavailable). The E2E opts into it and hands the
  // handlers a storage adapter without a backend name, so the refresh token is
  // still encrypted on disk, just with Chromium's fixed key.
  if (process.platform === 'linux') safeStorage.setUsePlainTextEncryption(true);
  registerCloudAccountHandlers({
    safeStorage: {
      isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
      encryptString: (plain) => safeStorage.encryptString(plain),
      decryptString: (encrypted) => safeStorage.decryptString(encrypted),
    },
  });
  const window = new BrowserWindow({
    show: false,
    webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false },
  });
  await window.loadURL('data:text/html,<title>cloud-account-e2e</title>');
});
