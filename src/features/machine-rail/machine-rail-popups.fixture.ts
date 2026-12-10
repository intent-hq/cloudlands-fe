import { getItems } from '@themislib/themis/utils/collections/collection-utils';
import { LOCAL_CONNECTION_ID, type ConnectionRecord } from '$shared/types/connections';
import type { FrameRailPopupCommand } from '$shared/types/machine-rail';
import { connectionsListReceived } from '$store/renderer/slices/connections/connections-slice';
import {
  machineRailPopupCommandReceived,
  machineRailStateReceived,
} from '$store/renderer/slices/machine-rail/machine-rail-slice';
import { store as appStore } from '$store/renderer/store';

function connection(id: string, label: string, isLocal = false): ConnectionRecord {
  return {
    id,
    label,
    host: isLocal ? null : '192.0.2.10',
    port: isLocal ? null : 5181,
    fingerprint: null,
    isLocal,
    status: 'connected',
  };
}

export function createMachineRailPopupsFixture() {
  const previous = {
    connections: getItems(appStore.state.connections.connections),
    activeId: appStore.state.connections.activeId,
    windowBackendId: appStore.state.connections.windowBackendId,
    pinnedVersion: appStore.state.connections.pinnedVersion,
    connectedIds: appStore.state.connections.connectedIds,
    machineRail: appStore.state.machineRail,
  };

  appStore.dispatch(
    connectionsListReceived({
      connections: [
        connection(LOCAL_CONNECTION_ID, 'This computer', true),
        connection('remote-b', 'Build server'),
        connection('candidate-c', 'Lab runner'),
      ],
      activeId: LOCAL_CONNECTION_ID,
      windowBackendId: LOCAL_CONNECTION_ID,
      pinnedVersion: '0.10.0',
      connectedIds: [LOCAL_CONNECTION_ID, 'remote-b'],
    }),
  );
  appStore.dispatch(
    machineRailStateReceived({
      enabled: true,
      machineIds: [LOCAL_CONNECTION_ID, 'remote-b'],
      selectedId: LOCAL_CONNECTION_ID,
      shownId: LOCAL_CONNECTION_ID,
      pendingId: '',
      degradedIds: [],
    }),
  );

  return {
    send(command: FrameRailPopupCommand) {
      appStore.dispatch(machineRailPopupCommandReceived(command));
    },
    dispose() {
      appStore.dispatch(
        connectionsListReceived({
          connections: previous.connections,
          activeId: previous.activeId,
          windowBackendId: previous.windowBackendId,
          pinnedVersion: previous.pinnedVersion,
          connectedIds: previous.connectedIds,
        }),
      );
      appStore.dispatch(machineRailStateReceived(previous.machineRail));
    },
  };
}
