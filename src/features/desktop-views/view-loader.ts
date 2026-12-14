import type { ViewBundle } from '$shared/installed-views';
import { requestInstalledView } from './installed-client';

/** Lifetime-scoped resource load for an opaque frame, not shared application state. */
export function loadViewFrame(
  id: string,
  loaded: (bundle: ViewBundle) => void,
  failed: () => void,
): () => void {
  let live = true;
  void requestInstalledView({ action: 'load', id })
    .then((response) => {
      if (!live) return;
      if (response.bundle) loaded(response.bundle);
      else failed();
    })
    .catch(() => {
      if (live) failed();
    });
  return () => {
    live = false;
  };
}
