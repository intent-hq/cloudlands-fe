/**
 * IPC Validation Middleware
 *
 * Provides a centralized validation system for all IPC handlers.
 * Automatically validates all IPC requests against their schemas before processing.
 *
 * Usage:
 *   const handler = createValidatedHandler(
 *     WorkspaceGetRequestSchema,
 *     async (validated) => {
 *       // validated is type-safe and guaranteed to match schema
 *       return await workspaceService.getWorkspace(validated.workspaceId);
 *     }
 *   );
 *   ipcMain.handle('workspace:get', handler);
 */

import { z } from 'zod';
import { Logger } from '../shared/logger';
import { ipcDebugTracker } from '../shared/main/ipc-debug-tracker';
import type { IpcMainInvokeEvent } from 'electron';

const logger = new Logger('IPCValidationMiddleware');

function summarizeImageBlocks(value: unknown) {
  const imageBlocks = Array.isArray(value) ? value : [];
  return {
    hasImageBlocks: imageBlocks.length > 0,
    imageBlocksCount: imageBlocks.length,
    imageBlocksType: Array.isArray(value) ? 'array' : typeof value,
    imageBlocksDataLength: imageBlocks.reduce(
      (total, block) =>
        total +
        (block &&
        typeof block === 'object' &&
        typeof (block as { data?: unknown }).data === 'string'
          ? (block as { data: string }).data.length
          : 0),
      0,
    ),
  };
}

/**
 * A request that failed its channel schema. Handlers throw it so the window's
 * `invoke()` rejects: a resolved `{ success: false }` value reads as data, and
 * once hid broken intent:// links for weeks (intent-hq/intent#10481).
 * Electron sends only the message across, so it names the channel and the
 * failing paths, never the input values.
 */
export class IpcValidationError extends Error {
  constructor(
    public channel: string,
    public errors: z.ZodError['issues'],
  ) {
    const issues = errors
      .map((issue) => `${issue.path.map(String).join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    // i18n-ignore (developer diagnostic error; schema messages are not localized)
    super(`Invalid request for IPC channel '${channel}': ${issues}`);
    this.name = 'IpcValidationError';
  }
}

/**
 * Create a validated IPC handler that automatically validates input
 *
 * @param schema - Zod schema to validate against
 * @param handler - Handler function that receives validated data
 * @returns IPC handler function
 */
export function createValidatedHandler<T>(
  schema: z.ZodSchema<T>,
  handler: (event: IpcMainInvokeEvent, validated: T) => Promise<any>,
  channel?: string,
) {
  return async (event: IpcMainInvokeEvent, data: unknown) => {
    const channelName = channel || 'unknown';

    // Track the IPC call
    ipcDebugTracker.trackCall(channelName, data, 'main');

    try {
      const validated = schema.parse(data);
      const result = await handler(event, validated);

      // Track success
      ipcDebugTracker.trackSuccess(channelName, result);

      return result;
    } catch (error) {
      if (error instanceof z.ZodError) {
        logger.error('IPC validation failed', {
          errors: error.issues,
        });

        // Track validation error
        ipcDebugTracker.trackValidationError(channelName, error, data);

        throw new IpcValidationError(channelName, error.issues);
      }
      throw error;
    }
  };
}

/**
 * Create a validated IPC handler that logs failed validation as a warning.
 * Like `createValidatedHandler`, it throws `IpcValidationError` on a malformed request.
 */
export function createSafeValidatedHandler<T>(
  schema: z.ZodSchema<T>,
  handler: (event: IpcMainInvokeEvent, validated: T) => Promise<any>,
  channel?: string,
) {
  return async (event: IpcMainInvokeEvent, data: unknown) => {
    const channelName = channel || 'unknown';

    // Track the IPC call
    ipcDebugTracker.trackCall(channelName, data, 'main');

    // Log incoming data for STREAM_MESSAGE channel to debug image blocks issue
    if (
      channelName === 'agent-backend:stream-message' &&
      typeof data === 'object' &&
      data !== null
    ) {
      const dataObj = data as any;
      logger.info('IPC Handler: Received STREAM_MESSAGE request', {
        channelName,
        ...summarizeImageBlocks(dataObj.imageBlocks),
      });
    }

    try {
      const validated = schema.parse(data);

      // Log validated data for STREAM_MESSAGE channel to debug image blocks issue
      if (
        channelName === 'agent-backend:stream-message' &&
        typeof validated === 'object' &&
        validated !== null
      ) {
        const validatedObj = validated as any;
        logger.info('IPC Handler: After validation STREAM_MESSAGE request', {
          channelName,
          ...summarizeImageBlocks(validatedObj.imageBlocks),
        });
      }

      const result = await handler(event, validated);

      // Track success
      ipcDebugTracker.trackSuccess(channelName, result);

      return result;
    } catch (error) {
      if (error instanceof z.ZodError) {
        logger.warn('IPC validation failed', {
          channel: channelName,
          errors: error.issues,
        });

        // Track validation error
        ipcDebugTracker.trackValidationError(channelName, error, data);

        throw new IpcValidationError(channelName, error.issues);
      }
      throw error;
    }
  };
}

/**
 * Validation registry for all IPC channels
 * Maps channel names to their validation schemas
 */
const validationRegistry = new Map<string, z.ZodSchema<any>>();

/**
 * Register a validation schema for a channel
 */
export function registerValidationSchema(channel: string, schema: z.ZodSchema<any>) {
  validationRegistry.set(channel, schema);
}
