import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';

type ModelHandler = (event: IpcMainInvokeEvent, params?: unknown) => unknown;

const mocks = vi.hoisted(() => ({
  handle: vi.fn<(channel: string, handler: ModelHandler) => void>(),
  request: vi.fn(),
  getBackend: vi.fn(),
  browserMockInvoke: vi.fn(),
}));

// Keep the renderer client, both IPC routes, and wire mapping real. Only the
// Electron boundary and daemon transport are fake; no UI is exercised here.
vi.unmock('$lib/electron-bridge');
vi.mock('electron', () => ({ ipcMain: { handle: mocks.handle } }));
vi.mock('$features/backend/main/backend.ipc', () => ({
  getBackendClientForIpcEvent: mocks.getBackend,
}));
vi.mock('$lib/client/live/backend-transport', async () =>
  (await import('../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    backendRequest: mocks.request,
  }),
);
vi.mock('$store/renderer/store', async () => ({
  store: (await import('$store/renderer/utils/test-helpers/selector-runtime')).withSelectorRuntime({
    state: {},
  }),
}));
vi.mock(
  '$store/renderer/slices/provider-catalog/provider-catalog-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/provider-catalog/provider-catalog-selectors')
    >()),
    selectProviderDisplayName: { select: () => 'Google Antigravity' },
  }),
);

import { getProviderModels } from './provider-models.client';
import { PROVIDER_AVAILABILITY_KEY_TO_ID } from '$shared/types/provider-availability';
import { setupProviderModelsIPC } from './main/provider-models.ipc';

const event = { sender: { id: 730 } } as IpcMainInvokeEvent;
const wireModel = {
  id: 'gemini-3.7-flash-high',
  name: 'Flash High',
  provider: 'antigravity',
  isDefault: true,
};
const model = { value: wireModel.id, label: wireModel.name, isDefault: true };

beforeAll(async () => {
  await import('$store/renderer/seeders/model-catalog-bridge-seeder');
});

/**
 * Three renderer transports: real Electron (preload bridge → main-process
 * handler), bridge-less web (mock router → daemon bridge seeder), and the dev
 * web build with `$lib/browser-mock` installed — a fake `window.electronAPI`
 * carrying the mock's sentinel electron version whose `invoke` answers every
 * `providers:get-models` with an empty catalog (intent-hq/intent#5297).
 */
type Transport = 'Electron' | 'web' | 'web with browser mock';

function windowFor(transport: Transport): object {
  if (transport === 'web') return {};
  if (transport === 'web with browser mock') {
    mocks.browserMockInvoke.mockResolvedValue({ success: true, data: [] });
    return {
      electronAPI: {
        invoke: mocks.browserMockInvoke,
        versions: { node: '20.0.0', chrome: '120.0.0', electron: '0.0.0-browser' },
      },
    };
  }
  return {
    electronAPI: {
      invoke: async (channel: string, params?: unknown) => {
        const registration = mocks.handle.mock.calls.find(([name]) => name === channel);
        if (!registration) throw new Error(`No Electron handler: ${channel}`);
        return registration[1](event, params);
      },
      versions: { node: '20.0.0', chrome: '120.0.0', electron: '30.0.0' },
    },
  };
}

describe.each<Transport>(['Electron', 'web', 'web with browser mock'])(
  'Antigravity provider model client via %s',
  (transport) => {
    beforeEach(() => {
      vi.resetAllMocks();
      mocks.getBackend.mockReturnValue({ client: { request: mocks.request } });
      setupProviderModelsIPC();
      vi.stubGlobal('window', windowFor(transport));
    });

    afterEach(() => vi.unstubAllGlobals());

    it.each([false, true])(
      'loads Antigravity models with forceRefresh=%s',
      async (forceRefresh) => {
        mocks.request.mockResolvedValue({ providerId: 'antigravity', models: [wireModel] });

        await expect(getProviderModels('antigravity', { forceRefresh })).resolves.toEqual({
          models: [model],
        });
        expect(mocks.request).toHaveBeenCalledExactlyOnceWith('models.list', {
          providerId: 'antigravity',
          ...(forceRefresh ? { forceRefresh: true } : {}),
        });
        if (transport === 'Electron') expect(mocks.getBackend).toHaveBeenCalledWith(event);
        if (transport === 'web with browser mock') {
          expect(mocks.browserMockInvoke).not.toHaveBeenCalled();
        }
      },
    );

    it('preserves a stale catalog and its warning', async () => {
      mocks.request.mockResolvedValue({
        models: [wireModel],
        warning: 'Using the saved catalog',
        stale: true,
      });
      await expect(getProviderModels('antigravity')).resolves.toEqual({
        models: [model],
        warning: 'Using the saved catalog',
        stale: true,
      });
    });

    it('carries an explicit workspace through the renderer and transport handler', async () => {
      mocks.request.mockResolvedValue({ providerId: 'antigravity', models: [wireModel] });
      await getProviderModels('antigravity', { workspaceId: 'workspace-A', forceRefresh: true });
      expect(mocks.request).toHaveBeenCalledExactlyOnceWith('models.list', {
        providerId: 'antigravity',
        workspaceId: 'workspace-A',
        forceRefresh: true,
      });
    });

    it('preserves an empty catalog warning without inventing models', async () => {
      mocks.request.mockResolvedValue({ models: [], warning: 'Sign in required' });
      await expect(getProviderModels('antigravity')).resolves.toEqual({
        models: [],
        warning: 'Sign in required',
      });
    });

    it('reports daemon transport failure with the provider name', async () => {
      mocks.request.mockRejectedValue(new Error('catalog unavailable'));
      await expect(getProviderModels('antigravity')).rejects.toThrow(
        'Google Antigravity: catalog unavailable',
      );
    });

    it('rejects an empty provider id without asking the daemon', async () => {
      await expect(getProviderModels('')).rejects.toThrow('Unsupported model provider');
      expect(mocks.request).not.toHaveBeenCalled();
    });

    if (transport === 'Electron') {
      it('fails closed when the invoking window has no live backend', async () => {
        mocks.getBackend.mockImplementation(() => {
          throw new Error('window backend unavailable');
        });
        await expect(getProviderModels('antigravity')).rejects.toThrow(
          'window backend unavailable',
        );
        expect(mocks.getBackend).toHaveBeenCalledWith(event);
        expect(mocks.request).not.toHaveBeenCalled();
      });
    }
  },
);

// §5.54: a named profile's catalog is listed under its own reference, on
// every transport.
describe.each<Transport>(['Electron', 'web', 'web with browser mock'])(
  'named profile model catalog via %s',
  (transport) => {
    beforeEach(() => {
      vi.resetAllMocks();
      mocks.getBackend.mockReturnValue({ client: { request: mocks.request } });
      setupProviderModelsIPC();
      vi.stubGlobal('window', windowFor(transport));
    });

    afterEach(() => vi.unstubAllGlobals());

    it('sends models.list for the profile reference', async () => {
      mocks.request.mockResolvedValue({
        providerId: 'codex@pwork00000001',
        models: [{ id: 'gpt-5', name: 'GPT-5', provider: 'codex@pwork00000001' }],
      });
      await expect(
        getProviderModels('codex@pwork00000001', { forceRefresh: true }),
      ).resolves.toEqual({ models: [{ value: 'gpt-5', label: 'GPT-5' }] });
      expect(mocks.request).toHaveBeenCalledExactlyOnceWith('models.list', {
        providerId: 'codex@pwork00000001',
        forceRefresh: true,
      });
    });

    it('keeps the Default configuration on the bare provider id', async () => {
      mocks.request.mockResolvedValue({ providerId: 'codex', models: [] });
      await getProviderModels('codex');
      expect(mocks.request).toHaveBeenCalledExactlyOnceWith('models.list', {
        providerId: 'codex',
      });
    });
  },
);

// intent-hq/intent#9253: Cursor shipped without a model route, so the picker
// said "Unsupported model provider" and listed nothing. Every provider id —
// including one added after this test was written — must reach models.list
// on both the desktop and web paths.
describe.each<Transport>(['Electron', 'web'])(
  'every provider reaches the daemon model catalog via %s',
  (transport) => {
    beforeEach(() => {
      vi.resetAllMocks();
      mocks.getBackend.mockReturnValue({ client: { request: mocks.request } });
      setupProviderModelsIPC();
      vi.stubGlobal('window', windowFor(transport));
    });

    afterEach(() => vi.unstubAllGlobals());

    const providerIds = [
      ...Object.values(PROVIDER_AVAILABILITY_KEY_TO_ID).filter((id) => id !== 'mock'),
      'provider-added-later',
    ];

    it.each(providerIds)('%s', async (providerId) => {
      mocks.request.mockResolvedValue({ providerId, models: [wireModel] });
      await expect(getProviderModels(providerId)).resolves.toEqual({ models: [model] });
      expect(mocks.request).toHaveBeenCalledExactlyOnceWith('models.list', { providerId });
    });
  },
);
