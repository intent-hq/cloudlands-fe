/**
 * Debug Bundle Service
 *
 * Creates a zip file containing all debug logs and system information.
 */

import { app } from 'electron';
import { getAppWindows } from '../../../main/offscreen-window';
import { getRendererTargets } from '../../../main/window-backend';
import { promises as fs } from 'fs';
import path from 'path';
import { Logger } from '../../../shared/logger';
import { createZipFromPaths } from './zip-utils';
import { collectDebugFiles, copyDebugFile } from './debug-files-collector';
import { generateSystemInfo } from './system-info.service';

const logger = new Logger('DebugBundleService');

async function collectPanels() {
  return Promise.all(
    getRendererTargets(getAppWindows()).map(async ({ webContents }) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const panels = await Promise.race([
          webContents.executeJavaScript(
            `Array.from(document.querySelectorAll('.panel[data-panel-id]'), panel => panel.readPanelSnapshot())`,
          ),
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), 1500);
          }),
        ]);
        return { rendererId: webContents.id, panels };
      } catch {
        return { panels: null };
      } finally {
        clearTimeout(timer);
      }
    }),
  );
}

/**
 * Create a debug bundle zip file
 * @param workspaceId Optional workspace ID to include workspace-specific files
 * Returns the path to the created zip file
 */
export async function createDebugBundle(workspaceId?: string): Promise<string> {
  const tempDir = path.join(app.getPath('temp'), `intent-debug-${Date.now()}`);

  try {
    // Create temp directory
    await fs.mkdir(tempDir, { recursive: true });

    try {
      const renderers = await collectPanels();
      await fs.writeFile(
        path.join(tempDir, 'panel-state.json'),
        JSON.stringify({ renderers }, null, 2),
      );
    } catch {
      logger.warn('Panel diagnostics unavailable');
    }

    // Collect all debug files (including workspace-specific if provided)
    const { files: debugFiles, omissions, memorySnapshot } = await collectDebugFiles(workspaceId);
    logger.info('Collected debug files', {
      count: debugFiles.length,
      omissions: omissions.length,
      workspaceId,
    });

    // Copy files to temp directory
    for (const file of debugFiles) {
      const destPath = path.join(tempDir, file.relativePath);
      const destDir = path.dirname(destPath);

      // Create directory structure
      await fs.mkdir(destDir, { recursive: true });

      try {
        // Handles literal-content entries and tail-capped copies too
        await copyDebugFile(file, destPath);
      } catch (error) {
        logger.warn('Failed to copy debug file', {
          file: file.relativePath,
          error: error instanceof Error ? error.message : String(error),
        });
        // Continue with other files
      }
    }

    // Generate and add system info, describing the same processes the memory
    // collector already sampled rather than reading the process table twice
    const systemInfo = generateSystemInfo(memorySnapshot);
    const systemInfoPath = path.join(tempDir, 'system-info.json');
    await fs.writeFile(systemInfoPath, JSON.stringify(systemInfo, null, 2));

    // Record skipped sections so an incomplete bundle is explainable
    if (omissions.length > 0) {
      const manifestPath = path.join(tempDir, 'export-manifest.json');
      await fs.writeFile(manifestPath, JSON.stringify({ omissions }, null, 2));
    }

    // Create zip file
    const zipPath = path.join(app.getPath('temp'), `intent-debug-${Date.now()}.zip`);
    await createZipFromPaths(tempDir, zipPath);

    logger.info('Debug bundle created', { zipPath });

    return zipPath;
  } finally {
    // Clean up temp directory
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch (error) {
      logger.warn('Failed to clean up temp directory', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
