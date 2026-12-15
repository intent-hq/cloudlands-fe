import { fetchRelease } from './web-release';
import { benchRepo, parseBenchZip, type WebPackage } from './web-package';
import { importedBench, installWebBench, removeWebBench } from './web-bench';
export function webInstaller(refresh: () => void) {
  let preview = $state<WebPackage>();
  let busy = $state(false);
  let failed = $state(false);
  let installed = $state(importedBench());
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
      const pkg = await parseBenchZip(file, typeof input === 'string');
      source = typeof input === 'string' ? benchRepo : input.name;
      if (pkg.digest === installed?.digest && pkg.github === installed.github) current = true;
      else preview = pkg;
    } catch {
      failed = true;
    } finally {
      busy = false;
    }
  }
  function commit(remove = false) {
    try {
      if (remove) removeWebBench();
      else if (preview) installWebBench(preview);
      preview = undefined;
      failed = false;
      current = false;
      installed = importedBench();
      refresh();
    } catch {
      failed = true;
    }
  }
  return {
    chooseZip() {
      const picker = document.createElement('input');
      picker.type = 'file';
      picker.accept = '.zip';
      picker.onchange = () => {
        const file = picker.files?.[0];
        if (file) void inspect(file);
      };
      picker.click();
    },
    inspect,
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
