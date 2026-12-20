/**
 * Main-process IPC for the Intent account (cloud sign-in), a Labs feature.
 *
 * Settings → Labs → Intent account (`cloudAccountsLabEnabled`, default off)
 * gates everything here: while it is off no session is loaded, sign-in and
 * sign-out do nothing and no account API request is made. Renderers see the
 * {@link CloudAccountSnapshot} only; tokens never leave this process.
 */
import os from 'node:os';
import path from 'node:path';
import { app, ipcMain, safeStorage } from 'electron';
import { IPC_CHANNELS } from '../../../shared/ipc-registry';
import { Logger } from '../../../shared/logger';
import { m } from '../../../shared/paraglide/messages.js';
import type {
  CloudAccountProvider,
  CloudAccountSnapshot,
  CloudAccountState,
} from '../../../shared/types/cloud-account';
import { getLocalPref, setLocalPref } from '../../../main/local-prefs';
import { getAppWindows } from '../../../main/offscreen-window';
import { openExternal } from '../../../main/open-external';
import { createAccountApi } from './account-api';
import { createAccountSession, type AccountSession } from './account-session';
import { createCloudSignIn, type CloudSignIn } from './cloud-sign-in';
import {
  createRefreshTokenStore,
  secureStorageAvailable,
  type SafeStorageLike,
} from './refresh-token-store';

const logger = new Logger('CloudAccount');
const CHANNELS = IPC_CHANNELS.CLOUD_ACCOUNT;
const SIGNED_OUT: CloudAccountState = { status: 'signed-out', problem: null };

interface Runtime {
  session: AccountSession;
  signIn: CloudSignIn;
  ready: Promise<void>;
}

let registered = false;
let storage: SafeStorageLike = safeStorage;
let labEnabled = false;
let labLoaded: Promise<void> | null = null;
let runtime: Runtime | null = null;

function isProvider(value: unknown): value is CloudAccountProvider {
  return value === 'github' || value === 'google';
}

function snapshot(): CloudAccountSnapshot {
  return {
    labEnabled,
    account: labEnabled && runtime ? runtime.session.getState() : SIGNED_OUT,
  };
}

function broadcast(): void {
  const next = snapshot();
  for (const window of getAppWindows()) {
    if (window.isDestroyed() || window.webContents.isDestroyed()) continue;
    try {
      window.webContents.send(CHANNELS.CHANGED, next);
    } catch (error) {
      logger.warn('Failed to send cloud account state', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

function loadLab(): Promise<void> {
  labLoaded ??= getLocalPref<unknown>('cloudAccountsLabEnabled').then(
    (value) => {
      labEnabled = value === true;
    },
    () => {
      labEnabled = false;
    },
  );
  return labLoaded;
}

function createRuntime(): Runtime {
  const onError = (message: string, error: unknown) =>
    logger.warn(message, { error: error instanceof Error ? error.message : String(error) });
  const api = createAccountApi();
  const store = createRefreshTokenStore({
    filePath: path.join(app.getPath('userData'), 'cloud-account.json'),
    safeStorage: storage,
  });
  const session = createAccountSession({ api, store, onError });
  const signIn = createCloudSignIn({
    api,
    session,
    openExternal,
    encryptionAvailable: () => secureStorageAvailable(storage),
    deviceName: os.hostname(),
    messages: {
      get success() {
        return m.cloudAccount_callback_success_message();
      },
      get failure() {
        return m.cloudAccount_callback_failed_message();
      },
    },
    onError,
  });
  session.subscribe(() => broadcast());
  const ready = session
    .init()
    .catch((error: unknown) => onError('Failed to load the Intent account', error));
  return { session, signIn, ready };
}

/** The session while the Labs switch is on; created and loaded from disk on first use. */
async function liveRuntime(): Promise<Runtime | null> {
  await loadLab();
  if (!labEnabled) return null;
  runtime ??= createRuntime();
  await runtime.ready;
  return runtime;
}

/**
 * @param options.safeStorage Replaces Electron's `safeStorage`; only the
 *   Electron E2E passes one (test/fixtures/cloud-account/main-entry.ts).
 */
export function registerCloudAccountHandlers(
  options: { safeStorage?: SafeStorageLike } = {},
): void {
  if (registered) return;
  registered = true;
  storage = options.safeStorage ?? safeStorage;

  ipcMain.handle(CHANNELS.GET_STATE, async () => {
    await liveRuntime();
    return snapshot();
  });

  ipcMain.handle(CHANNELS.SET_LAB, async (_event, params?: unknown) => {
    await loadLab();
    const enabled =
      typeof params === 'object' &&
      params !== null &&
      (params as { enabled?: unknown }).enabled === true;
    if (enabled !== labEnabled) {
      if (enabled) {
        // On only once saved, so a failed write never leaves it on for this run alone.
        await setLocalPref('cloudAccountsLabEnabled', true);
        labEnabled = true;
      } else {
        // Off at once: stop a sign-in in progress. The stored session stays for when it is on again.
        labEnabled = false;
        runtime?.signIn.cancel();
        await setLocalPref('cloudAccountsLabEnabled', false);
      }
    }
    await liveRuntime();
    broadcast();
    return snapshot();
  });

  ipcMain.handle(CHANNELS.SIGN_IN, async (_event, params?: unknown) => {
    const live = await liveRuntime();
    const provider =
      typeof params === 'object' && params !== null
        ? (params as { provider?: unknown }).provider
        : null;
    // Runs until the browser comes back; state changes arrive on CHANGED.
    if (live && isProvider(provider)) void live.signIn.signIn(provider);
    return snapshot();
  });

  ipcMain.handle(CHANNELS.CANCEL_SIGN_IN, async () => {
    (await liveRuntime())?.signIn.cancel();
    return snapshot();
  });

  ipcMain.handle(CHANNELS.SIGN_OUT, async () => {
    const live = await liveRuntime();
    if (live) {
      live.signIn.cancel();
      await live.session.signOut();
    }
    return snapshot();
  });
}
