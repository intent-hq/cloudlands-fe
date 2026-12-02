import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('$shared/generated/ipc-client', () => ({ invoke }));

const VALIDATION_FAILURE = new Error(
  "Error invoking remote method 'log:persist-renderer-logs': IpcValidationError: Invalid request for IPC channel 'log:persist-renderer-logs': 0.message: Invalid input",
);

async function loadLogger() {
  vi.resetModules();
  vi.stubGlobal('electronAPI', {});
  const mod = await import('./logger.svelte');
  return mod;
}

const sentMessages = (call: number) =>
  (invoke.mock.calls[call][1] as Array<{ message: string }>).map((entry) => entry.message);

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('renderer log persistence', () => {
  it('drops a batch main rejects as malformed instead of resending it forever', async () => {
    const { logger, LogCategory } = await loadLogger();
    invoke.mockRejectedValueOnce(VALIDATION_FAILURE).mockResolvedValue(undefined);

    logger.info(LogCategory.AGENT, 'bad batch');
    await vi.advanceTimersByTimeAsync(5000);
    logger.info(LogCategory.AGENT, 'next entry');
    await vi.advanceTimersByTimeAsync(5000);

    expect(invoke).toHaveBeenCalledTimes(2);
    expect(sentMessages(1)).toEqual(['next entry']);
  });

  it('resends a batch after a transport failure', async () => {
    const { logger, LogCategory } = await loadLogger();
    invoke.mockRejectedValueOnce(new Error('ipc down')).mockResolvedValue(undefined);

    logger.info(LogCategory.AGENT, 'kept entry');
    await vi.advanceTimersByTimeAsync(5000);
    await vi.advanceTimersByTimeAsync(5000);

    expect(invoke).toHaveBeenCalledTimes(2);
    expect(sentMessages(1)).toEqual(['kept entry']);
  });
});
