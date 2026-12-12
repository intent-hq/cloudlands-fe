import {
  selectIsProviderAuthenticationError,
  selectNormalizedProviderId,
  selectProviderDisplayName,
  selectResolvedProviderCatalogEntry,
} from '$store/renderer/slices/provider-catalog/provider-catalog-selectors';
import { store as appStore } from '$store/renderer/store';
import { m } from '$shared/paraglide/messages.js';
import { selectIsHostMember } from '$store/renderer/slices/host-execution/host-execution-selectors';
import type { ModelWarningKind } from '$shared/models/wire-model-info';
import { isProviderProfileRef, providerRefBaseId } from '$shared/provider-profiles';

export type ProviderLoadError = {
  providerId: string;
  providerName: string;
  message: string;
  details: string;
  displayText: string;
  hint?: string;
};

function getErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return m.chat_modelPicker_loadFailed_label();
}

function stripProviderPrefix(
  message: string,
  providerId: string,
  baseId: string,
  providerName: string,
  baseDisplayName?: string,
  command?: string,
): string {
  const prefixes = [providerName, baseDisplayName, providerId, baseId, command].filter(
    (prefix): prefix is string => Boolean(prefix),
  );
  const trimmed = message.trim();

  for (const prefix of prefixes) {
    const prefixWithColon = `${prefix}:`;
    if (trimmed.toLowerCase().startsWith(prefixWithColon.toLowerCase())) {
      return trimmed.slice(prefixWithColon.length).trim();
    }
  }

  return trimmed;
}

function getProviderErrorHint(
  providerId: string,
  message: string,
  warningKind?: ModelWarningKind,
): string | undefined {
  const state = appStore.state;
  if (selectIsHostMember.select(state)) return undefined;
  const baseId = providerRefBaseId(providerId);
  const entry = selectResolvedProviderCatalogEntry.select(state, baseId);
  const lowerMessage = message.toLowerCase();

  if (
    warningKind === 'auth-required' ||
    selectIsProviderAuthenticationError.select(state, baseId, message)
  ) {
    if (isProviderProfileRef(providerId)) {
      return m.chat_modelPicker_profileSignedOut_hint();
    }
    const loginCommand = entry?.loginCommandHint || `${entry?.command ?? baseId} login`;
    return m.chat_modelPicker_runLoginHint_label({ command: loginCommand });
  }

  if (
    lowerMessage.includes('cli not found') ||
    lowerMessage.includes('not installed') ||
    lowerMessage.includes('not available')
  ) {
    if (baseId === 'auggie') {
      return m.chat_modelPicker_installAuggieHint_label();
    }
    if (entry?.loginDocsUrl) {
      return m.chat_modelPicker_setupDocsHint_label({ url: entry.loginDocsUrl });
    }
    return m.chat_modelPicker_installCliHint_label({
      provider: entry?.displayName ?? baseId,
      command: entry?.command ?? baseId,
    });
  }

  return undefined;
}

/** "<Provider>: <message>", unless the message already leads with the provider's name. */
export function providerErrorText(
  providerId: string,
  providerName: string,
  message: string,
): string {
  const lower = message.toLowerCase();
  for (const prefix of [providerName, providerId]) {
    if (prefix && lower.startsWith(`${prefix.toLowerCase()} `)) {
      return `${providerName}${message.slice(prefix.length)}`;
    }
  }
  return `${providerName}: ${message}`;
}

export function formatProviderLoadError(
  providerId: string,
  error: unknown,
  warningKind?: ModelWarningKind,
): ProviderLoadError {
  const state = appStore.state;
  const normalizedId = selectNormalizedProviderId.select(state, providerId);
  const baseId = providerRefBaseId(normalizedId);
  const entry = selectResolvedProviderCatalogEntry.select(state, baseId);
  const providerName =
    selectProviderDisplayName.select(state, normalizedId) || entry?.displayName || normalizedId;
  const details = getErrorMessage(error);
  const stripped = stripProviderPrefix(
    details,
    normalizedId,
    baseId,
    providerName,
    entry?.displayName,
    entry?.command,
  );
  // Diagnostics belong in the reading dialog, not in a clipped picker row.
  const message =
    warningKind === 'auth-required'
      ? m.chat_streamingStatus_signInRequired_title()
      : stripped.length > 160 || /[\r\n]/.test(stripped)
        ? m.chat_modelPicker_loadFailed_label()
        : stripped;

  return {
    providerId: normalizedId,
    providerName,
    message,
    details,
    displayText: providerErrorText(normalizedId, providerName, message),
    hint: getProviderErrorHint(normalizedId, stripped, warningKind),
  };
}
