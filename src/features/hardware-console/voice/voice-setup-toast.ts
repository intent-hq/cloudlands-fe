/**
 * Actionable "voice transcription is not configured" toast, shown when a
 * dictation trigger is gated because the effective engine is `unavailable`
 * (daemon selected, provider key or Whisper model missing, no OS engine — see
 * $features/voice/effective-voice-engine). The Open Settings action jumps
 * to Settings → Connections scrolled to the Voice dictation section, where
 * the key can be added or the engine switched.
 *
 * Dependency-light per AGENTS.md middleware conventions (reachable from
 * the action-key registry): no selector imports; the toast lib is imported
 * lazily and navigation goes through the main-safe navigation.client seam
 * (same pattern as connection-toast-service).
 */

import { createLogger } from '$lib/utils/client-logger';
import { navigateToRoute } from '$lib/utils/navigation.client';
import { m } from '$shared/paraglide/messages.js';

const logger = createLogger('HardwareConsoleVoiceSetupToast');

/** Shared id: repeated gated presses refresh one toast instead of stacking. */
const VOICE_SETUP_TOAST_ID = 'hardware-console-voice-setup';

/** Lazily pull the toast lib so this middleware-reachable module stays light. */
let toastPromise: Promise<(typeof import('$lib/components/patterns/notify'))['notify']> | null =
  null;
function getToast() {
  if (!toastPromise)
    toastPromise = import('$lib/components/patterns/notify').then((module) => module.notify);
  return toastPromise;
}

/** Open Settings → Connections scrolled to the Voice dictation section. */
function openVoiceSettings(): void {
  navigateToRoute('/settings?tab=connections#voice').catch((error: unknown) => {
    logger.error('Failed to open voice settings from setup toast', error);
  });
}

/**
 * The "Open Settings" toast action (label + deep link to the Voice
 * dictation section) — shared with the transcription-failure toasts so OS
 * dictation failures (authorization denied, helper error) stay actionable.
 * Built at call time so the label reflects the active locale.
 */
export function voiceSettingsToastAction(): { label: string; onClick: () => void } {
  return {
    label: m.hardwareConsole_voice_openSettings_label(),
    onClick: () => openVoiceSettings(),
  };
}

/**
 * Show the actionable no-key error toast (fire-and-forget: callers gate the
 * gesture synchronously; the toast lib import settles on its own).
 */
export function showVoiceSetupToast(): void {
  void Promise.all([getToast(), import('$store/renderer/store')]).then(([notify, { store }]) => {
    // Local Whisper is gated by a missing model, not a missing key.
    const provider = (store.state as { voiceSettings?: { provider?: string } }).voiceSettings
      ?.provider;
    notify.error(
      provider === 'whisper'
        ? m.hardwareConsole_voice_whisperModelMissing_error()
        : m.hardwareConsole_voice_noKey_error(),
      { id: VOICE_SETUP_TOAST_ID, action: voiceSettingsToastAction() },
    );
  });
}
