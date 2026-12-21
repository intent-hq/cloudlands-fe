/**
 * Electron main for the cloud tenants E2E (test/electron-cloud-tenants.spec.ts):
 * the real cloud-account IPC, session, safeStorage token store, tenant list,
 * tenant token mint, cloud transport and JSON-RPC client, against the fake
 * account API at `INTENT_ACCOUNTS_URL` and a fake TLS router. Not the whole
 * Intent app: the spec drives it through the `e2e:*` channels below, which
 * do what the backend layer does for a pooled cloud client (backend.ipc.ts
 * `handleCloudAccessFailure`, `handleCloudTenantsChange`).
 */
import { readFileSync } from 'node:fs';
import { app, BrowserWindow, ipcMain, safeStorage } from 'electron';
import { registerCloudAccountHandlers } from '../../../src/features/cloud-accounts/main/cloud-account.ipc';
import {
  cloudTenantRevoked,
  listCloudTenantRecords,
  onCloudTenantsChanged,
  resolveCloudTenantDial,
  type CloudTenantsChangeEvent,
} from '../../../src/features/backend/main/cloud-tenant-registry';
import { CloudAccessError } from '../../../src/features/backend/main/cloud-tenant-socket';
import { JsonRpcClient } from '../../../src/features/backend/main/json-rpc-client';

app.disableHardwareAcceleration();
app.commandLine.appendSwitch('password-store', 'basic');
if (process.env.CLOUD_TENANTS_E2E_PROFILE)
  app.setPath('userData', process.env.CLOUD_TENANTS_E2E_PROFILE);

app.on('window-all-closed', () => {
  // The spec closes the app itself.
});

const clients = new Map<string, JsonRpcClient>();
const events: Array<Record<string, unknown>> = [];
const changes: CloudTenantsChangeEvent[] = [];

void app.whenReady().then(async () => {
  if (process.platform === 'linux') safeStorage.setUsePlainTextEncryption(true);
  const caPath = process.env.CLOUD_TENANTS_E2E_CA;
  registerCloudAccessE2e();
  registerCloudAccountHandlers({
    safeStorage: {
      isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
      encryptString: (plain) => safeStorage.encryptString(plain),
      decryptString: (encrypted) => safeStorage.decryptString(encrypted),
    },
    ...(caPath ? { tenantCa: readFileSync(caPath, 'utf8') } : {}),
  });
  onCloudTenantsChanged((change) => {
    changes.push(change);
    for (const id of change.removed) {
      clients.get(id)?.dispose();
      clients.delete(id);
    }
    for (const id of change.reconnect) clients.get(id)?.retryNow();
  });
  const window = new BrowserWindow({
    show: false,
    webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false },
  });
  await window.loadURL('data:text/html,<title>cloud-tenants-e2e</title>');
});

function registerCloudAccessE2e(): void {
  ipcMain.handle('e2e:list', async () => listCloudTenantRecords());

  ipcMain.handle('e2e:connect', async (_event, id: string) => {
    const target = await resolveCloudTenantDial(id);
    if (!target) return { ok: false, error: 'unknown' };
    const client = new JsonRpcClient({
      config: { transport: 'wss', host: target.host, port: target.port, cloud: target.dial },
      reconnectDelayMs: 50,
      maxReconnectDelayMs: 50,
      heartbeatIntervalMs: 0,
    });
    clients.set(id, client);
    client.on('error', (error: Error) => {
      events.push({
        id,
        error: error.name,
        reason: error instanceof CloudAccessError ? error.reason : null,
      });
      if (error instanceof CloudAccessError && error.reason === 'revoked') {
        void cloudTenantRevoked(id).then((outcome) => {
          events.push({ id, outcome });
          if (outcome === 'reconnect' && clients.get(id) === client) client.retryNow();
        });
      }
    });
    try {
      return {
        ok: true,
        result: await client.request('host.status', undefined, { timeoutMs: 10_000 }),
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('e2e:status', async (_event, id: string) => ({
    status: clients.get(id)?.getStatus() ?? 'none',
    events,
    changes,
  }));
}
