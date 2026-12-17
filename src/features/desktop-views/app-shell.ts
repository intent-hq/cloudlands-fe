import type { MachineRailState } from '$shared/types/machine-rail';
import type { LoadedShell } from './trusted-runtime';
import { trustedShellDigest } from '$shared/desktop-views';
import { invoke } from '$lib/electron-bridge';
import { IPC_CHANNELS } from '$shared/ipc-registry';
import type { TrustedShell } from '$shared/installed-views';
import { shellLoader } from './trusted-runtime';
const load = shellLoader(() => import('./sdk/app'));
import { readWebShell, approvedWebView } from './web-bench';
function loadAppShell(digest: string) {
  if (approvedWebView()?.shellDigest === digest) return load(digest, readWebShell);
  return load(digest, (key) =>
    invoke<Omit<TrustedShell, 'js'>>(IPC_CHANNELS.MACHINE_RAIL.TRUSTED_SHELL, { digest: key }),
  );
}

// Component factories stay outside serializable Redux state. Begin resolving
// them alongside route startup, before the first workspace mounts.
export let activeShell: { digest: string; pending: Promise<LoadedShell> } | undefined;
export function syncAppShell(state: MachineRailState) {
  const digest =
    state.customViews &&
    state.viewId &&
    trustedShellDigest(state.installedViews ?? [], state.viewId);
  if (!digest) {
    activeShell = undefined;
    return;
  }
  const pending = loadAppShell(digest);
  pending.catch(() => {
    /* ShellSurface renders the failed state. */
  });
  activeShell = { digest, pending };
}
