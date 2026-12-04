// Loads the real module (no vi.mock) so the `monaco-editor/**/*.worker?worker`
// subpath imports must resolve through the runner's alias table
// (intent-hq/intent#5623).
import { afterEach, describe, expect, it, vi } from 'vitest';

type MonacoEnvironmentLike = {
  getWorker: (moduleId: string, label: string) => Partial<Worker>;
};

describe('monaco-workers under Vitest', () => {
  afterEach(() => {
    delete (globalThis as { MonacoEnvironment?: unknown }).MonacoEnvironment;
    vi.doUnmock('monaco-editor');
    vi.resetModules();
  });

  it('configures the worker environment without a module resolution error', async () => {
    const { configureMonacoWorkers } = await import('./monaco-workers');

    await expect(configureMonacoWorkers()).resolves.toBeUndefined();

    const env = (globalThis as { MonacoEnvironment?: MonacoEnvironmentLike }).MonacoEnvironment;
    expect(env).toBeDefined();
    for (const label of ['json', 'css', 'html', 'typescript', 'plaintext']) {
      const worker = env!.getWorker('', label);
      expect(typeof worker.postMessage).toBe('function');
      expect(typeof worker.terminate).toBe('function');
      // A real (stubbed) Worker instance, not the inline fallback getWorker returns
      // when constructing the worker module fails.
      expect(typeof worker.addEventListener).toBe('function');
    }
  });

  // Routes that never call configureMonacoWorkers (the /sandbox catalog) fell back
  // to Monaco's own loader, which cannot find its worker once Vite pre-bundles
  // monaco-editor: "Failed to load worker script for label: editorWorkerService".
  it('installs the worker environment before an editor can be created', async () => {
    vi.resetModules();
    vi.doMock('monaco-editor', async () => ({
      ...(await import('../../__mocks__/monaco-editor')),
      languages: {},
    }));
    const { ensureMonacoInitialized } = await import('./monaco-workers');

    await ensureMonacoInitialized();

    const env = (globalThis as { MonacoEnvironment?: MonacoEnvironmentLike }).MonacoEnvironment;
    expect(typeof env?.getWorker).toBe('function');
    expect(typeof env!.getWorker('', 'editorWorkerService').addEventListener).toBe('function');
  });
});
