import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Store } from '@themislib/themis/svelte-store';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  _resetRendererStoreBridge,
  getRendererStore,
  isRendererStore,
} from '$store/renderer/renderer-store-bridge';
import { startRootStoreLifecycle } from '$store/renderer/root-store-lifecycle';
import { startPreviewStore } from './preview-store';

const srcRoot = path.resolve(__dirname, '../..');
const stops: Array<() => void> = [];

function createStore(order: string[]): Store<any, any> {
  return {
    init: vi.fn(() => {
      order.push('store:init');
      return () => order.push('store:dispose');
    }),
    state: {},
    dispatch: vi.fn(),
  } as unknown as Store<any, any>;
}

afterEach(() => {
  for (const stop of stops.splice(0).reverse()) stop();
  _resetRendererStoreBridge();
  vi.restoreAllMocks();
});

describe('startPreviewStore', () => {
  it('reuses the store the catalog route already owns', () => {
    const order: string[] = [];
    const store = createStore(order);
    const consoleError = vi.spyOn(console, 'error');
    stops.push(startRootStoreLifecycle(store, { startSagas: () => [] }));

    const dispose = startPreviewStore(store, () => {
      order.push('preview:start');
      return [() => order.push('preview:stop')];
    });
    dispose();
    dispose();

    expect(order).toEqual(['store:init', 'preview:start', 'preview:stop']);
    expect(consoleError).not.toHaveBeenCalled();
    expect(getRendererStore()).toBe(store);
  });

  it('owns the full lifecycle when mounted without the catalog route', () => {
    const order: string[] = [];
    const store = createStore(order);

    const dispose = startPreviewStore(store, () => {
      order.push('preview:start');
      return [() => order.push('preview:stop')];
    });
    expect(isRendererStore(store)).toBe(true);
    dispose();

    expect(order).toEqual(['store:init', 'preview:start', 'preview:stop', 'store:dispose']);
    expect(isRendererStore(store)).toBe(false);
  });
});

const rootOwners = new Set([
  'routes/RootAppProviders.svelte',
  'lib/component-catalog/preview-store.ts',
]);

function isHarness(relativeFile: string): boolean {
  return (
    relativeFile.startsWith('store/renderer/') ||
    relativeFile.includes('/__tests__/') ||
    /\.(test|spec)\.ts$/.test(relativeFile) ||
    /(Host|Harness)\.svelte$/.test(relativeFile) ||
    /-harness\.ts$/.test(relativeFile)
  );
}

function sourceFiles(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(absolutePath);
    return /\.(svelte|ts)$/.test(entry.name) ? [absolutePath] : [];
  });
}

describe('catalog previews', () => {
  // The catalog route already initializes the app store; a second init logs
  // "Multiple Redux stores initialized" and fails `make sandbox-shot`.
  it('start the app store only through startPreviewStore', () => {
    const offenders = sourceFiles(srcRoot)
      .map((file) => path.relative(srcRoot, file).split(path.sep).join('/'))
      .filter((file) => !rootOwners.has(file) && !isHarness(file))
      .filter((file) =>
        /\b(startRootStoreLifecycle|initAppStore)\(/.test(
          readFileSync(path.join(srcRoot, file), 'utf8'),
        ),
      );

    expect(offenders).toEqual([]);
  });
});
