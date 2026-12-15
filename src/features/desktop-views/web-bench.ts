import { hashShell, type WebPackage } from './web-package';
const packageKey = 'intent.web.bench.package';
export function importedBench(): WebPackage | undefined {
  if (typeof document === 'undefined' || isElectronPlatform()) return;
  const item = safeLocalStorage.getItem(packageKey);
  if (!item) return;
  try {
    const value = JSON.parse(item);
    if (
      typeof value?.script === 'string' &&
      typeof value.digest === 'string' &&
      /^[a-f0-9]{64}$/.test(value.digest) &&
      typeof value.version === 'string' &&
      /^\d+\.\d+\.\d+$/.test(value.version)
    )
      return value;
  } catch {
    return;
  }
}
export function installWebBench(value: WebPackage) {
  const encoded = JSON.stringify(value);
  safeLocalStorage.setItem(packageKey, encoded);
  if (safeLocalStorage.getItem(packageKey) !== encoded) throw new Error('Storage unavailable');
  safeLocalStorage.setItem(approval, value.digest);
  if (!webBench()?.enabled) throw new Error('Approval unavailable');
}
export function removeWebBench() {
  approveWebBench(false);
  safeLocalStorage.removeItem(packageKey);
}
import { safeLocalStorage } from '$lib/utils/safe-storage';
import { isElectronPlatform } from '$lib/utils/platform-capabilities';
import type { InstalledView } from '$shared/installed-views';

const approval = 'intent.web.bench.approved';
export function webBench() {
  if (typeof document === 'undefined' || isElectronPlatform()) return;
  const local = importedBench();
  if (local)
    return {
      version: local.version,
      digest: local.digest,
      enabled: safeLocalStorage.getItem(approval) === local.digest,
    };
  const content = document.head.querySelector<HTMLMetaElement>(
    'meta[name="intent-web-bench"]',
  )?.content;
  const match = content?.match(/^(\d{1,9}\.\d{1,9}\.\d{1,9}):([a-f0-9]{64})$/);
  if (!match) return;
  const [, version, digest] = match;
  return { version, digest, enabled: safeLocalStorage.getItem(approval) === digest };
}

export function approveWebBench(enabled: boolean) {
  const view = webBench();
  if (!view) return;
  if (enabled) safeLocalStorage.setItem(approval, view.digest);
  else safeLocalStorage.removeItem(approval);
}

export function approvedWebView(): InstalledView | undefined {
  const view = webBench();
  if (!view?.enabled) return;
  return {
    id: 'intent-bench',
    name: 'Bench',
    desktopShell: 'bench',
    sdkVersion: 1,
    shellApi: 1,
    version: view.version,
    shellDigest: view.digest,
    permissions: [],
    autoUpdate: false,
    canRollback: false,
    repository: 'https://github.com/intent-hq/intent-bench',
  };
}

export async function readWebShell(digest: string) {
  if (approvedWebView()?.shellDigest !== digest) throw new Error('Unapproved web shell');
  const script: HTMLScriptElement & { intentCss?: string } = document.createElement('script');
  script.dataset.digest = digest;
  script.integrity =
    'sha256-' +
    btoa(String.fromCharCode(...(digest.match(/../g) ?? []).map((pair) => parseInt(pair, 16))));
  const local = importedBench();
  if (local && (await hashShell(local.script)) !== digest) throw new Error('Modified shell');
  const url = local
    ? URL.createObjectURL(new Blob([local.script], { type: 'text/javascript' }))
    : undefined;
  script.src = url ?? location.origin + '/bench-' + digest + '.js';
  try {
    await new Promise<void>((resolve, reject) => {
      script.onload = () => resolve();
      script.onerror = () => reject(new Error('Failed to load Bench'));
      document.head.append(script);
    });
    if (typeof script.intentCss !== 'string') throw new Error('Incomplete web shell');
    return { digest, css: script.intentCss };
  } finally {
    script.remove();
    if (url) URL.revokeObjectURL(url);
  }
}
