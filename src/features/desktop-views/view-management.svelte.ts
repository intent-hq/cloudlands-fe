import { requestInstalledView } from './installed-client';
import type { ViewManifest, ViewRequest } from '$shared/installed-views';

export function createViewManagement() {
  let preview = $state<ViewManifest>();
  let previewRepository = $state('');
  let busy = $state(false);
  let error = $state<string>();
  async function submit(value: ViewRequest) {
    if (busy) return;
    busy = true;
    error = undefined;
    try {
      const response = await requestInstalledView(value);

      if (value.action === 'preview') {
        preview = response.preview;
        previewRepository = value.repository;
      } else if (value.action === 'install') preview = undefined;
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      busy = false;
    }
  }

  return {
    submit,
    clearPreview() {
      preview = undefined;
    },
    get preview() {
      return preview;
    },
    get previewRepository() {
      return previewRepository;
    },
    get busy() {
      return busy;
    },
    get error() {
      return error;
    },
  };
}
