/**
 * Stand-ins for every channel marked `forwarded(...)` in `$shared/ipc-registry`.
 *
 * With a real Electron desktop bridge each call goes to main verbatim, so the
 * stand-in cannot drift from the real handler. Without one (browser build,
 * mock/CT bridges, tests) it answers the channel's declared browser fallback
 * instead of recursing into the mock router or rejecting with
 * UnbridgedMockIpcChannelError. Marking a new channel needs no edit here.
 *
 * Handlers are registered at import time (host-bridge-seeder idiom). Tests
 * override individual channels via `registerMockIpcHandler` after this runs.
 */
import { registerMockIpcHandler } from '$shared/ipc-mock-router';
import { FORWARDED_IPC_CHANNELS } from '$shared/ipc-registry';
import { detectPlatform } from '$lib/utils/platform-capabilities';

/** Register a stand-in per forwarded channel; tests call it again after `resetMockIpcRouter()`. */
export function registerForwardedChannels(): void {
  for (const [channel, browserFallback] of FORWARDED_IPC_CHANNELS) {
    registerMockIpcHandler(channel, async (arg) => {
      const win = typeof window !== 'undefined' ? window : undefined;
      const bridge = win?.electronAPI;
      if (
        win &&
        detectPlatform(win) === 'electron' &&
        bridge &&
        typeof bridge.invoke === 'function'
      ) {
        return bridge.invoke(channel, arg);
      }
      return browserFallback(arg);
    });
  }
}

registerForwardedChannels();
