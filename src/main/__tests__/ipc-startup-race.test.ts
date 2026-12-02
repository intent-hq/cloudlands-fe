/**
 * IPC Startup Race Condition Regression Guard
 *
 * This test verifies that no race condition exists in the main process startup
 * sequence. The renderer process calls certain IPC channels immediately on
 * startup (via init sagas and component mounts), so those channels must be
 * registered in the critical IPC section of `src/main/index.ts` — NOT in the
 * deferred `setImmediate` callback (secondary IPC block).
 *
 * Previously, some renderer-startup channels were registered in the secondary
 * block, causing "No handler registered for channel" errors because
 * `setImmediate` defers execution until after the current event loop tick.
 * That bug has been fixed; this test ensures it is never reintroduced.
 *
 * HOW THIS TEST WORKS:
 * 1. Reads `src/main/index.ts` and identifies which setup functions are in
 *    the critical section vs the secondary (setImmediate) section.
 * 2. For each secondary setup function, finds the source file that exports
 *    it and takes the channels it registers from the shared scanner
 *    (`scanMainInvokeHandlers` in `src/test/ipc-channel-source-scan.ts`).
 * 3. Compares those channels against a known list of channels the renderer
 *    calls on startup.
 * 4. Asserts that NONE of the renderer-startup channels are in the secondary
 *    group. If this assertion fails, a race condition has been reintroduced.
 *
 * A second variant of the same race is sequencing rather than placement: any
 * window-creation trigger that fires during boot (macOS `activate`, deep link,
 * second instance, menu, notification click) must not create a window before
 * the critical section has registered its handlers (e.g. `connections:list`).
 * That is guarded by construction: every creator in `src/main/window.ts`
 * awaits the renderer-window gate in `src/main/renderer-window-gate.ts`, which
 * the boot flow releases via `markRendererWindowsAllowed()` right after the
 * critical IPC block (and again from its `finally`). The behavioural cases
 * live in `./window-sessions-multibackend.test.ts` ("renderer window gate");
 * this file asserts the release sits at the right place in `index.ts`. The
 * activate-specific sequencing gate is covered by `src/main/app-activate.ts`
 * and `./app-activate.test.ts`.
 */
// @verify-changed-triggers: src/main/**, src/features/**/main/**, src/**/*.ipc.ts,
//   src/features/**/types.ts, src/shared/ipc-registry.ts, src/shared/ipc/**,
//   src/test/ipc-channel-source-scan.ts

import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { scanMainInvokeHandlers } from '../../test/ipc-channel-source-scan';

const SRC_ROOT = path.resolve(__dirname, '..', '..');

/**
 * Channels the renderer invokes during startup (init sagas, layout mounts,
 * store initialization). Gathered by auditing:
 * - src/store/renderer/slices/auto-update/sagas/auto-update-saga.ts
 * - src/store/renderer/slices/workspace-settings/sagas/init-saga.ts
 */
const RENDERER_STARTUP_CHANNELS = [
  // Auto-update — get-state called during +layout.svelte init
  'auto-update:get-state',
];

describe('IPC Startup Race Condition', () => {
  it('keeps automatic update checks disabled in packaged test fixtures', () => {
    const indexPath = path.join(SRC_ROOT, 'main', 'index.ts');
    const source = fs.readFileSync(indexPath, 'utf-8');

    expect(source).toContain(
      "process.env.NODE_ENV !== 'development' && process.env.TESTING !== 'true'",
    );
  });

  it('initializes auto-update before window creation without requiring a window', () => {
    const indexPath = path.join(SRC_ROOT, 'main', 'index.ts');
    const source = fs.readFileSync(indexPath, 'utf-8');
    const createWindowEnd = source.indexOf("startupMetrics.end('createWindow')");
    const secondaryStart = source.indexOf('setImmediate(async');
    const updaterInit = source.indexOf('initializeAutoUpdater()', secondaryStart);
    const preWindowStartup = source.slice(secondaryStart, createWindowEnd);

    expect(createWindowEnd).toBeGreaterThan(-1);
    expect(secondaryStart).toBeGreaterThan(-1);
    expect(updaterInit).toBeGreaterThan(secondaryStart);
    expect(updaterInit).toBeLessThan(createWindowEnd);
    expect(preWindowStartup).toContain(
      "if (process.env.NODE_ENV !== 'development' && process.env.TESTING !== 'true')",
    );
    expect(preWindowStartup).not.toContain("process.env.NODE_ENV !== 'development' && mainWindow");
  });

  it('starts the sidecar before requesting its host environment', () => {
    const indexPath = path.join(SRC_ROOT, 'main', 'index.ts');
    const source = fs.readFileSync(indexPath, 'utf-8');
    const sidecarStart = source.indexOf('await startIntentdSidecar(');
    const hostEnvSeed = source.indexOf('await seedPathFromHostEnv();');

    expect(sidecarStart).toBeGreaterThan(-1);
    expect(hostEnvSeed).toBeGreaterThan(sidecarStart);
  });

  it('starts the sidecar before any daemon-dependent step of the critical phase', () => {
    const indexPath = path.join(SRC_ROOT, 'main', 'index.ts');
    const source = fs.readFileSync(indexPath, 'utf-8');
    const criticalStart = source.indexOf("startupMetrics.start('criticalIPC')");
    const sidecarStart = source.indexOf('await startIntentdSidecar(');
    const appSettingsInit = source.indexOf('await initAppSettingsService();');
    const configSetup = source.indexOf('await setupConfigIPC();');

    expect(criticalStart).toBeGreaterThan(-1);
    expect(sidecarStart).toBeGreaterThan(criticalStart);
    expect(appSettingsInit).toBeGreaterThan(sidecarStart);
    expect(configSetup).toBeGreaterThan(sidecarStart);
  });

  it('releases the renderer-window gate after the last critical IPC registration and before the first window creator, and again from bootFlow.finally', () => {
    const indexPath = path.join(SRC_ROOT, 'main', 'index.ts');
    const source = fs.readFileSync(indexPath, 'utf-8');

    const criticalStart = source.indexOf("startupMetrics.start('criticalIPC')");
    const criticalEnd = source.indexOf("startupMetrics.end('criticalIPC')");
    expect(criticalStart).toBeGreaterThan(-1);
    expect(criticalEnd).toBeGreaterThan(criticalStart);
    const criticalSection = source.slice(criticalStart, criticalEnd);

    // Last active (non-commented) IPC registration inside the critical section.
    const setupCallRegex = /\b(?:setup\w+IPC|register\w+Handlers)\s*\(/g;
    let lastRegistration = -1;
    let match: RegExpExecArray | null;
    while ((match = setupCallRegex.exec(criticalSection)) !== null) {
      const lineStart = criticalSection.lastIndexOf('\n', match.index) + 1;
      const linePrefix = criticalSection.slice(lineStart, match.index).trim();
      if (linePrefix.startsWith('//')) continue;
      lastRegistration = criticalStart + match.index;
    }
    expect(lastRegistration).toBeGreaterThan(-1);

    const releaseCalls: number[] = [];
    const releaseRegex = /^[ \t]*markRendererWindowsAllowed\(\);/gm;
    while ((match = releaseRegex.exec(source)) !== null) {
      releaseCalls.push(match.index);
    }
    expect(releaseCalls).toHaveLength(2);

    // 1) Boot release: after the last critical registration, before the
    //    critical section ends and before any creator runs.
    const bootRelease = releaseCalls[0];
    const firstCreator = Math.min(
      ...['await restoreAllBackendWindowSessions(', 'await createWindow(']
        .map((needle) => source.indexOf(needle, criticalEnd))
        .filter((idx) => idx > -1),
    );
    expect(bootRelease).toBeGreaterThan(lastRegistration);
    expect(bootRelease).toBeLessThan(criticalEnd);
    expect(firstCreator).toBeGreaterThan(bootRelease);

    // 2) Failure-path release: inside the bootFlow.finally callback, so a boot
    //    that throws before the window block never leaves a creator hanging.
    const finallyStart = source.indexOf('bootFlow.finally(');
    expect(finallyStart).toBeGreaterThan(-1);
    const finallyEnd = source.indexOf('});', finallyStart);
    expect(releaseCalls[1]).toBeGreaterThan(finallyStart);
    expect(releaseCalls[1]).toBeLessThan(finallyEnd);

    // 3) The fail-open release is intentional and must stay observable: a
    //    rejected boot flow is logged at error level before the gate opens.
    const catchStart = source.indexOf('bootFlow.catch(');
    expect(catchStart).toBeGreaterThan(-1);
    expect(catchStart).toBeLessThan(finallyStart);
    const catchEnd = source.indexOf('});', catchStart);
    const errorLog = source.indexOf('logger.error(', catchStart);
    expect(errorLog).toBeGreaterThan(catchStart);
    expect(errorLog).toBeLessThan(catchEnd);
  });

  it('should identify setup functions in critical vs secondary sections', () => {
    const indexPath = path.join(SRC_ROOT, 'main', 'index.ts');
    const source = fs.readFileSync(indexPath, 'utf-8');

    // Find the critical section: between startupMetrics.start('criticalIPC')
    // and startupMetrics.end('criticalIPC')
    const criticalStart = source.indexOf("startupMetrics.start('criticalIPC')");
    const criticalEnd = source.indexOf("startupMetrics.end('criticalIPC')");
    expect(criticalStart).toBeGreaterThan(-1);
    expect(criticalEnd).toBeGreaterThan(criticalStart);

    const criticalSection = source.slice(criticalStart, criticalEnd);

    // Find the secondary section: inside setImmediate(async () => { ... })
    // after the criticalIPC end marker
    const afterCritical = source.slice(criticalEnd);
    const setImmediateIdx = afterCritical.indexOf('setImmediate(async');
    expect(setImmediateIdx).toBeGreaterThan(-1);

    // The secondary section runs from setImmediate to the end of its callback
    const secondarySection = afterCritical.slice(setImmediateIdx);

    // Extract setup function calls (setupXxxIPC, registerXxxHandlers patterns)
    const setupCallRegex = /\b(setup\w+IPC|register\w+Handlers)\b/g;

    const criticalFunctions = new Set<string>();
    let match: RegExpExecArray | null;
    while ((match = setupCallRegex.exec(criticalSection)) !== null) {
      criticalFunctions.add(match[1]);
    }

    const secondaryFunctions = new Set<string>();
    // Reset regex
    setupCallRegex.lastIndex = 0;
    while ((match = setupCallRegex.exec(secondarySection)) !== null) {
      // Skip commented-out calls (lines starting with //)
      const lineStart = secondarySection.lastIndexOf('\n', match.index) + 1;
      const linePrefix = secondarySection.slice(lineStart, match.index).trim();
      if (linePrefix.startsWith('//')) continue;
      secondaryFunctions.add(match[1]);
    }

    expect(criticalFunctions.size).toBeGreaterThan(0);
    expect(secondaryFunctions.size).toBeGreaterThan(0);

    // Verify known critical functions (moved from secondary to fix race conditions)
    expect(criticalFunctions.has('setupAutoUpdateIPC')).toBe(true);
  });

  it('should find IPC channels registered by secondary setup functions', async () => {
    const { byFile, unresolved } = await scanMainInvokeHandlers(SRC_ROOT);

    // An unreadable reference would silently drop its channel from the race check.
    expect(
      unresolved,
      'ipcMain.handle channel arguments that do not resolve to a string. Declare the ' +
        'constant locally, import it from a relative or `$`-aliased module, or teach ' +
        'resolveChannelReference() in src/test/ipc-channel-source-scan.ts the new form.',
    ).toEqual([]);

    const autoUpdateFile = [...byFile.keys()].find((f) => f.endsWith('auto-update.ipc.ts'));
    expect(autoUpdateFile).toBeDefined();
    expect(byFile.get(autoUpdateFile!)).toContain('auto-update:get-state');
  });

  it('no renderer-startup channels should be in the secondary IPC group', async () => {
    const indexPath = path.join(SRC_ROOT, 'main', 'index.ts');
    const source = fs.readFileSync(indexPath, 'utf-8');

    // Extract secondary section
    const criticalEnd = source.indexOf("startupMetrics.end('criticalIPC')");
    expect(criticalEnd, 'Could not find criticalIPC end marker in index.ts').toBeGreaterThan(-1);
    const afterCritical = source.slice(criticalEnd);
    const setImmediateIdx = afterCritical.indexOf('setImmediate(async');
    expect(
      setImmediateIdx,
      'Could not find setImmediate block after critical section in index.ts',
    ).toBeGreaterThan(-1);
    const secondarySection = afterCritical.slice(setImmediateIdx);

    // Get all active (non-commented) setup function names in secondary
    const setupCallRegex = /\b(setup\w+IPC|register\w+Handlers)\b/g;
    const secondaryFunctions = new Set<string>();
    let match: RegExpExecArray | null;
    while ((match = setupCallRegex.exec(secondarySection)) !== null) {
      const lineStart = secondarySection.lastIndexOf('\n', match.index) + 1;
      const linePrefix = secondarySection.slice(lineStart, match.index).trim();
      if (linePrefix.startsWith('//')) continue;
      secondaryFunctions.add(match[1]);
    }

    // For each file that exports a secondary function, collect its channels.
    const secondaryChannels = new Set<string>();
    const { byFile } = await scanMainInvokeHandlers(SRC_ROOT);

    for (const [relativePath, channels] of byFile) {
      const content = fs.readFileSync(path.join(SRC_ROOT, relativePath), 'utf-8');

      // Use regex with word boundary to avoid matching prefixes of longer identifiers
      const exportsSecondaryFn = [...secondaryFunctions].some((fn) => {
        const pattern = new RegExp(
          `export\\s+(?:async\\s+)?(?:function|const)\\s+${fn}\\b|export\\s*\\{[^}]*\\b${fn}\\b`,
        );
        return pattern.test(content);
      });

      if (exportsSecondaryFn) {
        for (const ch of channels) secondaryChannels.add(ch);
      }
    }

    // Find which renderer-startup channels are in the secondary group
    const racingChannels = RENDERER_STARTUP_CHANNELS.filter((ch) => secondaryChannels.has(ch));

    // If this fails, renderer-startup channels have been placed in the secondary
    // IPC block, reintroducing the race condition.
    expect(
      racingChannels,
      `RACE CONDITION DETECTED: The following channels are called by the renderer ` +
        `on startup but are only registered in the secondary (setImmediate) IPC block. ` +
        `This means the renderer may call them before they are registered:\n` +
        racingChannels.map((ch) => `  - ${ch}`).join('\n') +
        `\n\nTo fix: move the setup functions that register these channels ` +
        `from the setImmediate block to the critical IPC section.`,
    ).toHaveLength(0);
  });
});
