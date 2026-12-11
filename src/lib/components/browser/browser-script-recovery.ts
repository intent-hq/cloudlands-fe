import { m } from '$shared/paraglide/messages.js';

export interface BrowserScriptRecovery {
  scriptId: string;
  name: string;
  running: boolean;
  busy: boolean;
  onRestart: () => void;
}

export function formatBrowserLoadError(
  errorCode: number | undefined,
  errorDescription: string | undefined,
  failedUrl: string | undefined,
): string {
  const isLocalhost =
    failedUrl?.includes('localhost') ||
    failedUrl?.includes('127.0.0.1') ||
    failedUrl?.includes('[::1]');
  if (errorCode === -102 && isLocalhost) {
    const port = failedUrl?.match(/:(\d+)/)?.[1];
    return port
      ? m.browser_embedded_localhostRefusedPort_error({ port })
      : m.browser_embedded_localhostRefused_error();
  }
  return errorDescription || m.browser_embedded_loadFailed_error();
}
