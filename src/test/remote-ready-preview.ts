import { store as appStore } from '$store/renderer/store';
import { remoteMachinesLoaded } from '$features/remote-machines/remote-machines-slice';

/** Remote machines visible: a backend that supports them. */
export function setupRemoteReadyPreview() {
  const before = appStore.state;
  const previousRemote = before.remoteMachines;
  appStore.dispatch(
    remoteMachinesLoaded({
      supported: true,
      machines: [],
      localFingerprint: null,
      executorBackends: null,
    }),
  );
  return () => {
    appStore.dispatch(
      remoteMachinesLoaded({
        supported: previousRemote.supported,
        machines: Object.values(previousRemote.machines),
        localFingerprint: previousRemote.localFingerprint,
        executorBackends: previousRemote.executorBackends ?? null,
      }),
    );
  };
}
