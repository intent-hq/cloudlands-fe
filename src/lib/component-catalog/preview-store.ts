import type { Store } from '@themislib/themis/svelte-store';

import type { AppSagaCancel } from '$store/renderer/sagas';
import { isRendererStore } from '$store/renderer/renderer-store-bridge';
import { startRootStoreLifecycle } from '$store/renderer/root-store-lifecycle';

/**
 * Starts a preview's sagas on the app store. The catalog route already owns the
 * store, so previews reuse it there; a second init would log "Multiple Redux
 * stores initialized" and its dispose would tear down the route's store.
 * Isolated mounts (component tests) still get a full root lifecycle.
 */
export function startPreviewStore(
  store: Store<any, any>,
  startSagas: (store: Store<any, any>) => AppSagaCancel[] = () => [],
): () => void {
  if (!isRendererStore(store)) return startRootStoreLifecycle(store, { startSagas });

  let sagas: AppSagaCancel[] | undefined = startSagas(store);
  return () => {
    const running = sagas;
    sagas = undefined;
    for (const stop of running ?? []) stop();
  };
}
