/**
 * The running app's version and build commit, read once from the main process.
 *
 * The commit comes from main at runtime, not a Vite define: the build config
 * uses `git rev-parse --short`, whose length depends on clone size, so a
 * baked-in commit could differ between the shallow CI checkout and
 * `pnpm resolve-stack`'s full-clone rebuild and change the chunk hashes.
 */
import { invoke } from '$lib/electron-bridge';
import { IPC_CHANNELS } from '$shared/ipc-registry';

export interface BuildInfo {
  version: string;
  commit: string | null;
}

let known: BuildInfo | undefined;
let pending: Promise<BuildInfo> | undefined;

function bundledBuildInfo(): BuildInfo {
  return { version: __APP_VERSION__, commit: null };
}

function parseBuildInfo(value: unknown): BuildInfo | undefined {
  const info = value as Partial<BuildInfo> | null | undefined;
  if (typeof info?.version !== 'string' || info.version.length === 0) return undefined;
  const commit = typeof info.commit === 'string' && info.commit.length > 0 ? info.commit : null;
  return { version: info.version, commit };
}

/** The build info main reported, or the bundled version until it answers. */
export function currentBuildInfo(): BuildInfo {
  return known ?? bundledBuildInfo();
}

/** Ask main once; a failed or malformed answer falls back and is retried next call. */
export function loadBuildInfo(): Promise<BuildInfo> {
  if (known) return Promise.resolve(known);
  pending ??= invoke(IPC_CHANNELS.APP.GET_BUILD_INFO)
    .then(parseBuildInfo, () => undefined)
    .then((info) => {
      pending = undefined;
      known = info;
      return currentBuildInfo();
    });
  return pending;
}
