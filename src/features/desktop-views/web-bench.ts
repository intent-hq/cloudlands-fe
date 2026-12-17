import { hashShell, type WebPackage } from './web-package';
import { safeLocalStorage } from '$lib/utils/safe-storage';
import { isElectronPlatform } from '$lib/utils/platform-capabilities';
import { viewManifestSchema, type InstalledView } from '$shared/installed-views';

const bench = 'intent-bench';
const selection = 'intent.web.activeShell';
const prefix = 'intent.web.shell.';
const packageKey = (id: string) => (id === bench ? 'intent.web.bench.package' : prefix + id);
const approval = (id: string) =>
  id === bench ? 'intent.web.bench.approved' : 'intent.web.approved.' + id;
export function selectedId() {
  const id = safeLocalStorage.getItem(selection);
  if (
    id === 'default' &&
    !safeLocalStorage.keysWithPrefix(prefix).length &&
    !safeLocalStorage.getItem(packageKey(bench))
  )
    return bench;
  return id || bench;
}
export function importedBench(id = selectedId()): WebPackage | undefined {
  if (typeof document === 'undefined' || isElectronPlatform()) return;
  const item = safeLocalStorage.getItem(packageKey(id));
  if (!item) return;
  try {
    const value = JSON.parse(item);
    if (
      (value.id ?? bench) !== id ||
      !viewManifestSchema.shape.id.safeParse(id).success ||
      !viewManifestSchema.shape.name.safeParse(value.name ?? 'Bench').success ||
      typeof value.script !== 'string' ||
      typeof value.digest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(value.digest) ||
      !viewManifestSchema.shape.version.safeParse(value.version).success
    )
      return;
    return { ...value, id, name: value.name ?? 'Bench' };
  } catch {
    return;
  }
}
export function webViews() {
  if (typeof document === 'undefined' || isElectronPlatform()) return [];
  return [
    bench,
    ...safeLocalStorage
      .keysWithPrefix(prefix)
      .map((k) => k.slice(prefix.length))
      .filter((id) => id !== bench),
  ].flatMap((id) => {
    const view = webBench(id);
    return view ? [{ ...view, id }] : [];
  });
}
export function selectWebView(id: string) {
  if (!webBench(id)) throw new Error('Unapproved view');
  safeLocalStorage.setItem(selection, id);
  if (selectedId() !== id) throw new Error('Selection unavailable');
}
export function installWebBench(value: WebPackage) {
  const id = value.id ?? bench;
  const encoded = JSON.stringify(value);
  safeLocalStorage.setItem(packageKey(id), encoded);
  if (safeLocalStorage.getItem(packageKey(id)) !== encoded) throw new Error('Storage unavailable');
  safeLocalStorage.setItem(approval(id), value.digest);
  if (!webBench(id)?.enabled) throw new Error('Approval unavailable');
  selectWebView(id);
}
export function removeWebBench(id = selectedId()) {
  safeLocalStorage.removeItem(approval(id));
  safeLocalStorage.removeItem(packageKey(id));
  if (selectedId() === id) safeLocalStorage.setItem(selection, 'default');
  if (
    safeLocalStorage.getItem(packageKey(id)) !== null ||
    safeLocalStorage.getItem(approval(id)) !== null
  )
    throw new Error('Removal failed');
}
export function webBench(id = selectedId()) {
  if (typeof document === 'undefined' || isElectronPlatform()) return;
  const local = importedBench(id);
  if (local)
    return {
      repository: local.github
        ? (local.repository ?? 'https://github.com/intent-hq/intent-bench')
        : undefined,
      imported: true,
      name: local.name ?? 'Bench',
      version: local.version,
      digest: local.digest,
      enabled: safeLocalStorage.getItem(approval(id)) === local.digest,
    };
  if (id !== bench) return;
  const meta = document.head.querySelector<HTMLMetaElement>('meta[name="intent-web-bench"]');
  const match = meta?.content.match(/^(\d{1,9}\.\d{1,9}\.\d{1,9}):([a-f0-9]{64})$/);
  if (!match) return;
  const [, version, digest] = match;
  return {
    imported: false,
    repository: undefined,
    name: viewManifestSchema.shape.name.safeParse(meta?.dataset.viewName).data ?? 'Bench',
    version,
    digest,
    enabled: safeLocalStorage.getItem(approval(id)) === digest,
  };
}

export function approveWebBench(enabled: boolean) {
  const view = webBench();
  if (!view) return;
  if (enabled) safeLocalStorage.setItem(approval(selectedId()), view.digest);
  else safeLocalStorage.removeItem(approval(selectedId()));
}

export function approvedWebView(): InstalledView | undefined {
  const view = webBench();
  if (!view?.enabled) return;
  return {
    id: selectedId(),
    name: view.name,
    desktopShell: selectedId() === bench ? 'bench' : 'custom',
    sdkVersion: 1,
    shellApi: 1,
    version: view.version,
    shellDigest: view.digest,
    permissions: [],
    autoUpdate: false,
    canRollback: false,
    repository:
      view.repository ??
      (view.imported ? 'file:///browser-upload' : 'https://github.com/intent-hq/intent-bench'),
  };
}

const loadedViews = new Set<string>();
export function needsViewReload(id: string) {
  return loadedViews.has(id);
}

export async function readWebShell(digest: string) {
  if (approvedWebView()?.shellDigest !== digest) throw new Error('Unapproved web shell');
  const script: HTMLScriptElement & { intentCss?: string } = document.createElement('script');
  script.dataset.digest = digest;
  script.integrity =
    'sha256-' +
    btoa(String.fromCharCode(...(digest.match(/../g) ?? []).map((pair) => parseInt(pair, 16))));
  const id = selectedId();
  const local = importedBench(id);
  if (local && (await hashShell(local.script)) !== digest) throw new Error('Modified shell');
  const url = local
    ? URL.createObjectURL(new Blob([local.script], { type: 'text/javascript' }))
    : undefined;
  script.src = url ?? location.origin + '/bench-' + digest + '.js';
  try {
    await new Promise<void>((resolve, reject) => {
      script.onload = () => resolve();
      script.onerror = () => reject(new Error('Failed to load Bench'));
      if (selectedId() !== id || approvedWebView()?.shellDigest !== digest)
        throw new Error('Unapproved web shell');
      loadedViews.add(id);
      document.head.append(script);
    });
    if (typeof script.intentCss !== 'string') throw new Error('Incomplete web shell');
    return { digest, css: script.intentCss };
  } finally {
    script.remove();
    if (url) URL.revokeObjectURL(url);
  }
}
