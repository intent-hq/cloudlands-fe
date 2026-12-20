import { fetchRelease } from './web-release';
import { parseBenchZip, type WebPackage } from './web-package';
import {
  webViews,
  selectedId,
  selectWebView,
  importedBench,
  installWebBench,
  removeWebBench,
} from './web-bench';
export function webInstaller(refresh: () => void) {
  let preview = $state<WebPackage>();
  let busy = $state(false);
  let failed = $state(false);
  let installed = $state(importedBench('intent-bench'));
  let views = $state(webViews());
  let active = $state(selectedId());
  let source = $state('');
  let current = $state(false);
  async function inspect(input: File | string) {
    if (busy) return;
    busy = true;
    failed = false;
    current = false;
    preview = undefined;
    try {
      let file: Blob;
      if (typeof input === 'string') {
        file = await fetchRelease(input);
      } else file = input;
      source = typeof input === 'string' ? input.trim().replace(/\/$/, '') : input.name;
      const pkg = await parseBenchZip(file, typeof input === 'string', source);
      const prior = importedBench(pkg.id);
      if (prior?.repository && prior.repository !== pkg.repository)
        throw new Error('Remove the previous source first');
      if (
        pkg.digest === prior?.digest &&
        pkg.name === prior.name &&
        pkg.version === prior.version &&
        pkg.github === prior.github &&
        webViews().some((v) => v.id === pkg.id && v.enabled)
      )
        current = true;
      else preview = pkg;
    } catch {
      failed = true;
    } finally {
      busy = false;
    }
  }
  function commit(remove = false, id?: string) {
    try {
      if (remove) removeWebBench(id);
      else if (id) selectWebView(id);
      else if (preview) installWebBench(preview);
      preview = undefined;
      failed = false;
      current = false;
      installed = importedBench('intent-bench');
      views = webViews();
      active = selectedId();
      refresh();
    } catch {
      failed = true;
    }
  }
  return {
    inspect,
    get views() {
      return views;
    },
    get active() {
      return active;
    },
    commit,
    clear() {
      preview = undefined;
      failed = false;
      current = false;
    },
    get source() {
      return source;
    },
    get installed() {
      return installed;
    },
    get preview() {
      return preview;
    },
    get busy() {
      return busy;
    },
    get failed() {
      return failed;
    },
    get current() {
      return current;
    },
  };
}
