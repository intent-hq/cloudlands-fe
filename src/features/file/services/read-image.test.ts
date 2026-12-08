import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackendTransport } from '$lib/client/live/backend-transport-types';
import { resolveBackendTransport } from '$lib/client/live/backend-transport-factory';
import { isElectronPlatform } from '$lib/utils/platform-capabilities';
import {
  browserWorkspaceImageReadsEnabled,
  browserWorkspaceImageSource,
  readImageBlob,
} from './read-image';
import { store as appStore } from '$store/renderer/store';

vi.mock('$lib/client/live/backend-transport-factory', () => ({
  resolveBackendTransport: vi.fn(),
}));
vi.mock('$lib/utils/platform-capabilities', () => ({ isElectronPlatform: vi.fn() }));
// Labs: Condensed conversation is on, so web renderers read over the daemon.
vi.mock('$store/renderer/store', async () =>
  (await import('$store/renderer/utils/test-helpers/store-mock')).createAppStoreMockModule({
    state: () => ({ userPreferences: { labsCondensedConversationEnabled: true } }),
  }),
);

const windowBytes = 1024 * 1024;
const source = 'workspace-file://workspace-a/screens/preview.png';
const request = vi.fn<BackendTransport['request']>();
const fetchImage = vi.fn();
const unsubscribe = vi.fn();
let reconnected: (() => void) | undefined;
let transport: BackendTransport;

function chunk(bytes: Uint8Array, size = bytes.length) {
  return { content: Buffer.from(bytes).toString('base64'), bytesRead: bytes.length, size };
}

function blobBytes(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  reconnected = undefined;
  transport = {
    // Vitest erases generic return types; keep the fake transport's request contract.
    request<T>(...args: Parameters<BackendTransport['request']>) {
      return request(...args) as Promise<T>;
    },
    isAvailable: () => true,
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
    onNotification: vi.fn(),
    onReconnected: (handler) => {
      reconnected = handler;
      return unsubscribe;
    },
  };
  vi.mocked(resolveBackendTransport).mockReturnValue(transport);
  vi.mocked(isElectronPlatform).mockReturnValue(false);
  vi.stubGlobal('fetch', fetchImage);
});

afterEach(() => vi.unstubAllGlobals());

describe('browser workspace image sources', () => {
  it.each([
    'workspace-file://workspace-a/.intent/artifacts/screen%20%231%25.PNG?v=revision-2',
    'workspace-file://workspace-a/screens/photo.jpeg',
    'workspace-file://workspace-a/screens/photo.jpg',
    'workspace-file://workspace-a/screens/animation.gif',
    'workspace-file://workspace-a/screens/preview.webp',
    'workspace-asset://workspace-b/saved-image.png?v=2',
  ])('accepts a safe image source: %s', (url) => {
    expect(browserWorkspaceImageSource(url)).not.toBeNull();
  });

  it.each([
    'workspace-file://workspace-a/screens/../private.png',
    'workspace-file://workspace-a/screens/%2e%2e/private.png',
    'workspace-file://workspace-a/screens%2Fprivate.png',
    'workspace-file://workspace-a/screens%5Cprivate.png',
    'workspace-file://workspace-a/%00.png',
    'workspace-file://workspace-a/bad%zz.png',
    'workspace-file://workspace-a//private.png',
    'workspace-file://workspace-a/C%3A/private.png',
    'workspace-file://user@workspace-a/private.png',
    'workspace-file://workspace-a:80/private.png',
    'workspace-file://workspace-a/private.svg',
    'workspace-file://workspace-a/private.png#fragment',
    'workspace-file://workspace-a/private.png?backend=other',
    'workspace-file://workspace-a/private.png?v=1&v=2',
    'workspace-file://workspace-a/private.png?download=1',
    'workspace-file:///private.png',
    'workspace-asset://workspace-b/../private.png',
    'workspace-asset://workspace-b/folder%2Fprivate.png',
    'workspace-asset://workspace-b/private.svg',
    'workspace-asset://workspace-b/private.png?backend=other',
  ])('refuses unsafe sources before any file or asset read: %s', async (url) => {
    expect(browserWorkspaceImageSource(url)).toBeNull();
    await expect(readImageBlob(url)).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
    expect(fetchImage).not.toHaveBeenCalled();
  });
});

describe('browser binary image reads', () => {
  it.each([
    {
      url: 'workspace-file://workspace-a/screens/r%C3%A9sum%C3%A9%20%231%25.PNG?v=2',
      method: 'file.readChunk',
      params: { workspaceId: 'workspace-a', path: 'screens/résumé #1%.PNG' },
    },
    {
      url: 'workspace-asset://workspace-b/saved-image.png?v=2',
      method: 'note.readAssetChunk',
      params: { workspaceId: 'workspace-b', asset: 'saved-image.png' },
    },
  ])(
    'reads $method bytes from the URL owner without a UTF-8 conversion',
    async ({ url, method, params }) => {
      const bytes = new Uint8Array([137, 80, 0, 255, 254, 128]);
      request.mockResolvedValueOnce(chunk(bytes));
      const blob = await readImageBlob(url);
      expect(blob.type).toBe('image/png');
      expect(await blobBytes(blob)).toEqual(bytes);
      expect(request.mock.calls).toEqual([[method, { ...params, offset: 0, length: windowBytes }]]);
      expect(fetchImage).not.toHaveBeenCalled();
      expect(unsubscribe).toHaveBeenCalledOnce();
    },
  );

  it('keeps every binary window on the same workspace and assembles the final bytes', async () => {
    const bytes = new Uint8Array(windowBytes + 3).fill(255);
    bytes.set([0, 128, 254], windowBytes);
    request.mockImplementation(async <T>(_method: string, input?: unknown) => {
      const { offset, length } = input as { offset: number; length: number };
      return chunk(bytes.subarray(offset, offset + length), bytes.length) as T;
    });
    expect(await blobBytes(await readImageBlob(source))).toEqual(bytes);
    expect(request.mock.calls).toEqual([
      [
        'file.readChunk',
        { workspaceId: 'workspace-a', path: 'screens/preview.png', offset: 0, length: windowBytes },
      ],
      [
        'file.readChunk',
        {
          workspaceId: 'workspace-a',
          path: 'screens/preview.png',
          offset: windowBytes,
          length: windowBytes,
        },
      ],
    ]);
  });

  it.each([
    { label: 'early EOF', reply: { content: '', bytesRead: 0, size: 1 } },
    { label: 'short window', reply: { content: 'AA==', bytesRead: 1, size: 2 } },
    { label: 'negative size', reply: { content: '', bytesRead: 0, size: -1 } },
    { label: 'negative read', reply: { content: '', bytesRead: -1, size: 1 } },
    { label: 'fractional size', reply: { content: 'AA==', bytesRead: 1, size: 1.5 } },
    { label: 'byte mismatch', reply: { content: 'AA==', bytesRead: 2, size: 2 } },
    { label: 'read past EOF', reply: { content: 'AAA=', bytesRead: 2, size: 1 } },
    { label: 'invalid base64', reply: { content: '%%%%', bytesRead: 1, size: 1 } },
    { label: 'missing payload', reply: { content: null, bytesRead: 1, size: 1 } },
    { label: 'over cap', reply: { content: '', bytesRead: 0, size: 40 * windowBytes + 1 } },
  ])('rejects $label without requesting another window', async ({ reply }) => {
    request.mockResolvedValueOnce(reply);
    await expect(readImageBlob(source)).rejects.toThrow();
    expect(request).toHaveBeenCalledOnce();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('rejects size drift after a complete first window', async () => {
    request.mockResolvedValueOnce(chunk(new Uint8Array(windowBytes), windowBytes + 2));
    request.mockResolvedValueOnce(chunk(new Uint8Array(3), windowBytes + 3));
    await expect(readImageBlob(source)).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(2);
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('refuses a cancelled read before requesting bytes', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(readImageBlob(source, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(request).not.toHaveBeenCalled();
    expect(fetchImage).not.toHaveBeenCalled();
  });

  it.each(['abort', 'reconnect', 'replace transport'] as const)(
    'discards an in-flight window on %s without reading from a replacement',
    async (change) => {
      const controller = new AbortController();
      const replacementRequest = vi.fn<BackendTransport['request']>();
      request.mockImplementationOnce(async <T>() => {
        if (change === 'abort') controller.abort();
        if (change === 'reconnect') reconnected?.();
        if (change === 'replace transport') {
          vi.mocked(resolveBackendTransport).mockReturnValue({
            ...transport,
            request<T>(...args: Parameters<BackendTransport['request']>) {
              return replacementRequest(...args) as Promise<T>;
            },
          });
        }
        return chunk(new Uint8Array(windowBytes), windowBytes + 1) as T;
      });
      await expect(readImageBlob(source, controller.signal)).rejects.toMatchObject({
        name: 'AbortError',
      });
      expect(request).toHaveBeenCalledOnce();
      expect(replacementRequest).not.toHaveBeenCalled();
      expect(unsubscribe).toHaveBeenCalledOnce();
    },
  );

  it('releases its connection listener when the daemon refuses a read', async () => {
    request.mockRejectedValueOnce(new Error('Permission denied'));
    await expect(readImageBlob(source)).rejects.toThrow('Permission denied');
    expect(request).toHaveBeenCalledOnce();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});

describe('fetch-backed image reads', () => {
  it.each([
    { native: true, url: 'workspace-file://workspace-a/preview.png?backend=remote' },
    { native: false, url: 'https://example.com/preview.png' },
  ])('preserves ordinary fetch for native=$native at $url', async ({ native, url }) => {
    vi.mocked(isElectronPlatform).mockReturnValue(native);
    const controller = new AbortController();
    const blob = new Blob([new Uint8Array([0, 255])], { type: 'image/png' });
    fetchImage.mockResolvedValueOnce({ ok: true, blob: async () => blob });
    await expect(readImageBlob(url, controller.signal)).resolves.toBe(blob);
    expect(fetchImage).toHaveBeenCalledExactlyOnceWith(url, { signal: controller.signal });
    expect(request).not.toHaveBeenCalled();
  });

  it('rejects unsuccessful fetches without falling back to a workspace read', async () => {
    vi.mocked(isElectronPlatform).mockReturnValue(true);
    fetchImage.mockResolvedValueOnce({ ok: false, status: 404 });
    await expect(readImageBlob(source)).rejects.toThrow('404');
    expect(request).not.toHaveBeenCalled();
  });

  it('returns false before Store.init() instead of throwing out of image fallback handlers', async () => {
    const stateSpy = vi.spyOn(appStore, 'state', 'get').mockImplementation(() => {
      throw new Error('Cannot access Store.state before Store.init() has been called.');
    });
    try {
      expect(browserWorkspaceImageReadsEnabled()).toBe(false);
      const blob = new Blob([new Uint8Array([1, 2])], { type: 'image/png' });
      fetchImage.mockResolvedValueOnce({ ok: true, blob: async () => blob });
      await expect(readImageBlob(source)).resolves.toBe(blob);
      expect(request).not.toHaveBeenCalled();
    } finally {
      stateSpy.mockRestore();
    }
  });
});
