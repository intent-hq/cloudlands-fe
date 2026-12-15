import { safeLocalStorage } from '$lib/utils/safe-storage';
import { isElectronPlatform } from '$lib/utils/platform-capabilities';
import type { InstalledView } from '$shared/installed-views';

const approval = 'intent.web.bench.approved';
export function webBench() {
  if (typeof document === 'undefined' || isElectronPlatform()) return;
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
  script.src = location.origin + '/bench-' + digest + '.js';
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
  }
}
