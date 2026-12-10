import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The logger is a singleton that reads the bridge and starts its flush timer on import.
const invoke = vi.hoisted(() => {
  vi.useFakeTimers();
  (window as unknown as { electronAPI: object }).electronAPI ??= {};
  return vi.fn();
});
vi.mock('$shared/generated/ipc-client', () => ({ invoke }));

import { LogCategory, logger } from './logger.svelte';

const VALIDATION_FAILURE = new Error(
  "Error invoking remote method 'log:persist-renderer-logs': IpcValidationError: Invalid request for IPC channel 'log:persist-renderer-logs': 0.message: Invalid input",
);

const sentMessages = (call: number) =>
  (invoke.mock.calls[call][1] as Array<{ message: string }>).map((entry) => entry.message);

beforeEach(() => {
  invoke.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

// One test: the shared setup clears all timers after each test, including the
// singleton's flush interval.
describe('renderer log persistence', () => {
  it('resends after a transport failure but drops a batch main rejects as malformed', async () => {
    invoke
      .mockRejectedValueOnce(new Error('ipc down'))
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(VALIDATION_FAILURE)
      .mockResolvedValue(undefined);

    logger.info(LogCategory.AGENT, 'kept entry');
    await vi.advanceTimersByTimeAsync(5000);
    await vi.advanceTimersByTimeAsync(5000);
    expect(sentMessages(1)).toEqual(['kept entry']);

    logger.info(LogCategory.AGENT, 'bad batch');
    await vi.advanceTimersByTimeAsync(5000);
    logger.info(LogCategory.AGENT, 'next entry');
    await vi.advanceTimersByTimeAsync(5000);

    expect(invoke).toHaveBeenCalledTimes(4);
    expect(sentMessages(3)).toEqual(['next entry']);
  });
});
